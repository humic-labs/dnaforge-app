"""Tests for the local CLI plug-in contract."""

import asyncio
import json
import subprocess
import sys
from pathlib import Path

from src.concurrency.plugin_runner import (
    run_cli_plugin,
    sanitize_plugin_env,
    validate_cli_plugin_manifest,
)
from src.control_plane import new_uuid7

ROOT = Path(__file__).resolve().parents[3]
MANIFEST = ROOT / "examples/plugins/echo-tool/manifest.json"


def test_example_echo_manifest_validates():
    assert validate_cli_plugin_manifest(MANIFEST) == []


def test_example_echo_plugin_round_trips_locally():
    result = asyncio.run(
        run_cli_plugin(MANIFEST, {"message": "hi"}, job_id=new_uuid7())
    )
    assert result["result"]["echo"] == {"message": "hi"}
    assert result["result"]["jobId"]


def test_plugin_cli_validate_command():
    result = subprocess.run(
        [
            sys.executable,
            "-m",
            "src.concurrency.cli",
            "plugin",
            "validate",
            str(MANIFEST),
        ],
        cwd=ROOT / "apps/api",
        text=True,
        capture_output=True,
        check=False,
    )
    assert result.returncode == 0
    assert json.loads(result.stdout)["ok"] is True


def test_plugin_runner_strips_host_secrets_from_subprocess_env(tmp_path, monkeypatch):
    monkeypatch.setenv("DNAFORGE_MCP_SESSION_TOKEN", "secret-session-token")
    monkeypatch.setenv("DNAFORGE_HUMAN_OPERATION_TOKEN", "secret-human-token")
    monkeypatch.setenv("WAYPOINT_INTERNAL_SECRET", "secret-waypoint")
    monkeypatch.setenv("UNRELATED_API_KEY", "secret-third-party")

    sanitized = sanitize_plugin_env(
        job_id="job-123",
        protocol_version=1,
        tmpdir=str(tmp_path),
    )

    assert sanitized["DNAFORGE_JOB_ID"] == "job-123"
    assert sanitized["DNAFORGE_PROGRESS_FD"] == "3"
    assert sanitized["DNAFORGE_PROTOCOL_VERSION"] == "1"
    assert sanitized["DNAFORGE_TMPDIR"] == str(tmp_path)
    assert "DNAFORGE_MCP_SESSION_TOKEN" not in sanitized
    assert "DNAFORGE_HUMAN_OPERATION_TOKEN" not in sanitized
    assert "WAYPOINT_INTERNAL_SECRET" not in sanitized
    assert "UNRELATED_API_KEY" not in sanitized

    plugin_script = tmp_path / "env_dump.py"
    plugin_script.write_text(
        "import json, os, sys\n"
        "_ = json.loads(sys.stdin.read())\n"
        "print(json.dumps({'result': {'keys': sorted(os.environ.keys())}}))\n"
    )
    manifest_data = json.loads(MANIFEST.read_text())
    manifest_data["command"] = ["{python}", "env_dump.py"]
    manifest_path = tmp_path / "manifest.json"
    manifest_path.write_text(json.dumps(manifest_data))

    result = asyncio.run(run_cli_plugin(manifest_path, {}, job_id="job-subproc"))
    keys = set(result["result"]["keys"])
    assert "DNAFORGE_JOB_ID" in keys
    assert "DNAFORGE_MCP_SESSION_TOKEN" not in keys
    assert "DNAFORGE_HUMAN_OPERATION_TOKEN" not in keys
    assert "WAYPOINT_INTERNAL_SECRET" not in keys
    assert "UNRELATED_API_KEY" not in keys
