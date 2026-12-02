from __future__ import annotations

import base64
from datetime import UTC, datetime
from typing import Annotated, Any, Literal

from fastapi import Header, HTTPException, status
from pydantic import BaseModel, ConfigDict, Field, model_validator

from ...external.paper_graph import PaperIdentifier, PaperReferenceTrace
from .common import (
    _effective_external_capabilities,
    _enforce_session,
    _require_requested_capabilities,
    _service_or_raise,
)
from .errors import ExternalAPIRouter

router = ExternalAPIRouter()


class PaperSourceRequestModel(BaseModel):
    url: str = Field(..., min_length=1, max_length=2000)
    workspace_id: str | None = Field(None, max_length=200)
    granted_capabilities: list[str] = Field(default_factory=list)


class PaperSourceResponseModel(BaseModel):
    kind: Literal["pdf", "captured_text"]
    original_url: str
    canonical_url: str
    media_type: str
    response_sha256: str
    byte_count: int
    title: str
    captured_at: str
    pdf_base64: str | None = None
    captured_text: str | None = None
    captured_text_sha256: str | None = None


class _StrictPaperGraphModel(BaseModel):
    model_config = ConfigDict(extra="forbid")


class PaperGraphIdentifierModel(_StrictPaperGraphModel):
    scheme: Literal["pmid", "pmcid", "doi"]
    value: str = Field(..., min_length=1, max_length=500)


class PaperGraphSourceModel(_StrictPaperGraphModel):
    kind: Literal["pdf", "captured_text"]
    path: str | None = Field(None, min_length=1, max_length=500)
    title: str | None = Field(None, min_length=1, max_length=200)
    media_type: str | None = Field(None, min_length=1, max_length=200)

    @model_validator(mode="after")
    def require_pdf_path(self) -> PaperGraphSourceModel:
        if self.kind == "pdf" and self.path is None:
            raise ValueError("PDF paper graph sources require a workspace path")
        return self


class PaperGraphPdfRectModel(_StrictPaperGraphModel):
    x: float = Field(..., ge=0.0, le=1.0)
    y: float = Field(..., ge=0.0, le=1.0)
    width: float = Field(..., gt=0.0, le=1.0)
    height: float = Field(..., gt=0.0, le=1.0)


class PaperGraphPdfLocatorModel(_StrictPaperGraphModel):
    kind: Literal["pdf_rects"]
    page: int = Field(..., ge=1)
    rects: list[PaperGraphPdfRectModel] = Field(..., min_length=1, max_length=100)


class PaperGraphTextLocatorModel(_StrictPaperGraphModel):
    kind: Literal["text_span"]
    start: int = Field(..., ge=0)
    end: int = Field(..., ge=1)

    @model_validator(mode="after")
    def require_forward_span(self) -> PaperGraphTextLocatorModel:
        if self.end <= self.start:
            raise ValueError("Text evidence end must be greater than start")
        return self


PaperGraphLocatorModel = Annotated[
    PaperGraphPdfLocatorModel | PaperGraphTextLocatorModel,
    Field(discriminator="kind"),
]
PaperGraphBlockId = Annotated[
    str,
    Field(pattern=r"^(?:p[1-9]\d*-b[1-9]\d*|text-b[1-9]\d*)$"),
]


class PaperGraphEvidenceModel(_StrictPaperGraphModel):
    block_ids: list[PaperGraphBlockId] = Field(..., min_length=1, max_length=100)
    quote: str = Field(..., min_length=1, max_length=50_000)
    locator: PaperGraphLocatorModel


class PaperGraphTraceModel(_StrictPaperGraphModel):
    relationship: Literal["identifies_as", "cites", "uses_method_from", "supplement_to"]
    target: PaperGraphIdentifierModel
    evidence: PaperGraphEvidenceModel


class PaperGraphRecordRequestModel(_StrictPaperGraphModel):
    workspace_id: str = Field(..., min_length=1, max_length=2_000)
    source_sha256: str = Field(..., pattern=r"^(?:sha256:)?[a-f0-9]{64}$")
    source: PaperGraphSourceModel
    traces: list[PaperGraphTraceModel] = Field(..., min_length=1, max_length=100)
    granted_capabilities: list[str] = Field(default_factory=list, max_length=100)


class PaperGraphIdentifierResponseModel(_StrictPaperGraphModel):
    scheme: str
    value: str
    node_id: str


class PaperGraphRecordResponseModel(_StrictPaperGraphModel):
    source_uri: str
    source_sha256: str
    edge_count: int
    identifiers: list[PaperGraphIdentifierResponseModel]
    replayed: bool


class PaperGraphQueryRequestModel(_StrictPaperGraphModel):
    workspace_id: str = Field(..., min_length=1, max_length=2_000)
    source_sha256: str = Field(..., pattern=r"^(?:sha256:)?[a-f0-9]{64}$")
    depth: int = Field(1, ge=1, le=2)
    max_nodes: int = Field(100, ge=1, le=100)
    granted_capabilities: list[str] = Field(default_factory=list, max_length=100)


class PaperGraphNodeResponseModel(_StrictPaperGraphModel):
    id: str
    kind: Literal["paper_source", "publication_identifier"]
    sha256: str | None = None
    source: dict[str, Any] | None = None
    scheme: str | None = None
    value: str | None = None


class PaperGraphEdgeResponseModel(_StrictPaperGraphModel):
    id: str
    source_node_id: str
    target_node_id: str
    relationship: str
    evidence: str
    trace: dict[str, Any]


class PaperGraphQueryResponseModel(_StrictPaperGraphModel):
    source_uri: str
    nodes: list[PaperGraphNodeResponseModel]
    edges: list[PaperGraphEdgeResponseModel]
    truncated: bool


@router.post(
    "/paper/source",
    response_model=PaperSourceResponseModel,
    summary="Capture a bounded public paper URL as exact PDF bytes or readable text",
)
async def post_paper_source(
    body: PaperSourceRequestModel,
    x_dnaforge_session: str | None = Header(default=None, alias="X-DNAForge-Session"),
) -> PaperSourceResponseModel:
    _enforce_session(x_dnaforge_session)
    service = _service_or_raise()
    result = await service.capture_paper_source(
        body.url,
        granted_capabilities=_effective_external_capabilities(
            body.granted_capabilities
        ),
        workspace_id=body.workspace_id,
    )
    return PaperSourceResponseModel(
        kind=result.kind,
        original_url=result.original_url,
        canonical_url=result.canonical_url,
        media_type=result.media_type,
        response_sha256=result.response_sha256,
        byte_count=result.byte_count,
        title=result.title,
        captured_at=datetime.now(UTC).isoformat().replace("+00:00", "Z"),
        pdf_base64=(
            base64.b64encode(result.pdf_bytes).decode("ascii")
            if result.pdf_bytes is not None
            else None
        ),
        captured_text=result.captured_text,
        captured_text_sha256=result.captured_text_sha256,
    )


@router.post(
    "/paper/reference-graph/record",
    response_model=PaperGraphRecordResponseModel,
    summary="Record an exact workspace-scoped paper reference trace batch",
)
async def post_paper_reference_graph_record(
    body: PaperGraphRecordRequestModel,
    x_dnaforge_session: str | None = Header(default=None, alias="X-DNAForge-Session"),
) -> PaperGraphRecordResponseModel:
    _enforce_session(x_dnaforge_session)
    _require_requested_capabilities(
        body.granted_capabilities, ["read-workspace", "create-entity"]
    )
    service = _service_or_raise()
    try:
        result = await service.record_paper_reference_graph(
            workspace_id=body.workspace_id,
            source_sha256=body.source_sha256,
            source_metadata=body.source.model_dump(exclude_none=True),
            traces=[
                PaperReferenceTrace(
                    relationship=trace.relationship,
                    target=PaperIdentifier(
                        scheme=trace.target.scheme,
                        value=trace.target.value,
                    ),
                    metadata=trace.evidence.model_dump(),
                )
                for trace in body.traces
            ],
        )
    except ValueError as exc:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
            detail={
                "error": "invalid_paper_reference_trace",
                "message": str(exc),
            },
        ) from exc
    return PaperGraphRecordResponseModel(
        source_uri=result.source_uri,
        source_sha256=result.source_sha256,
        edge_count=result.edge_count,
        identifiers=[
            PaperGraphIdentifierResponseModel(
                scheme=identifier["scheme"],
                value=identifier["value"],
                node_id=identifier["nodeId"],
            )
            for identifier in result.identifiers
        ],
        replayed=result.replayed,
    )


@router.post(
    "/paper/reference-graph/query",
    response_model=PaperGraphQueryResponseModel,
    summary="Query a bounded workspace-local paper reference graph without network access",
)
async def post_paper_reference_graph_query(
    body: PaperGraphQueryRequestModel,
    x_dnaforge_session: str | None = Header(default=None, alias="X-DNAForge-Session"),
) -> PaperGraphQueryResponseModel:
    _enforce_session(x_dnaforge_session)
    _require_requested_capabilities(body.granted_capabilities, ["read-workspace"])
    service = _service_or_raise()
    try:
        graph = service.query_paper_reference_graph(
            workspace_id=body.workspace_id,
            source_sha256=body.source_sha256,
            depth=body.depth,
            max_nodes=body.max_nodes,
        )
    except ValueError as exc:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
            detail={"error": "invalid_paper_reference_query", "message": str(exc)},
        ) from exc
    return PaperGraphQueryResponseModel(
        source_uri=graph.source_uri,
        nodes=[PaperGraphNodeResponseModel(**node) for node in graph.nodes],
        edges=[
            PaperGraphEdgeResponseModel(
                id=edge["id"],
                source_node_id=edge["from"],
                target_node_id=edge["to"],
                relationship=edge["relationship"],
                evidence=edge["evidence"],
                trace=edge["trace"],
            )
            for edge in graph.edges
        ],
        truncated=graph.truncated,
    )
