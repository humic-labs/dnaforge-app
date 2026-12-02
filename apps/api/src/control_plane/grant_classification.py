from __future__ import annotations

from typing import Any, Literal

GrantKind = Literal["in-app", "stdio-mcp", "http-api-key"]
GrantOrigin = Literal["app", "tool-key", "local-mcp", "dev-test"]

KNOWN_GRANT_KINDS: frozenset[str] = frozenset({"in-app", "stdio-mcp", "http-api-key"})
KNOWN_GRANT_ORIGINS: frozenset[str] = frozenset(
    {"app", "tool-key", "local-mcp", "dev-test"}
)

_DEV_IDENTITY_EXACT = frozenset({"local-agent", "test-agent", "smoke-agent"})
_DEV_IDENTITY_PREFIXES = ("harness-", "smoke-", "test-")
_DEV_IDENTITY_NEEDLES = ("-e2e", "e2e", "harness", "smoke")


def coerce_grant_kind(
    value: Any,
    grant_id: str,
    *,
    managed_identity_id: str | None = None,
) -> GrantKind:
    if managed_identity_id and grant_id == managed_identity_id:
        return "in-app"
    if value in KNOWN_GRANT_KINDS:
        return value
    if grant_id.startswith("agent_http_"):
        return "http-api-key"
    return "stdio-mcp"


def is_development_grant_identity(
    grant_id: str,
    *,
    label: str | None = None,
    kind: GrantKind,
    origin: str | None = None,
) -> bool:
    if origin == "dev-test":
        return True
    if kind in {"in-app", "http-api-key"}:
        return False
    candidates = [grant_id.lower()]
    if isinstance(label, str) and label.strip():
        candidates.append(label.strip().lower())
    return any(
        candidate in _DEV_IDENTITY_EXACT
        or candidate.startswith(_DEV_IDENTITY_PREFIXES)
        or any(needle in candidate for needle in _DEV_IDENTITY_NEEDLES)
        for candidate in candidates
    )


def classify_grant_origin(
    grant_id: str,
    *,
    label: str | None = None,
    kind: Any = None,
    origin: Any = None,
    managed_identity_id: str | None = None,
) -> GrantOrigin:
    effective_kind = coerce_grant_kind(
        kind, grant_id, managed_identity_id=managed_identity_id
    )
    if managed_identity_id and grant_id == managed_identity_id:
        return "app"
    if isinstance(origin, str) and origin in KNOWN_GRANT_ORIGINS:
        return origin
    if effective_kind == "in-app":
        return "app"
    if effective_kind == "http-api-key":
        return "tool-key"
    if is_development_grant_identity(
        grant_id,
        label=label,
        kind=effective_kind,
        origin=origin if isinstance(origin, str) else None,
    ):
        return "dev-test"
    return "local-mcp"
