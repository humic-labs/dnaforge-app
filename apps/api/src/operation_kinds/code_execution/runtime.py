from __future__ import annotations

import os
import re
import shutil
import tomllib
from collections.abc import Callable, Sequence
from dataclasses import dataclass
from pathlib import Path

from ...operations import OperationExecutionError
from .contract import (
    EnvironmentLockStatus,
    LockMode,
    OutputArtifactKind,
    ResolvedRuntimeKind,
    RuntimeKind,
)

MAX_INTERACTIVE_HTML_BYTES = 20 * 1024 * 1024

_PEP723_SCRIPT_RE = re.compile(
    r"(?m)^# /// script[ \t]*\n(?:^#(?: .*|[ \t]*)\n)*^# ///[ \t]*(?:\n|\Z)"
)

_EXTERNAL_HTML_REF_PATTERNS = (
    re.compile(r"""\b(?:src|href|data)\s*=\s*["']?\s*(?:https?:)?//""", re.IGNORECASE),
    re.compile(r"""\bfetch\s*\([^)]*(?:https?://|["'`]//)""", re.IGNORECASE),
    re.compile(
        r"""\bXMLHttpRequest\b[\s\S]{0,256}?(?:https?://|["'`]//)""", re.IGNORECASE
    ),
    re.compile(r"""\.open\s*\([^)]*(?:https?://|["'`]//)""", re.IGNORECASE),
    re.compile(
        r"""@import\s+(?:url\s*\(\s*)?["']?\s*(?:https?:)?//""", re.IGNORECASE
    ),
    re.compile(r"""\burl\s*\(\s*["']?\s*(?:https?:)?//""", re.IGNORECASE),
    re.compile(
        r"""\bimport\s*(?:\(\s*|[\s\S]{0,120}?\bfrom\s*)["'`]\s*(?:https?:)?//""",
        re.IGNORECASE,
    ),
    re.compile(
        r"""\b(?:WebSocket|EventSource)\s*\([^)]*(?:wss?|https?)://""",
        re.IGNORECASE,
    ),
)


@dataclass(frozen=True)
class LanguageSpec:
    language: str
    managed_command: str
    direct_candidates: tuple[str, ...]


LANGUAGE_SPECS: dict[str, LanguageSpec] = {
    ".py": LanguageSpec("python", "python", ("python3", "python")),
    ".r": LanguageSpec("r", "Rscript", ("Rscript",)),
    ".sh": LanguageSpec("shell", "bash", ("bash", "sh")),
    ".js": LanguageSpec("javascript", "node", ("node",)),
    ".mjs": LanguageSpec("javascript", "node", ("node",)),
    ".jl": LanguageSpec("julia", "julia", ("julia",)),
}

_ARTIFACT_KIND_BY_SUFFIX: dict[str, OutputArtifactKind] = {
    ".html": "interactive_view",
    ".htm": "interactive_view",
    ".csv": "table",
    ".tsv": "table",
    ".parquet": "table",
    ".xlsx": "table",
    ".png": "image",
    ".svg": "image",
    ".jpg": "image",
    ".jpeg": "image",
    ".webp": "image",
    ".pdf": "image",
    ".gb": "sequence",
    ".gbk": "sequence",
    ".fa": "sequence",
    ".fasta": "sequence",
    ".fna": "sequence",
    ".fastq": "sequence",
    ".fq": "sequence",
    ".pdb": "structure",
    ".cif": "structure",
    ".mmcif": "structure",
    ".json": "data",
    ".npz": "data",
    ".npy": "data",
    ".h5": "data",
    ".rds": "data",
    ".rdata": "data",
}


@dataclass(frozen=True)
class RuntimePlan:
    runtime: ResolvedRuntimeKind
    executable: str
    lock_command: list[str] | None
    run_command: list[str]
    manifest_path: Path | None
    lockfile_path: Path | None
    expected_lock_status: EnvironmentLockStatus


def has_pep723_script_block(script_text: str) -> bool:
    normalized = script_text.replace("\r\n", "\n").replace("\r", "\n")
    return _PEP723_SCRIPT_RE.search(normalized) is not None


def _is_within(path: Path, workspace_root: Path) -> bool:
    try:
        resolved = path.resolve(strict=False)
    except OSError:
        return False
    return resolved.is_relative_to(workspace_root)


def _walk_up_within(start_dir: Path, workspace_root: Path) -> list[Path]:
    root = workspace_root.resolve(strict=False)
    current = start_dir.resolve(strict=False)
    if not current.is_relative_to(root):
        return []
    directories: list[Path] = []
    while True:
        directories.append(current)
        if current == root or current.parent == current:
            break
        current = current.parent
    return directories


def _pyproject_has_pixi(path: Path) -> bool:
    try:
        raw = path.read_bytes()
    except OSError:
        return False
    try:
        parsed = tomllib.loads(raw.decode("utf-8"))
    except (tomllib.TOMLDecodeError, UnicodeDecodeError):
        return "[tool.pixi" in raw.decode("utf-8", errors="ignore")
    tool = parsed.get("tool")
    return isinstance(tool, dict) and "pixi" in tool


def find_pixi_manifest(start_dir: Path, workspace_root: Path) -> Path | None:
    root = workspace_root.resolve(strict=False)
    for directory in _walk_up_within(start_dir, root):
        pixi_toml = directory / "pixi.toml"
        if pixi_toml.is_file() and _is_within(pixi_toml, root):
            return pixi_toml.resolve(strict=True)
        pyproject = directory / "pyproject.toml"
        if (
            pyproject.is_file()
            and _is_within(pyproject, root)
            and _pyproject_has_pixi(pyproject)
        ):
            return pyproject.resolve(strict=True)
    return None


def find_uv_project(start_dir: Path, workspace_root: Path) -> Path | None:
    root = workspace_root.resolve(strict=False)
    for directory in _walk_up_within(start_dir, root):
        uv_lock = directory / "uv.lock"
        if uv_lock.is_file() and _is_within(uv_lock, root):
            return directory
        pyproject = directory / "pyproject.toml"
        if pyproject.is_file() and _is_within(pyproject, root):
            return directory
    return None


def resolve_executable(name: str) -> str | None:
    found = shutil.which(name)
    if found:
        return found
    home = Path.home()
    fallback_dirs = [
        directory
        for directory in (
            home / ".local" / "bin",
            home / ".pixi" / "bin",
            home / ".cargo" / "bin",
            Path("/opt/homebrew/bin"),
            Path("/usr/local/bin"),
        )
        if directory.is_dir()
    ]
    if not fallback_dirs:
        return None
    return shutil.which(name, path=os.pathsep.join(str(d) for d in fallback_dirs))


def _language_spec(script_path: Path) -> LanguageSpec:
    suffix = script_path.suffix.lower()
    spec = LANGUAGE_SPECS.get(suffix)
    if spec is None:
        raise OperationExecutionError(
            "CODE_EXECUTION_UNSUPPORTED_SCRIPT",
            f"Unsupported script extension {suffix or '(none)'!r}.",
        )
    return spec


def _plan_pixi(
    *,
    script_path: Path,
    args: Sequence[str],
    spec: LanguageSpec,
    pixi_manifest: Path | None,
    pixi_environment: str | None,
    lock_mode: LockMode,
    workspace_root: Path,
    executable_resolver: Callable[[str], str | None],
) -> RuntimePlan:
    if pixi_manifest is None:
        raise OperationExecutionError(
            "CODE_EXECUTION_MANIFEST_MISSING",
            "Pixi runtime requires a pixi.toml or pyproject.toml with [tool.pixi] inside the workspace.",
        )
    executable = executable_resolver("pixi")
    if not executable:
        raise OperationExecutionError(
            "CODE_EXECUTION_RUNTIME_UNAVAILABLE",
            "Pixi executable was not found on PATH or standard user bin directories.",
        )
    lockfile = pixi_manifest.parent / "pixi.lock"
    if lockfile.exists() and not _is_within(lockfile, workspace_root):
        raise OperationExecutionError(
            "CODE_EXECUTION_PATH_REFUSED",
            "Pixi lockfile escapes the admitted workspace.",
        )
    has_lock = lockfile.is_file()
    env_flags = ["-e", pixi_environment] if pixi_environment else []
    if has_lock:
        return RuntimePlan(
            runtime="pixi",
            executable=executable,
            lock_command=None,
            run_command=[
                executable,
                "run",
                "--frozen",
                "--manifest-path",
                str(pixi_manifest),
                *env_flags,
                spec.managed_command,
                str(script_path),
                *args,
            ],
            manifest_path=pixi_manifest,
            lockfile_path=lockfile.resolve(strict=True),
            expected_lock_status="locked",
        )
    if lock_mode == "require_lock":
        raise OperationExecutionError(
            "CODE_EXECUTION_LOCK_REQUIRED",
            "Pixi execution requires an existing pixi.lock when lockMode is require_lock.",
        )
    if lock_mode == "lock_if_missing":
        return RuntimePlan(
            runtime="pixi",
            executable=executable,
            lock_command=[
                executable,
                "lock",
                "--manifest-path",
                str(pixi_manifest),
            ],
            run_command=[
                executable,
                "run",
                "--frozen",
                "--manifest-path",
                str(pixi_manifest),
                *env_flags,
                spec.managed_command,
                str(script_path),
                *args,
            ],
            manifest_path=pixi_manifest,
            lockfile_path=lockfile,
            expected_lock_status="locked",
        )
    return RuntimePlan(
        runtime="pixi",
        executable=executable,
        lock_command=None,
        run_command=[
            executable,
            "run",
            "--manifest-path",
            str(pixi_manifest),
            *env_flags,
            spec.managed_command,
            str(script_path),
            *args,
        ],
        manifest_path=pixi_manifest,
        lockfile_path=None,
        expected_lock_status="unpinned",
    )


def _plan_uv_script(
    *,
    script_path: Path,
    args: Sequence[str],
    has_pep723: bool,
    lock_mode: LockMode,
    workspace_root: Path,
    executable: str,
) -> RuntimePlan:
    lockfile = script_path.with_name(f"{script_path.name}.lock")
    if lockfile.exists() and not _is_within(lockfile, workspace_root):
        raise OperationExecutionError(
            "CODE_EXECUTION_PATH_REFUSED",
            "Script lockfile escapes the admitted workspace.",
        )
    has_lock = lockfile.is_file()
    manifest_path = script_path if has_pep723 else None
    if has_lock:
        return RuntimePlan(
            runtime="uv",
            executable=executable,
            lock_command=None,
            run_command=[
                executable,
                "run",
                "--frozen",
                "--script",
                str(script_path),
                *args,
            ],
            manifest_path=manifest_path,
            lockfile_path=lockfile.resolve(strict=True),
            expected_lock_status="locked",
        )
    if lock_mode == "require_lock":
        raise OperationExecutionError(
            "CODE_EXECUTION_LOCK_REQUIRED",
            f"Locked execution requires {lockfile.name} when lockMode is require_lock.",
        )
    if lock_mode == "lock_if_missing":
        return RuntimePlan(
            runtime="uv",
            executable=executable,
            lock_command=[executable, "lock", "--script", str(script_path)],
            run_command=[
                executable,
                "run",
                "--frozen",
                "--script",
                str(script_path),
                *args,
            ],
            manifest_path=manifest_path,
            lockfile_path=lockfile,
            expected_lock_status="locked",
        )
    if has_pep723:
        return RuntimePlan(
            runtime="uv",
            executable=executable,
            lock_command=None,
            run_command=[
                executable,
                "run",
                "--script",
                str(script_path),
                *args,
            ],
            manifest_path=script_path,
            lockfile_path=None,
            expected_lock_status="inline_pinned",
        )
    return RuntimePlan(
        runtime="uv",
        executable=executable,
        lock_command=None,
        run_command=[
            executable,
            "run",
            "--no-project",
            "python",
            str(script_path),
            *args,
        ],
        manifest_path=None,
        lockfile_path=None,
        expected_lock_status="unpinned",
    )


def _plan_uv_project(
    *,
    script_path: Path,
    args: Sequence[str],
    uv_project: Path,
    lock_mode: LockMode,
    workspace_root: Path,
    executable: str,
) -> RuntimePlan:
    pyproject = uv_project / "pyproject.toml"
    manifest_path = (
        pyproject.resolve(strict=True)
        if pyproject.is_file() and _is_within(pyproject, workspace_root)
        else None
    )
    lockfile = uv_project / "uv.lock"
    if lockfile.exists() and not _is_within(lockfile, workspace_root):
        raise OperationExecutionError(
            "CODE_EXECUTION_PATH_REFUSED",
            "Project uv.lock escapes the admitted workspace.",
        )
    has_lock = lockfile.is_file()
    if has_lock:
        return RuntimePlan(
            runtime="uv",
            executable=executable,
            lock_command=None,
            run_command=[
                executable,
                "run",
                "--frozen",
                "--project",
                str(uv_project),
                "python",
                str(script_path),
                *args,
            ],
            manifest_path=manifest_path,
            lockfile_path=lockfile.resolve(strict=True),
            expected_lock_status="locked",
        )
    if lock_mode == "require_lock":
        raise OperationExecutionError(
            "CODE_EXECUTION_LOCK_REQUIRED",
            "Locked uv project execution requires an existing uv.lock when lockMode is require_lock.",
        )
    if lock_mode == "lock_if_missing":
        return RuntimePlan(
            runtime="uv",
            executable=executable,
            lock_command=[executable, "lock", "--project", str(uv_project)],
            run_command=[
                executable,
                "run",
                "--frozen",
                "--project",
                str(uv_project),
                "python",
                str(script_path),
                *args,
            ],
            manifest_path=manifest_path,
            lockfile_path=lockfile,
            expected_lock_status="locked",
        )
    return RuntimePlan(
        runtime="uv",
        executable=executable,
        lock_command=None,
        run_command=[
            executable,
            "run",
            "--project",
            str(uv_project),
            "python",
            str(script_path),
            *args,
        ],
        manifest_path=manifest_path,
        lockfile_path=None,
        expected_lock_status="unpinned",
    )


def _plan_direct(
    *,
    script_path: Path,
    args: Sequence[str],
    spec: LanguageSpec,
    lock_mode: LockMode,
    executable_resolver: Callable[[str], str | None],
) -> RuntimePlan:
    if lock_mode == "require_lock":
        raise OperationExecutionError(
            "CODE_EXECUTION_LOCK_REQUIRED",
            "Direct execution is unpinned and cannot satisfy lockMode=require_lock.",
        )
    executable = next(
        (
            found
            for candidate in spec.direct_candidates
            if (found := executable_resolver(candidate)) is not None
        ),
        None,
    )
    if not executable:
        raise OperationExecutionError(
            "CODE_EXECUTION_RUNTIME_UNAVAILABLE",
            f"No direct interpreter found for {spec.language} ({', '.join(spec.direct_candidates)}).",
        )
    return RuntimePlan(
        runtime="direct",
        executable=executable,
        lock_command=None,
        run_command=[executable, str(script_path), *args],
        manifest_path=None,
        lockfile_path=None,
        expected_lock_status="unpinned",
    )


def plan_runtime_execution(
    *,
    script_path: Path,
    script_text: str,
    workspace_root: Path,
    args: Sequence[str],
    runtime: RuntimeKind,
    lock_mode: LockMode,
    pixi_environment: str | None = None,
    executable_resolver: Callable[[str], str | None] = resolve_executable,
) -> RuntimePlan:
    spec = _language_spec(script_path)
    is_python = spec.language == "python"
    has_pep723 = is_python and has_pep723_script_block(script_text)
    script_lock = script_path.with_name(f"{script_path.name}.lock")
    script_lock_exists = is_python and script_lock.is_file()
    pixi_manifest = find_pixi_manifest(script_path.parent, workspace_root)
    uv_project = (
        find_uv_project(script_path.parent, workspace_root) if is_python else None
    )

    if pixi_environment is not None and runtime in {"uv", "direct"}:
        raise OperationExecutionError(
            "CODE_EXECUTION_INVALID_RUNTIME_OPTIONS",
            "pixiEnvironment can only be used with the pixi or auto runtime.",
        )

    if runtime == "pixi":
        return _plan_pixi(
            script_path=script_path,
            args=args,
            spec=spec,
            pixi_manifest=pixi_manifest,
            pixi_environment=pixi_environment,
            lock_mode=lock_mode,
            workspace_root=workspace_root,
            executable_resolver=executable_resolver,
        )

    if runtime == "uv":
        if not is_python:
            raise OperationExecutionError(
                "CODE_EXECUTION_UNSUPPORTED_RUNTIME",
                "The uv runtime only supports Python scripts; use pixi or direct for other languages.",
            )
        uv_exe = executable_resolver("uv")
        if not uv_exe:
            raise OperationExecutionError(
                "CODE_EXECUTION_RUNTIME_UNAVAILABLE",
                "uv executable was not found on PATH or standard user bin directories.",
            )
        if has_pep723 or script_lock_exists or uv_project is None:
            return _plan_uv_script(
                script_path=script_path,
                args=args,
                has_pep723=has_pep723,
                lock_mode=lock_mode,
                workspace_root=workspace_root,
                executable=uv_exe,
            )
        return _plan_uv_project(
            script_path=script_path,
            args=args,
            uv_project=uv_project,
            lock_mode=lock_mode,
            workspace_root=workspace_root,
            executable=uv_exe,
        )

    if runtime == "direct":
        return _plan_direct(
            script_path=script_path,
            args=args,
            spec=spec,
            lock_mode=lock_mode,
            executable_resolver=executable_resolver,
        )

    if pixi_environment is not None:
        return _plan_pixi(
            script_path=script_path,
            args=args,
            spec=spec,
            pixi_manifest=pixi_manifest,
            pixi_environment=pixi_environment,
            lock_mode=lock_mode,
            workspace_root=workspace_root,
            executable_resolver=executable_resolver,
        )

    if is_python and (has_pep723 or script_lock_exists):
        uv_exe = executable_resolver("uv")
        if not uv_exe:
            raise OperationExecutionError(
                "CODE_EXECUTION_RUNTIME_UNAVAILABLE",
                "uv executable is required to run PEP 723 or uv-locked Python scripts.",
            )
        return _plan_uv_script(
            script_path=script_path,
            args=args,
            has_pep723=has_pep723,
            lock_mode=lock_mode,
            workspace_root=workspace_root,
            executable=uv_exe,
        )

    if pixi_manifest is not None:
        return _plan_pixi(
            script_path=script_path,
            args=args,
            spec=spec,
            pixi_manifest=pixi_manifest,
            pixi_environment=pixi_environment,
            lock_mode=lock_mode,
            workspace_root=workspace_root,
            executable_resolver=executable_resolver,
        )

    if is_python and uv_project is not None:
        uv_exe = executable_resolver("uv")
        if not uv_exe:
            raise OperationExecutionError(
                "CODE_EXECUTION_RUNTIME_UNAVAILABLE",
                "uv executable is required to run scripts in a uv project.",
            )
        return _plan_uv_project(
            script_path=script_path,
            args=args,
            uv_project=uv_project,
            lock_mode=lock_mode,
            workspace_root=workspace_root,
            executable=uv_exe,
        )

    if is_python and lock_mode != "allow_unpinned":
        uv_exe = executable_resolver("uv")
        if uv_exe:
            return _plan_uv_script(
                script_path=script_path,
                args=args,
                has_pep723=False,
                lock_mode=lock_mode,
                workspace_root=workspace_root,
                executable=uv_exe,
            )

    if lock_mode == "allow_unpinned":
        return _plan_direct(
            script_path=script_path,
            args=args,
            spec=spec,
            lock_mode=lock_mode,
            executable_resolver=executable_resolver,
        )

    raise OperationExecutionError(
        "CODE_EXECUTION_LOCK_REQUIRED",
        "No pinned environment manifest or lockfile was found; add pixi.toml, pyproject.toml, or PEP 723 metadata, or explicitly allow unpinned execution.",
    )


def classify_output_artifact(path: Path) -> OutputArtifactKind:
    return _ARTIFACT_KIND_BY_SUFFIX.get(path.suffix.lower(), "file")


def is_self_contained_interactive_html(path: Path) -> bool:
    try:
        if path.is_symlink() or not path.is_file():
            return False
        if path.stat().st_size > MAX_INTERACTIVE_HTML_BYTES:
            return False
        with path.open("rb") as stream:
            raw = stream.read(MAX_INTERACTIVE_HTML_BYTES + 1)
    except OSError:
        return False
    if len(raw) > MAX_INTERACTIVE_HTML_BYTES:
        return False
    text = raw.decode("utf-8", errors="replace")
    return not any(pattern.search(text) for pattern in _EXTERNAL_HTML_REF_PATTERNS)


__all__ = [
    "LANGUAGE_SPECS",
    "MAX_INTERACTIVE_HTML_BYTES",
    "LanguageSpec",
    "RuntimePlan",
    "classify_output_artifact",
    "find_pixi_manifest",
    "find_uv_project",
    "has_pep723_script_block",
    "is_self_contained_interactive_html",
    "plan_runtime_execution",
    "resolve_executable",
]
