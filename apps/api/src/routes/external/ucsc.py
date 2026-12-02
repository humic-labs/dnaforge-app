from __future__ import annotations

import codecs
import json
import sys
from collections import OrderedDict
from collections.abc import AsyncIterator
from typing import Annotated, Any, Literal

from fastapi import Header, HTTPException, Response, status
from fastapi.responses import StreamingResponse
from pydantic import BaseModel, ConfigDict, Field, JsonValue, model_validator

from ...external.contract import Capability, ProviderError
from ...external.providers.ucsc import UcscApiEndpoint, UcscApiPayload
from ...external.remote_range import RemoteRangeSourceError
from .common import (
    _effective_external_capabilities,
    _enforce_session,
    _enforce_session_grant_capabilities,
    _service_or_raise,
)
from .errors import ExternalAPIRouter, _provider_error_http, _remote_range_error_http

router = ExternalAPIRouter()

_UCSC_RESPONSE_CHUNK_BYTES = 64 * 1024
_UCSC_CATALOG_MAX_TRACKS = 150_000
_UCSC_CATALOG_PAYLOADS: OrderedDict[str, tuple[Any, bytes]] = OrderedDict()
_UCSC_CATALOG_PAYLOAD_MAX_ENTRIES = 4


def _effective_ucsc_catalog_max_tracks() -> int:
    pkg = sys.modules.get("src.routes.external")
    if pkg is not None and hasattr(pkg, "_UCSC_CATALOG_MAX_TRACKS"):
        return int(pkg._UCSC_CATALOG_MAX_TRACKS)
    return _UCSC_CATALOG_MAX_TRACKS


class UcscTrackSearchRequestModel(BaseModel):
    genome: str = Field(..., min_length=1, max_length=64)
    query: str = Field("", max_length=200)
    limit: int = Field(50, ge=1, le=200)
    hub_url: str | None = Field(None, max_length=2048)
    workspace_id: str | None = Field(None, max_length=200)
    granted_capabilities: list[str] = Field(default_factory=list)


class UcscTrackAttributeModel(BaseModel):
    key: str
    value: str
    origin: Literal["subgroup", "metadata"]


class UcscTrackSignalScaleModel(BaseModel):
    auto: bool
    minimum: float | None = None
    maximum: float | None = None
    always_zero: bool


class UcscTrackContainerModel(BaseModel):
    track: str
    short_label: str
    long_label: str | None = None
    kind: Literal["composite", "super", "view", "container"]


class UcscTrackModel(BaseModel):
    track: str
    short_label: str
    long_label: str
    group: str | None = None
    track_type: str
    scientific_kind: Literal[
        "transcript",
        "interval",
        "quantitative",
        "peak",
        "repeat",
        "reads",
        "variants",
        "unsupported",
    ]
    format_id: Literal["ucsc-native", "bigbed", "bigwig", "bam", "vcf"]
    big_data_url: str | None = None
    big_data_index: str | None = None
    source_kind: Literal["ucsc-native", "ucsc-hub"]
    hub_url: str | None = None
    parent_track: str | None = None
    parent_parent_track: str | None = None
    catalog_color: str | None = None
    experiment_accession: str | None = None
    file_accession: str | None = None
    container_path: list[UcscTrackContainerModel] = Field(default_factory=list)
    attributes: list[UcscTrackAttributeModel] = Field(default_factory=list)
    signal_scale: UcscTrackSignalScaleModel | None = None


class UcscTrackSearchResponseModel(BaseModel):
    tracks: list[UcscTrackModel]


class UcscCatalogRequestModel(BaseModel):
    genome: str = Field(..., min_length=1, max_length=64)
    hub_url: str | None = Field(None, max_length=2048)
    workspace_id: str | None = Field(None, max_length=200)
    granted_capabilities: list[str] = Field(default_factory=list)


class UcscCatalogResponseModel(BaseModel):
    tracks: list[UcscTrackModel]
    total: int


class UcscTrackRegionRequestModel(BaseModel):
    genome: str = Field(..., min_length=1, max_length=64)
    track: str = Field(..., min_length=1, max_length=200)
    chrom: str | None = Field(None, min_length=1, max_length=100)
    start: int | None = Field(None, ge=0)
    end: int | None = Field(None, gt=0)
    max_items_output: int = Field(10_000, ge=1, le=1_000_000)
    hub_url: str | None = Field(None, max_length=2048)
    workspace_id: str | None = Field(None, max_length=200)
    granted_capabilities: list[str] = Field(default_factory=list)


class UcscTrackRegionResponseModel(BaseModel):
    records: list[dict[str, Any]]
    complete: bool
    items_returned: int
    max_items_output: int
    track_type: str | None = None
    big_data_url: str | None = None


class UcscTrackAdmissionRequestModel(BaseModel):
    genome: str = Field(..., min_length=1, max_length=64)
    track: str = Field(..., min_length=1, max_length=200)
    format_id: Literal["bigwig", "bigbed"]
    probe_chrom: str = Field(..., min_length=1, max_length=100)
    hub_url: str | None = Field(None, max_length=2048)
    workspace_id: str | None = Field(None, max_length=200)
    granted_capabilities: list[str] = Field(default_factory=list)


class UcscTrackAdmissionResponseModel(BaseModel):
    source_uri: str
    source_token: str
    canonical_url_hash: str
    representation_sha256: str = Field(..., pattern=r"^[0-9a-f]{64}$")
    representation_identity_kind: Literal["strong-etag", "content-sha256"]
    format: Literal["bigwig", "bigbed"]
    byte_length: int
    accepts_ranges: Literal[True]
    etag: str | None = None
    last_modified: str | None = None
    expires_in_seconds: int
    provenance_id: str


class _UcscApiRequestModel(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)

    workspace_id: str | None = Field(None, max_length=200)
    granted_capabilities: list[str] = Field(default_factory=list)


UcscMaxItemsOutput = Literal[-1] | Annotated[int, Field(ge=1, le=1_000_000)]


class _UcscMaxItemsApiRequestModel(_UcscApiRequestModel):
    max_items_output: UcscMaxItemsOutput | None = None


class UcscFindGenomeRequestModel(_UcscMaxItemsApiRequestModel):
    q: str = Field(..., min_length=1, max_length=500)
    browser: Literal["mustExist", "mayExist", "notExist"] = "mustExist"
    stats_only: bool = False
    year: int | None = Field(None, ge=1800, le=2200)
    category: Literal["reference", "representative"] | None = None
    status: Literal["reference", "representative"] | None = None
    level: Literal["complete", "chromosome", "scaffold", "contig"] | None = None


class UcscEmptyApiRequestModel(_UcscApiRequestModel):
    pass


class UcscGenarkGenomesRequestModel(_UcscMaxItemsApiRequestModel):
    genome: str | None = Field(None, min_length=1, max_length=200)


class UcscHubGenomesRequestModel(_UcscApiRequestModel):
    hub_url: str = Field(..., min_length=1, max_length=2048)


class UcscFilesRequestModel(_UcscMaxItemsApiRequestModel):
    genome: str = Field(..., min_length=1, max_length=200)
    format: Literal["text"] | None = None


class UcscTracksRequestModel(_UcscApiRequestModel):
    genome: str = Field(..., min_length=1, max_length=200)
    hub_url: str | None = Field(None, min_length=1, max_length=2048)
    track_leaves_only: bool = False


class UcscChromosomesRequestModel(_UcscApiRequestModel):
    genome: str = Field(..., min_length=1, max_length=200)
    hub_url: str | None = Field(None, min_length=1, max_length=2048)
    track: str | None = Field(None, min_length=1, max_length=200)


class UcscSchemaRequestModel(_UcscApiRequestModel):
    genome: str = Field(..., min_length=1, max_length=200)
    track: str = Field(..., min_length=1, max_length=200)
    hub_url: str | None = Field(None, min_length=1, max_length=2048)


class UcscSequenceRequestModel(_UcscApiRequestModel):
    genome: str = Field(..., min_length=1, max_length=200)
    chrom: str = Field(..., min_length=1, max_length=200)
    start: int | None = Field(None, ge=0)
    end: int | None = Field(None, gt=0)
    rev_comp: bool = False
    hub_url: str | None = Field(None, min_length=1, max_length=2048)

    @model_validator(mode="after")
    def validate_interval(self) -> UcscSequenceRequestModel:
        if (self.start is None) != (self.end is None):
            raise ValueError("UCSC start and end must be supplied together")
        if self.start is not None and self.end is not None and self.end <= self.start:
            raise ValueError("UCSC interval must satisfy 0 <= start < end")
        return self


class UcscTrackDataRequestModel(_UcscMaxItemsApiRequestModel):
    genome: str = Field(..., min_length=1, max_length=200)
    track: str = Field(..., min_length=1, max_length=200)
    chrom: str | None = Field(None, min_length=1, max_length=200)
    start: int | None = Field(None, ge=0)
    end: int | None = Field(None, gt=0)
    json_output_arrays: bool = False
    hub_url: str | None = Field(None, min_length=1, max_length=2048)

    @model_validator(mode="after")
    def validate_interval(self) -> UcscTrackDataRequestModel:
        if (self.start is None) != (self.end is None):
            raise ValueError("UCSC start and end must be supplied together")
        if self.start is not None:
            if self.chrom is None:
                raise ValueError("UCSC track intervals require a chromosome")
            if self.end is not None and self.end <= self.start:
                raise ValueError("UCSC interval must satisfy 0 <= start < end")
        return self


class UcscSearchRequestModel(_UcscApiRequestModel):
    search: str = Field(..., min_length=1, max_length=500)
    genome: str = Field(..., min_length=1, max_length=200)
    categories: Literal["helpDocs", "publicHubs", "trackDb"] | None = None


class UcscApiResponseModel(BaseModel):
    endpoint: UcscApiEndpoint
    data: dict[str, JsonValue] | str


def _stream_ucsc_api_envelope(
    endpoint: UcscApiEndpoint,
    payload: UcscApiPayload,
) -> AsyncIterator[bytes]:
    endpoint_json = json.dumps(endpoint.value, separators=(",", ":")).encode("utf-8")
    try:
        yield b'{"endpoint":' + endpoint_json + b',"data":'
        if payload.content_kind == "json":
            while chunk := payload.body.read(_UCSC_RESPONSE_CHUNK_BYTES):
                yield chunk
        else:
            decoder = codecs.getincrementaldecoder("utf-8")()
            yield b'"'
            while chunk := payload.body.read(_UCSC_RESPONSE_CHUNK_BYTES):
                text = decoder.decode(chunk, final=False)
                if text:
                    yield json.dumps(text, ensure_ascii=False)[1:-1].encode("utf-8")
            tail = decoder.decode(b"", final=True)
            if tail:
                yield json.dumps(tail, ensure_ascii=False)[1:-1].encode("utf-8")
            yield b'"'
        yield b"}"
    finally:
        payload.body.close()


def _ucsc_api_params(**values: str | int | bool | None) -> dict[str, str]:
    params: dict[str, str] = {}
    for name, value in values.items():
        if value is None or value is False:
            continue
        params[name] = "1" if value is True else str(value)
    return params


async def _request_ucsc_api(
    endpoint: UcscApiEndpoint,
    body: _UcscApiRequestModel,
    params: dict[str, str],
    session_token: str | None,
) -> Response:
    _enforce_session(session_token)
    _enforce_session_grant_capabilities([Capability.EXTERNAL_FETCH_ANNOTATION.value])
    service = _service_or_raise()
    payload = await service.request_ucsc_api_payload(
        endpoint,
        params=params,
        workspace_id=body.workspace_id,
        granted_capabilities=_effective_external_capabilities(
            body.granted_capabilities
        ),
    )
    return StreamingResponse(
        _stream_ucsc_api_envelope(endpoint, payload),
        media_type="application/json",
        headers={
            "Cache-Control": "private, no-store",
            "X-DNAForge-UCSC-Response-Mode": "bounded-stream",
        },
    )


def _ucsc_track_model(track: Any) -> UcscTrackModel:
    return UcscTrackModel(
        track=track.track,
        short_label=track.short_label,
        long_label=track.long_label,
        group=track.group,
        track_type=track.track_type,
        scientific_kind=track.scientific_kind,
        format_id=track.format_id,
        big_data_url=track.big_data_url,
        big_data_index=track.big_data_index,
        source_kind=track.source_kind,
        hub_url=track.hub_url,
        parent_track=track.parent_track,
        parent_parent_track=track.parent_parent_track,
        catalog_color=track.catalog_color,
        experiment_accession=track.experiment_accession,
        file_accession=track.file_accession,
        container_path=[
            UcscTrackContainerModel(
                track=container.track,
                short_label=container.short_label,
                long_label=container.long_label,
                kind=container.kind,
            )
            for container in track.container_path
        ],
        attributes=[
            UcscTrackAttributeModel(
                key=attribute.key,
                value=attribute.value,
                origin=attribute.origin,
            )
            for attribute in track.attributes
        ],
        signal_scale=(
            UcscTrackSignalScaleModel(
                auto=track.signal_scale.auto,
                minimum=track.signal_scale.minimum,
                maximum=track.signal_scale.maximum,
                always_zero=track.signal_scale.always_zero,
            )
            if track.signal_scale
            else None
        ),
    )


@router.post(
    "/ucsc/api/findGenome",
    response_model=UcscApiResponseModel,
    summary="Call UCSC findGenome",
)
async def post_ucsc_find_genome(
    body: UcscFindGenomeRequestModel,
    x_dnaforge_session: str | None = Header(default=None, alias="X-DNAForge-Session"),
) -> UcscApiResponseModel:
    return await _request_ucsc_api(
        UcscApiEndpoint.FIND_GENOME,
        body,
        _ucsc_api_params(
            q=body.q,
            browser=body.browser,
            statsOnly=body.stats_only,
            year=body.year,
            category=body.category,
            status=body.status,
            level=body.level,
            maxItemsOutput=body.max_items_output,
        ),
        x_dnaforge_session,
    )


@router.post(
    "/ucsc/api/list/publicHubs",
    response_model=UcscApiResponseModel,
    summary="Call UCSC list/publicHubs",
)
async def post_ucsc_public_hubs(
    body: UcscEmptyApiRequestModel,
    x_dnaforge_session: str | None = Header(default=None, alias="X-DNAForge-Session"),
) -> UcscApiResponseModel:
    return await _request_ucsc_api(
        UcscApiEndpoint.LIST_PUBLIC_HUBS, body, {}, x_dnaforge_session
    )


@router.post(
    "/ucsc/api/list/ucscGenomes",
    response_model=UcscApiResponseModel,
    summary="Call UCSC list/ucscGenomes",
)
async def post_ucsc_ucsc_genomes(
    body: UcscEmptyApiRequestModel,
    x_dnaforge_session: str | None = Header(default=None, alias="X-DNAForge-Session"),
) -> UcscApiResponseModel:
    return await _request_ucsc_api(
        UcscApiEndpoint.LIST_UCSC_GENOMES, body, {}, x_dnaforge_session
    )


@router.post(
    "/ucsc/api/list/genarkGenomes",
    response_model=UcscApiResponseModel,
    summary="Call UCSC list/genarkGenomes",
)
async def post_ucsc_genark_genomes(
    body: UcscGenarkGenomesRequestModel,
    x_dnaforge_session: str | None = Header(default=None, alias="X-DNAForge-Session"),
) -> UcscApiResponseModel:
    return await _request_ucsc_api(
        UcscApiEndpoint.LIST_GENARK_GENOMES,
        body,
        _ucsc_api_params(
            genome=body.genome,
            maxItemsOutput=body.max_items_output,
        ),
        x_dnaforge_session,
    )


@router.post(
    "/ucsc/api/list/hubGenomes",
    response_model=UcscApiResponseModel,
    summary="Call UCSC list/hubGenomes",
)
async def post_ucsc_hub_genomes(
    body: UcscHubGenomesRequestModel,
    x_dnaforge_session: str | None = Header(default=None, alias="X-DNAForge-Session"),
) -> UcscApiResponseModel:
    return await _request_ucsc_api(
        UcscApiEndpoint.LIST_HUB_GENOMES,
        body,
        _ucsc_api_params(hubUrl=body.hub_url),
        x_dnaforge_session,
    )


@router.post(
    "/ucsc/api/list/files",
    response_model=UcscApiResponseModel,
    summary="Call UCSC list/files",
)
async def post_ucsc_files(
    body: UcscFilesRequestModel,
    x_dnaforge_session: str | None = Header(default=None, alias="X-DNAForge-Session"),
) -> UcscApiResponseModel:
    return await _request_ucsc_api(
        UcscApiEndpoint.LIST_FILES,
        body,
        _ucsc_api_params(
            genome=body.genome,
            format=body.format,
            maxItemsOutput=body.max_items_output,
        ),
        x_dnaforge_session,
    )


@router.post(
    "/ucsc/api/list/tracks",
    response_model=UcscApiResponseModel,
    summary="Call UCSC list/tracks",
)
async def post_ucsc_tracks(
    body: UcscTracksRequestModel,
    x_dnaforge_session: str | None = Header(default=None, alias="X-DNAForge-Session"),
) -> UcscApiResponseModel:
    return await _request_ucsc_api(
        UcscApiEndpoint.LIST_TRACKS,
        body,
        _ucsc_api_params(
            genome=body.genome,
            hubUrl=body.hub_url,
            trackLeavesOnly=body.track_leaves_only,
        ),
        x_dnaforge_session,
    )


@router.post(
    "/ucsc/api/list/chromosomes",
    response_model=UcscApiResponseModel,
    summary="Call UCSC list/chromosomes",
)
async def post_ucsc_chromosomes(
    body: UcscChromosomesRequestModel,
    x_dnaforge_session: str | None = Header(default=None, alias="X-DNAForge-Session"),
) -> UcscApiResponseModel:
    return await _request_ucsc_api(
        UcscApiEndpoint.LIST_CHROMOSOMES,
        body,
        _ucsc_api_params(
            genome=body.genome,
            hubUrl=body.hub_url,
            track=body.track,
        ),
        x_dnaforge_session,
    )


@router.post(
    "/ucsc/api/list/schema",
    response_model=UcscApiResponseModel,
    summary="Call UCSC list/schema",
)
async def post_ucsc_schema(
    body: UcscSchemaRequestModel,
    x_dnaforge_session: str | None = Header(default=None, alias="X-DNAForge-Session"),
) -> UcscApiResponseModel:
    return await _request_ucsc_api(
        UcscApiEndpoint.LIST_SCHEMA,
        body,
        _ucsc_api_params(
            genome=body.genome,
            track=body.track,
            hubUrl=body.hub_url,
        ),
        x_dnaforge_session,
    )


@router.post(
    "/ucsc/api/getData/sequence",
    response_model=UcscApiResponseModel,
    summary="Call UCSC getData/sequence",
)
async def post_ucsc_sequence(
    body: UcscSequenceRequestModel,
    x_dnaforge_session: str | None = Header(default=None, alias="X-DNAForge-Session"),
) -> UcscApiResponseModel:
    return await _request_ucsc_api(
        UcscApiEndpoint.GET_SEQUENCE,
        body,
        _ucsc_api_params(
            genome=body.genome,
            chrom=body.chrom,
            start=body.start,
            end=body.end,
            revComp=body.rev_comp,
            hubUrl=body.hub_url,
        ),
        x_dnaforge_session,
    )


@router.post(
    "/ucsc/api/getData/track",
    response_model=UcscApiResponseModel,
    summary="Call UCSC getData/track",
)
async def post_ucsc_track_data(
    body: UcscTrackDataRequestModel,
    x_dnaforge_session: str | None = Header(default=None, alias="X-DNAForge-Session"),
) -> UcscApiResponseModel:
    return await _request_ucsc_api(
        UcscApiEndpoint.GET_TRACK,
        body,
        _ucsc_api_params(
            genome=body.genome,
            track=body.track,
            chrom=body.chrom,
            start=body.start,
            end=body.end,
            maxItemsOutput=body.max_items_output,
            jsonOutputArrays=body.json_output_arrays,
            hubUrl=body.hub_url,
        ),
        x_dnaforge_session,
    )


@router.post(
    "/ucsc/api/search",
    response_model=UcscApiResponseModel,
    summary="Call UCSC search",
)
async def post_ucsc_search(
    body: UcscSearchRequestModel,
    x_dnaforge_session: str | None = Header(default=None, alias="X-DNAForge-Session"),
) -> UcscApiResponseModel:
    return await _request_ucsc_api(
        UcscApiEndpoint.SEARCH,
        body,
        _ucsc_api_params(
            search=body.search,
            genome=body.genome,
            categories=body.categories,
        ),
        x_dnaforge_session,
    )


@router.post(
    "/ucsc/tracks/search",
    response_model=UcscTrackSearchResponseModel,
    summary="Search the official UCSC track catalog for an assembly",
)
async def post_ucsc_track_search(
    body: UcscTrackSearchRequestModel,
    x_dnaforge_session: str | None = Header(default=None, alias="X-DNAForge-Session"),
) -> UcscTrackSearchResponseModel:
    _enforce_session(x_dnaforge_session)
    _enforce_session_grant_capabilities([Capability.EXTERNAL_FETCH_ANNOTATION.value])
    service = _service_or_raise()
    tracks = await service.search_ucsc_tracks(
        body.genome,
        body.query,
        limit=body.limit,
        granted_capabilities=_effective_external_capabilities(
            body.granted_capabilities
        ),
        workspace_id=body.workspace_id,
        hub_url=body.hub_url,
    )
    return UcscTrackSearchResponseModel(
        tracks=[_ucsc_track_model(track) for track in tracks]
    )


@router.post(
    "/ucsc/tracks/catalog",
    response_model=UcscCatalogResponseModel,
    response_class=Response,
    summary="Read an assembly's whole renderable UCSC track catalog",
)
async def post_ucsc_catalog(
    body: UcscCatalogRequestModel,
    x_dnaforge_session: str | None = Header(default=None, alias="X-DNAForge-Session"),
) -> Response:
    _enforce_session(x_dnaforge_session)
    _enforce_session_grant_capabilities([Capability.EXTERNAL_FETCH_ANNOTATION.value])
    service = _service_or_raise()
    tracks = await service.list_ucsc_catalog(
        body.genome,
        granted_capabilities=_effective_external_capabilities(
            body.granted_capabilities
        ),
        workspace_id=body.workspace_id,
        hub_url=body.hub_url,
    )
    max_tracks = _effective_ucsc_catalog_max_tracks()
    if len(tracks) > max_tracks:
        raise HTTPException(
            status_code=status.HTTP_413_CONTENT_TOO_LARGE,
            detail={
                "error": "catalog_too_large",
                "message": (
                    f"catalog holds {len(tracks)} tracks, above the "
                    f"{max_tracks} that may be served whole"
                ),
                "total": len(tracks),
                "limit": max_tracks,
            },
        )
    cache_key = f"{body.genome}\u0000{body.hub_url or ''}"
    cached = _UCSC_CATALOG_PAYLOADS.get(cache_key)
    if cached is not None and cached[0] is tracks:
        _UCSC_CATALOG_PAYLOADS.move_to_end(cache_key)
        return Response(content=cached[1], media_type="application/json")

    models = [_ucsc_track_model(track) for track in tracks]
    payload = UcscCatalogResponseModel(tracks=models, total=len(models))
    encoded = payload.model_dump_json().encode("utf-8")
    _UCSC_CATALOG_PAYLOADS[cache_key] = (tracks, encoded)
    _UCSC_CATALOG_PAYLOADS.move_to_end(cache_key)
    while len(_UCSC_CATALOG_PAYLOADS) > _UCSC_CATALOG_PAYLOAD_MAX_ENTRIES:
        _UCSC_CATALOG_PAYLOADS.popitem(last=False)
    return Response(content=encoded, media_type="application/json")


@router.post(
    "/ucsc/tracks/region",
    response_model=UcscTrackRegionResponseModel,
    summary="Fetch a UCSC interval or bounded whole-track snapshot",
)
async def post_ucsc_track_region(
    body: UcscTrackRegionRequestModel,
    x_dnaforge_session: str | None = Header(default=None, alias="X-DNAForge-Session"),
) -> UcscTrackRegionResponseModel:
    _enforce_session(x_dnaforge_session)
    _enforce_session_grant_capabilities([Capability.EXTERNAL_FETCH_ANNOTATION.value])
    coordinates = (body.chrom, body.start, body.end)
    if any(value is None for value in coordinates) and not all(
        value is None for value in coordinates
    ):
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
            detail={
                "error": "invalid_request",
                "message": "UCSC chromosome, start, and end must be supplied together",
            },
        )
    if body.start is not None and body.end is not None and body.end <= body.start:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
            detail={
                "error": "invalid_request",
                "message": "UCSC interval must satisfy start < end",
            },
        )
    service = _service_or_raise()
    result = await service.fetch_ucsc_track_region(
        genome=body.genome,
        track=body.track,
        chrom=body.chrom,
        start=body.start,
        end=body.end,
        max_items_output=body.max_items_output,
        granted_capabilities=_effective_external_capabilities(
            body.granted_capabilities
        ),
        workspace_id=body.workspace_id,
        hub_url=body.hub_url,
    )
    return UcscTrackRegionResponseModel(
        records=result.records,
        complete=result.complete,
        items_returned=result.items_returned,
        max_items_output=result.max_items_output,
        track_type=result.track_type,
        big_data_url=result.big_data_url,
    )


@router.post(
    "/ucsc/tracks/admit",
    response_model=UcscTrackAdmissionResponseModel,
    summary="Admit an indexed UCSC BigWig or BigBed source",
)
async def post_ucsc_track_admission(
    body: UcscTrackAdmissionRequestModel,
    x_dnaforge_session: str | None = Header(default=None, alias="X-DNAForge-Session"),
) -> UcscTrackAdmissionResponseModel:
    _enforce_session(x_dnaforge_session)
    _enforce_session_grant_capabilities([Capability.EXTERNAL_FETCH_ANNOTATION.value])
    service = _service_or_raise()
    try:
        result = await service.admit_ucsc_track(
            genome=body.genome,
            track=body.track,
            format_id=body.format_id,
            probe_chrom=body.probe_chrom,
            hub_url=body.hub_url,
            workspace_id=body.workspace_id,
            granted_capabilities=_effective_external_capabilities(
                body.granted_capabilities
            ),
        )
    except ProviderError as exc:
        raise _provider_error_http(
            exc, provider_miss_status=status.HTTP_404_NOT_FOUND
        ) from exc
    except RemoteRangeSourceError as exc:
        raise _remote_range_error_http("source_not_admitted", exc) from exc
    grant = result.grant
    return UcscTrackAdmissionResponseModel(
        source_uri=result.source_uri,
        source_token=grant.source_token,
        canonical_url_hash=grant.canonical_url_hash,
        representation_sha256=result.representation_sha256,
        representation_identity_kind=result.representation_identity_kind,
        format=grant.format,
        byte_length=grant.byte_length,
        accepts_ranges=grant.accepts_ranges,
        etag=grant.etag,
        last_modified=grant.last_modified,
        expires_in_seconds=grant.expires_in_seconds,
        provenance_id=grant.provenance_id,
    )
