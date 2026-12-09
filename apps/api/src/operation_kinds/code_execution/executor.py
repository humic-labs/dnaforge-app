from __future__ import annotations

import asyncio
import json
import os
import subprocess
import threading
import time
from pathlib import Path
from uuid import uuid4

from ...operations import OperationCanceled, OperationExecutionError
from ...tools.alignment import _terminate_owned_process
from .contract import (
    CodeExecutionRequest,
    CodeExecutionResult,
    HashedFileRecord,
    RuntimeResolution,
)
from .receipts import (
    RECEIPT_FILENAME,
    compute_provenance_fingerprint,
    read_prior_receipt,
    sha256_file,
    verify_against_prior_receipt,
    write_receipt_atomic,
)
from .runtime import (
    classify_output_artifact,
    is_self_contained_interactive_html,
    plan_runtime_execution,
)

_MAX_TAIL_BYTES = 16 * 1024
_MAX_ERROR_TAIL_CHARS = 2000
_MAX_SCRIPT_METADATA_BYTES = 2 * 1024 * 1024

_DETERMINISTIC_ENV: dict[str, str] = {
    "PYTHONHASHSEED": "0",
    "TZ": "UTC",
    "LC_ALL": "C",
    "SOURCE_DATE_EPOCH": "0",
    "MPLBACKEND": "Agg",
    "OPENBLAS_NUM_THREADS": "1",
    "OMP_NUM_THREADS": "1",
}

_STRIPPED_INTERNAL_ENV = frozenset(
    {
        "DNAFORGE_MCP_SESSION_TOKEN",
        "DNAFORGE_HUMAN_OPERATION_TOKEN",
        "DNAFORGE_OPERATION_CONNECTION_FILE",
    }
)

_STRIPPED_MANAGED_ENV = frozenset(
    {
        "VIRTUAL_ENV",
        "UV_PROJECT_ENVIRONMENT",
        "PYTHONHOME",
        "PYTHONPATH",
    }
)


def _check_canceled(cancel_event: threading.Event) -> None:
    if cancel_event.is_set():
        raise OperationCanceled("Code execution was canceled.")


def _tail_text(data: bytes, max_bytes: int = _MAX_TAIL_BYTES) -> str:
    if len(data) > max_bytes:
        data = data[-max_bytes:]
    return data.decode("utf-8", errors="replace")


def _error_excerpt(stderr_tail: str, stdout_tail: str) -> str:
    raw = stderr_tail.strip() or stdout_tail.strip()
    if len(raw) > _MAX_ERROR_TAIL_CHARS:
        return raw[-_MAX_ERROR_TAIL_CHARS:]
    return raw


def _resolve_inside_workspace(
    raw_path: str | Path,
    workspace_root: Path,
    *,
    label: str,
    must_exist: bool,
    must_be_file: bool = False,
    must_be_dir: bool = False,
) -> Path:
    candidate = Path(raw_path)
    if not candidate.is_absolute():
        candidate = workspace_root / candidate
    try:
        resolved = candidate.resolve(strict=False)
    except OSError as exc:
        raise OperationExecutionError(
            "CODE_EXECUTION_PATH_REFUSED",
            f"{label} could not be resolved safely.",
        ) from exc
    if not resolved.is_relative_to(workspace_root):
        raise OperationExecutionError(
            "CODE_EXECUTION_PATH_REFUSED",
            f"{label} escapes the admitted workspace.",
        )
    if must_exist and not resolved.exists():
        raise OperationExecutionError(
            "CODE_EXECUTION_INPUT_MISSING",
            f"{label} does not exist.",
        )
    if must_be_file and not resolved.is_file():
        raise OperationExecutionError(
            "CODE_EXECUTION_PATH_REFUSED",
            f"{label} must be a regular file.",
        )
    if must_be_dir and resolved.exists() and not resolved.is_dir():
        raise OperationExecutionError(
            "CODE_EXECUTION_PATH_REFUSED",
            f"{label} must be a directory.",
        )
    return resolved


def _read_script_metadata_text(script_path: Path) -> str:
    with script_path.open("rb") as stream:
        return stream.read(_MAX_SCRIPT_METADATA_BYTES).decode("utf-8", errors="replace")


def _hash_inputs(
    input_paths: list[Path],
    workspace_root: Path,
    cancel_event: threading.Event,
) -> list[HashedFileRecord]:
    unique_paths: dict[Path, Path] = {}
    for path in input_paths:
        unique_paths[path] = path
    records: list[HashedFileRecord] = []
    for path in sorted(
        unique_paths.values(),
        key=lambda item: item.relative_to(workspace_root).as_posix(),
    ):
        _check_canceled(cancel_event)
        digest = sha256_file(path, cancel_event)
        records.append(
            HashedFileRecord(
                relativePath=path.relative_to(workspace_root).as_posix(),
                absolutePath=str(path),
                sha256=digest,
                sizeBytes=path.stat().st_size,
                kind=classify_output_artifact(path),
                interactiveOfflineSafe=None,
            )
        )
    return records


def _verify_inputs_unchanged(
    inputs: list[HashedFileRecord],
    workspace_root: Path,
    cancel_event: threading.Event,
) -> None:
    for record in inputs:
        _check_canceled(cancel_event)
        path = Path(record.absolute_path)
        try:
            resolved = path.resolve(strict=True)
            if not resolved.is_relative_to(workspace_root) or not resolved.is_file():
                raise OperationExecutionError(
                    "CODE_EXECUTION_INPUT_CHANGED",
                    f"Declared input {record.relative_path!r} is no longer valid.",
                )
            current_hash = sha256_file(resolved, cancel_event)
        except OSError as exc:
            raise OperationExecutionError(
                "CODE_EXECUTION_INPUT_CHANGED",
                f"Declared input {record.relative_path!r} changed or disappeared during execution.",
            ) from exc
        if current_hash != record.sha256:
            raise OperationExecutionError(
                "CODE_EXECUTION_INPUT_CHANGED",
                f"Declared input {record.relative_path!r} changed during execution.",
            )


def _is_receipt_temp_name(name: str) -> bool:
    if name == RECEIPT_FILENAME or name == f"{RECEIPT_FILENAME}.tmp":
        return True
    return name.startswith(f"{RECEIPT_FILENAME}.") and name.endswith(".tmp")


def _collect_outputs(
    output_dir: Path,
    workspace_root: Path,
    cancel_event: threading.Event,
) -> list[HashedFileRecord]:
    if not output_dir.exists():
        return []
    discovered: list[tuple[str, Path]] = []
    for dirpath, dirnames, filenames in os.walk(output_dir, followlinks=False):
        _check_canceled(cancel_event)
        current_dir = Path(dirpath)
        for dirname in list(dirnames):
            candidate_dir = current_dir / dirname
            if candidate_dir.is_symlink():
                if not candidate_dir.resolve(strict=False).is_relative_to(
                    workspace_root
                ):
                    raise OperationExecutionError(
                        "CODE_EXECUTION_PATH_REFUSED",
                        "Output directory contains a symbolic link escaping the workspace.",
                    )
                dirnames.remove(dirname)
        for filename in filenames:
            if current_dir == output_dir and _is_receipt_temp_name(filename):
                continue
            file_path = current_dir / filename
            if file_path.is_symlink():
                if not file_path.resolve(strict=False).is_relative_to(workspace_root):
                    raise OperationExecutionError(
                        "CODE_EXECUTION_PATH_REFUSED",
                        "Output symbolic link escapes the admitted workspace.",
                    )
                continue
            if not file_path.is_file():
                continue
            discovered.append((file_path.relative_to(output_dir).as_posix(), file_path))

    records: list[HashedFileRecord] = []
    for relative_path, file_path in sorted(discovered, key=lambda item: item[0]):
        _check_canceled(cancel_event)
        digest = sha256_file(file_path, cancel_event)
        kind = classify_output_artifact(file_path)
        offline_safe = (
            is_self_contained_interactive_html(file_path)
            if kind == "interactive_view"
            else None
        )
        records.append(
            HashedFileRecord(
                relativePath=relative_path,
                absolutePath=str(file_path),
                sha256=digest,
                sizeBytes=file_path.stat().st_size,
                kind=kind,
                interactiveOfflineSafe=offline_safe,
            )
        )
    return records


def _default_dnaforge_cache_dir(env: dict[str, str]) -> Path:
    explicit = env.get("DNAFORGE_CACHE_DIR", "").strip()
    if explicit:
        candidate = Path(explicit)
        if candidate.is_absolute():
            return candidate
    return Path.home() / ".cache" / "dnaforge"


def _ensure_pixi_detached_config(cache_dir: Path) -> Path | None:
    try:
        pixi_envs_dir = cache_dir / "pixi-envs"
        pixi_envs_dir.mkdir(parents=True, exist_ok=True)
        config_path = cache_dir / "pixi-config.toml"
        desired = f"detached-environments = {json.dumps(str(pixi_envs_dir))}\n"
        if not config_path.is_file() or config_path.read_text(encoding="utf-8") != desired:
            config_path.write_text(desired, encoding="utf-8")
        return config_path
    except OSError:
        return None


def _build_subprocess_env(
    *,
    runtime: str,
    workspace_root: Path,
    script_path: Path,
    output_dir: Path,
    deterministic_env: bool,
) -> tuple[dict[str, str], dict[str, str]]:
    env = {
        key: value
        for key, value in os.environ.items()
        if key not in _STRIPPED_INTERNAL_ENV
    }
    if runtime in {"uv", "pixi"}:
        for key in _STRIPPED_MANAGED_ENV:
            env.pop(key, None)
    applied: dict[str, str] = {}
    if deterministic_env:
        applied = dict(_DETERMINISTIC_ENV)
        env.update(applied)
    cache_dir = _default_dnaforge_cache_dir(env)
    aligner_index_dir = cache_dir / "aligner-indexes"
    temp_dir = cache_dir / "tmp"
    try:
        temp_dir.mkdir(parents=True, exist_ok=True)
    except OSError:
        pass
    env["DNAFORGE_CACHE_DIR"] = str(cache_dir)
    env["DNAFORGE_ALIGNER_INDEX_DIR"] = str(aligner_index_dir)
    env["DNAFORGE_TEMP_DIR"] = str(temp_dir)
    env["DNAFORGE_OUTPUT_DIR"] = str(output_dir)
    env["DNAFORGE_WORKSPACE_ROOT"] = str(workspace_root)
    env["DNAFORGE_SCRIPT_PATH"] = str(script_path)
    if runtime == "pixi" and not env.get("PIXI_CONFIG_FILE"):
        config_path = _ensure_pixi_detached_config(cache_dir)
        if config_path is not None:
            env["PIXI_CONFIG_FILE"] = str(config_path)
    return env, applied


async def _run_subprocess(
    command: list[str],
    *,
    cwd: Path,
    env: dict[str, str],
    cancel_event: threading.Event,
    deadline: float,
    timeout_seconds: int,
) -> tuple[int, bytes, bytes]:
    _check_canceled(cancel_event)
    options = (
        {"creationflags": subprocess.CREATE_NEW_PROCESS_GROUP}
        if os.name == "nt"
        else {"start_new_session": True}
    )
    proc: asyncio.subprocess.Process | None = None
    communicate_task: asyncio.Task[tuple[bytes, bytes]] | None = None
    loop = asyncio.get_running_loop()
    try:
        try:
            proc = await asyncio.create_subprocess_exec(
                *command,
                cwd=str(cwd),
                env=env,
                stdin=asyncio.subprocess.DEVNULL,
                stdout=asyncio.subprocess.PIPE,
                stderr=asyncio.subprocess.PIPE,
                **options,
            )
        except OSError as exc:
            raise OperationExecutionError(
                "CODE_EXECUTION_SPAWN_FAILED",
                f"Failed to start {Path(command[0]).name}: {exc}",
            ) from exc
        communicate_task = asyncio.create_task(proc.communicate())
        while not communicate_task.done():
            if cancel_event.is_set():
                await _terminate_owned_process(proc, communicate_task)
                raise OperationCanceled("Code execution was canceled.")
            if loop.time() >= deadline:
                await _terminate_owned_process(proc, communicate_task)
                raise OperationExecutionError(
                    "CODE_EXECUTION_TIMEOUT",
                    f"Code execution exceeded its {timeout_seconds}-second timeout.",
                )
            await asyncio.wait({communicate_task}, timeout=0.05)
        stdout_bytes, stderr_bytes = await communicate_task
        if cancel_event.is_set():
            raise OperationCanceled("Code execution was canceled.")
        return int(proc.returncode or 0), stdout_bytes, stderr_bytes
    except asyncio.CancelledError:
        if proc is not None and communicate_task is not None:
            await _terminate_owned_process(proc, communicate_task)
        raise


async def execute_managed_code_execution(
    request: CodeExecutionRequest,
    cancel_event: threading.Event,
) -> CodeExecutionResult:
    _check_canceled(cancel_event)
    raw_workspace_root = Path(request.workspace_root)
    if not raw_workspace_root.exists() or not raw_workspace_root.is_dir():
        raise OperationExecutionError(
            "CODE_EXECUTION_PATH_REFUSED",
            "Workspace root does not exist or is not a directory.",
        )
    workspace_root = raw_workspace_root.resolve(strict=True)

    script_path = _resolve_inside_workspace(
        request.script_path,
        workspace_root,
        label="Script path",
        must_exist=True,
        must_be_file=True,
    )
    working_dir = (
        _resolve_inside_workspace(
            request.working_dir,
            workspace_root,
            label="Working directory",
            must_exist=True,
            must_be_dir=True,
        )
        if request.working_dir is not None
        else script_path.parent
    )
    default_output_dir = script_path.parent / ".dnaforge-outputs" / script_path.stem
    output_dir = _resolve_inside_workspace(
        request.output_dir if request.output_dir is not None else default_output_dir,
        workspace_root,
        label="Output directory",
        must_exist=False,
        must_be_dir=True,
    )
    if output_dir == workspace_root or script_path.is_relative_to(output_dir):
        raise OperationExecutionError(
            "CODE_EXECUTION_PATH_REFUSED",
            "Output directory must be a dedicated subdirectory inside the workspace and cannot contain the script itself.",
        )
    resolved_inputs = [
        _resolve_inside_workspace(
            raw_input,
            workspace_root,
            label="Input path",
            must_exist=True,
            must_be_file=True,
        )
        for raw_input in request.input_paths
    ]

    script_sha256 = await asyncio.to_thread(sha256_file, script_path, cancel_event)
    script_text = (
        await asyncio.to_thread(_read_script_metadata_text, script_path)
        if script_path.suffix.lower() == ".py"
        else ""
    )
    inputs = await asyncio.to_thread(
        _hash_inputs, resolved_inputs, workspace_root, cancel_event
    )
    prior_receipt = await asyncio.to_thread(read_prior_receipt, output_dir)

    plan = plan_runtime_execution(
        script_path=script_path,
        script_text=script_text,
        workspace_root=workspace_root,
        args=request.args,
        runtime=request.runtime,
        lock_mode=request.lock_mode,
        pixi_environment=request.pixi_environment,
    )
    if plan.manifest_path is not None and not plan.manifest_path.resolve(
        strict=False
    ).is_relative_to(workspace_root):
        raise OperationExecutionError(
            "CODE_EXECUTION_PATH_REFUSED",
            "Environment manifest escapes the admitted workspace.",
        )
    if plan.lockfile_path is not None and not plan.lockfile_path.resolve(
        strict=False
    ).is_relative_to(workspace_root):
        raise OperationExecutionError(
            "CODE_EXECUTION_PATH_REFUSED",
            "Environment lockfile escapes the admitted workspace.",
        )

    output_dir.mkdir(parents=True, exist_ok=True)
    env, deterministic_env_applied = _build_subprocess_env(
        runtime=plan.runtime,
        workspace_root=workspace_root,
        script_path=script_path,
        output_dir=output_dir,
        deterministic_env=request.deterministic_env,
    )

    deadline = asyncio.get_running_loop().time() + request.timeout_seconds
    started_monotonic = time.monotonic()
    lock_created = False

    if plan.lock_command is not None:
        lock_code, lock_stdout, lock_stderr = await _run_subprocess(
            plan.lock_command,
            cwd=working_dir,
            env=env,
            cancel_event=cancel_event,
            deadline=deadline,
            timeout_seconds=request.timeout_seconds,
        )
        if lock_code != 0:
            excerpt = _error_excerpt(_tail_text(lock_stderr), _tail_text(lock_stdout))
            detail = (
                f"Locking environment failed (exit {lock_code}): {excerpt}"
                if excerpt
                else f"Locking environment failed (exit {lock_code})."
            )
            raise OperationExecutionError("CODE_EXECUTION_LOCK_FAILED", detail)
        if plan.lockfile_path is None or not plan.lockfile_path.is_file():
            raise OperationExecutionError(
                "CODE_EXECUTION_LOCK_FAILED",
                "Lock command finished without creating the expected lockfile.",
            )
        if not plan.lockfile_path.resolve(strict=True).is_relative_to(workspace_root):
            raise OperationExecutionError(
                "CODE_EXECUTION_PATH_REFUSED",
                "Created lockfile escapes the admitted workspace.",
            )
        lock_created = True

    exit_code, stdout_bytes, stderr_bytes = await _run_subprocess(
        plan.run_command,
        cwd=working_dir,
        env=env,
        cancel_event=cancel_event,
        deadline=deadline,
        timeout_seconds=request.timeout_seconds,
    )
    duration_ms = max(0, int((time.monotonic() - started_monotonic) * 1000))
    stdout_tail = _tail_text(stdout_bytes)
    stderr_tail = _tail_text(stderr_bytes)

    if exit_code != 0:
        excerpt = _error_excerpt(stderr_tail, stdout_tail)
        detail = (
            f"Script exited with code {exit_code}: {excerpt}"
            if excerpt
            else f"Script exited with code {exit_code}."
        )
        raise OperationExecutionError("CODE_EXECUTION_NONZERO_EXIT", detail)

    await asyncio.to_thread(
        _verify_inputs_unchanged, inputs, workspace_root, cancel_event
    )
    if await asyncio.to_thread(sha256_file, script_path, cancel_event) != script_sha256:
        raise OperationExecutionError(
            "CODE_EXECUTION_INPUT_CHANGED",
            "The executed script changed during execution.",
        )

    manifest_path_str: str | None = None
    manifest_sha256: str | None = None
    if plan.manifest_path is not None and plan.manifest_path.is_file():
        manifest_resolved = plan.manifest_path.resolve(strict=True)
        if not manifest_resolved.is_relative_to(workspace_root):
            raise OperationExecutionError(
                "CODE_EXECUTION_PATH_REFUSED",
                "Environment manifest escapes the admitted workspace.",
            )
        manifest_path_str = str(manifest_resolved)
        manifest_sha256 = (
            script_sha256
            if manifest_resolved == script_path
            else await asyncio.to_thread(sha256_file, manifest_resolved, cancel_event)
        )

    lockfile_path_str: str | None = None
    lockfile_sha256: str | None = None
    if plan.lockfile_path is not None and plan.lockfile_path.is_file():
        lockfile_resolved = plan.lockfile_path.resolve(strict=True)
        if not lockfile_resolved.is_relative_to(workspace_root):
            raise OperationExecutionError(
                "CODE_EXECUTION_PATH_REFUSED",
                "Environment lockfile escapes the admitted workspace.",
            )
        lockfile_path_str = str(lockfile_resolved)
        lockfile_sha256 = await asyncio.to_thread(
            sha256_file, lockfile_resolved, cancel_event
        )

    lock_status = plan.expected_lock_status
    if lock_status == "locked" and (
        lockfile_path_str is None or lockfile_sha256 is None
    ):
        raise OperationExecutionError(
            "CODE_EXECUTION_LOCK_REQUIRED",
            "Locked execution requires a present, hashed lockfile.",
        )

    outputs = await asyncio.to_thread(
        _collect_outputs, output_dir, workspace_root, cancel_event
    )
    interactive_views = [
        record for record in outputs if record.kind == "interactive_view"
    ]

    provenance_fingerprint = compute_provenance_fingerprint(
        script_sha256=script_sha256,
        runtime=plan.runtime,
        manifest_sha256=manifest_sha256,
        lockfile_sha256=lockfile_sha256,
        lock_status=lock_status,
        input_hashes={item.relative_path: item.sha256 for item in inputs},
        args=request.args,
        deterministic_env=deterministic_env_applied,
        pixi_environment=request.pixi_environment,
    )
    verification_status, verification_diff = verify_against_prior_receipt(
        prior_receipt=prior_receipt,
        provenance_fingerprint=provenance_fingerprint,
        lock_status=lock_status,
        outputs=outputs,
    )

    receipt_path_str = (
        str(output_dir / RECEIPT_FILENAME) if request.write_receipt else None
    )
    result = CodeExecutionResult(
        runId=str(uuid4()),
        workspaceRoot=str(workspace_root),
        scriptPath=str(script_path),
        scriptSha256=script_sha256,
        workingDir=str(working_dir),
        outputDir=str(output_dir),
        receiptPath=receipt_path_str,
        runtime=RuntimeResolution(
            runtime=plan.runtime,
            executable=plan.executable,
            command=list(plan.run_command),
            manifestPath=manifest_path_str,
            manifestSha256=manifest_sha256,
            lockfilePath=lockfile_path_str,
            lockfileSha256=lockfile_sha256,
            lockStatus=lock_status,
            lockCreated=lock_created,
        ),
        inputs=inputs,
        outputs=outputs,
        interactiveViews=interactive_views,
        verificationStatus=verification_status,
        verificationDiff=verification_diff,
        exitCode=exit_code,
        durationMs=duration_ms,
        stdoutTail=stdout_tail,
        stderrTail=stderr_tail,
        deterministicEnvApplied=deterministic_env_applied,
        provenanceFingerprint=provenance_fingerprint,
    )

    if request.write_receipt:
        await asyncio.to_thread(
            write_receipt_atomic,
            output_dir,
            result.model_dump(mode="json", by_alias=True),
        )

    return result


__all__ = ["execute_managed_code_execution"]
