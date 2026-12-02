from __future__ import annotations

import hashlib
import time

from .contract import (
    Capability,
    FetchOptions,
    FetchResult,
    ProviderError,
    ProviderHttpError,
)
from .providers.uniprot import UniProtProvider, UniProtSearchHit
from .service_runtime import ExternalServiceRuntime
from .service_types import (
    _ANNOTATION_REQUIRED,
    CapabilityDenied,
    CircuitOpen,
    ProteinQueryEvidence,
    ProteinQueryIdentity,
    UnknownProvider,
)


class UniProtDomainService:
    def __init__(self, runtime: ExternalServiceRuntime) -> None:
        self._runtime = runtime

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
        provider = self._runtime.providers.get("uniprot")
        if provider is None:
            raise UnknownProvider("no provider registered for 'uniprot'")
        if not isinstance(provider, UniProtProvider):
            raise UnknownProvider(
                f"registered 'uniprot' provider does not support search "
                f"(got {provider.__class__.__name__})"
            )
        self._runtime.check_capabilities(provider, granted_capabilities)
        if include_xrefs and Capability.EXTERNAL_FETCH_XREF.value not in set(
            granted_capabilities
        ):
            required = sorted(
                [*_ANNOTATION_REQUIRED, Capability.EXTERNAL_FETCH_XREF.value]
            )
            raise CapabilityDenied(
                required=required, granted=sorted(granted_capabilities)
            )
        opts = opts or FetchOptions()

        async def _do_search() -> list[UniProtSearchHit]:
            if provider._client is None:
                provider._client = self._runtime.client
            return await provider.search(
                query,
                opts,
                size=size,
                include_xrefs=include_xrefs,
                include_sequence=include_sequence,
            )

        t0 = time.perf_counter()
        try:
            hits = await self._runtime.run_through_resilience(
                provider, opts, _do_search
            )
        except (ProviderError, CircuitOpen) as exc:
            latency_ms = int((time.perf_counter() - t0) * 1000)
            self._runtime.log_thin_call(
                provider=provider,
                endpoint=f"{provider.DEFAULT_BASE_URL}{provider.SEARCH_PATH}",
                granted=granted_capabilities,
                workspace_id=workspace_id,
                latency_ms=latency_ms,
                exc=exc,
            )
            raise
        latency_ms = int((time.perf_counter() - t0) * 1000)
        self._runtime.log_thin_call(
            provider=provider,
            endpoint=f"{provider.DEFAULT_BASE_URL}{provider.SEARCH_PATH}",
            granted=granted_capabilities,
            workspace_id=workspace_id,
            latency_ms=latency_ms,
            status_code=200,
        )
        return hits

    @staticmethod
    def normalize_protein_for_md5(sequence: str) -> str:
        cleaned = "".join(ch for ch in sequence if not ch.isspace()).upper()
        if cleaned.endswith("*"):
            cleaned = cleaned[:-1]
        return cleaned

    @staticmethod
    def query_identity_for_protein(sequence: str) -> ProteinQueryIdentity:
        normalized = UniProtDomainService.normalize_protein_for_md5(sequence)
        evidence: list[ProteinQueryEvidence] = []
        invalid_residue = next(
            (
                residue
                for residue in normalized
                if residue != "*" and not ("A" <= residue <= "Z")
            ),
            None,
        )
        internal_stop = "*" in normalized
        if not normalized:
            return ProteinQueryIdentity(
                kind="protein_sequence",
                normalized_length=0,
                checksum_md5="",
                checksum_sha256="",
                canonical_form="waypoint-protein-v2",
                canonical_lookup_sequence=normalized,
                canonical_form_applied=True,
                ineligible=True,
                ineligible_reason="empty",
                evidence=(),
            )
        if invalid_residue is not None or internal_stop:
            if invalid_residue is not None:
                evidence.append(
                    ProteinQueryEvidence(
                        kind="protein_invalid_residue",
                        residue=invalid_residue,
                    )
                )
            if internal_stop:
                evidence.append(ProteinQueryEvidence(kind="internal_stop", residue="*"))
            ineligible_reason = (
                "internal_stop" if internal_stop else "protein_invalid_residue"
            )
            return ProteinQueryIdentity(
                kind="protein_sequence",
                normalized_length=len(normalized),
                checksum_md5="",
                checksum_sha256="",
                canonical_form="waypoint-protein-v2",
                canonical_lookup_sequence="",
                canonical_form_applied=True,
                ineligible=True,
                ineligible_reason=ineligible_reason,
                evidence=tuple(evidence),
            )
        seen_non_standard: set[str] = set()
        for residue in normalized:
            if residue in {"U", "O", "X", "B", "Z", "J"}:
                if residue in seen_non_standard:
                    continue
                seen_non_standard.add(residue)
                evidence.append(
                    ProteinQueryEvidence(kind="non_standard_residue", residue=residue)
                )
        md5_hex = (
            hashlib.md5(
                normalized.encode("ascii"),
                usedforsecurity=False,
            )
            .hexdigest()
            .upper()
            if normalized
            else ""
        )
        sha256_hex = hashlib.sha256(normalized.encode("ascii")).hexdigest()
        return ProteinQueryIdentity(
            kind="protein_sequence",
            normalized_length=len(normalized),
            checksum_md5=md5_hex,
            checksum_sha256=sha256_hex,
            canonical_form="waypoint-protein-v2",
            canonical_lookup_sequence=normalized,
            canonical_form_applied=True,
            ineligible=False,
            ineligible_reason=None,
            evidence=tuple(evidence),
        )

    async def search_uniprot_by_sequence(
        self,
        sequence: str,
        *,
        granted_capabilities: list[str],
        workspace_id: str | None = None,
        size: int = 10,
        opts: FetchOptions | None = None,
    ) -> tuple[ProteinQueryIdentity, list[UniProtSearchHit]]:
        provider = self._runtime.providers.get("uniprot")
        if provider is None:
            raise UnknownProvider("no provider registered for 'uniprot'")
        if not isinstance(provider, UniProtProvider):
            raise UnknownProvider(
                f"registered 'uniprot' provider does not support search "
                f"(got {provider.__class__.__name__})"
            )
        self._runtime.check_capabilities(provider, granted_capabilities)

        query_identity = self.query_identity_for_protein(sequence)
        if not query_identity.canonical_lookup_sequence or query_identity.ineligible:
            return (query_identity, [])
        query = f"checksum:{query_identity.checksum_md5}"
        hits = await self.search_uniprot(
            query,
            granted_capabilities=granted_capabilities,
            workspace_id=workspace_id,
            size=size,
            opts=opts,
            include_xrefs=Capability.EXTERNAL_FETCH_XREF.value
            in set(granted_capabilities),
        )
        sorted_hits = sorted(hits, key=lambda h: (not h.reviewed,))
        return (query_identity, sorted_hits)

    async def summarize_uniprot_entry(
        self,
        accession: str,
        *,
        granted_capabilities: list[str],
        workspace_id: str | None = None,
        opts: FetchOptions | None = None,
    ) -> FetchResult:
        provider = self._runtime.providers.get("uniprot")
        if provider is None:
            raise UnknownProvider("no provider registered for 'uniprot'")
        if not isinstance(provider, UniProtProvider):
            raise UnknownProvider(
                f"registered 'uniprot' provider does not support summary "
                f"(got {provider.__class__.__name__})"
            )
        parsed = provider.detect_id(accession)
        if parsed is None:
            raise ProviderHttpError(
                f"invalid UniProt accession {accession!r}", status_code=422
            )
        self._runtime.check_capabilities(provider, granted_capabilities)
        opts = opts or FetchOptions()
        endpoint = f"{provider.DEFAULT_BASE_URL}/{parsed.canonical_id}"

        async def _do_summary() -> FetchResult:
            if provider._client is None:
                provider._client = self._runtime.client
            return await provider.fetch(parsed, opts)

        t0 = time.perf_counter()
        try:
            result = await self._runtime.run_through_resilience(
                provider, opts, _do_summary
            )
        except (ProviderError, CircuitOpen) as exc:
            latency_ms = int((time.perf_counter() - t0) * 1000)
            self._runtime.log_thin_call(
                provider=provider,
                endpoint=endpoint,
                granted=granted_capabilities,
                workspace_id=workspace_id,
                latency_ms=latency_ms,
                exc=exc,
            )
            raise
        latency_ms = int((time.perf_counter() - t0) * 1000)
        self._runtime.log_thin_call(
            provider=provider,
            endpoint=endpoint,
            granted=granted_capabilities,
            workspace_id=workspace_id,
            latency_ms=latency_ms,
            status_code=result.status_code,
        )
        return result
