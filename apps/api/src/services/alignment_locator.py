from __future__ import annotations

import ipaddress
import re
from urllib.parse import urlsplit

_URL_SCHEME_RE = re.compile(r"^[a-zA-Z][a-zA-Z0-9+.-]*://")
_RANGE_PROXY_PATH_RE = re.compile(r"^/external/range-proxy/[A-Za-z0-9._-]+$")


def has_remote_url_scheme(value: str) -> bool:
    return bool(_URL_SCHEME_RE.match(value.strip()))


def is_admitted_loopback_range_proxy_url(value: str) -> bool:
    stripped = value.strip()
    if not stripped or not has_remote_url_scheme(stripped):
        return False
    try:
        parsed = urlsplit(stripped)
        port = parsed.port
    except ValueError:
        return False
    if parsed.scheme.casefold() != "http":
        return False
    if parsed.query or parsed.fragment:
        return False
    if port is None or not 1 <= port <= 65535:
        return False
    hostname = (parsed.hostname or "").casefold()
    if not hostname:
        return False
    if hostname != "localhost":
        try:
            if not ipaddress.ip_address(hostname).is_loopback:
                return False
        except ValueError:
            return False
    if parsed.username != "dnaforge-source":
        return False
    token = parsed.password or ""
    if not 16 <= len(token) <= 200:
        return False
    if ".." in parsed.path or _RANGE_PROXY_PATH_RE.fullmatch(parsed.path) is None:
        return False
    return True
