from __future__ import annotations

import asyncio
import base64
import hashlib
import hmac
import ipaddress
import os
from collections.abc import AsyncIterator, Coroutine
from typing import Any, TypeVar

from fastapi import Header, HTTPException, Request, Response, status
from fastapi.responses import StreamingResponse

from ...external.contract import Capability
from ...external.origin_control import RequestPriority
from ...external.remote_range import RemoteRangeGrant, RemoteRangeSourceError
from ...external.service import ExternalResourcesService
from .common import (
    _enforce_session,
    _enforce_session_grant_capabilities,
    _service_or_raise,
)
from .errors import ExternalAPIRouter, _remote_range_read_error_http

router = ExternalAPIRouter()

LOCAL_PATH_AUTHORITY_SECRET_ENV = "DNAFORGE_LOCAL_PATH_AUTHORITY_SECRET"
_RANGE_PROXY_SUFFIXES = {
    "bam": (".bam",),
    "cram": (".cram",),
    "bai": (".bai",),
    "crai": (".crai",),
    "csi": (".csi",),
    "vcf": (".vcf", ".vcf.gz", ".vcf.bgz"),
    "bcf": (".bcf",),
    "tbi": (".tbi",),
}
_RANGE_PROXY_BASIC_USER = "dnaforge-source"


def _local_path_authority_secret() -> str | None:
    session_token = os.environ.get("DNAFORGE_MCP_SESSION_TOKEN", "")
    dedicated = os.environ.get(LOCAL_PATH_AUTHORITY_SECRET_ENV, "").strip()
    if dedicated and dedicated != session_token:
        return dedicated
    human_token = os.environ.get("DNAFORGE_HUMAN_OPERATION_TOKEN", "").strip()
    if human_token and human_token != session_token:
        return human_token
    return None


def _enforce_local_indexed_source_authority(body: Any) -> None:
    if body.source_kind != "path":
        if body.local_path_authority is not None:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="Remote indexed sources may not carry local-file authority.",
            )
        return

    signing_secret = _local_path_authority_secret()
    if signing_secret is None:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="Local indexed source authority is not configured.",
        )
    if body.source is None:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
            detail="A local indexed source path is required.",
        )
    canonical_path = os.path.realpath(os.path.abspath(body.source))
    payload = ("dnaforge.local-indexed-track-authority.v1\0" + canonical_path).encode(
        "utf-8"
    )
    expected = hmac.new(
        signing_secret.encode("utf-8"), payload, hashlib.sha256
    ).hexdigest()
    if not body.local_path_authority or not hmac.compare_digest(
        body.local_path_authority, expected
    ):
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail=(
                "The local indexed source was not authorized by the native DNAForge file picker."
            ),
        )


def _native_range_proxy_url(request: Request, grant: RemoteRangeGrant) -> str:
    server = request.scope.get("server")
    if not isinstance(server, tuple) or len(server) != 2:
        raise ValueError("The native variant proxy has no server authority.")
    host, port = server
    if not isinstance(host, str) or not isinstance(port, int) or port <= 0:
        raise ValueError("The native variant proxy server authority is invalid.")
    try:
        is_loopback = ipaddress.ip_address(host).is_loopback
    except ValueError:
        is_loopback = host.casefold() == "localhost"
    if not is_loopback:
        raise ValueError("The native variant proxy must run on loopback.")
    address = f"[{host}]" if ":" in host else host
    return (
        f"http://dnaforge-source:{grant.source_token}@{address}:{port}"
        f"/external/range-proxy/source.{grant.format}"
    )


def _native_source_token(request: Request) -> str:
    values = request.headers.getlist("authorization")
    token: str | None = None
    if len(values) == 1:
        scheme, separator, encoded = values[0].partition(" ")
        if separator and scheme.casefold() == "basic":
            try:
                decoded = base64.b64decode(encoded, validate=True).decode("ascii")
            except (ValueError, UnicodeDecodeError):
                decoded = ""
            username, colon, password = decoded.partition(":")
            if colon and hmac.compare_digest(username, _RANGE_PROXY_BASIC_USER):
                token = password
    if token is None or not 16 <= len(token) <= 200:
        raise _remote_range_read_error_http(
            RemoteRangeSourceError(
                "The remote range grant is missing or expired",
                failure_kind="grant_expired",
                retryable=True,
            )
        )
    return token


async def _stream_admitted_source(
    service: ExternalResourcesService,
    source_token: str,
    *,
    start: int,
    end_exclusive: int,
) -> AsyncIterator[bytes]:
    chunk_bytes = 1024 * 1024
    while start < end_exclusive:
        result = await service.read_remote_track_range(
            source_token,
            start,
            min(chunk_bytes, end_exclusive - start),
        )
        yield result.payload
        start += len(result.payload)


def _native_range_not_satisfiable(byte_length: int) -> HTTPException:
    return HTTPException(
        status_code=status.HTTP_416_RANGE_NOT_SATISFIABLE,
        detail={"error": "invalid_range", "message": "The byte range is invalid."},
        headers={"Content-Range": f"bytes */{byte_length}"},
    )


def _parse_native_byte_range(
    value: str,
    *,
    byte_length: int,
) -> tuple[int, int, bool]:
    if not value.startswith("bytes=") or "," in value:
        raise _native_range_not_satisfiable(byte_length)
    bounds = value.removeprefix("bytes=").split("-", 1)
    if len(bounds) != 2:
        raise _native_range_not_satisfiable(byte_length)
    start_text, end_text = bounds
    if not start_text:
        if not end_text.isdigit() or int(end_text) < 1:
            raise _native_range_not_satisfiable(byte_length)
        length = min(int(end_text), byte_length)
        start = byte_length - length
        return start, length, length > 8 * 1024 * 1024
    if not start_text.isdigit() or (end_text and not end_text.isdigit()):
        raise _native_range_not_satisfiable(byte_length)

    start = int(start_text)
    if start >= byte_length:
        raise _native_range_not_satisfiable(byte_length)
    if not end_text:
        return start, byte_length - start, True

    requested_end = int(end_text)
    if requested_end < start:
        raise _native_range_not_satisfiable(byte_length)
    end = min(requested_end, byte_length - 1)
    length = end - start + 1
    if length > 8 * 1024 * 1024:
        raise _native_range_not_satisfiable(byte_length)
    return start, length, False


def _parse_single_byte_range(value: str | None) -> tuple[int, int]:
    if value is None or not value.startswith("bytes=") or "," in value:
        raise HTTPException(
            status_code=status.HTTP_416_RANGE_NOT_SATISFIABLE,
            detail={
                "error": "invalid_range",
                "message": "A single explicit byte range is required.",
            },
        )
    bounds = value.removeprefix("bytes=").split("-", 1)
    if len(bounds) != 2 or not bounds[0].isdigit() or not bounds[1].isdigit():
        raise HTTPException(
            status_code=status.HTTP_416_RANGE_NOT_SATISFIABLE,
            detail={"error": "invalid_range", "message": "The byte range is invalid."},
        )
    start, end = (int(bound) for bound in bounds)
    length = end - start + 1
    if end < start or length > 8 * 1024 * 1024:
        raise HTTPException(
            status_code=status.HTTP_416_RANGE_NOT_SATISFIABLE,
            detail={
                "error": "invalid_range",
                "message": "The byte range is invalid or too large.",
            },
        )
    return start, length


_PRIORITY_MAP: dict[str, RequestPriority] = {
    "core": RequestPriority.CORE,
    "halo": RequestPriority.HALO,
    "prefetch": RequestPriority.PREFETCH,
}
_T = TypeVar("_T")


class _ClientDisconnectedError(Exception):
    pass


def _parse_request_priority(value: str | None) -> RequestPriority:
    if value is None:
        return RequestPriority.CORE
    normalized = value.strip().casefold()
    return _PRIORITY_MAP.get(normalized, RequestPriority.CORE)


def _parse_track_key(value: str | None) -> str | None:
    if value is None:
        return None
    clean = value.strip()
    if not clean or len(clean) > 256:
        return None
    return clean


async def _watch_client_disconnect(request: Request) -> None:
    while True:
        message = await request.receive()
        if message.get("type") == "http.disconnect":
            return


async def _run_until_client_disconnect(
    request: Request,
    coro: Coroutine[Any, Any, _T],
) -> _T:
    work_task = asyncio.create_task(coro)
    disconnect_task = asyncio.create_task(_watch_client_disconnect(request))
    try:
        done, _ = await asyncio.wait(
            {work_task, disconnect_task},
            return_when=asyncio.FIRST_COMPLETED,
        )
        if work_task in done:
            return work_task.result()
        work_task.cancel()
        await asyncio.gather(work_task, return_exceptions=True)
        raise _ClientDisconnectedError()
    except asyncio.CancelledError:
        work_task.cancel()
        await asyncio.gather(work_task, return_exceptions=True)
        raise
    finally:
        if not disconnect_task.done():
            disconnect_task.cancel()
        await asyncio.gather(disconnect_task, return_exceptions=True)


@router.get(
    "/range",
    response_class=Response,
    status_code=status.HTTP_206_PARTIAL_CONTENT,
    summary="Read a standard HTTP byte range from an admitted genomic source",
)
async def get_remote_range(
    request: Request,
    range_header: str | None = Header(default=None, alias="Range"),
    source_token: str | None = Header(default=None, alias="X-DNAForge-Source-Token"),
    request_priority: str | None = Header(
        default=None, alias="X-DNAForge-Request-Priority"
    ),
    track_key_header: str | None = Header(default=None, alias="X-DNAForge-Track-Key"),
    x_dnaforge_session: str | None = Header(default=None, alias="X-DNAForge-Session"),
) -> Response:
    _enforce_session(x_dnaforge_session)
    _enforce_session_grant_capabilities([Capability.EXTERNAL_FETCH_ANNOTATION.value])
    if source_token is None or not 16 <= len(source_token) <= 200:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail={
                "error": "missing_source_token",
                "message": "A source grant is required.",
            },
        )
    start, length = _parse_single_byte_range(range_header)
    priority = _parse_request_priority(request_priority)
    track_key = _parse_track_key(track_key_header)
    service = _service_or_raise()
    try:
        result = await _run_until_client_disconnect(
            request,
            service.read_remote_track_range(
                source_token,
                start,
                length,
                priority=priority,
                track_key=track_key,
            ),
        )
    except _ClientDisconnectedError:
        return Response(status_code=499)
    except RemoteRangeSourceError as exc:
        raise _remote_range_read_error_http(exc) from exc
    headers = {
        "Content-Length": str(len(result.payload)),
        "Content-Range": f"bytes {result.start}-{result.end}/{result.byte_length}",
        "Accept-Ranges": "bytes",
        "Cache-Control": "private, no-store",
    }
    if result.etag:
        headers["ETag"] = result.etag
    if result.last_modified:
        headers["Last-Modified"] = result.last_modified
    return Response(
        status_code=status.HTTP_206_PARTIAL_CONTENT,
        content=result.payload,
        media_type="application/octet-stream",
        headers=headers,
    )


@router.api_route(
    "/range-proxy/{resource_name}",
    methods=["GET"],
    response_class=Response,
    summary="Expose one admitted indexed source to native htslib on loopback",
)
async def proxy_remote_indexed_source(
    request: Request,
    resource_name: str,
    range_header: str | None = Header(default=None, alias="Range"),
) -> Response:
    source_token = _native_source_token(request)
    service = _service_or_raise()
    try:
        grant = await service.get_remote_track_grant(source_token)
    except RemoteRangeSourceError as exc:
        raise _remote_range_read_error_http(exc) from exc
    suffixes = _RANGE_PROXY_SUFFIXES.get(grant.format)
    if suffixes is None or not resource_name.casefold().endswith(suffixes):
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail={
                "error": "source_name_mismatch",
                "message": "The native range URL does not match its admitted source format.",
            },
        )
    headers = {
        "Accept-Ranges": "bytes",
        "Cache-Control": "private, no-store",
    }
    if grant.etag:
        headers["ETag"] = grant.etag
    if grant.last_modified:
        headers["Last-Modified"] = grant.last_modified
    if request.method == "HEAD":
        headers["Content-Length"] = str(grant.byte_length)
        return Response(status_code=status.HTTP_200_OK, headers=headers)

    if range_header is None:
        headers["Content-Length"] = str(grant.byte_length)
        headers["Connection"] = "close"
        return StreamingResponse(
            _stream_admitted_source(
                service,
                source_token,
                start=0,
                end_exclusive=grant.byte_length,
            ),
            status_code=status.HTTP_200_OK,
            media_type="application/octet-stream",
            headers=headers,
        )

    start, length, stream_to_end = _parse_native_byte_range(
        range_header,
        byte_length=grant.byte_length,
    )
    if stream_to_end:
        end = start + length - 1
        headers.update(
            {
                "Content-Length": str(length),
                "Content-Range": f"bytes {start}-{end}/{grant.byte_length}",
                "Connection": "close",
            }
        )
        return StreamingResponse(
            _stream_admitted_source(
                service,
                source_token,
                start=start,
                end_exclusive=start + length,
            ),
            status_code=status.HTTP_206_PARTIAL_CONTENT,
            media_type="application/octet-stream",
            headers=headers,
        )

    try:
        result = await service.read_remote_track_range(source_token, start, length)
    except RemoteRangeSourceError as exc:
        raise _remote_range_read_error_http(exc) from exc
    headers.update(
        {
            "Content-Length": str(len(result.payload)),
            "Content-Range": f"bytes {result.start}-{result.end}/{result.byte_length}",
        }
    )
    return Response(
        status_code=status.HTTP_206_PARTIAL_CONTENT,
        content=result.payload,
        media_type="application/octet-stream",
        headers=headers,
    )


router.add_api_route(
    "/range-proxy/{resource_name}",
    proxy_remote_indexed_source,
    methods=["HEAD"],
    response_class=Response,
    include_in_schema=False,
)
