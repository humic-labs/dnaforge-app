from __future__ import annotations

import json
import os
import platform
import subprocess
import sys
from pathlib import Path
from typing import Callable, Optional


class UnsupportedHelperPlatformError(RuntimeError):
    """Raised when no native helper target triple is mapped for this host."""


def host_helper_suffix(
    system: Optional[str] = None,
    machine: Optional[str] = None,
    *,
    run_sysctl: Optional[Callable[..., subprocess.CompletedProcess]] = None,
) -> str:
    resolved_system = (system if system is not None else platform.system()).lower()
    resolved_machine = (machine if machine is not None else platform.machine()).lower()
    if resolved_system == "darwin":
        if resolved_machine in ("arm64", "aarch64"):
            return "aarch64-apple-darwin"
        if run_sysctl is not None or (system is None and machine is None):
            runner = run_sysctl if run_sysctl is not None else subprocess.run
            try:
                proc = runner(
                    ["sysctl", "-n", "machdep.cpu.brand_string"],
                    capture_output=True,
                    text=True,
                    timeout=2,
                )
                if proc.returncode == 0 and "Apple" in proc.stdout:
                    return "aarch64-apple-darwin"
            except (OSError, subprocess.TimeoutExpired):
                pass
        if resolved_machine in ("x86_64", "amd64", "x64"):
            return "x86_64-apple-darwin"
    if resolved_system == "linux":
        if resolved_machine in ("arm64", "aarch64"):
            return "aarch64-unknown-linux-musl"
        if resolved_machine in ("x86_64", "amd64", "x64"):
            return "x86_64-unknown-linux-musl"
    if resolved_system in ("windows", "win32"):
        if resolved_machine in ("arm64", "aarch64"):
            return "aarch64-pc-windows-msvc"
        if resolved_machine in ("x86_64", "amd64", "x64"):
            return "x86_64-pc-windows-msvc"
    raise UnsupportedHelperPlatformError(
        f"native helpers are unsupported on {resolved_system}/{resolved_machine}"
    )


def helper_extension(suffix: str) -> str:
    return ".exe" if suffix.endswith("-windows-msvc") else ""


def helper_executable_name(helper_name: str, suffix: str) -> str:
    return f"{helper_name}-{suffix}{helper_extension(suffix)}"


def find_repo_root(tool_dir_name: Optional[str] = None) -> Optional[Path]:
    here = Path(__file__).resolve()
    for parent in here.parents:
        if not (parent / "Cargo.toml").is_file():
            continue
        if tool_dir_name is None or (parent / "tools" / tool_dir_name).is_dir():
            return parent
    return None


def runtime_tools_dir(helper_suffix: str) -> Path:
    if base := os.environ.get("WAYPOINT_DATA_DIR"):
        root = Path(base)
    elif sys.platform == "darwin":
        root = Path.home() / "Library" / "Application Support" / "Waypoint"
    elif os.name == "nt":
        root = (
            Path(os.environ.get("LOCALAPPDATA", Path.home() / "AppData" / "Local"))
            / "Waypoint"
        )
    else:
        root = (
            Path(os.environ.get("XDG_DATA_HOME", Path.home() / ".local" / "share"))
            / "waypoint"
        )

    suffixes = [helper_suffix]
    if helper_suffix.endswith("-unknown-linux-musl"):
        suffixes.append(
            helper_suffix.replace("-unknown-linux-musl", "-unknown-linux-gnu")
        )
    for suffix in suffixes:
        tools_dir = root / "tools" / suffix
        if tools_dir.is_dir():
            return tools_dir
    return root / "tools" / suffixes[0]


def helper_binary_candidates(
    helper_name: str,
    *,
    env_var: str,
    tool_dir_name: Optional[str] = None,
    suffix: Optional[str] = None,
    suffix_resolver: Optional[Callable[[], str]] = None,
    repo_root: Optional[Path] = None,
    repo_root_resolver: Optional[Callable[[], Optional[Path]]] = None,
) -> list[Path]:
    if env := os.environ.get(env_var):
        return [Path(env)]

    resolved_suffix = (
        suffix
        if suffix is not None
        else (suffix_resolver() if suffix_resolver is not None else host_helper_suffix())
    )
    ext = helper_extension(resolved_suffix)
    suffixed = helper_executable_name(helper_name, resolved_suffix)
    unsuffixed = f"{helper_name}{ext}"

    candidates: list[Path] = []
    if helpers_dir := os.environ.get("DNAFORGE_HELPERS_DIR"):
        candidates.append(Path(helpers_dir) / suffixed)

    if repo_root_resolver is not None:
        resolved_root = repo_root_resolver()
    elif repo_root is not None:
        resolved_root = repo_root
    else:
        resolved_root = find_repo_root(tool_dir_name or helper_name)
    if resolved_root is not None:
        candidates.append(
            resolved_root / "apps" / "desktop" / "resources" / "helpers" / suffixed
        )
        candidates.append(resolved_root / "target" / "release" / unsuffixed)
        candidates.append(resolved_root / "target" / "debug" / unsuffixed)

    candidates.append(runtime_tools_dir(resolved_suffix) / unsuffixed)
    return candidates


def locate_helper_binary(
    helper_name: str,
    *,
    env_var: str,
    tool_dir_name: Optional[str] = None,
    suffix_resolver: Optional[Callable[[], str]] = None,
    repo_root: Optional[Path] = None,
    repo_root_resolver: Optional[Callable[[], Optional[Path]]] = None,
) -> tuple[Optional[Path], list[Path]]:
    candidates = helper_binary_candidates(
        helper_name,
        env_var=env_var,
        tool_dir_name=tool_dir_name,
        suffix_resolver=suffix_resolver,
        repo_root=repo_root,
        repo_root_resolver=repo_root_resolver,
    )
    for candidate in candidates:
        if candidate.is_file() and os.access(candidate, os.X_OK):
            return candidate, candidates
    return None, candidates


def parse_schema_version_output(stdout: str) -> Optional[int]:
    trimmed = stdout.strip()
    if not trimmed:
        return None
    if trimmed.startswith("{"):
        try:
            payload = json.loads(trimmed)
        except json.JSONDecodeError:
            return None
        value = payload.get("schema_version") if isinstance(payload, dict) else None
        if isinstance(value, int) and not isinstance(value, bool) and value > 0:
            return value
        return None
    parts = trimmed.split()
    for index, token in enumerate(parts):
        if token == "schema" and index + 1 < len(parts):
            try:
                value = int(parts[index + 1])
                return value if value > 0 else None
            except ValueError:
                return None
    return None
