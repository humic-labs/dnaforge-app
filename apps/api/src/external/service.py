from __future__ import annotations

import asyncio
import hashlib
import logging
import os
import time
from collections.abc import Awaitable, Callable, Mapping, Sequence
from typing import Any, Literal, TypeVar
from urllib.parse import quote, urlsplit

import httpx

from ..concurrency.renderer_bridge import RENDERER_PROVIDER_TOOL_NAMES
from ..control_plane.store import ControlPlaneStore
from .afdb import AfdbHit
from .async_single_flight import AsyncSingleFlight
from .contract import (
    Capability,
    ExternalProvider,
    FetchOptions,
    FetchResult,
    ParsedId,
    ProviderError,
    ProviderHttpError,
    ProviderRateLimitError,
    ProviderTimeoutError,
    Xref,
)
from .credential_broker import (
    CredentialBroker,
    CredentialDescriptor,
    CredentialKind,
)
from .htsget import (
    HtsgetPreparedSource,
    HtsgetRegionSnapshot,
    HtsgetService,
    HtsgetSession,
)
from .origin_control import OriginHealthSnapshot, RequestPriority
from .paged_block_store import PagedStoreStats
from .paper_graph import (
    PaperReferenceGraph,
    PaperReferenceRecordResult,
    PaperReferenceTrace,
)
from .persistent_track_cache import PersistentTrackCache
from .providers.jev import DiscoveryCandidate
from .providers.neb_tm import NebTmResult
from .providers.paper_source import PaperSourceResult
from .providers.ucsc import (
    UcscApiEndpoint,
    UcscApiPayload,
    UcscCatalogLeaf,
    UcscRegionResult,
)
from .providers.uniprot import UniProtSearchHit
from .public_http import PublicHttpBoundary, PublicHttpBoundaryError
from .public_http import Resolver as PublicHttpResolver
from .remote_range import (
    RemoteIndexedFormat,
    RemoteRangeGrant,
    RemoteRangeMaterialization,
    RemoteRangeRead,
    RemoteRangeService,
    Resolver,
)
from .replica_router import ReplicaStats
from .resilience import (
    DEFAULT_RATE_LIMIT_BURST,
    DEFAULT_RATE_LIMIT_PER_S,
    _backoff_wait,
    _CircuitBreaker,
    _is_non_retryable_client_error,
    _is_provider_contract_error,
    _should_record_breaker_failure,
    _TokenBucket,
)
from .service_jev import JevDomainService
from .service_neb import NebDomainService
from .service_paper import PaperDomainService
from .service_rcsb import RcsbDomainService
from .service_runtime import ExternalServiceRuntime
from .service_structure import StructureDomainService
from .service_types import (
    _ANNOTATION_REQUIRED,
    CapabilityDenied,
    CircuitOpen,
    FetchRequest,
    FetchResponse,
    ProteinQueryEvidence,
    ProteinQueryIdentity,
    RcsbSequenceSearchHit,
    SequenceBytesResponse,
    SequenceTooLarge,
    ServiceError,
    StructureBytesResponse,
    StructurePosterResponse,
    StructureTooLarge,
    UnknownProvider,
)
from .service_ucsc import UcscDomainService, UcscTrackAdmissionResult
from .service_uniprot import UniProtDomainService
from .structure_identity import CanonicalStructureIdentity

UCSC_REMOTE_RANGE_HOSTS = frozenset(
    {
        "hgdownload.soe.ucsc.edu",
        "hgdownload-euro.soe.ucsc.edu",
        "encode-public.s3.amazonaws.com",
    }
)

__all__ = [
    "ExternalResourcesService",
    "ExternalServiceRuntime",
    "JevDomainService",
    "NebDomainService",
    "PaperDomainService",
    "RcsbDomainService",
    "StructureDomainService",
    "UcscDomainService",
    "UcscTrackAdmissionResult",
    "UniProtDomainService",
    "FetchRequest",
    "FetchResponse",
    "SequenceBytesResponse",
    "StructureBytesResponse",
    "StructurePosterResponse",
    "RcsbSequenceSearchHit",
    "ProteinQueryEvidence",
    "ProteinQueryIdentity",
    "CanonicalStructureIdentity",
    "ServiceError",
    "CapabilityDenied",
    "UnknownProvider",
    "CircuitOpen",
    "StructureTooLarge",
    "SequenceTooLarge",
]

logger = logging.getLogger(__name__)


DEFAULT_SEQUENCE_MAX_BYTES = 100_000_000
_DEFAULT_INDEXED_TRACK_RANGE_CACHE_BYTES = 1024 * 1024 * 1024
_INDEXED_TRACK_CACHE_REPAIR_STARTUP_DELAY_S = 15.0


_TARGET_PROVIDER_ALIASES = {
    "pdb": "rcsb",
}


def _object_locator_part(value: str | None, label: str) -> str:
    if not isinstance(value, str) or not value.strip() or len(value.strip()) > 4096:
        raise ValueError(f"The {label} is invalid")
    normalized = value.strip()
    if "\\" in normalized or any(part == ".." for part in normalized.split("/")):
        raise ValueError(f"The {label} is invalid")
    return normalized


def _cloud_bucket(value: str | None) -> str:
    bucket = _object_locator_part(value, "object-storage bucket")
    if len(bucket) > 222 or not all(
        character.isalnum() or character in {".", "_", "-"} for character in bucket
    ):
        raise ValueError("The object-storage bucket is invalid")
    return bucket


def _s3_object_url(bucket: str | None, key: str | None, region: str | None) -> str:
    normalized_region = (region or "us-east-1").strip().lower()
    if (
        not normalized_region
        or len(normalized_region) > 63
        or not normalized_region[0].isalnum()
        or not all(
            character.isalnum() or character == "-" for character in normalized_region
        )
    ):
        raise ValueError("The S3 region is invalid")
    normalized_bucket = _cloud_bucket(bucket)
    normalized_key = _object_locator_part(key, "S3 object key")
    return (
        f"https://s3.{normalized_region}.amazonaws.com/"
        f"{quote(normalized_bucket, safe='-_.~')}/{quote(normalized_key, safe='/-_.~')}"
    )


def _gcs_object_url(bucket: str | None, object_key: str | None) -> str:
    normalized_bucket = _cloud_bucket(bucket)
    normalized_key = _object_locator_part(object_key, "GCS object name")
    return (
        "https://storage.googleapis.com/"
        f"{quote(normalized_bucket, safe='-_.~')}/{quote(normalized_key, safe='/-_.~')}"
    )


def _canonical_target_provider(target_provider: str | None) -> str | None:
    if target_provider is None:
        return None
    return _TARGET_PROVIDER_ALIASES.get(target_provider, target_provider)


def _persistent_track_cache_from_env() -> PersistentTrackCache | None:
    root = os.environ.get("WAYPOINT_INDEXED_TRACK_RANGE_CACHE_DIR", "").strip()
    if not root:
        return None
    raw_budget = os.environ.get(
        "WAYPOINT_INDEXED_TRACK_RANGE_CACHE_BYTES",
        str(_DEFAULT_INDEXED_TRACK_RANGE_CACHE_BYTES),
    ).strip()
    try:
        budget = int(raw_budget)
        if budget < 1:
            raise ValueError
    except ValueError:
        logger.warning(
            "Disabling indexed-track range cache: invalid byte budget %r", raw_budget
        )
        return None
    return PersistentTrackCache(root, max_bytes=budget)


OperationResult = TypeVar("OperationResult")


class _ServiceRuntimeAdapter:
    def __init__(self, host: ExternalResourcesService) -> None:
        self._host = host

    @property
    def store(self) -> ControlPlaneStore:
        return self._host._store

    @property
    def client(self) -> httpx.AsyncClient:
        return self._host._client

    @property
    def public_http(self) -> PublicHttpBoundary:
        return self._host._public_http

    @property
    def providers(self) -> dict[str, ExternalProvider]:
        return self._host._providers

    @property
    def remote_range(self) -> RemoteRangeService:
        return self._host._remote_range

    @property
    def persistent_track_cache(self) -> PersistentTrackCache | None:
        return self._host._persistent_track_cache

    @property
    def ucsc_snapshot_single_flight(
        self,
    ) -> AsyncSingleFlight[str, UcscRegionResult]:
        return self._host._ucsc_snapshot_single_flight

    def bucket_for(self, origin: str) -> _TokenBucket:
        return self._host._bucket_for(origin)

    def breaker_for(self, origin: str) -> _CircuitBreaker:
        return self._host._breaker_for(origin)

    def check_capabilities(
        self,
        provider: ExternalProvider,
        granted: list[str],
    ) -> None:
        self._host._check_capabilities(provider, granted)

    def check_required_capabilities(
        self,
        required_capabilities: list[str],
        granted: list[str],
    ) -> None:
        self._host._check_required_capabilities(required_capabilities, granted)

    def run_through_resilience(
        self,
        provider: ExternalProvider,
        opts: FetchOptions,
        operation: Callable[[], Awaitable[OperationResult]],
    ) -> Awaitable[OperationResult]:
        return self._host._run_through_resilience(provider, opts, operation)

    def log_thin_call(
        self,
        *,
        provider: ExternalProvider | None,
        endpoint: str,
        granted: list[str],
        workspace_id: str | None,
        latency_ms: int,
        status_code: int | None = None,
        exc: Exception | None = None,
        provider_id: str | None = None,
        required_capabilities: list[str] | None = None,
        bytes_received: int | None = None,
        method: str = "GET",
    ) -> None:
        self._host._log_thin_call(
            provider=provider,
            endpoint=endpoint,
            granted=granted,
            workspace_id=workspace_id,
            latency_ms=latency_ms,
            status_code=status_code,
            exc=exc,
            provider_id=provider_id,
            required_capabilities=required_capabilities,
            bytes_received=bytes_received,
            method=method,
        )


class ExternalResourcesService:
    def __init__(
        self,
        store: ControlPlaneStore,
        *,
        client: httpx.AsyncClient | None = None,
        rate_limit_per_s: float = DEFAULT_RATE_LIMIT_PER_S,
        rate_limit_burst: float = DEFAULT_RATE_LIMIT_BURST,
        remote_range_allowed_hosts: frozenset[str] = UCSC_REMOTE_RANGE_HOSTS,
        remote_range_resolver: Resolver | None = None,
        public_http_resolver: PublicHttpResolver | None = None,
    ) -> None:
        self._store = store
        self._client = client or httpx.AsyncClient()
        self._owns_client = client is None
        self._providers: dict[str, ExternalProvider] = {}
        self._rate_limit_per_s = rate_limit_per_s
        self._rate_limit_burst = rate_limit_burst
        self._buckets: dict[str, _TokenBucket] = {}
        self._breakers: dict[str, _CircuitBreaker] = {}
        self._persistent_track_cache = _persistent_track_cache_from_env()
        self._cache_maintenance_task: asyncio.Task[None] | None = None
        self._cache_maintenance_started = False
        self._public_http_resolver = public_http_resolver
        self._public_http = PublicHttpBoundary(
            self._client,
            resolver=self._public_http_resolver,
        )
        self._ucsc_snapshot_single_flight = AsyncSingleFlight[str, UcscRegionResult]()
        self._credential_broker = CredentialBroker()
        self._remote_range = RemoteRangeService(
            self._client,
            credential_broker=self._credential_broker,
            resolver=remote_range_resolver,
            allowed_hosts=remote_range_allowed_hosts,
            persistent_cache=self._persistent_track_cache,
        )
        self._htsget = HtsgetService(
            self._client,
            credential_broker=self._credential_broker,
            resolver=public_http_resolver or remote_range_resolver,
        )
        runtime: ExternalServiceRuntime = _ServiceRuntimeAdapter(self)
        self._jev = JevDomainService(runtime)
        self._neb = NebDomainService(runtime)
        self._paper = PaperDomainService(runtime)
        self._uniprot = UniProtDomainService(runtime)
        self._rcsb = RcsbDomainService(runtime)
        self._structure = StructureDomainService(runtime)
        self._ucsc = UcscDomainService(runtime)

    @property
    def public_http(self) -> PublicHttpBoundary:
        return self._public_http

    @property
    def jev(self) -> JevDomainService:
        return self._jev

    @property
    def neb(self) -> NebDomainService:
        return self._neb

    @property
    def paper(self) -> PaperDomainService:
        return self._paper

    @property
    def uniprot(self) -> UniProtDomainService:
        return self._uniprot

    @property
    def rcsb(self) -> RcsbDomainService:
        return self._rcsb

    @property
    def structure(self) -> StructureDomainService:
        return self._structure

    @property
    def ucsc(self) -> UcscDomainService:
        return self._ucsc

    async def aclose(self) -> None:
        maintenance = self._cache_maintenance_task
        if maintenance is not None:
            if not self._cache_maintenance_started:
                maintenance.cancel()
            await asyncio.gather(maintenance, return_exceptions=True)
        await self._remote_range.aclose()
        await self._htsget.aclose()
        if self._owns_client:
            await self._client.aclose()

    def start_background_cache_maintenance(self) -> None:
        if (
            self._persistent_track_cache is None
            or self._cache_maintenance_task is not None
        ):
            return
        self._cache_maintenance_task = asyncio.create_task(
            self._repair_persistent_track_cache_after_startup()
        )

    async def _repair_persistent_track_cache_after_startup(self) -> None:
        await asyncio.sleep(_INDEXED_TRACK_CACHE_REPAIR_STARTUP_DELAY_S)
        self._cache_maintenance_started = True
        cache = self._persistent_track_cache
        if cache is not None:
            await asyncio.to_thread(cache.repair)

    def register(self, provider: ExternalProvider) -> None:
        self._providers[provider.provider_id] = provider

    def get_resource(self, resource_id: str) -> dict[str, Any] | None:
        return self._store.get_external_resource(resource_id)

    async def rank_discovery(
        self,
        query: str,
        candidates: list[DiscoveryCandidate],
        *,
        granted_capabilities: list[str],
    ) -> list[str]:
        return await self._jev.rank_discovery(
            query,
            candidates,
            granted_capabilities=granted_capabilities,
        )

    async def compute_primer_tm(
        self,
        seq1: str,
        *,
        seq2: str | None = None,
        prodcode: str = "q5-0",
        conc_nm: float = 250.0,
        granted_capabilities: list[str],
        workspace_id: str | None = None,
        opts: FetchOptions | None = None,
    ) -> NebTmResult:
        return await self._neb.compute_primer_tm(
            seq1,
            seq2=seq2,
            prodcode=prodcode,
            conc_nm=conc_nm,
            granted_capabilities=granted_capabilities,
            workspace_id=workspace_id,
            opts=opts,
        )

    async def compute_primer_tm_batch(
        self,
        sequences: list[str],
        *,
        prodcode: str = "q5-0",
        conc_nm: float = 250.0,
        granted_capabilities: list[str],
        workspace_id: str | None = None,
        opts: FetchOptions | None = None,
    ) -> list[NebTmResult]:
        return await self._neb.compute_primer_tm_batch(
            sequences,
            prodcode=prodcode,
            conc_nm=conc_nm,
            granted_capabilities=granted_capabilities,
            workspace_id=workspace_id,
            opts=opts,
        )

    async def record_paper_reference_graph(
        self,
        *,
        workspace_id: str,
        source_sha256: str,
        traces: list[PaperReferenceTrace],
        source_metadata: dict[str, object],
    ) -> PaperReferenceRecordResult:
        return await self._paper.record_paper_reference_graph(
            workspace_id=workspace_id,
            source_sha256=source_sha256,
            traces=traces,
            source_metadata=source_metadata,
        )

    def query_paper_reference_graph(
        self,
        *,
        workspace_id: str,
        source_sha256: str,
        depth: int,
        max_nodes: int,
    ) -> PaperReferenceGraph:
        return self._paper.query_paper_reference_graph(
            workspace_id=workspace_id,
            source_sha256=source_sha256,
            depth=depth,
            max_nodes=max_nodes,
        )

    async def capture_paper_source(
        self,
        source_url: str,
        *,
        granted_capabilities: list[str],
        workspace_id: str | None = None,
        opts: FetchOptions | None = None,
    ) -> PaperSourceResult:
        return await self._paper.capture_paper_source(
            source_url,
            granted_capabilities=granted_capabilities,
            workspace_id=workspace_id,
            opts=opts,
        )

    async def search_uniprot(
        self,
        query: str,
        *,
        granted_capabilities: list[str],
        workspace_id: str | None = None,
        size: int = 1,
        opts: FetchOptions | None = None,
        include_xrefs: bool = False,
        include_sequence: bool = False,
    ) -> list[UniProtSearchHit]:
        return await self._uniprot.search_uniprot(
            query,
            granted_capabilities=granted_capabilities,
            workspace_id=workspace_id,
            size=size,
            opts=opts,
            include_xrefs=include_xrefs,
            include_sequence=include_sequence,
        )

    @staticmethod
    def _normalize_protein_for_md5(sequence: str) -> str:
        return UniProtDomainService.normalize_protein_for_md5(sequence)

    @staticmethod
    def _query_identity_for_protein(sequence: str) -> ProteinQueryIdentity:
        return UniProtDomainService.query_identity_for_protein(sequence)

    async def search_uniprot_by_sequence(
        self,
        sequence: str,
        *,
        granted_capabilities: list[str],
        workspace_id: str | None = None,
        size: int = 10,
        opts: FetchOptions | None = None,
    ) -> tuple[ProteinQueryIdentity, list[UniProtSearchHit]]:
        return await self._uniprot.search_uniprot_by_sequence(
            sequence,
            granted_capabilities=granted_capabilities,
            workspace_id=workspace_id,
            size=size,
            opts=opts,
        )

    async def summarize_uniprot_entry(
        self,
        accession: str,
        *,
        granted_capabilities: list[str],
        workspace_id: str | None = None,
        opts: FetchOptions | None = None,
    ) -> FetchResult:
        return await self._uniprot.summarize_uniprot_entry(
            accession,
            granted_capabilities=granted_capabilities,
            workspace_id=workspace_id,
            opts=opts,
        )

    async def validate_rcsb_entry(
        self,
        pdb_id: str,
        *,
        granted_capabilities: list[str],
        workspace_id: str | None = None,
        opts: FetchOptions | None = None,
    ) -> FetchResult:
        return await self._rcsb.validate_rcsb_entry(
            pdb_id,
            granted_capabilities=granted_capabilities,
            workspace_id=workspace_id,
            opts=opts,
        )

    async def search_rcsb_by_sequence(
        self,
        sequence: str,
        *,
        sequence_type: str,
        granted_capabilities: list[str],
        workspace_id: str | None = None,
        identity_cutoff: float = 0.9,
        evalue_cutoff: float = 0.1,
        size: int = 10,
        opts: FetchOptions | None = None,
    ) -> list[RcsbSequenceSearchHit]:
        return await self._rcsb.search_rcsb_by_sequence(
            sequence,
            sequence_type=sequence_type,
            granted_capabilities=granted_capabilities,
            workspace_id=workspace_id,
            identity_cutoff=identity_cutoff,
            evalue_cutoff=evalue_cutoff,
            size=size,
            opts=opts,
        )

    async def fetch_rcsb_poster(
        self,
        *,
        pdb_id: str,
        poster_kind: str,
        granted_capabilities: list[str],
        workspace_id: str | None = None,
        opts: FetchOptions | None = None,
        max_bytes: int = 5_000_000,
    ) -> StructurePosterResponse:
        return await self._rcsb.fetch_rcsb_poster(
            pdb_id=pdb_id,
            poster_kind=poster_kind,
            granted_capabilities=granted_capabilities,
            workspace_id=workspace_id,
            opts=opts,
            max_bytes=max_bytes,
        )

    async def validate_afdb_exists(
        self,
        accession: str,
        *,
        fragment: str = "F1",
        granted_capabilities: list[str],
        workspace_id: str | None = None,
        opts: FetchOptions | None = None,
    ) -> AfdbHit | None:
        return await self._structure.validate_afdb_exists(
            accession,
            fragment=fragment,
            granted_capabilities=granted_capabilities,
            workspace_id=workspace_id,
            opts=opts,
        )

    async def fetch_alphafold_poster(
        self,
        *,
        accession: str,
        fragment: str,
        version: str,
        granted_capabilities: list[str],
        workspace_id: str | None = None,
        opts: FetchOptions | None = None,
        max_bytes: int = 20_000_000,
    ) -> StructurePosterResponse:
        return await self._structure.fetch_alphafold_poster(
            accession=accession,
            fragment=fragment,
            version=version,
            granted_capabilities=granted_capabilities,
            workspace_id=workspace_id,
            opts=opts,
            max_bytes=max_bytes,
        )

    async def fetch_structure_bytes(
        self,
        *,
        provider: str,
        external_id: str,
        format: str,
        pdb_id: str | None = None,
        pdb_entity_id: str | None = None,
        label_asym_ids: list[str] | None = None,
        auth_asym_ids: list[str] | None = None,
        assembly_id: str | None = None,
        accession: str | None = None,
        fragment: str | None = None,
        version: str | None = None,
        model_id: str | None = None,
        granted_capabilities: list[str],
        workspace_id: str | None = None,
        opts: FetchOptions | None = None,
        max_bytes: int | None = None,
    ) -> StructureBytesResponse:
        return await self._structure.fetch_structure_bytes(
            provider=provider,
            external_id=external_id,
            format=format,
            pdb_id=pdb_id,
            pdb_entity_id=pdb_entity_id,
            label_asym_ids=label_asym_ids,
            auth_asym_ids=auth_asym_ids,
            assembly_id=assembly_id,
            accession=accession,
            fragment=fragment,
            version=version,
            model_id=model_id,
            granted_capabilities=granted_capabilities,
            workspace_id=workspace_id,
            opts=opts,
            max_bytes=max_bytes,
        )

    async def _validate_rcsb_structure_scope(
        self,
        *,
        identity: CanonicalStructureIdentity,
        granted_capabilities: list[str],
        workspace_id: str | None,
        opts: FetchOptions,
        bucket: _TokenBucket,
    ) -> None:
        await self._structure.validate_rcsb_structure_scope(
            identity=identity,
            granted_capabilities=granted_capabilities,
            workspace_id=workspace_id,
            opts=opts,
            bucket=bucket,
        )

    async def _resolve_alphafold_structure_url(
        self,
        *,
        accession: str,
        fragment: str,
        granted_capabilities: list[str],
        workspace_id: str | None,
        opts: FetchOptions,
        bucket: _TokenBucket,
    ) -> tuple[str, str, str | None]:
        return await self._structure.resolve_alphafold_structure_url(
            accession=accession,
            fragment=fragment,
            granted_capabilities=granted_capabilities,
            workspace_id=workspace_id,
            opts=opts,
            bucket=bucket,
        )

    async def request_ucsc_api(
        self,
        endpoint: UcscApiEndpoint,
        *,
        params: Mapping[str, str],
        granted_capabilities: list[str],
        workspace_id: str | None = None,
        opts: FetchOptions | None = None,
    ) -> dict[str, Any] | str:
        return await self._ucsc.request_ucsc_api(
            endpoint,
            params=params,
            granted_capabilities=granted_capabilities,
            workspace_id=workspace_id,
            opts=opts,
        )

    async def request_ucsc_api_payload(
        self,
        endpoint: UcscApiEndpoint,
        *,
        params: Mapping[str, str],
        granted_capabilities: list[str],
        workspace_id: str | None = None,
        opts: FetchOptions | None = None,
    ) -> UcscApiPayload:
        return await self._ucsc.request_ucsc_api_payload(
            endpoint,
            params=params,
            granted_capabilities=granted_capabilities,
            workspace_id=workspace_id,
            opts=opts,
        )

    async def list_ucsc_catalog(
        self,
        genome: str,
        *,
        granted_capabilities: list[str],
        workspace_id: str | None = None,
        hub_url: str | None = None,
        opts: FetchOptions | None = None,
    ) -> Sequence[UcscCatalogLeaf]:
        return await self._ucsc.list_ucsc_catalog(
            genome,
            granted_capabilities=granted_capabilities,
            workspace_id=workspace_id,
            hub_url=hub_url,
            opts=opts,
        )

    async def search_ucsc_tracks(
        self,
        genome: str,
        query: str,
        *,
        limit: int,
        granted_capabilities: list[str],
        workspace_id: str | None = None,
        hub_url: str | None = None,
        opts: FetchOptions | None = None,
    ) -> list[UcscCatalogLeaf]:
        return await self._ucsc.search_ucsc_tracks(
            genome,
            query,
            limit=limit,
            granted_capabilities=granted_capabilities,
            workspace_id=workspace_id,
            hub_url=hub_url,
            opts=opts,
        )

    async def fetch_ucsc_track_region(
        self,
        *,
        genome: str,
        track: str,
        chrom: str | None,
        start: int | None,
        end: int | None,
        max_items_output: int,
        granted_capabilities: list[str],
        workspace_id: str | None = None,
        hub_url: str | None = None,
        opts: FetchOptions | None = None,
    ) -> UcscRegionResult:
        return await self._ucsc.fetch_ucsc_track_region(
            genome=genome,
            track=track,
            chrom=chrom,
            start=start,
            end=end,
            max_items_output=max_items_output,
            granted_capabilities=granted_capabilities,
            workspace_id=workspace_id,
            hub_url=hub_url,
            opts=opts,
        )

    async def admit_ucsc_track(
        self,
        *,
        genome: str,
        track: str,
        format_id: str,
        probe_chrom: str,
        granted_capabilities: list[str],
        workspace_id: str | None = None,
        hub_url: str | None = None,
        opts: FetchOptions | None = None,
    ) -> UcscTrackAdmissionResult:
        return await self._ucsc.admit_ucsc_track(
            genome=genome,
            track=track,
            format_id=format_id,
            probe_chrom=probe_chrom,
            granted_capabilities=granted_capabilities,
            workspace_id=workspace_id,
            hub_url=hub_url,
            opts=opts,
        )

    async def read_remote_track_range(
        self,
        source_token: str,
        start: int,
        length: int,
        *,
        priority: RequestPriority = RequestPriority.CORE,
        track_key: str | None = None,
    ) -> RemoteRangeRead:
        return await self._ucsc.read_remote_track_range(
            source_token,
            start,
            length,
            priority=priority,
            track_key=track_key,
        )

    def origin_health_snapshots(
        self, origin_or_url: str | None = None
    ) -> list[OriginHealthSnapshot]:
        return self._remote_range.origin_health_snapshots(origin_or_url)

    def paged_cache_stats(self) -> PagedStoreStats:
        return self._remote_range.paged_cache_stats()

    def replica_stats(self) -> ReplicaStats:
        return self._remote_range.replica_stats()

    async def reset_remote_origin(
        self, origin_or_url: str | None = None
    ) -> list[OriginHealthSnapshot]:
        await self._remote_range.origin_control.reset_origin(origin_or_url)
        return self._remote_range.origin_health_snapshots(origin_or_url)

    async def notify_remote_origin_lifecycle(
        self,
        event: Literal["suspend", "wake", "online", "offline", "network_changed"],
    ) -> list[OriginHealthSnapshot]:
        control = self._remote_range.origin_control
        if event == "suspend":
            await control.notify_system_suspend()
        elif event == "wake":
            await control.notify_system_wake()
        elif event == "offline":
            await control.notify_network_change(online=False)
        else:
            await control.notify_network_change(online=True)
        return self._remote_range.origin_health_snapshots()

    async def get_remote_track_grant(self, source_token: str) -> RemoteRangeGrant:
        return await self._ucsc.get_remote_track_grant(source_token)

    async def materialize_remote_track_source(
        self, source_token: str
    ) -> RemoteRangeMaterialization:
        return await self._ucsc.materialize_remote_track_source(source_token)

    async def admit_indexed_track_source(
        self,
        *,
        source_kind: Literal["path", "url", "s3", "gcs"],
        source: str | None,
        expected_format: RemoteIndexedFormat,
        provenance_id: str,
        bucket: str | None = None,
        object_key: str | None = None,
        region: str | None = None,
        requester_pays: bool = False,
        billing_project: str | None = None,
        auth_ref: str | None = None,
    ) -> RemoteRangeGrant:
        if source_kind == "path":
            if source is None:
                raise ValueError("A local indexed source path is required")
            return await self._remote_range.admit_local(
                source,
                expected_format=expected_format,
                provenance_id=provenance_id,
            )
        if source_kind == "url":
            if source is None:
                raise ValueError("A remote indexed source URL is required")
            source_url = source
            audience: Literal["http", "s3", "gcs"] = "http"
        elif source_kind == "s3":
            source_url = _s3_object_url(bucket, object_key, region)
            audience = "s3"
        else:
            source_url = _gcs_object_url(bucket, object_key)
            audience = "gcs"
        return await self._remote_range.admit(
            source_url,
            expected_format=expected_format,
            provenance_id=provenance_id,
            allow_any_public_host=True,
            auth_ref=auth_ref,
            credential_audience=audience,
            aws_region=region,
            requester_pays=requester_pays,
            billing_project=billing_project,
        )

    def register_source_credential(
        self,
        *,
        auth_ref: str,
        kind: CredentialKind,
        material: dict[str, object],
    ) -> CredentialDescriptor:
        return self._credential_broker.register(
            auth_ref=auth_ref, kind=kind, material=material
        )

    def remove_source_credential(self, auth_ref: str) -> bool:
        return self._credential_broker.remove(auth_ref)

    async def prepare_htsget_source(
        self,
        *,
        endpoint: str,
        resource_id: str,
        data_class: Literal["reads", "variants"],
        source_format: str,
        references: list[dict[str, object]],
        auth_ref: str | None = None,
    ) -> HtsgetPreparedSource:
        return await self._htsget.prepare(
            endpoint=endpoint,
            resource_id=resource_id,
            data_class=data_class,
            source_format=source_format,
            references=references,
            auth_ref=auth_ref,
        )

    def get_htsget_session(
        self, source_token: str, *, source_identity: str | None = None
    ) -> HtsgetSession:
        return self._htsget.get_session(source_token, source_identity=source_identity)

    async def materialize_htsget_region(
        self,
        source_token: str,
        *,
        reference_name: str,
        start: int,
        end: int,
        source_identity: str | None = None,
    ) -> HtsgetRegionSnapshot:
        return await self._htsget.materialize_region(
            source_token,
            reference_name=reference_name,
            start=start,
            end=end,
            source_identity=source_identity,
        )

    async def query_htsget_variant_page(
        self,
        source_token: str,
        *,
        source_identity: str,
        assembly_revision: str,
        references: list[dict[str, object]],
        cursor: str | None,
        limit: int,
    ) -> dict[str, Any]:
        return await self._htsget.query_variant_page(
            source_token,
            source_identity=source_identity,
            assembly_revision=assembly_revision,
            references=references,
            cursor=cursor,
            limit=limit,
        )

    async def query_htsget_variant_region(
        self,
        source_token: str,
        *,
        source_identity: str,
        assembly_revision: str,
        references: list[dict[str, object]],
        chrom: str,
        start: int,
        end: int,
        limit: int,
    ) -> dict[str, Any]:
        return await self._htsget.query_variant_region(
            source_token,
            source_identity=source_identity,
            assembly_revision=assembly_revision,
            references=references,
            chrom=chrom,
            start=start,
            end=end,
            limit=limit,
        )

    def get_resource_by_external_id(
        self, provider: str, external_id: str
    ) -> dict[str, Any] | None:
        return self._store.get_external_resource_by_external_id(provider, external_id)

    def list_xrefs(
        self,
        provider: str,
        external_id: str,
        target_provider: str | None = None,
    ) -> list[dict[str, Any]]:
        resource = self._store.get_external_resource_by_external_id(
            provider, external_id
        )
        if resource is None:
            return []
        canonical_target_provider = _canonical_target_provider(target_provider)
        return self._store.list_external_resource_xrefs(
            from_resource_id=resource["id"],
            target_provider=canonical_target_provider,
        )

    async def fetch(
        self,
        request: FetchRequest,
        *,
        opts: FetchOptions | None = None,
    ) -> FetchResponse:
        provider = self._providers.get(request.provider)
        if provider is None:
            exc_unknown = UnknownProvider(
                f"no provider registered for {request.provider!r}"
            )
            self._log_fetch_failure(None, None, request, exc_unknown, latency_ms=0)
            raise exc_unknown

        parsed = provider.detect_id(request.raw_id)
        if parsed is None:
            exc_unrec = ProviderError(
                f"{request.provider} does not recognize id {request.raw_id!r}"
            )
            self._log_fetch_failure(provider, None, request, exc_unrec, latency_ms=0)
            raise exc_unrec

        try:
            self._check_capabilities(provider, request.granted_capabilities)
        except CapabilityDenied as exc_cap:
            self._log_fetch_failure(provider, parsed, request, exc_cap, latency_ms=0)
            raise

        if request.bind_to is not None and not request.workspace_id:
            exc_bind = ServiceError(
                "bind_to requires workspace_id; anonymous bindings are not allowed"
            )
            self._log_fetch_failure(provider, parsed, request, exc_bind, latency_ms=0)
            raise exc_bind

        opts = opts or FetchOptions()

        cache_key = parsed.cache_key()

        cached = self._store.get_external_resource_by_external_id(
            request.provider, cache_key
        )
        if cached is not None and not _is_stub_resource(cached):
            return await self._cache_hit_response(cached, parsed, request, provider)

        t0 = time.perf_counter()
        try:
            result, xrefs = await self._fetch_with_resilience(
                provider, parsed, opts, request.granted_capabilities
            )
        except (ProviderError, CircuitOpen) as exc:
            latency_ms = int((time.perf_counter() - t0) * 1000)
            self._log_fetch_failure(
                provider, parsed, request, exc, latency_ms=latency_ms
            )
            raise
        latency_ms = int((time.perf_counter() - t0) * 1000)

        return await self._persist_fetch(result, xrefs, request, latency_ms=latency_ms)

    async def fetch_sequence_bytes(
        self,
        *,
        provider: str,
        external_id: str,
        granted_capabilities: list[str],
        workspace_id: str | None = None,
        format: str = "genbank",
        opts: FetchOptions | None = None,
        max_bytes: int | None = DEFAULT_SEQUENCE_MAX_BYTES,
    ) -> SequenceBytesResponse:
        required = [Capability.EXTERNAL_FETCH_ANNOTATION.value]
        t0 = time.perf_counter()

        prov = self._providers.get(provider)
        if prov is None:
            exc_unknown = UnknownProvider(f"no provider registered for {provider!r}")
            self._log_sequence_bytes_call(
                provider=provider,
                endpoint=f"{provider}:{external_id}",
                granted=granted_capabilities,
                workspace_id=workspace_id,
                latency_ms=0,
                status_code=None,
                bytes_received=None,
                exc=exc_unknown,
            )
            raise exc_unknown

        try:
            self._check_required_capabilities(required, granted_capabilities)
        except CapabilityDenied as exc_cap:
            self._log_sequence_bytes_call(
                provider=provider,
                endpoint=f"{provider}:{external_id}",
                granted=granted_capabilities,
                workspace_id=workspace_id,
                latency_ms=0,
                status_code=None,
                bytes_received=None,
                exc=exc_cap,
            )
            raise

        parsed = prov.detect_id(external_id)
        if parsed is None:
            exc_id = ProviderError(
                f"{provider} does not recognize sequence id {external_id!r}",
                status_code=422,
            )
            self._log_sequence_bytes_call(
                provider=provider,
                endpoint=f"{provider}:{external_id}",
                granted=granted_capabilities,
                workspace_id=workspace_id,
                latency_ms=0,
                status_code=422,
                bytes_received=None,
                exc=exc_id,
            )
            raise exc_id

        opts = opts or FetchOptions()
        try:
            result, _xrefs = await self._fetch_with_resilience(
                prov, parsed, opts, granted_capabilities
            )
        except (ProviderError, CircuitOpen) as exc:
            self._log_sequence_bytes_call(
                provider=provider,
                endpoint=f"{provider}:{parsed.canonical_id}",
                granted=granted_capabilities,
                workspace_id=workspace_id,
                latency_ms=int((time.perf_counter() - t0) * 1000),
                status_code=getattr(exc, "status_code", None),
                bytes_received=None,
                exc=exc,
            )
            raise

        content = result.content_bytes or b""
        if max_bytes is not None and len(content) > max_bytes:
            exc_big = SequenceTooLarge(len(content), max_bytes)
            self._log_sequence_bytes_call(
                provider=provider,
                endpoint=f"{provider}:{parsed.canonical_id}",
                granted=granted_capabilities,
                workspace_id=workspace_id,
                latency_ms=int((time.perf_counter() - t0) * 1000),
                status_code=result.status_code,
                bytes_received=len(content),
                exc=exc_big,
            )
            raise exc_big
        self._log_sequence_bytes_call(
            provider=provider,
            endpoint=f"{provider}:{parsed.canonical_id}",
            granted=granted_capabilities,
            workspace_id=workspace_id,
            latency_ms=int((time.perf_counter() - t0) * 1000),
            status_code=result.status_code,
            bytes_received=len(content),
            exc=None,
        )
        return SequenceBytesResponse(
            provider=provider,
            external_id=parsed.canonical_id,
            format=format,
            content=content,
            content_type=result.content_mime_type or "text/plain",
            content_sha256=result.content_sha256 or hashlib.sha256(content).hexdigest(),
            source_url=result.external_url,
            license=result.license,
            attribution=result.attribution,
            version_identifier=result.version_identifier,
            etag=result.etag,
            metadata=dict(result.metadata or {}),
        )

    async def fetch_sequence_url_bytes(
        self,
        *,
        source_url: str,
        granted_capabilities: list[str],
        workspace_id: str | None = None,
        max_bytes: int = DEFAULT_SEQUENCE_MAX_BYTES,
    ) -> SequenceBytesResponse:
        provider = "public-url"
        started = time.perf_counter()
        try:
            self._check_required_capabilities(
                [Capability.EXTERNAL_FETCH_ANNOTATION.value],
                granted_capabilities,
            )
        except CapabilityDenied as exc:
            self._log_sequence_bytes_call(
                provider=provider,
                endpoint=source_url,
                granted=granted_capabilities,
                workspace_id=workspace_id,
                latency_ms=0,
                status_code=None,
                bytes_received=None,
                exc=exc,
            )
            raise

        response: httpx.Response | None = None
        canonical_url = source_url
        try:
            response, canonical_url = await self._public_http.open_get(
                source_url,
                accept="application/genbank, text/plain, text/x-fasta, */*;q=0.1",
                user_agent="DNAForge/1 sequence-import",
                timeout=httpx.Timeout(timeout=30.0, connect=10.0),
            )
            if response.status_code >= 400:
                raise ProviderHttpError(
                    f"Sequence URL returned HTTP {response.status_code}",
                    status_code=response.status_code,
                )
            declared_length = response.headers.get("Content-Length")
            if declared_length:
                try:
                    byte_count = int(declared_length)
                except ValueError:
                    byte_count = 0
                if byte_count > max_bytes:
                    raise SequenceTooLarge(byte_count, max_bytes)
            payload = bytearray()
            async for chunk in response.aiter_bytes():
                payload.extend(chunk)
                if len(payload) > max_bytes:
                    raise SequenceTooLarge(len(payload), max_bytes)
            content = bytes(payload)
            if not content:
                raise ProviderError("The sequence URL returned an empty response")
        except (httpx.TimeoutException, httpx.HTTPError, OSError) as exc:
            error = ProviderHttpError(
                f"Sequence URL network error: {exc.__class__.__name__}"
            )
            self._log_sequence_bytes_call(
                provider=provider,
                endpoint=canonical_url,
                granted=granted_capabilities,
                workspace_id=workspace_id,
                latency_ms=int((time.perf_counter() - started) * 1000),
                status_code=getattr(exc, "status_code", None),
                bytes_received=None,
                exc=error,
            )
            raise error from exc
        except (PublicHttpBoundaryError, ProviderError, SequenceTooLarge) as exc:
            self._log_sequence_bytes_call(
                provider=provider,
                endpoint=canonical_url,
                granted=granted_capabilities,
                workspace_id=workspace_id,
                latency_ms=int((time.perf_counter() - started) * 1000),
                status_code=getattr(exc, "status_code", None),
                bytes_received=len(payload) if "payload" in locals() else None,
                exc=exc,
            )
            raise
        finally:
            if response is not None:
                await response.aclose()

        self._log_sequence_bytes_call(
            provider=provider,
            endpoint=canonical_url,
            granted=granted_capabilities,
            workspace_id=workspace_id,
            latency_ms=int((time.perf_counter() - started) * 1000),
            status_code=response.status_code,
            bytes_received=len(content),
        )
        hostname = urlsplit(canonical_url).hostname or "public source"
        return SequenceBytesResponse(
            provider=provider,
            external_id=canonical_url,
            format="auto",
            content=content,
            content_type=response.headers.get("Content-Type", "text/plain"),
            content_sha256=hashlib.sha256(content).hexdigest(),
            source_url=canonical_url,
            license=None,
            attribution=f"Source: {hostname}",
            version_identifier=None,
            etag=response.headers.get("ETag"),
            metadata={},
        )

    async def _run_through_resilience(
        self,
        provider: ExternalProvider,
        opts: FetchOptions,
        operation: Callable[[], Awaitable[OperationResult]],
    ) -> OperationResult:
        origin = self._origin_for(provider)
        breaker = self._breaker_for(origin)
        permit = breaker.try_acquire()
        if permit is None:
            raise CircuitOpen(origin, breaker.opens_at_s())
        try:
            bucket = self._bucket_for(origin)

            last_exc: ProviderError | None = None
            for attempt in range(opts.max_retries + 1):
                wait_s = bucket.take()
                if wait_s > 0:
                    await asyncio.sleep(wait_s)
                try:
                    result = await operation()
                    breaker.record_success(permit)
                    return result
                except ProviderRateLimitError as exc:
                    last_exc = exc
                    if attempt < opts.max_retries:
                        wait = exc.retry_after_s or _backoff_wait(attempt, opts)
                        await asyncio.sleep(wait)
                except ProviderHttpError as exc:
                    last_exc = exc
                    if _is_non_retryable_client_error(
                        exc
                    ) or _is_provider_contract_error(exc):
                        if _should_record_breaker_failure(exc):
                            breaker.record_failure(permit)
                        raise
                    if attempt < opts.max_retries:
                        await asyncio.sleep(_backoff_wait(attempt, opts))
                except ProviderTimeoutError as exc:
                    last_exc = exc
                    if attempt < opts.max_retries:
                        await asyncio.sleep(_backoff_wait(attempt, opts))

            if last_exc is None or _should_record_breaker_failure(last_exc):
                breaker.record_failure(permit)
            if last_exc is None:
                last_exc = ProviderError("operation exhausted retries with no error")
            raise last_exc
        finally:
            breaker.release(permit)

    def _log_thin_call(
        self,
        *,
        provider: ExternalProvider | None,
        endpoint: str,
        granted: list[str],
        workspace_id: str | None,
        latency_ms: int,
        status_code: int | None = None,
        exc: Exception | None = None,
        provider_id: str | None = None,
        required_capabilities: list[str] | None = None,
        bytes_received: int | None = None,
        method: str = "GET",
    ) -> None:
        failure_kind: str | None = None
        if exc is not None:
            if isinstance(exc, CapabilityDenied):
                failure_kind = "capability_denied"
            elif isinstance(exc, CircuitOpen):
                failure_kind = "circuit_open"
            else:
                failure_kind = getattr(exc, "failure_kind", "service_error")
            status_code = getattr(exc, "status_code", status_code)
        if provider is not None:
            cap = _capability_check_payload(
                provider,
                granted,
                satisfied=exc is None,
                required_capabilities=required_capabilities or _ANNOTATION_REQUIRED,
            )
        else:
            if provider_id == "alphafold":
                required = _ANNOTATION_REQUIRED
            elif "uniprot" in self._providers:
                required = _ANNOTATION_REQUIRED
            else:
                required = []
            cap = {
                "required": required,
                "granted": list(granted),
                "satisfied": exc is None,
            }
        try:
            self._store.insert_external_fetch_log(
                provider=provider_id
                or (provider.provider_id if provider else "unknown"),
                endpoint=endpoint,
                method=method,
                status_code=status_code,
                latency_ms=latency_ms,
                bytes_received=bytes_received,
                cache_hit=False,
                external_resource_id=None,
                workspace_id=workspace_id,
                failure_kind=failure_kind,
                capability_check=cap,
            )
        except Exception:  # nosec
            logger.warning(
                "failed to write external_fetch_log thin-op row", exc_info=True
            )

    def _check_capabilities(
        self,
        provider: ExternalProvider,
        granted: list[str],
    ) -> None:
        self._check_required_capabilities(_ANNOTATION_REQUIRED, granted)

    def _check_required_capabilities(
        self,
        required_capabilities: list[str],
        granted: list[str],
    ) -> None:
        required = set(required_capabilities)
        granted_set = set(granted)
        if not required.issubset(granted_set):
            raise CapabilityDenied(
                required=sorted(required), granted=sorted(granted_set)
            )

    async def _fetch_with_resilience(
        self,
        provider: ExternalProvider,
        parsed: ParsedId,
        opts: FetchOptions,
        granted_capabilities: list[str],
    ) -> tuple[FetchResult, list[Xref]]:
        async def fetch_with_xrefs() -> tuple[FetchResult, list[Xref]]:
            if hasattr(provider, "_client") and provider._client is None:  # type: ignore[attr-defined]
                provider._client = self._client  # type: ignore[attr-defined]
            result = await provider.fetch(parsed, opts)
            xref_granted = Capability.EXTERNAL_FETCH_XREF.value in set(
                granted_capabilities
            )
            if xref_granted and result.xrefs:
                xrefs = list(result.xrefs)
            elif (
                xref_granted
                and Capability.EXTERNAL_FETCH_XREF in provider.declared_capabilities()
            ):
                xrefs = await provider.resolve_xrefs(parsed)
            else:
                xrefs = []
            return result, xrefs

        return await self._run_through_resilience(provider, opts, fetch_with_xrefs)

    def _origin_for(self, provider: ExternalProvider) -> str:
        return provider.provider_id

    def _bucket_for(self, origin: str) -> _TokenBucket:
        bucket = self._buckets.get(origin)
        if bucket is None:
            provider = self._providers.get(origin)
            rate = getattr(provider, "rate_limit_per_s", None) or self._rate_limit_per_s
            burst = (
                getattr(provider, "rate_limit_burst", None) or self._rate_limit_burst
            )
            bucket = _TokenBucket(capacity=burst, refill_rate_per_s=rate)
            self._buckets[origin] = bucket
        return bucket

    def _breaker_for(self, origin: str) -> _CircuitBreaker:
        breaker = self._breakers.get(origin)
        if breaker is None:
            breaker = _CircuitBreaker()
            self._breakers[origin] = breaker
        return breaker

    async def _persist_fetch(
        self,
        result: FetchResult,
        xrefs: list[Xref],
        request: FetchRequest,
        *,
        latency_ms: int | None = None,
    ) -> FetchResponse:
        with self._store.transaction():
            data_file_sha = result.content_sha256
            if result.content_bytes is not None:
                if data_file_sha is None:
                    data_file_sha = hashlib.sha256(result.content_bytes).hexdigest()
                self._store.upsert_data_file(
                    sha256=data_file_sha,
                    byte_size=len(result.content_bytes),
                    mime_type=result.content_mime_type,
                    source_url=result.external_url,
                    source_provider=result.parsed_id.provider,
                    license=result.license,
                    attribution=result.attribution,
                )

            external_resource_id = self._store.upsert_external_resource(
                provider=result.parsed_id.provider,
                external_id=result.parsed_id.cache_key(),
                metadata=_strip_internal(result.metadata),
                external_url=result.external_url,
                data_file_id=data_file_sha,
                version_identifier=result.version_identifier,
                etag=result.etag,
                license=result.license,
                attribution=result.attribution,
            )

            provider = self._providers[result.parsed_id.provider]
            self._store.insert_external_fetch_log(
                provider=result.parsed_id.provider,
                endpoint=result.external_url or "",
                method="GET",
                status_code=result.status_code,
                latency_ms=latency_ms,
                bytes_received=result.bytes_received,
                cache_hit=False,
                external_resource_id=external_resource_id,
                workspace_id=request.workspace_id,
                capability_check=_capability_check_payload(
                    provider,
                    request.granted_capabilities,
                    satisfied=True,
                    required_capabilities=_ANNOTATION_REQUIRED,
                ),
            )

            for xref in xrefs:
                target_id = self._store.upsert_external_resource_stub(
                    provider=xref.target_provider,
                    external_id=xref.target_external_id,
                )
                self._store.upsert_external_resource_xref(
                    from_resource_id=external_resource_id,
                    to_resource_id=target_id,
                    xref_type=xref.xref_type,
                    evidence=xref.evidence,
                    source_provider=xref.source_provider
                    or result.parsed_id.provider,
                    confidence=xref.confidence,
                    version=xref.version,
                    identity=xref.identity,
                    coverage=xref.coverage,
                    alignment_coords=xref.alignment_coords,
                    metadata=xref.metadata,
                )

            binding_id = self._maybe_create_binding(request, external_resource_id)

            agent_artifact_id = self._maybe_create_agent_artifact(
                request,
                result,
                external_resource_id=external_resource_id,
                data_file_sha=data_file_sha,
            )

        return FetchResponse(
            external_resource_id=external_resource_id,
            external_id=result.parsed_id.cache_key(),
            cache_hit=False,
            license=result.license,
            attribution=result.attribution,
            metadata=_strip_internal(result.metadata),
            xref_count=len(xrefs),
            binding_id=binding_id,
            agent_artifact_id=agent_artifact_id,
        )

    async def _cache_hit_response(
        self,
        cached: dict[str, Any],
        parsed: ParsedId,
        request: FetchRequest,
        provider: ExternalProvider,
    ) -> FetchResponse:
        external_resource_id = cached["id"]
        with self._store.transaction():
            self._store.insert_external_fetch_log(
                provider=request.provider,
                endpoint=cached.get("external_url") or "",
                method="GET",
                status_code=None,
                latency_ms=None,
                bytes_received=0,
                cache_hit=True,
                external_resource_id=external_resource_id,
                workspace_id=request.workspace_id,
                capability_check=_capability_check_payload(
                    provider,
                    request.granted_capabilities,
                    satisfied=True,
                    required_capabilities=_ANNOTATION_REQUIRED,
                ),
            )
            binding_id = self._maybe_create_binding(request, external_resource_id)
            agent_artifact_id = self._maybe_create_agent_artifact_from_cache(
                request, cached, parsed
            )

        return FetchResponse(
            external_resource_id=external_resource_id,
            external_id=parsed.cache_key(),
            cache_hit=True,
            license=cached.get("license"),
            attribution=cached.get("attribution"),
            metadata=_strip_internal(cached.get("metadata_json") or {}),
            xref_count=0,
            binding_id=binding_id,
            agent_artifact_id=agent_artifact_id,
        )

    def _maybe_create_binding(
        self,
        request: FetchRequest,
        external_resource_id: str,
    ) -> str | None:
        if request.bind_to is None:
            return None
        return self._store.upsert_external_resource_binding(
            workspace_id=request.workspace_id or "",
            source_kind=request.bind_to["source_kind"],
            source_uri=request.bind_to["source_uri"],
            external_resource_id=external_resource_id,
            relationship=request.bind_to["relationship"],
            evidence=request.bind_to.get("evidence", "asserted"),
        )

    def _maybe_create_agent_artifact(
        self,
        request: FetchRequest,
        result: FetchResult,
        *,
        external_resource_id: str,
        data_file_sha: str | None,
    ) -> str | None:
        if request.agent_action_id is None or result.content_bytes is None:
            return None
        action_row = self._authorized_external_fetch_action(request)
        if action_row is None:
            return None
        return self._store.upsert_agent_artifact_for_action(
            agent_identity_id=action_row["agent_identity_id"],
            action_id=request.agent_action_id,
            kind="external",
            name=f"{result.parsed_id.provider}:{result.parsed_id.cache_key()}",
            source_uri=result.external_url,
            mime_type=result.content_mime_type,
            size_bytes=len(result.content_bytes),
            sha256=data_file_sha,
            metadata={"external_resource_id": external_resource_id},
            provenance={
                "provider": result.parsed_id.provider,
                "license": result.license,
                "attribution": result.attribution,
            },
            tags=["external-fetch", "agent-driven"],
        )

    def _maybe_create_agent_artifact_from_cache(
        self,
        request: FetchRequest,
        cached: dict[str, Any],
        parsed: ParsedId,
    ) -> str | None:
        if request.agent_action_id is None:
            return None
        data_file_sha = cached.get("data_file_id")
        if data_file_sha is None:
            return None
        action_row = self._authorized_external_fetch_action(request)
        if action_row is None:
            return None
        data_file_row = self._store.get_data_file(data_file_sha)
        return self._store.upsert_agent_artifact_for_action(
            agent_identity_id=action_row["agent_identity_id"],
            action_id=request.agent_action_id,
            kind="external",
            name=f"{parsed.provider}:{parsed.cache_key()}",
            source_uri=cached.get("external_url"),
            mime_type=(data_file_row or {}).get("mime_type"),
            size_bytes=(data_file_row or {}).get("byte_size"),
            sha256=data_file_sha,
            metadata={"external_resource_id": cached["id"], "cache_hit": True},
            provenance={
                "provider": parsed.provider,
                "license": cached.get("license"),
                "attribution": cached.get("attribution"),
            },
            tags=["external-fetch", "agent-driven", "cache-hit"],
        )

    def _authorized_external_fetch_action(
        self,
        request: FetchRequest,
    ) -> dict[str, Any] | None:
        if request.agent_action_id is None:
            return None
        action_row = self._store.get_agent_action(request.agent_action_id)
        if action_row is None:
            return None
        accepted_tool_names = {
            "external.fetch",
            RENDERER_PROVIDER_TOOL_NAMES.get("external.fetch"),
        }
        if action_row["tool_name"] not in accepted_tool_names:
            return None
        if action_row["authorization_state"] not in {"granted", "approved"}:
            return None
        parameters = action_row.get("parameters_json")
        if not isinstance(parameters, dict):
            return None
        if parameters.get("provider") != request.provider:
            return None
        if parameters.get("external_id") != request.raw_id:
            return None
        action_workspace = parameters.get("workspace_id")
        if action_workspace != request.workspace_id and (
            action_workspace is not None or request.workspace_id is not None
        ):
            return None
        action_scope = action_row.get("authorized_scope_json")
        if not _scope_satisfies(
            action_scope if isinstance(action_scope, list) else [],
            request.granted_capabilities,
        ):
            return None
        return action_row

    def _log_sequence_bytes_call(
        self,
        *,
        provider: str,
        endpoint: str,
        granted: list[str],
        workspace_id: str | None,
        latency_ms: int,
        status_code: int | None,
        bytes_received: int | None,
        exc: Exception | None = None,
    ) -> None:
        failure_kind: str | None = None
        if exc is not None:
            if isinstance(exc, CapabilityDenied):
                failure_kind = "capability_denied"
            elif isinstance(exc, CircuitOpen):
                failure_kind = "circuit_open"
            elif isinstance(exc, UnknownProvider):
                failure_kind = "unknown_provider"
            else:
                failure_kind = getattr(exc, "failure_kind", "service_error")
        try:
            required_granted = Capability.EXTERNAL_FETCH_ANNOTATION.value in set(
                granted
            )
            self._store.insert_external_fetch_log(
                provider=provider,
                endpoint=endpoint,
                method="GET",
                status_code=status_code,
                latency_ms=latency_ms,
                bytes_received=bytes_received,
                cache_hit=False,
                external_resource_id=None,
                workspace_id=workspace_id,
                failure_kind=failure_kind,
                capability_check={
                    "required": [Capability.EXTERNAL_FETCH_ANNOTATION.value],
                    "granted": list(granted),
                    "satisfied": required_granted,
                },
            )
        except Exception:  # nosec
            logger.warning(
                "failed to write external_fetch_log sequence-bytes row",
                exc_info=True,
            )

    def _log_fetch_failure(
        self,
        provider: ExternalProvider | None,
        parsed: ParsedId | None,
        request: FetchRequest,
        exc: Exception,
        *,
        latency_ms: int | None = None,
    ) -> None:
        if isinstance(exc, UnknownProvider):
            failure_kind = "unknown_provider"
        elif isinstance(exc, CapabilityDenied):
            failure_kind = "capability_denied"
        elif isinstance(exc, CircuitOpen):
            failure_kind = "circuit_open"
        elif isinstance(exc, ServiceError):
            failure_kind = "invalid_request"
        else:
            failure_kind = getattr(exc, "failure_kind", "service_error")
        status_code = getattr(exc, "status_code", None)

        if provider is not None:
            cap = _capability_check_payload(
                provider,
                request.granted_capabilities,
                satisfied=not isinstance(exc, CapabilityDenied),
                required_capabilities=_ANNOTATION_REQUIRED,
            )
        else:
            cap = {
                "required": [],
                "granted": list(request.granted_capabilities),
                "satisfied": False,
            }

        try:
            self._store.insert_external_fetch_log(
                provider=request.provider,
                endpoint="",
                method="GET",
                status_code=status_code,
                latency_ms=latency_ms,
                bytes_received=None,
                cache_hit=False,
                external_resource_id=None,
                workspace_id=request.workspace_id,
                failure_kind=failure_kind,
                capability_check=cap,
            )
        except Exception:  # nosec
            logger.warning(
                "failed to write external_fetch_log failure row", exc_info=True
            )


def _strip_internal(metadata: dict[str, Any]) -> dict[str, Any]:
    return {k: v for k, v in metadata.items() if not k.startswith("_")}


def _is_stub_resource(row: dict[str, Any]) -> bool:
    metadata = row.get("metadata_json")
    return isinstance(metadata, dict) and metadata.get("_stub") is True


def _capability_check_payload(
    provider: ExternalProvider,
    granted: list[str],
    *,
    satisfied: bool,
    required_capabilities: list[str] | None = None,
) -> dict[str, Any]:
    return {
        "required": (
            required_capabilities
            if required_capabilities is not None
            else [c.value for c in provider.declared_capabilities()]
        ),
        "granted": list(granted),
        "satisfied": satisfied,
    }


def _scope_satisfies(actor_scope: list[str], required_capabilities: list[str]) -> bool:
    if "*" in actor_scope:
        return True
    return set(required_capabilities).issubset(set(actor_scope))
