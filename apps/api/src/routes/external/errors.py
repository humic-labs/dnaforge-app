from __future__ import annotations

import math
from collections.abc import Callable
from functools import wraps
from typing import Any

from fastapi import APIRouter, HTTPException, status

from ...external.contract import ProviderError
from ...external.credential_broker import CredentialBrokerError
from ...external.htsget import HtsgetSourceError
from ...external.providers.paper_source import PaperSourceRejected, PaperSourceTooLarge
from ...external.public_http import PublicHttpBoundaryError
from ...external.remote_range import RemoteRangeSourceError
from ...external.service import (
    CapabilityDenied,
    CircuitOpen,
    SequenceTooLarge,
    ServiceError,
    StructureTooLarge,
    UnknownProvider,
)
from ...services.variant_query_errors import (
    VariantAssemblyMismatchError,
    VariantIndexError,
    VariantQueryError,
    VariantSourceGenerationChangedError,
    VariantSourceNotFoundError,
)


def _capability_denied_http(exc: CapabilityDenied) -> HTTPException:
    return HTTPException(
        status_code=status.HTTP_403_FORBIDDEN,
        detail={
            "error": "capability_denied",
            "required": exc.required,
            "granted": exc.granted,
        },
    )


def _circuit_open_http(exc: CircuitOpen) -> HTTPException:
    return HTTPException(
        status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
        detail={
            "error": "circuit_open",
            "origin": exc.origin,
            "retry_after_s": exc.opens_at_s,
        },
    )


def _provider_error_http(
    exc: ProviderError,
    *,
    provider_miss_status: int = status.HTTP_502_BAD_GATEWAY,
) -> HTTPException:
    if exc.status_code == 404 and provider_miss_status == status.HTTP_404_NOT_FOUND:
        return HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail={
                "error": "provider_not_found",
                "failure_kind": exc.failure_kind,
                "message": str(exc),
                "status_code": exc.status_code,
            },
        )
    if exc.status_code == 422:
        return HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
            detail={
                "error": "invalid_request",
                "failure_kind": exc.failure_kind,
                "message": str(exc),
            },
        )
    return HTTPException(
        status_code=status.HTTP_502_BAD_GATEWAY,
        detail={
            "error": "provider_error",
            "failure_kind": exc.failure_kind,
            "message": str(exc),
            "status_code": exc.status_code,
        },
    )


def _remote_range_error_detail(
    error_code: str, exc: RemoteRangeSourceError
) -> dict[str, object]:
    detail: dict[str, object] = {
        "error": error_code,
        "failure_kind": exc.failure_kind,
        "message": str(exc),
        "retryable": exc.retryable,
    }
    if exc.status_code is not None:
        detail["status_code"] = exc.status_code
    if exc.origin is not None:
        detail["origin"] = exc.origin
    if exc.origin_phase is not None:
        detail["origin_phase"] = exc.origin_phase
    if exc.failure_class is not None:
        detail["failure_class"] = exc.failure_class
    if exc.retry_after_s is not None:
        detail["retry_after_s"] = exc.retry_after_s
    return detail


def _retry_after_headers(retry_after_s: float | None) -> dict[str, str] | None:
    if retry_after_s is None or not math.isfinite(retry_after_s):
        return None
    seconds = max(0, int(math.ceil(retry_after_s)))
    return {"Retry-After": str(seconds)}


def _remote_range_error_http(
    error_code: str, exc: RemoteRangeSourceError
) -> HTTPException:
    return HTTPException(
        status_code=(
            status.HTTP_503_SERVICE_UNAVAILABLE
            if exc.retryable
            else status.HTTP_422_UNPROCESSABLE_CONTENT
        ),
        detail=_remote_range_error_detail(error_code, exc),
        headers=_retry_after_headers(exc.retry_after_s),
    )


def _remote_range_read_error_http(exc: RemoteRangeSourceError) -> HTTPException:
    if exc.failure_kind == "range_not_satisfiable":
        status_code = status.HTTP_416_RANGE_NOT_SATISFIABLE
    elif exc.failure_kind == "grant_expired":
        status_code = status.HTTP_401_UNAUTHORIZED
    elif exc.retryable:
        status_code = status.HTTP_503_SERVICE_UNAVAILABLE
    elif exc.failure_kind == "source_changed":
        status_code = status.HTTP_409_CONFLICT
    else:
        status_code = status.HTTP_502_BAD_GATEWAY
    return HTTPException(
        status_code=status_code,
        detail=_remote_range_error_detail("range_read_failed", exc),
        headers=_retry_after_headers(exc.retry_after_s),
    )


def _htsget_error_http(exc: HtsgetSourceError) -> HTTPException:
    if exc.failure_kind in {"grant_expired", "authentication_required"}:
        status_code = status.HTTP_401_UNAUTHORIZED
    elif exc.failure_kind == "source_changed":
        status_code = status.HTTP_409_CONFLICT
    elif exc.failure_kind == "quota_exceeded":
        status_code = status.HTTP_413_CONTENT_TOO_LARGE
    elif exc.retryable:
        status_code = status.HTTP_503_SERVICE_UNAVAILABLE
    else:
        status_code = status.HTTP_422_UNPROCESSABLE_CONTENT
    return HTTPException(
        status_code=status_code,
        detail={
            "error": "htsget_source_unavailable",
            "failure_kind": exc.failure_kind,
            "message": str(exc),
            "retryable": exc.retryable,
            **({"status_code": exc.status_code} if exc.status_code is not None else {}),
        },
    )


def _remote_variant_query_http(exc: Exception) -> HTTPException:
    if isinstance(exc, VariantAssemblyMismatchError):
        return HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail={"error": "variant_assembly_mismatch", "message": str(exc)},
        )
    if isinstance(
        exc, (VariantSourceGenerationChangedError, VariantSourceNotFoundError)
    ):
        return HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail={"error": "variant_source_changed", "message": str(exc)},
        )
    if isinstance(exc, (VariantIndexError, VariantQueryError)):
        return HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
            detail={"error": "variant_source_invalid", "message": str(exc)},
        )
    return HTTPException(
        status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
        detail={
            "error": "variant_source_failed",
            "message": "Remote variant processing failed.",
        },
    )


def map_external_exception(exc: Exception) -> HTTPException | None:
    if isinstance(exc, CapabilityDenied):
        return _capability_denied_http(exc)
    if isinstance(exc, CircuitOpen):
        return _circuit_open_http(exc)
    if isinstance(exc, UnknownProvider):
        return HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail={"error": "unknown_provider", "message": str(exc)},
        )
    if isinstance(exc, StructureTooLarge):
        return HTTPException(
            status_code=status.HTTP_413_CONTENT_TOO_LARGE,
            detail={
                "error": "structure_too_large",
                "byte_count": exc.byte_count,
                "max_bytes": exc.max_bytes,
            },
        )
    if isinstance(exc, SequenceTooLarge):
        return HTTPException(
            status_code=status.HTTP_413_CONTENT_TOO_LARGE,
            detail={
                "error": "sequence_too_large",
                "failure_kind": exc.failure_kind,
                "byte_count": exc.byte_count,
                "max_bytes": exc.max_bytes,
            },
        )
    if isinstance(exc, PaperSourceTooLarge):
        return HTTPException(
            status_code=status.HTTP_413_CONTENT_TOO_LARGE,
            detail={
                "error": "paper_source_too_large",
                "byte_count": exc.byte_count,
                "max_bytes": exc.max_bytes,
            },
        )
    if isinstance(exc, PaperSourceRejected):
        return HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail={"error": "paper_source_rejected", "message": str(exc)},
        )
    if isinstance(exc, CredentialBrokerError):
        return HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
            detail={"error": exc.failure_kind, "message": str(exc)},
        )
    if isinstance(exc, HtsgetSourceError):
        return _htsget_error_http(exc)
    if isinstance(exc, PublicHttpBoundaryError):
        return HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
            detail={"error": "unsafe_sequence_url", "message": str(exc)},
        )
    if isinstance(exc, ServiceError):
        return HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail={"error": "invalid_request", "message": str(exc)},
        )
    if isinstance(exc, ProviderError):
        return _provider_error_http(exc)
    return None


def wrap_external_endpoint(endpoint: Callable[..., Any]) -> Callable[..., Any]:
    if getattr(endpoint, "_external_error_wrapped", False):
        return endpoint

    @wraps(endpoint)
    async def _wrapped(*args: Any, **kwargs: Any) -> Any:
        try:
            return await endpoint(*args, **kwargs)
        except HTTPException:
            raise
        except Exception as exc:
            mapped = map_external_exception(exc)
            if mapped is not None:
                raise mapped from exc
            raise

    _wrapped._external_error_wrapped = True  # type: ignore[attr-defined]
    return _wrapped


class ExternalAPIRouter(APIRouter):
    def add_api_route(
        self,
        path: str,
        endpoint: Callable[..., Any],
        **kwargs: Any,
    ) -> None:
        super().add_api_route(path, wrap_external_endpoint(endpoint), **kwargs)
