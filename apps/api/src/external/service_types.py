from __future__ import annotations

from dataclasses import dataclass, field
from typing import Any

from .contract import Capability

_ANNOTATION_REQUIRED = [Capability.EXTERNAL_FETCH_ANNOTATION.value]
_HOMOLOGY_REQUIRED = [Capability.EXTERNAL_FETCH_HOMOLOGY.value]


class ServiceError(Exception):
    pass


class CapabilityDenied(ServiceError):
    def __init__(self, required: list[str], granted: list[str]) -> None:
        super().__init__(
            f"capability check failed: required={required} granted={granted}"
        )
        self.required = required
        self.granted = granted


class UnknownProvider(ServiceError):
    pass


class CircuitOpen(ServiceError):
    def __init__(self, origin: str, opens_at_s: float) -> None:
        super().__init__(
            f"circuit breaker open for {origin}; closes after {opens_at_s:.1f}s"
        )
        self.origin = origin
        self.opens_at_s = opens_at_s


class StructureTooLarge(ServiceError):
    failure_kind = "structure_too_large"

    def __init__(self, byte_count: int, max_bytes: int) -> None:
        super().__init__(f"structure response too large: {byte_count} > {max_bytes}")
        self.byte_count = byte_count
        self.max_bytes = max_bytes


class SequenceTooLarge(ServiceError):
    failure_kind = "sequence_too_large"

    def __init__(self, byte_count: int, max_bytes: int) -> None:
        super().__init__(f"sequence record too large: {byte_count} > {max_bytes}")
        self.byte_count = byte_count
        self.max_bytes = max_bytes


@dataclass(frozen=True)
class FetchRequest:
    provider: str
    raw_id: str
    workspace_id: str | None = None
    granted_capabilities: list[str] = field(default_factory=list)
    bind_to: dict[str, str] | None = None
    agent_action_id: str | None = None


@dataclass(frozen=True)
class FetchResponse:
    external_resource_id: str
    external_id: str
    cache_hit: bool
    license: str | None
    attribution: str | None
    metadata: dict[str, Any]
    xref_count: int
    binding_id: str | None = None
    agent_artifact_id: str | None = None


@dataclass(frozen=True)
class StructureBytesResponse:
    provider: str
    external_id: str
    served_external_id: str
    format: str
    content: bytes
    content_type: str
    source_url: str
    license: str
    attribution: str
    etag: str | None = None


@dataclass(frozen=True)
class SequenceBytesResponse:
    provider: str
    external_id: str
    format: str
    content: bytes
    content_type: str
    content_sha256: str
    source_url: str | None
    license: str | None
    attribution: str | None
    version_identifier: str | None
    etag: str | None
    metadata: dict[str, Any]


@dataclass(frozen=True)
class StructurePosterResponse:
    provider: str
    external_id: str
    content: bytes
    content_type: str
    source_url: str
    etag: str | None = None
    style: str | None = None
    cache_hit: bool = False
    render_version: str | None = None


@dataclass(frozen=True)
class RcsbSequenceSearchHit:
    identifier: str
    pdb_id: str
    entity_id: str | None
    score: float | None = None
    sequence_identity: float | None = None
    evalue: float | None = None
    bit_score: float | None = None


@dataclass(frozen=True)
class ProteinQueryEvidence:
    kind: str
    residue: str | None = None


@dataclass(frozen=True)
class ProteinQueryIdentity:
    kind: str
    normalized_length: int
    checksum_md5: str
    checksum_sha256: str
    canonical_form: str
    canonical_lookup_sequence: str
    canonical_form_applied: bool = True
    ineligible: bool = False
    ineligible_reason: str | None = None
    evidence: tuple[ProteinQueryEvidence, ...] = ()
