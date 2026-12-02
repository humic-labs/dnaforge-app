from __future__ import annotations

from typing import Any, Literal

from fastapi import Header
from pydantic import BaseModel, Field

from ...external.contract import ProviderError
from .common import (
    _effective_external_capabilities,
    _enforce_session,
    _service_or_raise,
)
from .errors import ExternalAPIRouter

router = ExternalAPIRouter()


class UniProtSearchRequestModel(BaseModel):
    query: str = Field(..., description="UniProt search query, raw")
    size: int = Field(1, ge=1, le=10, description="max hits to return")
    workspace_id: str | None = Field(
        None, description="workspace context for fetch_log scoping"
    )
    granted_capabilities: list[str] = Field(default_factory=list)
    include_sequence: bool = Field(
        False,
        description=(
            "When true, include the UniProt canonical sequence and organism "
            "metadata for strict renderer-side sequence-overlap validation."
        ),
    )


class UniProtSearchHitModel(BaseModel):
    accession: str
    reviewed: bool
    sequence: str | None = None
    taxon_id: int | None = None
    organism: str | None = None


class UniProtSearchResponseModel(BaseModel):
    hits: list[UniProtSearchHitModel]


class UniProtBySequenceRequestModel(BaseModel):
    sequence: str = Field(
        ...,
        min_length=1,
        max_length=200_000,
        description="Protein single-letter codes; trailing stop optional",
    )
    canonical_form_hint: Literal["waypoint-protein-v2"] | None = Field(
        None,
        description=(
            "Renderer-declared canonicalization contract. The sidecar still "
            "canonicalizes authoritatively before provider lookup."
        ),
    )
    workspace_id: str | None = Field(
        None,
        max_length=200,
        description="Workspace context for fetch_log scoping",
    )
    granted_capabilities: list[str] = Field(default_factory=list)
    size: int = Field(10, ge=1, le=50)


class PdbXrefModel(BaseModel):
    pdb_id: str
    method: str | None = None
    resolution: float | None = None
    chains: list[str] = Field(default_factory=list)
    raw_properties: dict[str, str] = Field(default_factory=dict)


class QueryIdentityEvidenceModel(BaseModel):
    kind: Literal["internal_stop", "non_standard_residue", "protein_invalid_residue"]
    residue: str | None = None


class QueryIdentityModel(BaseModel):
    kind: Literal["protein_sequence"]
    normalized_length: int
    checksum_md5: str
    checksum_sha256: str
    canonical_form: Literal["waypoint-protein-v2"]
    canonical_lookup_sequence: str
    canonical_form_applied: bool = True
    ineligible: bool = False
    ineligible_reason: str | None = None
    evidence: list[QueryIdentityEvidenceModel] = Field(default_factory=list)


class MatchEvidenceModel(BaseModel):
    kind: Literal["exact_sequence_checksum", "xref", "id_mapping", "name_search"]
    checksum_md5: str | None = None
    sequence_identity: float | None = None
    taxon_id: int | None = None
    organism: str | None = None
    rank: int
    rank_reasons: list[str] = Field(default_factory=list)


class UniProtBySequenceHitModel(BaseModel):
    accession: str
    reviewed: bool
    match_evidence: MatchEvidenceModel
    pdb_ids: list[str] = Field(default_factory=list)
    pdb_xrefs: list[PdbXrefModel] = Field(default_factory=list)


class UniProtBySequenceResponseModel(BaseModel):
    md5: str
    hits: list[UniProtBySequenceHitModel]
    query_identity: QueryIdentityModel


class UniProtSummaryRequestModel(BaseModel):
    accession: str = Field(..., min_length=1, max_length=32)
    workspace_id: str | None = Field(None, max_length=200)
    granted_capabilities: list[str] = Field(default_factory=list)


class UniProtSummaryResponseModel(BaseModel):
    valid: bool
    accession: str | None = None
    metadata: dict[str, Any] = Field(default_factory=dict)
    license: str | None = None
    attribution: str | None = None


@router.post(
    "/uniprot/search",
    response_model=UniProtSearchResponseModel,
    response_model_exclude_none=True,
    summary="UniProt /uniprotkb/search wrapper for the resolver chain",
)
async def post_uniprot_search(
    body: UniProtSearchRequestModel,
    x_dnaforge_session: str | None = Header(default=None, alias="X-DNAForge-Session"),
) -> UniProtSearchResponseModel:
    _enforce_session(x_dnaforge_session)
    service = _service_or_raise()
    hits = await service.search_uniprot(
        body.query,
        granted_capabilities=_effective_external_capabilities(
            body.granted_capabilities
        ),
        workspace_id=body.workspace_id,
        size=body.size,
        include_sequence=body.include_sequence,
    )
    return UniProtSearchResponseModel(
        hits=[
            UniProtSearchHitModel(
                accession=h.accession,
                reviewed=h.reviewed,
                sequence=h.sequence,
                taxon_id=h.taxon_id,
                organism=h.organism,
            )
            for h in hits
        ]
    )


@router.post(
    "/uniprot/by-sequence",
    response_model=UniProtBySequenceResponseModel,
    summary="Look up UniProt entries by exact protein-sequence MD5 match",
)
async def post_uniprot_by_sequence(
    body: UniProtBySequenceRequestModel,
    x_dnaforge_session: str | None = Header(default=None, alias="X-DNAForge-Session"),
) -> UniProtBySequenceResponseModel:
    _enforce_session(x_dnaforge_session)
    service = _service_or_raise()
    query_identity, hits = await service.search_uniprot_by_sequence(
        body.sequence,
        granted_capabilities=_effective_external_capabilities(
            body.granted_capabilities
        ),
        workspace_id=body.workspace_id,
        size=body.size,
    )
    return UniProtBySequenceResponseModel(
        md5=query_identity.checksum_md5,
        query_identity=QueryIdentityModel(
            kind="protein_sequence",
            normalized_length=query_identity.normalized_length,
            checksum_md5=query_identity.checksum_md5,
            checksum_sha256=query_identity.checksum_sha256,
            canonical_form="waypoint-protein-v2",
            canonical_lookup_sequence=query_identity.canonical_lookup_sequence,
            canonical_form_applied=query_identity.canonical_form_applied,
            ineligible=query_identity.ineligible,
            ineligible_reason=query_identity.ineligible_reason,
            evidence=[
                QueryIdentityEvidenceModel(kind=evidence.kind, residue=evidence.residue)
                for evidence in query_identity.evidence
            ],
        ),
        hits=[
            UniProtBySequenceHitModel(
                accession=h.accession,
                reviewed=h.reviewed,
                match_evidence=MatchEvidenceModel(
                    kind="exact_sequence_checksum",
                    checksum_md5=query_identity.checksum_md5,
                    sequence_identity=1.0,
                    rank=index,
                    rank_reasons=[
                        "checksum_match",
                        "reviewed" if h.reviewed else "unreviewed",
                    ],
                ),
                pdb_ids=list(h.pdb_ids),
                pdb_xrefs=[
                    PdbXrefModel(
                        pdb_id=xref.pdb_id,
                        method=xref.method,
                        resolution=xref.resolution,
                        chains=list(xref.chains),
                        raw_properties=xref.raw_properties,
                    )
                    for xref in h.pdb_xrefs
                ],
            )
            for index, h in enumerate(hits)
        ],
    )


@router.post(
    "/uniprot/summary",
    response_model=UniProtSummaryResponseModel,
    summary="Return lightweight UniProt metadata without persisting it",
)
async def post_uniprot_summary(
    body: UniProtSummaryRequestModel,
    x_dnaforge_session: str | None = Header(default=None, alias="X-DNAForge-Session"),
) -> UniProtSummaryResponseModel:
    _enforce_session(x_dnaforge_session)
    service = _service_or_raise()
    try:
        result = await service.summarize_uniprot_entry(
            body.accession,
            granted_capabilities=_effective_external_capabilities(
                body.granted_capabilities
            ),
            workspace_id=body.workspace_id,
        )
    except ProviderError as exc:
        if exc.status_code == 404:
            return UniProtSummaryResponseModel(valid=False)
        raise
    return UniProtSummaryResponseModel(
        valid=True,
        accession=(result.metadata.get("accession") or body.accession).upper(),
        metadata=result.metadata,
        license=result.license,
        attribution=result.attribution,
    )
