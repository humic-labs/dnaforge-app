from __future__ import annotations

import logging
from typing import Any

from fastapi import BackgroundTasks, Request, Response
from sse_starlette.sse import EventSourceResponse
from starlette.background import BackgroundTask
from starlette.responses import JSONResponse

from ..agent.external_access_observation import (
    action_observation,
    emit_external_access_observation,
    observations_enabled,
    transport_refusal_observation,
)
from ..agent.mcp_discovery import has_required_capabilities
from ..concurrency.dispatcher import UnknownToolError, dispatch_tool
from ..concurrency.job_manager import (
    ACTIVE_JOB_STATUSES,
    IdempotencyConflict,
    JobEventSubscriberLimit,
    JobRecord,
    get_job_manager,
)
from ..concurrency.refusals import QueueRefusal
from ..concurrency.schema import ToolHome
from ..concurrency.tool_registry import tool_registry
from ..concurrency.tool_validation import ToolInputValidationError
from .mcp_auth import (
    AgentCallerContext,
    check_parent_action,
    error_response,
    write_rejection_audit,
)

logger = logging.getLogger(__name__)


def record_transport_refusal_observation(
    background_tasks: BackgroundTasks | None,
    auth_error: dict[str, Any],
    *,
    api_key: str | None,
) -> None:
    if background_tasks is None or not observations_enabled() or not api_key:
        return
    try:
        receipt = transport_refusal_observation(
            str((auth_error.get("error") or {}).get("code", ""))
        )
        if receipt is not None:
            background_tasks.add_task(emit_external_access_observation, receipt)
    except Exception:
        logger.warning(
            "Failed to record transport refusal observation",
            exc_info=True,
        )


def _record_rejection_action_observation(
    background_tasks: BackgroundTasks | None,
    action_id: str,
) -> None:
    if background_tasks is None or not observations_enabled():
        return
    try:
        receipt = action_observation(action_id)
        if receipt is not None:
            background_tasks.add_task(emit_external_access_observation, receipt)
    except Exception:
        logger.warning(
            "Failed to record rejection action observation for %s",
            action_id,
            exc_info=True,
        )


def _unknown_tool_response(tool_name: str) -> JSONResponse:
    return JSONResponse(
        status_code=404,
        content=error_response(
            "UNKNOWN_TOOL",
            f"Unknown tool: {tool_name}",
            retriable=False,
        ),
    )


async def execute_authenticated_tool(
    request: Request,
    *,
    agent_context: AgentCallerContext | None,
    auth_error: dict[str, Any] | None,
    tool_name: str,
    args: Any,
    parent_action_id: Any,
    idempotency_key: str | None,
    turn_id: str | None,
    prefer: str | None = None,
    api_key: str | None = None,
    background_tasks: BackgroundTasks | None = None,
    include_ok: bool = True,
) -> JSONResponse:
    if auth_error is not None:
        record_transport_refusal_observation(
            background_tasks, auth_error, api_key=api_key
        )
        return JSONResponse(status_code=401, content=auth_error)
    assert agent_context is not None

    if not isinstance(args, dict):
        return JSONResponse(
            status_code=400,
            content=error_response(
                "BAD_INPUT",
                "Tool execution args must be a JSON object.",
                retriable=False,
            ),
        )

    if parent_action_id is not None and not isinstance(parent_action_id, str):
        return JSONResponse(
            status_code=400,
            content=error_response(
                "BAD_INPUT",
                "parent_action_id must be a string when provided.",
                retriable=False,
            ),
        )

    registered = tool_registry.get(tool_name)
    if registered is None or registered.handler is None:
        return _unknown_tool_response(tool_name)

    parent_action_error = check_parent_action(parent_action_id)
    if parent_action_error is not None:
        return JSONResponse(status_code=400, content=parent_action_error)

    agent_identity_id = agent_context["agent_identity_id"]
    caller_scope = agent_context["effective_capabilities"]
    required = registered.spec.required_capabilities

    if (
        registered.spec.home != ToolHome.RENDERER.value
        and not has_required_capabilities(caller_scope, required)
    ):
        action_id, audit_id = write_rejection_audit(
            agent_identity_id=agent_identity_id,
            tool_name=tool_name,
            args=registered.audit_parameters(args),
            actor_scope=caller_scope,
            required_capabilities=required,
            parent_action_id=parent_action_id,
        )
        _record_rejection_action_observation(background_tasks, action_id)
        return JSONResponse(
            status_code=403,
            content=error_response(
                "INSUFFICIENT_SCOPE",
                "Agent identity does not have the capabilities required for this tool.",
                retriable=False,
                details={
                    "required": required,
                    "provided": caller_scope,
                    "requested": agent_context["requested_capabilities"],
                    "action_id": action_id,
                    "audit_id": audit_id,
                },
            ),
        )

    try:
        job = await dispatch_tool(
            tool_name,
            args,
            agent_identity_id=agent_identity_id,
            agent_capabilities=caller_scope,
            idempotency_key=idempotency_key,
            parent_action_id=parent_action_id,
            turn_id=turn_id,
            prefer_async="respond-async" in (prefer or "").lower().split(","),
            native_document_authority=getattr(
                request.app.state, "native_document_authority", None
            ),
            managed_operations=getattr(
                request.app.state,
                "managed_operations",
                getattr(request.app.state, "managed_annotation_operations", None),
            ),
        )
    except UnknownToolError:
        return _unknown_tool_response(tool_name)
    except ToolInputValidationError as exc:
        return JSONResponse(
            status_code=400,
            content=error_response(
                "INVALID_TOOL_INPUT",
                str(exc),
                retriable=False,
                details={"issues": exc.issues, "stateChanged": False},
            ),
        )
    except IdempotencyConflict as exc:
        return JSONResponse(
            status_code=409,
            content=error_response(
                "IDEMPOTENCY_CONFLICT",
                "Idempotency key was reused with a different request body.",
                retriable=False,
                details={"key": exc.key},
            ),
        )
    except QueueRefusal as exc:
        return JSONResponse(
            status_code=503,
            headers={"Retry-After": str(exc.retry_after_seconds)},
            content=error_response(
                "QUEUE_SATURATED",
                "The selected worker pool is saturated.",
                retriable=True,
                details=exc.to_response(),
            ),
        )

    status_code = 202 if job.status in ACTIVE_JOB_STATUSES else 200
    snapshot = get_job_manager().snapshot(job.id) or job.snapshot()
    if include_ok:
        ok = job.status not in {"failed", "canceled"}
        return JSONResponse(status_code=status_code, content={"ok": ok, **snapshot})
    return JSONResponse(status_code=status_code, content=snapshot)


def owned_job(job_id: str, agent_identity_id: str) -> JobRecord | None:
    job = get_job_manager().get(job_id)
    if job is None or job.agent_identity_id != agent_identity_id:
        return None
    return job


def unknown_job_response(job_id: str) -> JSONResponse:
    message = f"Unknown job: {job_id}"
    return JSONResponse(
        status_code=404,
        content={
            **error_response(
                "UNKNOWN_JOB",
                message,
                retriable=False,
                details={"job_id": job_id},
            ),
            "detail": message,
        },
    )


def get_owned_job_response(
    job_id: str,
    *,
    agent_context: AgentCallerContext | None,
    auth_error: dict[str, Any] | None,
    include_ok: bool = False,
) -> JSONResponse | dict[str, Any]:
    if auth_error is not None:
        return JSONResponse(status_code=401, content=auth_error)
    assert agent_context is not None

    job = owned_job(job_id, agent_context["agent_identity_id"])
    if job is None:
        return unknown_job_response(job_id)
    snapshot = get_job_manager().snapshot(job_id) or job.snapshot()
    if include_ok:
        return {"ok": True, **snapshot}
    return snapshot


async def cancel_owned_job_response(
    job_id: str,
    *,
    agent_context: AgentCallerContext | None,
    auth_error: dict[str, Any] | None,
) -> Response:
    if auth_error is not None:
        return JSONResponse(status_code=401, content=auth_error)
    assert agent_context is not None

    job = owned_job(job_id, agent_context["agent_identity_id"])
    if job is None:
        return unknown_job_response(job_id)
    if not job.cancelable:
        return JSONResponse(
            status_code=409,
            content=error_response(
                "JOB_NOT_CANCELABLE",
                "This job does not support cancellation.",
                retriable=False,
                details={"job_id": job_id, "tool_name": job.tool_name},
            ),
        )
    canceled = await get_job_manager().cancel(job_id)
    if not canceled:
        return unknown_job_response(job_id)
    return Response(status_code=204)


def stream_owned_job_events_response(
    job_id: str,
    *,
    agent_context: AgentCallerContext | None,
    auth_error: dict[str, Any] | None,
) -> Response:
    if auth_error is not None:
        return JSONResponse(status_code=401, content=auth_error)
    assert agent_context is not None

    job = owned_job(job_id, agent_context["agent_identity_id"])
    if job is None:
        return unknown_job_response(job_id)

    manager = get_job_manager()
    try:
        subscription = manager.subscribe_events(job_id)
    except JobEventSubscriberLimit as exc:
        return JSONResponse(
            status_code=429,
            headers={"Retry-After": "1"},
            content=error_response(
                "JOB_EVENT_SUBSCRIBER_LIMIT",
                "Too many live event streams for this job or agent identity.",
                retriable=True,
                details={"scope": exc.scope, "limit": exc.limit},
            ),
        )
    if subscription is None:
        return unknown_job_response(job_id)

    async def event_generator():
        try:
            async for event in subscription:
                yield event
        finally:
            subscription.close()

    return EventSourceResponse(
        event_generator(), background=BackgroundTask(subscription.close)
    )
