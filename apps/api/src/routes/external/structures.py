from __future__ import annotations

from typing import Any, Literal

from fastapi import Header, Response, status
from pydantic import BaseModel, Field

from ...external.afdb import AfdbHit
from ...external.contract import Capability, ProviderError
from ...external.providers.rcsb import RCSBEntryNotFound
from ...external.service import CircuitOpen, StructureTooLarge
from .common import (
    _effective_external_capabilities,
    _enforce_session,
    _enforce_session_grant_capabilities,
    _service_or_raise,
)
from .errors import ExternalAPIRouter, _provider_error_http

router = ExternalAPIRouter()


class AfdbValidateRequestModel(BaseModel):
    accession: str = Field(..., description="UniProt primary accession")
    fragment: str = Field("F1", min_length=2, max_length=16, pattern=r"^F[1-9][0-9]*$")
    workspace_id: str | None = Field(None)
    granted_capabilities: list[str] = Field(default_factory=list)


class AfdbValidateResponseModel(BaseModel):
    accession: str | None = None
    mean_plddt: float | None = None
    latest_version: int | None = None
    cif_url: str | None = None
    provider_identity_key: str | None = None
    fragment: str | None = None
    model_id: str | None = None
    exists: bool


class RcsbValidateRequestModel(BaseModel):
    pdb_id: str = Field(..., min_length=4, max_length=10)
    workspace_id: str | None = Field(None, max_length=200)
    granted_capabilities: list[str] = Field(default_factory=list)


class RcsbValidateResponseModel(BaseModel):
    valid: bool
    pdb_id: str | None = None
    metadata: dict[str, Any] = Field(default_factory=dict)
    license: str | None = None
    attribution: str | None = None


class RcsbSequenceSearchRequestModel(BaseModel):
    sequence: str = Field(..., min_length=25, max_length=200_000)
    sequence_type: Literal["protein", "rna", "dna"] = "rna"
    identity_cutoff: float = Field(0.9, ge=0, le=1)
    evalue_cutoff: float = Field(0.1, ge=0)
    size: int = Field(10, ge=1, le=50)
    workspace_id: str | None = Field(None, max_length=200)
    granted_capabilities: list[str] = Field(default_factory=list)


class RcsbSequenceSearchHitModel(BaseModel):
    identifier: str
    pdb_id: str
    entity_id: str | None = None
    score: float | None = None
    sequence_identity: float | None = None
    evalue: float | None = None
    bit_score: float | None = None


class RcsbSequenceSearchResponseModel(BaseModel):
    hits: list[RcsbSequenceSearchHitModel]


class AlphaFoldSummaryRequestModel(BaseModel):
    accession: str = Field(..., min_length=1, max_length=32)
    workspace_id: str | None = Field(None, max_length=200)
    granted_capabilities: list[str] = Field(default_factory=list)


class AlphaFoldSummaryResponseModel(BaseModel):
    valid: bool
    accession: str | None = None
    mean_plddt: float | None = None
    latest_version: int | None = None
    cif_url: str | None = None
    provider_identity_key: str | None = None
    fragment: str | None = None
    model_id: str | None = None
    metadata: dict[str, Any] = Field(default_factory=dict)
    license: str | None = None
    attribution: str | None = None


class StructureBytesRequestModel(BaseModel):
    provider: Literal["rcsb", "alphafold"]
    external_id: str = Field(..., min_length=1, max_length=200)
    format: Literal["mmcif", "pdb"] = "mmcif"
    pdb_id: str | None = Field(None, min_length=4, max_length=10)
    pdb_entity_id: str | None = Field(None, min_length=1, max_length=32)
    label_asym_ids: list[str] = Field(default_factory=list, max_length=100)
    auth_asym_ids: list[str] = Field(default_factory=list, max_length=100)
    assembly_id: str | None = Field(None, min_length=1, max_length=32)
    accession: str | None = Field(None, min_length=1, max_length=32)
    fragment: str | None = Field(None, min_length=1, max_length=16)
    version: str | None = Field(None, min_length=1, max_length=16)
    model_id: str | None = Field(None, min_length=1, max_length=128)
    workspace_id: str | None = Field(None, max_length=200)
    granted_capabilities: list[str] = Field(default_factory=list)


def _alphafold_identity_key_for_hit(hit: AfdbHit) -> str:
    version = f"V{hit.latest_version}" if hit.latest_version is not None else "LATEST"
    base = f"AF:{hit.accession}:{hit.fragment}:{version}"
    return f"{base}:MODEL:{hit.model_id}" if hit.model_id else base


@router.post(
    "/alphafold/validate",
    response_model=AfdbValidateResponseModel,
    summary="AlphaFold DB existence check for the resolver chain",
)
async def post_afdb_validate(
    body: AfdbValidateRequestModel,
    x_dnaforge_session: str | None = Header(default=None, alias="X-DNAForge-Session"),
) -> AfdbValidateResponseModel:
    _enforce_session(x_dnaforge_session)
    service = _service_or_raise()
    hit = await service.validate_afdb_exists(
        body.accession,
        fragment=body.fragment,
        granted_capabilities=_effective_external_capabilities(
            body.granted_capabilities
        ),
        workspace_id=body.workspace_id,
    )
    if hit is None:
        return AfdbValidateResponseModel(
            accession=None,
            mean_plddt=None,
            latest_version=None,
            cif_url=None,
            provider_identity_key=None,
            fragment=None,
            model_id=None,
            exists=False,
        )
    return AfdbValidateResponseModel(
        accession=hit.accession,
        mean_plddt=hit.mean_plddt,
        latest_version=hit.latest_version,
        cif_url=hit.cif_url,
        provider_identity_key=_alphafold_identity_key_for_hit(hit),
        fragment=hit.fragment,
        model_id=hit.model_id,
        exists=True,
    )


@router.post(
    "/rcsb/validate",
    response_model=RcsbValidateResponseModel,
    summary="Validate a PDB id and return RCSB metadata without persisting it",
)
async def post_rcsb_validate(
    body: RcsbValidateRequestModel,
    x_dnaforge_session: str | None = Header(default=None, alias="X-DNAForge-Session"),
) -> RcsbValidateResponseModel:
    _enforce_session(x_dnaforge_session)
    service = _service_or_raise()
    try:
        result = await service.validate_rcsb_entry(
            body.pdb_id,
            granted_capabilities=_effective_external_capabilities(
                body.granted_capabilities
            ),
            workspace_id=body.workspace_id,
        )
    except RCSBEntryNotFound:
        return RcsbValidateResponseModel(valid=False)
    return RcsbValidateResponseModel(
        valid=True,
        pdb_id=(result.metadata.get("pdb_id") or body.pdb_id).upper(),
        metadata=result.metadata,
        license=result.license,
        attribution=result.attribution,
    )


@router.post(
    "/rcsb/sequence-search",
    response_model=RcsbSequenceSearchResponseModel,
    summary="Search RCSB polymer entities by protein, RNA, or DNA sequence",
)
async def post_rcsb_sequence_search(
    body: RcsbSequenceSearchRequestModel,
    x_dnaforge_session: str | None = Header(default=None, alias="X-DNAForge-Session"),
) -> RcsbSequenceSearchResponseModel:
    _enforce_session(x_dnaforge_session)
    service = _service_or_raise()
    hits = await service.search_rcsb_by_sequence(
        body.sequence,
        sequence_type=body.sequence_type,
        granted_capabilities=_effective_external_capabilities(
            body.granted_capabilities
        ),
        workspace_id=body.workspace_id,
        identity_cutoff=body.identity_cutoff,
        evalue_cutoff=body.evalue_cutoff,
        size=body.size,
    )
    return RcsbSequenceSearchResponseModel(
        hits=[
            RcsbSequenceSearchHitModel(
                identifier=hit.identifier,
                pdb_id=hit.pdb_id,
                entity_id=hit.entity_id,
                score=hit.score,
                sequence_identity=hit.sequence_identity,
                evalue=hit.evalue,
                bit_score=hit.bit_score,
            )
            for hit in hits
        ]
    )


@router.post(
    "/alphafold/summary",
    response_model=AlphaFoldSummaryResponseModel,
    summary="Validate an AlphaFold prediction and return summary metadata",
)
async def post_alphafold_summary(
    body: AlphaFoldSummaryRequestModel,
    x_dnaforge_session: str | None = Header(default=None, alias="X-DNAForge-Session"),
) -> AlphaFoldSummaryResponseModel:
    _enforce_session(x_dnaforge_session)
    service = _service_or_raise()
    hit = await service.validate_afdb_exists(
        body.accession,
        granted_capabilities=_effective_external_capabilities(
            body.granted_capabilities
        ),
        workspace_id=body.workspace_id,
    )
    if hit is None:
        return AlphaFoldSummaryResponseModel(valid=False)
    identity_key = _alphafold_identity_key_for_hit(hit)
    return AlphaFoldSummaryResponseModel(
        valid=True,
        accession=hit.accession,
        mean_plddt=hit.mean_plddt,
        latest_version=hit.latest_version,
        cif_url=hit.cif_url,
        provider_identity_key=identity_key,
        fragment=hit.fragment,
        model_id=hit.model_id,
        metadata={
            "mean_plddt": hit.mean_plddt,
            "latest_version": hit.latest_version,
            "cif_url": hit.cif_url,
            "provider_identity_key": identity_key,
            "fragment": hit.fragment,
            "model_id": hit.model_id,
        },
        license="CC-BY-4.0",
        attribution="AlphaFold Protein Structure Database (https://alphafold.ebi.ac.uk)",
    )


@router.post(
    "/structure/bytes",
    summary="Fetch raw structure bytes from a known external provider",
)
async def post_structure_bytes(
    body: StructureBytesRequestModel,
    x_dnaforge_session: str | None = Header(default=None, alias="X-DNAForge-Session"),
) -> Response:
    _enforce_session(x_dnaforge_session)
    service = _service_or_raise()
    try:
        result = await service.fetch_structure_bytes(
            provider=body.provider,
            external_id=body.external_id,
            format=body.format,
            pdb_id=body.pdb_id,
            pdb_entity_id=body.pdb_entity_id,
            label_asym_ids=body.label_asym_ids,
            auth_asym_ids=body.auth_asym_ids,
            assembly_id=body.assembly_id,
            accession=body.accession,
            fragment=body.fragment,
            version=body.version,
            model_id=body.model_id,
            granted_capabilities=_effective_external_capabilities(
                body.granted_capabilities
            ),
            workspace_id=body.workspace_id,
        )
    except ProviderError as exc:
        raise _provider_error_http(
            exc, provider_miss_status=status.HTTP_404_NOT_FOUND
        ) from exc
    headers = {
        "X-External-Provider": result.provider,
        "X-External-Id": result.external_id,
        "X-Served-External-Id": result.served_external_id,
        "X-Structure-Format": result.format,
        "X-Source-Url": result.source_url,
        "X-License": result.license,
        "X-Attribution": result.attribution,
    }
    if result.etag:
        headers["ETag"] = result.etag
    return Response(
        content=result.content, media_type=result.content_type, headers=headers
    )


@router.get(
    "/structure/poster/pdb/{pdb_id}/{poster_kind}",
    summary="Fetch an RCSB static structure poster image",
)
@router.get(
    "/structure/poster/rcsb/{pdb_id}/{poster_kind}",
    summary="Fetch an RCSB static structure poster image",
)
async def get_rcsb_structure_poster(
    pdb_id: str,
    poster_kind: str,
    x_dnaforge_session: str | None = Header(default=None, alias="X-DNAForge-Session"),
) -> Response:
    _enforce_session(x_dnaforge_session)
    required = [Capability.EXTERNAL_FETCH_STRUCTURE.value]
    _enforce_session_grant_capabilities(required)
    service = _service_or_raise()
    try:
        result = await service.fetch_rcsb_poster(
            pdb_id=pdb_id,
            poster_kind=poster_kind,
            granted_capabilities=_effective_external_capabilities(required),
        )
    except (StructureTooLarge, ProviderError, CircuitOpen):
        return Response(status_code=status.HTTP_204_NO_CONTENT)

    headers = {
        "Cache-Control": "public, max-age=86400",
        "X-External-Provider": result.provider,
        "X-External-Id": result.external_id,
        "X-Source-Url": result.source_url,
    }
    if result.etag:
        headers["ETag"] = result.etag
    return Response(
        content=result.content, media_type=result.content_type, headers=headers
    )


@router.get(
    "/structure/poster/alphafold/{accession}/{fragment}/{version}",
    summary="Render an AlphaFold DB cartoon pLDDT structure poster image",
)
async def get_alphafold_structure_poster(
    accession: str,
    fragment: str,
    version: str,
    x_dnaforge_session: str | None = Header(default=None, alias="X-DNAForge-Session"),
) -> Response:
    _enforce_session(x_dnaforge_session)
    required = [Capability.EXTERNAL_FETCH_STRUCTURE.value]
    _enforce_session_grant_capabilities(required)
    service = _service_or_raise()
    try:
        result = await service.fetch_alphafold_poster(
            accession=accession,
            fragment=fragment,
            version=version,
            granted_capabilities=_effective_external_capabilities(required),
        )
    except (StructureTooLarge, ProviderError, CircuitOpen):
        return Response(status_code=status.HTTP_204_NO_CONTENT)

    headers = {
        "Cache-Control": "public, max-age=86400",
        "X-External-Provider": result.provider,
        "X-External-Id": result.external_id,
        "X-Source-Url": result.source_url,
        "X-Poster-Cache-Hit": "true" if result.cache_hit else "false",
    }
    if result.style:
        headers["X-Poster-Style"] = result.style
    if result.render_version:
        headers["X-Poster-Render-Version"] = result.render_version
    if result.etag:
        headers["ETag"] = result.etag
    return Response(
        content=result.content, media_type=result.content_type, headers=headers
    )
