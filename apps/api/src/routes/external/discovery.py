from __future__ import annotations

from fastapi import Header, HTTPException
from pydantic import BaseModel, ConfigDict, Field

from ...external.providers.jev import (
    DISCOVERY_CAPABILITY,
    MAX_CANDIDATES,
    DiscoveryCandidate,
)
from ...external.service import CircuitOpen, UnknownProvider
from .common import (
    _effective_external_capabilities,
    _enforce_session,
    _require_requested_capabilities,
    _service_or_raise,
)
from .errors import ExternalAPIRouter

router = ExternalAPIRouter()


class DiscoveryRankRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    query: str = Field(min_length=1, max_length=500)
    candidates: list[DiscoveryCandidate] = Field(
        min_length=1, max_length=MAX_CANDIDATES
    )


class DiscoveryRankResponse(BaseModel):
    ids: list[str]


@router.post("/discovery/rank", response_model=DiscoveryRankResponse)
async def post_discovery_rank(
    body: DiscoveryRankRequest,
    x_dnaforge_session: str | None = Header(default=None, alias="X-DNAForge-Session"),
) -> DiscoveryRankResponse:
    _enforce_session(x_dnaforge_session)
    required = [DISCOVERY_CAPABILITY]
    _require_requested_capabilities(required, required)
    try:
        ids = await _service_or_raise().rank_discovery(
            body.query,
            body.candidates,
            granted_capabilities=_effective_external_capabilities(required),
        )
        return DiscoveryRankResponse(ids=ids)
    except (UnknownProvider, CircuitOpen) as exc:
        raise HTTPException(status_code=503, detail="Jev ranking unavailable") from exc
