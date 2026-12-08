from __future__ import annotations

import hashlib
import json
import os
import tempfile
import threading
from collections.abc import Mapping, Sequence
from pathlib import Path
from typing import Any

from ...operations import OperationCanceled
from .contract import (
    EnvironmentLockStatus,
    HashedFileRecord,
    OutputVerificationDiff,
    ResolvedRuntimeKind,
    VerificationStatus,
)

RECEIPT_FILENAME = ".dnaforge-run.json"
_MAX_RECEIPT_BYTES = 10 * 1024 * 1024
_HASH_CHUNK_BYTES = 1024 * 1024


def sha256_file(path: Path, cancel_event: threading.Event | None = None) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as stream:
        while chunk := stream.read(_HASH_CHUNK_BYTES):
            if cancel_event is not None and cancel_event.is_set():
                raise OperationCanceled("Code execution was canceled.")
            digest.update(chunk)
    return digest.hexdigest()


def compute_provenance_fingerprint(
    *,
    script_sha256: str,
    runtime: ResolvedRuntimeKind,
    manifest_sha256: str | None,
    lockfile_sha256: str | None,
    lock_status: EnvironmentLockStatus,
    input_hashes: Mapping[str, str],
    args: Sequence[str],
    deterministic_env: Mapping[str, str],
    pixi_environment: str | None = None,
) -> str:
    payload = {
        "scriptSha256": script_sha256,
        "runtime": runtime,
        "pixiEnvironment": pixi_environment,
        "manifestSha256": manifest_sha256,
        "lockfileSha256": lockfile_sha256,
        "lockStatus": lock_status,
        "inputs": sorted(input_hashes.items()),
        "args": list(args),
        "deterministicEnv": dict(sorted(deterministic_env.items())),
    }
    canonical = json.dumps(
        payload,
        ensure_ascii=False,
        sort_keys=True,
        separators=(",", ":"),
    ).encode("utf-8")
    return "code-run-v1:sha256:" + hashlib.sha256(canonical).hexdigest()


def read_prior_receipt(output_dir: Path) -> dict[str, Any] | None:
    receipt_path = output_dir / RECEIPT_FILENAME
    try:
        if receipt_path.is_symlink() or not receipt_path.is_file():
            return None
        if receipt_path.stat().st_size > _MAX_RECEIPT_BYTES:
            return None
        payload = json.loads(receipt_path.read_text(encoding="utf-8"))
    except (OSError, ValueError, UnicodeError):
        return None
    return payload if isinstance(payload, dict) else None


def _extract_prior_output_hashes(
    prior_receipt: dict[str, Any],
) -> dict[str, str] | None:
    raw_outputs = prior_receipt.get("outputs")
    if not isinstance(raw_outputs, list):
        return None
    mapping: dict[str, str] = {}
    for entry in raw_outputs:
        if not isinstance(entry, dict):
            return None
        relative_path = entry.get("relativePath", entry.get("relative_path"))
        sha256 = entry.get("sha256")
        if not isinstance(relative_path, str) or not isinstance(sha256, str):
            return None
        mapping[relative_path] = sha256
    return mapping


def verify_against_prior_receipt(
    *,
    prior_receipt: dict[str, Any] | None,
    provenance_fingerprint: str,
    lock_status: EnvironmentLockStatus,
    outputs: Sequence[HashedFileRecord],
) -> tuple[VerificationStatus, OutputVerificationDiff | None]:
    diff: OutputVerificationDiff | None = None
    if (
        prior_receipt is not None
        and prior_receipt.get("provenanceFingerprint") == provenance_fingerprint
    ):
        prior_map = _extract_prior_output_hashes(prior_receipt)
        if prior_map is not None:
            current_map = {item.relative_path: item.sha256 for item in outputs}
            added = sorted(set(current_map) - set(prior_map))
            removed = sorted(set(prior_map) - set(current_map))
            common = sorted(set(current_map) & set(prior_map))
            changed = [path for path in common if current_map[path] != prior_map[path]]
            unchanged = [
                path for path in common if current_map[path] == prior_map[path]
            ]
            raw_run_id = prior_receipt.get("runId")
            compared_id = raw_run_id if isinstance(raw_run_id, str) else None
            diff = OutputVerificationDiff(
                comparedReceiptId=compared_id,
                added=added,
                removed=removed,
                changed=changed,
                unchanged=unchanged,
            )

    if lock_status != "locked":
        return "unverified_environment", diff
    if diff is None:
        return "first_run", None
    if not diff.added and not diff.removed and not diff.changed:
        return "verified_identical", diff
    return "output_changed", diff


def write_receipt_atomic(output_dir: Path, payload: dict[str, Any]) -> Path:
    output_dir.mkdir(parents=True, exist_ok=True)
    target = output_dir / RECEIPT_FILENAME
    rendered = json.dumps(payload, indent=2, ensure_ascii=False, sort_keys=True) + "\n"
    descriptor, temp_name = tempfile.mkstemp(
        dir=output_dir,
        prefix=f"{RECEIPT_FILENAME}.",
        suffix=".tmp",
    )
    temp_path = Path(temp_name)
    try:
        with os.fdopen(descriptor, "w", encoding="utf-8") as handle:
            handle.write(rendered)
            handle.flush()
            os.fsync(handle.fileno())
        os.replace(temp_path, target)
    except Exception:
        temp_path.unlink(missing_ok=True)
        raise
    return target


__all__ = [
    "RECEIPT_FILENAME",
    "compute_provenance_fingerprint",
    "read_prior_receipt",
    "sha256_file",
    "verify_against_prior_receipt",
    "write_receipt_atomic",
]
