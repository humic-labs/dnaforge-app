from __future__ import annotations

from ...operations import CancellationMode
from ...operations.registration import (
    ExecutableOperationKind,
    OperationKindKey,
    OperationLimits,
    ResultCodec,
    StartContract,
)
from .audit import code_execution_submission_audit_parameters
from .contract import (
    CodeExecutionRequest,
    CodeExecutionResult,
    CodeExecutionSubmission,
    prepare_code_execution_submission,
)

CODE_EXECUTION_OPERATION_KIND = ExecutableOperationKind(
    key=OperationKindKey(kind="code-execution", version=1),
    title="Run reproducible code artifact",
    input_model=CodeExecutionRequest,
    result=ResultCodec(
        current_version=1,
        model=CodeExecutionResult,
        decoders={1: CodeExecutionResult.model_validate},
    ),
    start=StartContract(
        request_model=CodeExecutionSubmission,
        prepare=prepare_code_execution_submission,
        required_capabilities=frozenset({"operations.start"}),
        audit_parameters=code_execution_submission_audit_parameters,
    ),
    cancellation=CancellationMode.COOPERATIVE,
    limits=OperationLimits(max_input_bytes=128 * 1024, max_result_bytes=1024 * 1024),
)

__all__ = ["CODE_EXECUTION_OPERATION_KIND"]
