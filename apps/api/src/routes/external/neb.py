from __future__ import annotations

from typing import Any

from fastapi import Header
from pydantic import BaseModel, Field

from .common import (
    _effective_external_capabilities,
    _enforce_session,
    _service_or_raise,
)
from .errors import ExternalAPIRouter

router = ExternalAPIRouter()


class NebTmBatchRequestModel(BaseModel):
    sequences: list[str] = Field(
        ...,
        min_length=1,
        description="Primer sequences (>=10 bp, A/C/G/T). Submitted as one NEB batch.",
    )
    prodcode: str = Field("q5-0", description="NEB product code (e.g. q5-0 for Q5)")
    conc_nm: float = Field(250.0, gt=0, description="Primer concentration (nM)")
    workspace_id: str | None = Field(
        None, description="workspace context for fetch_log scoping"
    )
    granted_capabilities: list[str] = Field(default_factory=list)


class NebTmRequestModel(BaseModel):
    seq1: str = Field(
        ..., min_length=10, description="Primary primer (>=10 bp, A/C/G/T)"
    )
    seq2: str | None = Field(
        None, description="Optional reverse primer; enables the pair-level Ta"
    )
    prodcode: str = Field("q5-0", description="NEB product code (e.g. q5-0 for Q5)")
    conc_nm: float = Field(250.0, gt=0, description="Primer concentration (nM)")
    workspace_id: str | None = Field(
        None, description="workspace context for fetch_log scoping"
    )
    granted_capabilities: list[str] = Field(default_factory=list)


class NebTmOligoModel(BaseModel):
    tm: float
    gc_fraction: float
    length: int
    seq: str


class NebTmResponseModel(BaseModel):
    prodcode: str
    conc_nm: float
    p1: NebTmOligoModel
    p2: NebTmOligoModel | None = None
    ta: float | None = None
    api_version: str
    notes: list[str]


class NebTmBatchResponseModel(BaseModel):
    results: list[NebTmResponseModel]


def _neb_tm_response(result: Any) -> NebTmResponseModel:
    return NebTmResponseModel(
        prodcode=result.prodcode,
        conc_nm=result.conc_nm,
        p1=NebTmOligoModel(
            tm=result.p1.tm,
            gc_fraction=result.p1.gc_fraction,
            length=result.p1.length,
            seq=result.p1.seq,
        ),
        p2=(
            NebTmOligoModel(
                tm=result.p2.tm,
                gc_fraction=result.p2.gc_fraction,
                length=result.p2.length,
                seq=result.p2.seq,
            )
            if result.p2
            else None
        ),
        ta=result.ta,
        api_version=result.api_version,
        notes=result.notes,
    )


@router.post(
    "/neb/tm",
    response_model=NebTmResponseModel,
    response_model_exclude_none=True,
    summary="NEB Tm calculator (tmapi.neb.com) wrapper",
)
async def post_neb_tm(
    body: NebTmRequestModel,
    x_dnaforge_session: str | None = Header(default=None, alias="X-DNAForge-Session"),
) -> NebTmResponseModel:
    _enforce_session(x_dnaforge_session)
    service = _service_or_raise()
    result = await service.compute_primer_tm(
        body.seq1,
        seq2=body.seq2,
        prodcode=body.prodcode,
        conc_nm=body.conc_nm,
        granted_capabilities=_effective_external_capabilities(
            body.granted_capabilities
        ),
        workspace_id=body.workspace_id,
    )
    return _neb_tm_response(result)


@router.post(
    "/neb/tm/batch",
    response_model=NebTmBatchResponseModel,
    response_model_exclude_none=True,
    summary="NEB Tm calculator batch wrapper",
)
async def post_neb_tm_batch(
    body: NebTmBatchRequestModel,
    x_dnaforge_session: str | None = Header(default=None, alias="X-DNAForge-Session"),
) -> NebTmBatchResponseModel:
    _enforce_session(x_dnaforge_session)
    service = _service_or_raise()
    results = await service.compute_primer_tm_batch(
        body.sequences,
        prodcode=body.prodcode,
        conc_nm=body.conc_nm,
        granted_capabilities=_effective_external_capabilities(
            body.granted_capabilities
        ),
        workspace_id=body.workspace_id,
    )
    return NebTmBatchResponseModel(results=[_neb_tm_response(item) for item in results])
