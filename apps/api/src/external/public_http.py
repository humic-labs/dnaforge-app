"""Shared public-HTTP admission boundary for external provider fetches.

Every caller validates the original URL and every redirect before network I/O.
The check rejects credentials, nonstandard ports, and any hostname whose DNS
answers include a non-public address. Callers choose the concrete exception
type so their existing route contracts remain stable.
"""

from __future__ import annotations

import asyncio
import importlib.util
import ipaddress
import socket
import time
from collections.abc import AsyncIterator, Awaitable, Callable, Iterable
from dataclasses import dataclass
from urllib.parse import parse_qsl, urljoin, urlsplit, urlunsplit

import httpcore
import httpx
import idna
from httpcore._backends.auto import AutoBackend
from httpcore._backends.base import SOCKET_OPTION

_HTTP2_AVAILABLE = importlib.util.find_spec("h2") is not None

try:
    import httpx2 as _httpx2
except ImportError:
    _httpx2 = None

_IN_MEMORY_TRANSPORTS: tuple[type, ...] = (
    (httpx.MockTransport, _httpx2.MockTransport)
    if _httpx2 is not None
    else (httpx.MockTransport,)
)

Resolver = Callable[..., Awaitable[list[tuple]]]
ErrorFactory = Callable[[str], Exception]

_CREDENTIAL_QUERY_KEYS = {
    "access_token",
    "api_key",
    "apikey",
    "auth",
    "authorization",
    "awsaccesskeyid",
    "credential",
    "googleaccessid",
    "key",
    "password",
    "secret",
    "sig",
    "signature",
    "token",
}
_CREDENTIAL_QUERY_PREFIXES = ("x-amz-", "x-goog-")
_REDIRECT_CODES = {301, 302, 303, 307, 308}
_MAX_REDIRECTS = 5


class PublicHttpBoundaryError(Exception):
    """A URL did not satisfy the public-network boundary."""


@dataclass(frozen=True)
class ValidatedPublicDestination:
    """One URL hop plus the exact public addresses admitted for its socket."""

    canonical_url: str
    hostname: str
    port: int
    addresses: tuple[str, ...]


class _PinnedNetworkBackend(httpcore.AsyncNetworkBackend):
    """Connect only to the addresses admitted for the original hostname."""

    def __init__(
        self,
        destination: ValidatedPublicDestination,
        delegate: httpcore.AsyncNetworkBackend,
    ) -> None:
        self._destination = destination
        self._delegate = delegate

    async def connect_tcp(
        self,
        host: str,
        port: int,
        timeout: float | None = None,
        local_address: str | None = None,
        socket_options: Iterable[SOCKET_OPTION] | None = None,
    ) -> httpcore.AsyncNetworkStream:
        if (
            host.casefold() != self._destination.hostname
            or port != self._destination.port
        ):
            raise httpcore.ConnectError(
                "request origin does not match validated destination"
            )
        loop = asyncio.get_running_loop()
        deadline = None if timeout is None else loop.time() + max(timeout, 0.0)
        last_error: httpcore.ConnectError | httpcore.ConnectTimeout | None = None
        for address in self._destination.addresses:
            remaining_timeout = (
                None if deadline is None else max(deadline - loop.time(), 0.0)
            )
            if remaining_timeout is not None and remaining_timeout <= 0:
                raise httpcore.ConnectTimeout(
                    "validated destination exhausted its connect timeout"
                ) from last_error
            try:
                return await self._delegate.connect_tcp(
                    address,
                    port,
                    timeout=remaining_timeout,
                    local_address=local_address,
                    socket_options=socket_options,
                )
            except (httpcore.ConnectError, httpcore.ConnectTimeout) as exc:
                last_error = exc
        if last_error is not None:
            raise last_error
        raise httpcore.ConnectError("validated destination has no connectable address")

    async def connect_unix_socket(
        self,
        path: str,
        timeout: float | None = None,
        socket_options: Iterable[SOCKET_OPTION] | None = None,
    ) -> httpcore.AsyncNetworkStream:
        raise httpcore.ConnectError("public HTTP does not support Unix sockets")

    async def sleep(self, seconds: float) -> None:
        await self._delegate.sleep(seconds)


class _PinnedAsyncHttpTransport(httpx.AsyncHTTPTransport):
    def __init__(
        self,
        destination: ValidatedPublicDestination,
        network_backend: httpcore.AsyncNetworkBackend,
    ) -> None:
        super().__init__(trust_env=False)
        self._pool = httpcore.AsyncConnectionPool(
            ssl_context=httpx.create_ssl_context(verify=True, trust_env=False),
            network_backend=_PinnedNetworkBackend(destination, network_backend),
        )


class _CloseClientWithResponse(httpx.AsyncByteStream):
    def __init__(
        self, stream: httpx.AsyncByteStream, client: httpx.AsyncClient
    ) -> None:
        self._stream = stream
        self._client = client
        self._closed = False

    async def __aiter__(self) -> AsyncIterator[bytes]:
        async for chunk in self._stream:
            yield chunk

    async def aclose(self) -> None:
        if self._closed:
            return
        self._closed = True
        try:
            await self._stream.aclose()
        finally:
            await self._client.aclose()


class _WatchdogByteStream(httpx.AsyncByteStream):
    """Enforce idle-read progress and total-duration watchdogs on a streamed body."""

    def __init__(
        self,
        stream: httpx.AsyncByteStream,
        *,
        idle_read_s: float,
        deadline_monotonic: float,
        clock: Callable[[], float] = time.monotonic,
        request: httpx.Request | None = None,
    ) -> None:
        self._stream = stream
        self._idle_read_s = max(0.01, idle_read_s)
        self._deadline = deadline_monotonic
        self._clock = clock
        self._request = request
        self._closed = False

    async def __aiter__(self) -> AsyncIterator[bytes]:
        iterator = self._stream.__aiter__()
        while True:
            remaining = self._deadline - self._clock()
            if remaining <= 0:
                await self.aclose()
                raise httpx.ReadTimeout(
                    "response body exceeded total transfer budget",
                    request=self._request,
                )
            step_timeout = min(self._idle_read_s, remaining)
            try:
                chunk = await asyncio.wait_for(anext(iterator), timeout=step_timeout)
            except StopAsyncIteration:
                return
            except TimeoutError as exc:
                await self.aclose()
                raise httpx.ReadTimeout(
                    "response stream stalled without progress",
                    request=self._request,
                ) from exc
            yield chunk

    async def aclose(self) -> None:
        if self._closed:
            return
        self._closed = True
        await self._stream.aclose()


def _interleave_address_families(addresses: tuple[str, ...]) -> tuple[str, ...]:
    if len(addresses) <= 1:
        return addresses
    v6: list[str] = []
    v4: list[str] = []
    for addr in addresses:
        if ":" in addr:
            v6.append(addr)
        else:
            v4.append(addr)
    if not v6 or not v4:
        return addresses
    primary, secondary = (v6, v4) if ":" in addresses[0] else (v4, v6)
    ordered: list[str] = []
    max_len = max(len(primary), len(secondary))
    for idx in range(max_len):
        if idx < len(primary):
            ordered.append(primary[idx])
        if idx < len(secondary):
            ordered.append(secondary[idx])
    return tuple(ordered)


async def _connect_happy_eyeballs(
    delegate: httpcore.AsyncNetworkBackend,
    addresses: tuple[str, ...],
    port: int,
    *,
    timeout: float | None,
    local_address: str | None,
    socket_options: Iterable[SOCKET_OPTION] | None,
    stagger_s: float = 0.25,
) -> httpcore.AsyncNetworkStream:
    if not addresses:
        raise httpcore.ConnectError("validated destination has no connectable address")
    ordered = _interleave_address_families(addresses)
    loop = asyncio.get_running_loop()
    deadline = None if timeout is None else loop.time() + max(timeout, 0.0)

    if len(ordered) == 1:
        remaining = None if deadline is None else max(deadline - loop.time(), 0.0)
        if remaining is not None and remaining <= 0:
            raise httpcore.ConnectTimeout("validated destination exhausted its connect timeout")
        return await delegate.connect_tcp(
            ordered[0],
            port,
            timeout=remaining,
            local_address=local_address,
            socket_options=socket_options,
        )

    pending: set[asyncio.Task[httpcore.AsyncNetworkStream]] = set()
    next_index = 0
    last_error: httpcore.ConnectError | httpcore.ConnectTimeout | None = None
    saw_timeout = False

    def _start_next() -> bool:
        nonlocal next_index
        if next_index >= len(ordered):
            return False
        remaining = None if deadline is None else max(deadline - loop.time(), 0.0)
        if remaining is not None and remaining <= 0:
            return False
        address = ordered[next_index]
        next_index += 1
        task = asyncio.create_task(
            delegate.connect_tcp(
                address,
                port,
                timeout=remaining,
                local_address=local_address,
                socket_options=socket_options,
            )
        )
        pending.add(task)
        return True

    async def _cleanup_pending(winner: httpcore.AsyncNetworkStream | None = None) -> None:
        for task in list(pending):
            if not task.done():
                task.cancel()
        if pending:
            results = await asyncio.gather(*pending, return_exceptions=True)
            for item in results:
                if (
                    isinstance(item, httpcore.AsyncNetworkStream)
                    and item is not winner
                ):
                    try:
                        await item.aclose()
                    except Exception:
                        pass
            pending.clear()

    try:
        _start_next()
        while pending:
            remaining = None if deadline is None else max(deadline - loop.time(), 0.0)
            if remaining is not None and remaining <= 0:
                saw_timeout = True
                break
            wait_s: float | None
            if next_index < len(ordered):
                wait_s = (
                    stagger_s if remaining is None else min(stagger_s, remaining)
                )
            else:
                wait_s = remaining
            done, still_pending = await asyncio.wait(
                pending,
                timeout=wait_s,
                return_when=asyncio.FIRST_COMPLETED,
            )
            pending = still_pending
            winner: httpcore.AsyncNetworkStream | None = None
            for task in done:
                exc = task.exception()
                if exc is None:
                    stream = task.result()
                    if winner is None:
                        winner = stream
                    else:
                        try:
                            await stream.aclose()
                        except Exception:
                            pass
                elif isinstance(exc, httpcore.ConnectTimeout):
                    saw_timeout = True
                    last_error = exc
                elif isinstance(exc, httpcore.ConnectError):
                    last_error = exc
                else:
                    last_error = httpcore.ConnectError(str(exc))
            if winner is not None:
                await _cleanup_pending(winner)
                return winner
            if next_index < len(ordered):
                _start_next()
        await _cleanup_pending()
    except asyncio.CancelledError:
        await _cleanup_pending()
        raise

    if saw_timeout and not isinstance(last_error, httpcore.ConnectTimeout):
        raise httpcore.ConnectTimeout(
            "validated destination exhausted its connect timeout"
        ) from last_error
    if last_error is not None:
        raise last_error
    raise httpcore.ConnectError("validated destination has no connectable address")


class _PooledOriginNetworkBackend(httpcore.AsyncNetworkBackend):
    """Dialer-level SSRF validation + short-TTL DNS pin + Happy Eyeballs for a pooled origin."""

    def __init__(
        self,
        *,
        hostname: str,
        port: int,
        resolver: Resolver,
        delegate: httpcore.AsyncNetworkBackend,
        dns_ttl_s: float = 30.0,
        happy_eyeballs_delay_s: float = 0.25,
        clock: Callable[[], float] = time.monotonic,
        initial_addresses: tuple[str, ...] | None = None,
    ) -> None:
        self._hostname = hostname
        self._port = port
        self._resolver = resolver
        self._delegate = delegate
        self._dns_ttl_s = dns_ttl_s
        self._happy_eyeballs_delay_s = happy_eyeballs_delay_s
        self._clock = clock
        self._dns_lock = asyncio.Lock()
        self._cached_addresses: tuple[str, ...] | None = initial_addresses
        self._cached_expires_at: float = (
            clock() + dns_ttl_s if initial_addresses else 0.0
        )

    def invalidate_dns(self) -> None:
        self._cached_addresses = None
        self._cached_expires_at = 0.0

    def prime_addresses(self, addresses: tuple[str, ...]) -> None:
        if addresses:
            self._cached_addresses = addresses
            self._cached_expires_at = self._clock() + self._dns_ttl_s

    async def _validated_addresses(self) -> tuple[str, ...]:
        now = self._clock()
        if self._cached_addresses is not None and now < self._cached_expires_at:
            return self._cached_addresses
        async with self._dns_lock:
            now = self._clock()
            if self._cached_addresses is not None and now < self._cached_expires_at:
                return self._cached_addresses
            try:
                raw = await self._resolver(
                    self._hostname, self._port, type=socket.SOCK_STREAM
                )
            except (OSError, socket.gaierror) as exc:
                raise PublicHttpBoundaryError(
                    "The remote source host could not be resolved"
                ) from exc
            if not raw:
                raise PublicHttpBoundaryError(
                    "The remote source host could not be resolved"
                )
            admitted: list[str] = []
            for entry in raw:
                try:
                    ip = ipaddress.ip_address(entry[4][0])
                except (ValueError, IndexError, TypeError) as exc:
                    raise PublicHttpBoundaryError(
                        "The remote source host returned an invalid address"
                    ) from exc
                if not ip.is_global:
                    raise PublicHttpBoundaryError(
                        "The remote source must use a public host"
                    )
                normalized = str(ip)
                if normalized not in admitted:
                    admitted.append(normalized)
            result = tuple(admitted)
            self._cached_addresses = result
            self._cached_expires_at = self._clock() + self._dns_ttl_s
            return result

    async def connect_tcp(
        self,
        host: str,
        port: int,
        timeout: float | None = None,
        local_address: str | None = None,
        socket_options: Iterable[SOCKET_OPTION] | None = None,
    ) -> httpcore.AsyncNetworkStream:
        if host.casefold() != self._hostname or port != self._port:
            raise httpcore.ConnectError(
                "request origin does not match validated destination"
            )
        addresses = await self._validated_addresses()
        try:
            return await _connect_happy_eyeballs(
                self._delegate,
                addresses,
                port,
                timeout=timeout,
                local_address=local_address,
                socket_options=socket_options,
                stagger_s=self._happy_eyeballs_delay_s,
            )
        except (httpcore.ConnectError, httpcore.ConnectTimeout):
            self.invalidate_dns()
            raise

    async def connect_unix_socket(
        self,
        path: str,
        timeout: float | None = None,
        socket_options: Iterable[SOCKET_OPTION] | None = None,
    ) -> httpcore.AsyncNetworkStream:
        raise httpcore.ConnectError("public HTTP does not support Unix sockets")

    async def sleep(self, seconds: float) -> None:
        await self._delegate.sleep(seconds)


class _PooledAsyncHttpTransport(httpx.AsyncHTTPTransport):
    def __init__(
        self,
        backend: _PooledOriginNetworkBackend,
        *,
        max_connections: int = 8,
        max_keepalive_connections: int = 4,
        keepalive_expiry: float = 60.0,
        http2: bool | None = None,
    ) -> None:
        super().__init__(trust_env=False)
        use_http2 = _HTTP2_AVAILABLE if http2 is None else (http2 and _HTTP2_AVAILABLE)
        self._pool = httpcore.AsyncConnectionPool(
            ssl_context=httpx.create_ssl_context(verify=True, trust_env=False),
            max_connections=max_connections,
            max_keepalive_connections=max_keepalive_connections,
            keepalive_expiry=keepalive_expiry,
            http2=use_http2,
            network_backend=backend,
        )


@dataclass
class _PooledOriginEntry:
    client: httpx.AsyncClient
    backend: _PooledOriginNetworkBackend


class ValidatedOriginPool:
    """Long-lived HTTP/2 + keep-alive client pool keyed by canonical public origin."""

    def __init__(
        self,
        *,
        resolver: Resolver | None = None,
        network_backend: httpcore.AsyncNetworkBackend | None = None,
        dns_ttl_s: float = 30.0,
        happy_eyeballs_delay_s: float = 0.25,
        keepalive_expiry: float = 60.0,
        max_connections_per_origin: int = 16,
        max_keepalive_per_origin: int = 6,
        http2: bool | None = None,
        clock: Callable[[], float] = time.monotonic,
    ) -> None:
        self._resolver = resolver or resolve_host
        self._network_backend = network_backend or AutoBackend()
        self._dns_ttl_s = dns_ttl_s
        self._happy_eyeballs_delay_s = happy_eyeballs_delay_s
        self._keepalive_expiry = keepalive_expiry
        self._max_connections = max_connections_per_origin
        self._max_keepalive = max_keepalive_per_origin
        self._http2 = http2
        self._clock = clock
        self._origins: dict[str, _PooledOriginEntry] = {}
        self._lock = asyncio.Lock()

    async def _entry_for(
        self, destination: ValidatedPublicDestination
    ) -> tuple[str, _PooledOriginEntry]:
        origin = _origin_key_from_destination(destination)
        async with self._lock:
            entry = self._origins.get(origin)
            if entry is not None:
                return origin, entry
            backend = _PooledOriginNetworkBackend(
                hostname=destination.hostname,
                port=destination.port,
                resolver=self._resolver,
                delegate=self._network_backend,
                dns_ttl_s=self._dns_ttl_s,
                happy_eyeballs_delay_s=self._happy_eyeballs_delay_s,
                clock=self._clock,
                initial_addresses=destination.addresses,
            )
            transport = _PooledAsyncHttpTransport(
                backend,
                max_connections=self._max_connections,
                max_keepalive_connections=self._max_keepalive,
                keepalive_expiry=self._keepalive_expiry,
                http2=self._http2,
            )
            client = httpx.AsyncClient(transport=transport, trust_env=False)
            entry = _PooledOriginEntry(client=client, backend=backend)
            self._origins[origin] = entry
            return origin, entry

    async def send_get(
        self,
        destination: ValidatedPublicDestination,
        *,
        headers: dict[str, str],
        connect_s: float = 3.5,
        ttfb_s: float = 6.0,
        idle_read_s: float = 5.0,
        total_s: float = 20.0,
        on_stale_retry: Callable[[str], None] | None = None,
    ) -> httpx.Response:
        origin, entry = await self._entry_for(destination)
        deadline = self._clock() + max(0.05, total_s)
        timeout = httpx.Timeout(
            timeout=total_s,
            connect=min(connect_s, total_s),
            read=min(ttfb_s, total_s),
            write=min(connect_s, total_s),
            pool=min(connect_s, total_s),
        )
        for attempt in range(2):
            request = entry.client.build_request(
                "GET", destination.canonical_url, headers=headers, timeout=timeout
            )
            try:
                response = await entry.client.send(
                    request, follow_redirects=False, stream=True
                )
            except (httpx.RemoteProtocolError, httpx.ReadError, httpx.WriteError):
                if attempt == 0:
                    if on_stale_retry is not None:
                        on_stale_retry(origin)
                    await self.flush_origin(origin)
                    origin, entry = await self._entry_for(destination)
                    continue
                raise
            response.stream = _WatchdogByteStream(
                response.stream,
                idle_read_s=idle_read_s,
                deadline_monotonic=deadline,
                clock=self._clock,
                request=request,
            )
            return response
        raise httpx.ReadError("pooled request exhausted retries")

    async def flush_origin(self, origin: str) -> None:
        async with self._lock:
            entry = self._origins.pop(origin, None)
        if entry is not None:
            entry.backend.invalidate_dns()
            await entry.client.aclose()

    async def flush_all(self) -> None:
        async with self._lock:
            entries = list(self._origins.values())
            self._origins.clear()
        for entry in entries:
            entry.backend.invalidate_dns()
            await entry.client.aclose()

    async def aclose(self) -> None:
        await self.flush_all()


def _origin_key_from_destination(destination: ValidatedPublicDestination) -> str:
    scheme = urlsplit(destination.canonical_url).scheme
    host = f"[{destination.hostname}]" if ":" in destination.hostname else destination.hostname
    return f"{scheme}://{host}:{destination.port}"


class PublicHttpBoundary:
    """Validate public destinations and manually follow validated redirects."""

    def __init__(
        self,
        client: httpx.AsyncClient,
        *,
        resolver: Resolver | None = None,
        allowed_hosts: frozenset[str] | None = None,
        allowed_schemes: frozenset[str] = frozenset({"http", "https"}),
        allow_credential_query: bool = False,
        error_factory: ErrorFactory = PublicHttpBoundaryError,
        allowlist_error: str = "The remote source host is not approved",
        network_backend: httpcore.AsyncNetworkBackend | None = None,
        origin_pool: ValidatedOriginPool | None = None,
    ) -> None:
        self._client = client
        self._resolver = resolver or resolve_host
        self._network_backend = network_backend or AutoBackend()
        self._origin_pool = origin_pool
        self._allowed_schemes = frozenset(scheme.lower() for scheme in allowed_schemes)
        self._allow_credential_query = allow_credential_query
        self._in_memory_client = (
            client
            if isinstance(getattr(client, "_transport", None), _IN_MEMORY_TRANSPORTS)
            else None
        )
        try:
            self._allowed_hosts = (
                frozenset(_canonical_hostname(host) for host in allowed_hosts)
                if allowed_hosts is not None
                else None
            )
        except (UnicodeError, ValueError) as exc:
            raise ValueError("allowed public HTTP host is invalid") from exc
        self._error_factory = error_factory
        self._allowlist_error = allowlist_error

    async def validate_url(self, raw_url: str) -> str:
        return (await self.validate_destination(raw_url)).canonical_url

    async def validate_destination(self, raw_url: str) -> ValidatedPublicDestination:
        return await self._validate_destination(raw_url)

    async def _validate_destination(self, raw_url: str) -> ValidatedPublicDestination:
        try:
            parsed = urlsplit(raw_url.strip())
        except ValueError as exc:
            raise self._error("The remote source URL is invalid") from exc
        if parsed.scheme not in self._allowed_schemes or not parsed.hostname:
            if self._allowed_schemes == frozenset({"https"}):
                raise self._error("The remote source must use HTTPS")
            raise self._error("The remote source must use HTTP or HTTPS")
        try:
            hostname = _canonical_hostname(parsed.hostname)
        except (UnicodeError, ValueError) as exc:
            raise self._error("The remote source host is invalid") from exc
        if self._allowed_hosts is not None and hostname not in self._allowed_hosts:
            raise self._error(self._allowlist_error)
        if parsed.username or parsed.password:
            raise self._error("The remote source URL may not contain credentials")
        if parsed.fragment:
            raise self._error("The remote source URL may not contain a fragment")
        try:
            port = parsed.port or (443 if parsed.scheme == "https" else 80)
        except ValueError as exc:
            raise self._error("The remote source URL has an invalid port") from exc
        if port not in {80, 443}:
            raise self._error("The remote source URL must use port 80 or 443")
        if not self._allow_credential_query and any(
            key.casefold() in _CREDENTIAL_QUERY_KEYS
            or key.casefold().startswith(_CREDENTIAL_QUERY_PREFIXES)
            for key, _ in parse_qsl(parsed.query)
        ):
            raise self._error(
                "The remote source URL may not contain credential parameters"
            )

        try:
            addresses = await self._resolver(hostname, port, type=socket.SOCK_STREAM)
        except (OSError, socket.gaierror) as exc:
            raise self._error("The remote source host could not be resolved") from exc
        if not addresses:
            raise self._error("The remote source host could not be resolved")
        admitted_addresses: list[str] = []
        for address in addresses:
            try:
                ip = ipaddress.ip_address(address[4][0])
            except (ValueError, IndexError, TypeError) as exc:
                raise self._error(
                    "The remote source host returned an invalid address"
                ) from exc
            if not ip.is_global:
                raise self._error("The remote source must use a public host")
            normalized_ip = str(ip)
            if normalized_ip not in admitted_addresses:
                admitted_addresses.append(normalized_ip)

        canonical_host = f"[{hostname}]" if ":" in hostname else hostname
        netloc = canonical_host
        if (parsed.scheme == "https" and port != 443) or (
            parsed.scheme == "http" and port != 80
        ):
            netloc = f"{canonical_host}:{port}"
        return ValidatedPublicDestination(
            canonical_url=urlunsplit(
                (parsed.scheme, netloc, parsed.path or "/", parsed.query, "")
            ),
            hostname=hostname,
            port=port,
            addresses=tuple(admitted_addresses),
        )

    async def open_get(
        self,
        source_url: str | ValidatedPublicDestination,
        *,
        headers: dict[str, str] | None = None,
        headers_factory: Callable[[ValidatedPublicDestination], dict[str, str]] | None = None,
        range_header: str | None = None,
        allow_cross_origin_redirects: bool | None = None,
        accept: str,
        user_agent: str,
        timeout: httpx.Timeout,
        idle_read_s: float | None = None,
        total_s: float | None = None,
        on_stale_retry: Callable[[str], None] | None = None,
    ) -> tuple[httpx.Response, str]:
        """Return an unread streaming response; the caller must close it."""

        destination = (
            source_url
            if isinstance(source_url, ValidatedPublicDestination)
            else await self._validate_destination(source_url)
        )
        guard_cross_origin = (
            not allow_cross_origin_redirects
            if allow_cross_origin_redirects is not None
            else bool(headers)
        )
        guarded_origin = _destination_origin(destination) if guard_cross_origin else None
        for _ in range(_MAX_REDIRECTS + 1):
            hop_headers = (
                dict(headers_factory(destination))
                if headers_factory is not None
                else dict(headers or {})
            )
            if range_header is not None:
                hop_headers["Range"] = range_header
            hop_headers.setdefault("Accept", accept)
            hop_headers.setdefault("User-Agent", user_agent)
            if headers_factory is None:
                hop_headers["Accept"] = accept
                hop_headers["User-Agent"] = user_agent
            response = await self._send_pinned_get(
                destination,
                headers=hop_headers,
                timeout=timeout,
                idle_read_s=idle_read_s,
                total_s=total_s,
                on_stale_retry=on_stale_retry,
            )
            if response.status_code not in _REDIRECT_CODES:
                return response, destination.canonical_url
            location = response.headers.get("Location")
            await response.aclose()
            if not location:
                raise self._error("The remote source returned an empty redirect")
            next_destination = await self._validate_destination(
                urljoin(destination.canonical_url, location)
            )
            if (
                guarded_origin is not None
                and _destination_origin(next_destination) != guarded_origin
            ):
                raise self._error(
                    "An authenticated remote source may not redirect to another origin"
                )
            destination = next_destination
        raise self._error("The remote source redirected too many times")

    async def _send_pinned_get(
        self,
        destination: ValidatedPublicDestination,
        *,
        headers: dict[str, str],
        timeout: httpx.Timeout,
        idle_read_s: float | None = None,
        total_s: float | None = None,
        on_stale_retry: Callable[[str], None] | None = None,
    ) -> httpx.Response:
        if self._in_memory_client is not None:
            request = self._in_memory_client.build_request(
                "GET", destination.canonical_url, headers=headers, timeout=timeout
            )
            response = await self._in_memory_client.send(
                request, follow_redirects=False, stream=True
            )
            if idle_read_s is not None or total_s is not None:
                effective_total = (
                    total_s if total_s is not None else float(timeout.read or 20.0)
                )
                effective_idle = (
                    idle_read_s if idle_read_s is not None else effective_total
                )
                response.stream = _WatchdogByteStream(
                    response.stream,
                    idle_read_s=effective_idle,
                    deadline_monotonic=time.monotonic() + effective_total,
                    request=request,
                )
            return response

        if self._origin_pool is not None:
            connect_budget = (
                float(timeout.connect) if timeout.connect is not None else 3.5
            )
            ttfb_budget = float(timeout.read) if timeout.read is not None else 6.0
            total_budget = (
                total_s
                if total_s is not None
                else max(ttfb_budget, float(timeout.read or 20.0))
            )
            idle_budget = idle_read_s if idle_read_s is not None else 5.0
            return await self._origin_pool.send_get(
                destination,
                headers=headers,
                connect_s=connect_budget,
                ttfb_s=ttfb_budget,
                idle_read_s=idle_budget,
                total_s=total_budget,
                on_stale_retry=on_stale_retry,
            )

        pinned_client = httpx.AsyncClient(
            transport=_PinnedAsyncHttpTransport(destination, self._network_backend),
            trust_env=False,
        )
        try:
            request = pinned_client.build_request(
                "GET", destination.canonical_url, headers=headers, timeout=timeout
            )
            response = await pinned_client.send(
                request, follow_redirects=False, stream=True
            )
        except BaseException:
            await pinned_client.aclose()
            raise
        response.stream = _CloseClientWithResponse(response.stream, pinned_client)
        return response

    async def get(
        self,
        source_url: str,
        *,
        headers: dict[str, str] | None = None,
        range_header: str | None = None,
        allow_cross_origin_redirects: bool | None = None,
        accept: str,
        user_agent: str,
        timeout: httpx.Timeout,
    ) -> tuple[httpx.Response, str]:
        """Return an eagerly read response for existing small/range callers."""

        response, canonical_url = await self.open_get(
            source_url,
            headers=headers,
            range_header=range_header,
            allow_cross_origin_redirects=allow_cross_origin_redirects,
            accept=accept,
            user_agent=user_agent,
            timeout=timeout,
        )
        try:
            await response.aread()
        finally:
            await response.aclose()
        return response, canonical_url

    def _error(self, message: str) -> Exception:
        return self._error_factory(message)


async def resolve_host(host: str, port: int, *, type: socket.SocketKind) -> list[tuple]:
    return await asyncio.get_running_loop().getaddrinfo(host, port, type=type)


def _canonical_hostname(host: str) -> str:
    """Return the one ASCII hostname form used by DNS, HTTP, and pin checks."""

    return idna.encode(host.lower()).decode("ascii")


def _destination_origin(
    destination: ValidatedPublicDestination,
) -> tuple[str, str, int]:
    return (
        urlsplit(destination.canonical_url).scheme,
        destination.hostname,
        destination.port,
    )
