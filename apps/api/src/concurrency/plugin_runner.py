"""CLI plug-in contract helpers for Phase 1a."""

from __future__ import annotations

import asyncio
import json
import os
import sys
import tempfile
from pathlib import Path
from typing import Any

from pydantic import BaseModel, Field

from .schema import DNAForgeTool


class CliPluginManifest(BaseModel):
    manifest_version: int = 1
    tool: DNAForgeTool
    command: list[str] = Field(min_length=1)


class PluginRegistrationError(BaseModel):
    kind: str
    path: str
    hint: str


def load_cli_plugin_manifest(path: Path) -> CliPluginManifest:
    return CliPluginManifest.model_validate_json(path.read_text())


def validate_cli_plugin_manifest(path: Path) -> list[PluginRegistrationError]:
    try:
        manifest = load_cli_plugin_manifest(path)
    except Exception as exc:
        return [
            PluginRegistrationError(
                kind="manifest_invalid",
                path="$",
                hint=str(exc),
            )
        ]
    command = _expand_command(manifest.command, path.parent)
    executable = command[0]
    if executable != sys.executable and not Path(executable).exists():
        return [
            PluginRegistrationError(
                kind="binary_missing",
                path="$.command[0]",
                hint=f"Executable not found: {executable}",
            )
        ]
    return []


_SAFE_SUBPROCESS_ENV_KEYS = frozenset(
    {
        "COMSPEC",
        "HOME",
        "LANG",
        "LOGNAME",
        "PATH",
        "PATHEXT",
        "PYTHONHOME",
        "PYTHONPATH",
        "PYTHONUTF8",
        "SHELL",
        "SSL_CERT_DIR",
        "SSL_CERT_FILE",
        "SYSTEMROOT",
        "TEMP",
        "TMP",
        "TMPDIR",
        "TZ",
        "USER",
        "VIRTUAL_ENV",
        "WINDIR",
    }
)


def sanitize_plugin_env(
    source_env: dict[str, str] | os._Environ[str] | None = None,
    *,
    job_id: str,
    protocol_version: int,
    tmpdir: str,
) -> dict[str, str]:
    base = os.environ if source_env is None else source_env
    sanitized = {
        key: value
        for key, value in base.items()
        if (key in _SAFE_SUBPROCESS_ENV_KEYS or key.startswith("LC_"))
        and not key.startswith(("DNAFORGE_", "WAYPOINT_"))
    }
    sanitized.update(
        {
            "DNAFORGE_JOB_ID": job_id,
            "DNAFORGE_PROGRESS_FD": "3",
            "DNAFORGE_PROTOCOL_VERSION": str(protocol_version),
            "DNAFORGE_TMPDIR": tmpdir,
        }
    )
    return sanitized


async def run_cli_plugin(
    manifest_path: Path,
    input_payload: dict[str, Any],
    *,
    job_id: str,
    idempotency_key: str | None = None,
    timeout_seconds: float = 30,
) -> dict[str, Any]:
    manifest = load_cli_plugin_manifest(manifest_path)
    command = _expand_command(manifest.command, manifest_path.parent)
    with tempfile.TemporaryDirectory(prefix=f"dnaforge-{job_id}-") as tmpdir:
        env = sanitize_plugin_env(
            job_id=job_id,
            protocol_version=manifest.manifest_version,
            tmpdir=tmpdir,
        )
        proc = await asyncio.create_subprocess_exec(
            *command,
            stdin=asyncio.subprocess.PIPE,
            stdout=asyncio.subprocess.PIPE,
            stderr=asyncio.subprocess.PIPE,
            env=env,
        )
        stdin = json.dumps(
            {
                "jobId": job_id,
                "input": input_payload,
                "idempotencyKey": idempotency_key,
            }
        ).encode()
        try:
            stdout, stderr = await asyncio.wait_for(
                proc.communicate(stdin), timeout=timeout_seconds
            )
        except asyncio.TimeoutError:
            proc.terminate()
            try:
                await asyncio.wait_for(proc.wait(), timeout=10)
            except asyncio.TimeoutError:
                proc.kill()
                await proc.wait()
            return {"error": {"kind": "timeout", "message": "Plugin timed out"}}
    if proc.returncode == 124:
        return {"error": {"kind": "canceled", "message": "Plugin canceled"}}
    if proc.returncode != 0:
        return {
            "error": {
                "kind": "process_failed",
                "message": stderr.decode(errors="replace"),
                "exit_code": proc.returncode,
            }
        }
    try:
        return json.loads(stdout.decode())
    except json.JSONDecodeError as exc:
        return {"error": {"kind": "invalid_stdout", "message": str(exc)}}


def _expand_command(command: list[str], base_dir: Path) -> list[str]:
    expanded: list[str] = []
    for idx, part in enumerate(command):
        if part == "{python}":
            expanded.append(sys.executable)
            continue
        candidate = base_dir / part
        if idx > 0 and candidate.exists():
            expanded.append(str(candidate))
        else:
            expanded.append(part)
    return expanded
