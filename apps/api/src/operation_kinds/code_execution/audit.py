from __future__ import annotations

import hashlib
from pathlib import PurePath
from typing import Any


def _bounded_string(value: Any, *, max_length: int) -> str | None:
    return value if isinstance(value, str) and len(value) <= max_length else None


def _sha256_string(value: Any) -> str | None:
    if not isinstance(value, str):
        return None
    return "sha256:" + hashlib.sha256(value.encode("utf-8")).hexdigest()


def _basename(value: Any) -> str | None:
    if not isinstance(value, str) or not value:
        return None
    return PurePath(value.replace("\\", "/")).name[:256] or None


def code_execution_submission_audit_parameters(
    args: dict[str, Any],
) -> dict[str, Any]:
    subject_value = args.get("subject")
    subject = subject_value if isinstance(subject_value, dict) else {}
    input_value = args.get("input")
    code_input = input_value if isinstance(input_value, dict) else {}

    workspace_root = code_input.get("workspaceRoot", code_input.get("workspace_root"))
    script_path = code_input.get("scriptPath", code_input.get("script_path"))
    working_dir = code_input.get("workingDir", code_input.get("working_dir"))
    output_dir = code_input.get("outputDir", code_input.get("output_dir"))
    input_paths = code_input.get("inputPaths", code_input.get("input_paths"))
    cli_args = code_input.get("args")
    lock_mode = code_input.get("lockMode", code_input.get("lock_mode"))
    pixi_environment = code_input.get(
        "pixiEnvironment", code_input.get("pixi_environment")
    )
    deterministic_env = code_input.get(
        "deterministicEnv", code_input.get("deterministic_env")
    )
    write_receipt = code_input.get("writeReceipt", code_input.get("write_receipt"))

    return {
        "submission_key": _bounded_string(args.get("submission_key"), max_length=256),
        "subject": {
            "scope_id": _bounded_string(subject.get("scope_id"), max_length=512),
            "subject_id": _bounded_string(subject.get("subject_id"), max_length=1024),
            "claimed_input_revision": _bounded_string(
                subject.get("input_revision"), max_length=512
            ),
        },
        "input": {
            "workspace_root_sha256": _sha256_string(workspace_root),
            "script_basename": _basename(script_path),
            "script_sha256": _sha256_string(script_path),
            "working_dir_sha256": _sha256_string(working_dir),
            "output_dir_sha256": _sha256_string(output_dir),
            "runtime": _bounded_string(code_input.get("runtime"), max_length=32),
            "lock_mode": _bounded_string(lock_mode, max_length=32),
            "pixi_environment": _bounded_string(pixi_environment, max_length=128),
            "input_count": len(input_paths) if isinstance(input_paths, list) else None,
            "arg_count": len(cli_args) if isinstance(cli_args, list) else None,
            "deterministic_env": (
                deterministic_env if isinstance(deterministic_env, bool) else None
            ),
            "write_receipt": write_receipt if isinstance(write_receipt, bool) else None,
        },
    }


__all__ = ["code_execution_submission_audit_parameters"]
