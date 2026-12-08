from __future__ import annotations

import hashlib
import json
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field

from ...operations import (
    InputRevisionMismatch,
    ManagedOperationSubmission,
    OperationSubject,
)

RuntimeKind = Literal["auto", "uv", "pixi", "direct"]
ResolvedRuntimeKind = Literal["uv", "pixi", "direct"]
EnvironmentLockStatus = Literal["locked", "inline_pinned", "unpinned"]
VerificationStatus = Literal[
    "first_run",
    "verified_identical",
    "output_changed",
    "unverified_environment",
]
OutputArtifactKind = Literal[
    "interactive_view",
    "table",
    "image",
    "sequence",
    "structure",
    "data",
    "file",
]
LockMode = Literal["require_lock", "lock_if_missing", "allow_unpinned"]


class CodeExecutionRequest(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True, populate_by_name=True)

    workspace_root: str = Field(alias="workspaceRoot", min_length=1, max_length=4096)
    script_path: str = Field(alias="scriptPath", min_length=1, max_length=4096)
    working_dir: str | None = Field(
        default=None, alias="workingDir", min_length=1, max_length=4096
    )
    output_dir: str | None = Field(
        default=None, alias="outputDir", min_length=1, max_length=4096
    )
    args: list[str] = Field(default_factory=list, max_length=128)
    input_paths: list[str] = Field(
        default_factory=list, alias="inputPaths", max_length=256
    )
    runtime: RuntimeKind = "auto"
    pixi_environment: str | None = Field(
        default=None,
        alias="pixiEnvironment",
        min_length=1,
        max_length=128,
        pattern=r"^[A-Za-z0-9][A-Za-z0-9._-]*$",
    )
    lock_mode: LockMode = Field(default="lock_if_missing", alias="lockMode")
    timeout_seconds: int = Field(
        default=300, alias="timeoutSeconds", ge=1, le=3600
    )
    deterministic_env: bool = Field(default=True, alias="deterministicEnv")
    write_receipt: bool = Field(default=True, alias="writeReceipt")


class HashedFileRecord(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True, populate_by_name=True)

    relative_path: str = Field(alias="relativePath", min_length=1, max_length=4096)
    absolute_path: str = Field(alias="absolutePath", min_length=1, max_length=4096)
    sha256: str = Field(pattern=r"^[0-9a-f]{64}$")
    size_bytes: int = Field(alias="sizeBytes", ge=0)
    kind: OutputArtifactKind
    interactive_offline_safe: bool | None = Field(
        default=None, alias="interactiveOfflineSafe"
    )


class RuntimeResolution(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True, populate_by_name=True)

    runtime: ResolvedRuntimeKind
    executable: str = Field(min_length=1, max_length=4096)
    command: list[str]
    manifest_path: str | None = Field(
        default=None, alias="manifestPath", max_length=4096
    )
    manifest_sha256: str | None = Field(
        default=None, alias="manifestSha256", pattern=r"^[0-9a-f]{64}$"
    )
    lockfile_path: str | None = Field(
        default=None, alias="lockfilePath", max_length=4096
    )
    lockfile_sha256: str | None = Field(
        default=None, alias="lockfileSha256", pattern=r"^[0-9a-f]{64}$"
    )
    lock_status: EnvironmentLockStatus = Field(alias="lockStatus")
    lock_created: bool = Field(default=False, alias="lockCreated")


class OutputVerificationDiff(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True, populate_by_name=True)

    compared_receipt_id: str | None = Field(
        default=None, alias="comparedReceiptId", max_length=256
    )
    added: list[str] = Field(default_factory=list)
    removed: list[str] = Field(default_factory=list)
    changed: list[str] = Field(default_factory=list)
    unchanged: list[str] = Field(default_factory=list)


class CodeExecutionResult(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True, populate_by_name=True)

    run_id: str = Field(alias="runId", min_length=1, max_length=128)
    workspace_root: str = Field(alias="workspaceRoot", min_length=1, max_length=4096)
    script_path: str = Field(alias="scriptPath", min_length=1, max_length=4096)
    script_sha256: str = Field(alias="scriptSha256", pattern=r"^[0-9a-f]{64}$")
    working_dir: str = Field(alias="workingDir", min_length=1, max_length=4096)
    output_dir: str = Field(alias="outputDir", min_length=1, max_length=4096)
    receipt_path: str | None = Field(default=None, alias="receiptPath", max_length=4096)
    runtime: RuntimeResolution
    inputs: list[HashedFileRecord] = Field(default_factory=list)
    outputs: list[HashedFileRecord] = Field(default_factory=list)
    interactive_views: list[HashedFileRecord] = Field(
        default_factory=list, alias="interactiveViews"
    )
    verification_status: VerificationStatus = Field(alias="verificationStatus")
    verification_diff: OutputVerificationDiff | None = Field(
        default=None, alias="verificationDiff"
    )
    exit_code: int = Field(alias="exitCode")
    duration_ms: int = Field(alias="durationMs", ge=0)
    stdout_tail: str = Field(default="", alias="stdoutTail")
    stderr_tail: str = Field(default="", alias="stderrTail")
    deterministic_env_applied: dict[str, str] = Field(
        default_factory=dict, alias="deterministicEnvApplied"
    )
    provenance_fingerprint: str = Field(
        alias="provenanceFingerprint", min_length=1, max_length=256
    )


class CodeExecutionSubjectInput(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True)

    scope_id: str = Field(min_length=1, max_length=512)
    subject_id: str | None = Field(default=None, min_length=1, max_length=1024)
    input_revision: str | None = Field(default=None, min_length=1, max_length=512)


class CodeExecutionSubmission(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True)

    submission_key: str = Field(min_length=1, max_length=256)
    subject: CodeExecutionSubjectInput
    input: CodeExecutionRequest


def code_execution_input_revision(value: CodeExecutionRequest) -> str:
    canonical = json.dumps(
        value.model_dump(mode="json", by_alias=True),
        ensure_ascii=False,
        sort_keys=True,
        separators=(",", ":"),
    ).encode("utf-8")
    return "code-execution-v1:sha256:" + hashlib.sha256(canonical).hexdigest()


def code_execution_subject_id(value: CodeExecutionRequest) -> str:
    identity = json.dumps(
        {
            "workspaceRoot": value.workspace_root,
            "scriptPath": value.script_path,
            "outputDir": value.output_dir,
        },
        ensure_ascii=False,
        sort_keys=True,
        separators=(",", ":"),
    ).encode("utf-8")
    return "code-artifact-v1:sha256:" + hashlib.sha256(identity).hexdigest()


def prepare_code_execution_submission(
    submission: CodeExecutionSubmission,
) -> ManagedOperationSubmission[CodeExecutionRequest]:
    revision = code_execution_input_revision(submission.input)
    expected = submission.subject.input_revision
    if expected is not None and expected != revision:
        raise InputRevisionMismatch(
            "The supplied input revision does not match the code execution request."
        )
    subject_id = submission.subject.subject_id or code_execution_subject_id(
        submission.input
    )
    return ManagedOperationSubmission[CodeExecutionRequest](
        submission_key=submission.submission_key,
        subject=OperationSubject(
            scope_id=submission.subject.scope_id,
            subject_id=subject_id,
            input_revision=revision,
        ),
        input=submission.input,
    )


__all__ = [
    "CodeExecutionRequest",
    "CodeExecutionResult",
    "CodeExecutionSubjectInput",
    "CodeExecutionSubmission",
    "EnvironmentLockStatus",
    "HashedFileRecord",
    "LockMode",
    "OutputArtifactKind",
    "OutputVerificationDiff",
    "ResolvedRuntimeKind",
    "RuntimeKind",
    "RuntimeResolution",
    "VerificationStatus",
    "code_execution_input_revision",
    "code_execution_subject_id",
    "prepare_code_execution_submission",
]
