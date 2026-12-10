from __future__ import annotations

from collections.abc import Callable
from functools import wraps
from inspect import signature
from pathlib import Path
from types import MethodType
from typing import Any, Concatenate, Iterator, ParamSpec, TypeVar

from ..agent.action_completion import ActionCompletionOwner as ActionCompletionOwner
from .agent_grants import AgentGrantStore
from .audit import AgentActionAuditStore
from .base import StoreSession, serialize_store_methods
from .external_cache import ExternalResourceCacheStore
from .managed_operation_rows import ManagedOperationRow as ManagedOperationRow
from .migrations import CURRENT_SCHEMA_VERSION, get_schema_version, run_migrations
from .native_documents import NativeDocumentJournalStore
from .operations import ManagedOperationStore
from .schema import (
    MAX_MANAGED_OPERATION_ACTIONS_PER_OPERATION,
    PENDING_MANAGED_DOCUMENT_ACTION_OUTCOMES,
    ROLLBACK_SQL,
    SCHEMA_SQL,
    AgentActionInput,
    AgentIdentityInput,
    AuditRecordInput,
    DataFileInput,
    ExternalFetchLogInput,
    ExternalResourceBindingInput,
    ExternalResourceInput,
    ExternalResourceXrefInput,
    ManagedDocumentActionAdmission,
    default_db_path,
    new_uuid7,
    row_to_dict,
    to_managed_operation_row,
    utc_now,
)

_row_to_dict = row_to_dict
_managed_operation_row = to_managed_operation_row


_P = ParamSpec("_P")
_R = TypeVar("_R")


def _forward(
    repository: str, method: Callable[Concatenate[Any, _P], _R]
) -> Callable[Concatenate[ControlPlaneStore, _P], _R]:
    parameters = signature(method)

    @wraps(method)
    def forward(store: ControlPlaneStore, /, *args: _P.args, **kwargs: _P.kwargs) -> _R:
        target = getattr(getattr(store, repository), method.__name__)
        if isinstance(target, MethodType) and target.__func__ is method:
            return target(*args, **kwargs)
        arguments = parameters.bind(store, *args, **kwargs)
        arguments.apply_defaults()
        return target(*arguments.args[1:], **arguments.kwargs)

    forward.__qualname__ = f"ControlPlaneStore.{method.__name__}"
    forward.__module__ = __name__
    return forward


@serialize_store_methods
class ControlPlaneStore:
    def __init__(self, db_path: Path | str | None = None):
        self._session = StoreSession(db_path)
        self.db_path = self._session.db_path
        self._conn = self._session.conn
        self._tx_lock = self._session.tx_lock
        self.grants = AgentGrantStore(self._session)
        self.audit = AgentActionAuditStore(self._session)
        self.external_cache = ExternalResourceCacheStore(self._session)
        self.operations = ManagedOperationStore(self._session)
        self.native_documents = NativeDocumentJournalStore(
            self._session, operations=self.operations
        )

    @property
    def _tx_depth(self) -> int:
        return self._session.tx_depth

    @_tx_depth.setter
    def _tx_depth(self, value: int) -> None:
        self._session.tx_depth = value

    def _commit(self) -> None:
        self._session.commit()

    def transaction(self) -> Iterator[None]:
        return self._session.transaction()

    def durable_transaction(self) -> Iterator[None]:
        return self._session.durable_transaction()

    def schema_version(self) -> int:
        return get_schema_version(self._conn)

    def initialize(self) -> None:
        run_migrations(self._session)

    def rollback(self) -> None:
        self._conn.executescript(ROLLBACK_SQL)
        self._conn.execute("PRAGMA user_version = 0")
        self._commit()

    def close(self) -> None:
        global _STORE
        self._session.close()
        if _STORE is self:
            _STORE = None

    def vacuum(self) -> None:
        self._session.vacuum()

    claim_managed_operation_owner = _forward(
        "operations", ManagedOperationStore.claim_managed_operation_owner
    )

    release_managed_operation_owner = _forward(
        "operations", ManagedOperationStore.release_managed_operation_owner
    )

    insert_managed_operation = _forward(
        "operations", ManagedOperationStore.insert_managed_operation
    )

    get_managed_operation = _forward("operations", ManagedOperationStore.get_managed_operation)

    def require_managed_operation_inputs(self, runtime_scope: str) -> None:
        self.operations.require_managed_operation_inputs(runtime_scope)

    def prepare_managed_input_releases(self, runtime_scope: str) -> None:
        self.operations.prepare_managed_input_releases(runtime_scope)

    list_managed_input_retentions = _forward(
        "operations", ManagedOperationStore.list_managed_input_retentions
    )

    def mark_managed_input_retention(self, operation_id: str, *, expected: str, state: str) -> None:
        self.operations.mark_managed_input_retention(operation_id, expected=expected, state=state)

    pending_managed_input_release_count = _forward(
        "operations", ManagedOperationStore.pending_managed_input_release_count
    )

    insert_recorded_managed_operation = _forward(
        "operations", ManagedOperationStore.insert_recorded_managed_operation
    )

    get_recorded_managed_operation = _forward(
        "operations", ManagedOperationStore.get_recorded_managed_operation
    )

    get_managed_operation_by_submission = _forward(
        "operations", ManagedOperationStore.get_managed_operation_by_submission
    )

    def insert_managed_operation_submission(
        self,
        *,
        runtime_scope: str,
        scope_id: str,
        actor_kind: str,
        actor_id: str,
        submission_key: str,
        submission_payload_hash: str,
        operation_id: str,
        submitted_at: float,
    ) -> None:
        self.operations.insert_managed_operation_submission(
            runtime_scope=runtime_scope,
            scope_id=scope_id,
            actor_kind=actor_kind,
            actor_id=actor_id,
            submission_key=submission_key,
            submission_payload_hash=submission_payload_hash,
            operation_id=operation_id,
            submitted_at=submitted_at,
        )

    get_active_managed_operation_by_identity = _forward(
        "operations", ManagedOperationStore.get_active_managed_operation_by_identity
    )

    list_managed_operations = _forward("operations", ManagedOperationStore.list_managed_operations)

    page_managed_operations = _forward("operations", ManagedOperationStore.page_managed_operations)

    managed_operation_initial_collection = _forward(
        "operations", ManagedOperationStore.managed_operation_initial_collection
    )

    managed_operation_counts = _forward(
        "operations", ManagedOperationStore.managed_operation_counts
    )

    list_managed_operations_by_states = _forward(
        "operations", ManagedOperationStore.list_managed_operations_by_states
    )

    count_managed_operations_in_state = _forward(
        "operations", ManagedOperationStore.count_managed_operations_in_state
    )

    managed_operation_storage_usage = _forward(
        "operations", ManagedOperationStore.managed_operation_storage_usage
    )

    transition_managed_operation = _forward(
        "operations", ManagedOperationStore.transition_managed_operation
    )

    interrupt_managed_operations = _forward(
        "operations", ManagedOperationStore.interrupt_managed_operations
    )

    def put_managed_operation_result(
        self,
        operation_id: str,
        *,
        payload: dict[str, Any],
        size_bytes: int,
        result_schema_version: int = 1,
    ) -> None:
        self.operations.put_managed_operation_result(
            operation_id,
            payload=payload,
            size_bytes=size_bytes,
            result_schema_version=result_schema_version,
        )

    get_managed_operation_result = _forward(
        "operations", ManagedOperationStore.get_managed_operation_result
    )

    delete_managed_operation_result = _forward(
        "operations", ManagedOperationStore.delete_managed_operation_result
    )

    mark_managed_operation_result_released = _forward(
        "operations", ManagedOperationStore.mark_managed_operation_result_released
    )

    admit_managed_document_action = _forward(
        "native_documents", NativeDocumentJournalStore.admit_managed_document_action
    )

    has_pending_managed_document_action = _forward(
        "native_documents", NativeDocumentJournalStore.has_pending_managed_document_action
    )

    get_managed_operation_action = _forward(
        "native_documents", NativeDocumentJournalStore.get_managed_operation_action
    )

    page_pending_managed_document_actions = _forward(
        "native_documents", NativeDocumentJournalStore.page_pending_managed_document_actions
    )

    transition_managed_document_action = _forward(
        "native_documents", NativeDocumentJournalStore.transition_managed_document_action
    )

    insert_managed_operation_action = _forward(
        "operations", ManagedOperationStore.insert_managed_operation_action
    )

    _compact_managed_operation_actions = _forward(
        "operations", ManagedOperationStore._compact_managed_operation_actions
    )

    list_managed_operation_actions = _forward(
        "operations", ManagedOperationStore.list_managed_operation_actions
    )

    page_managed_operation_actions = _forward(
        "operations", ManagedOperationStore.page_managed_operation_actions
    )

    link_agent_action_to_managed_operation = _forward(
        "operations", ManagedOperationStore.link_agent_action_to_managed_operation
    )

    link_agent_action_operation = _forward(
        "operations", ManagedOperationStore.link_agent_action_operation
    )

    prune_managed_operations = _forward(
        "operations", ManagedOperationStore.prune_managed_operations
    )

    def ensure_agent_identity(
        self,
        identity_id: str,
        *,
        parent_human_identity_id: str = "local-human",
        scope: list[str] | None = None,
        expires_at: str | None = None,
        revoked: bool = False,
        label: str | None = None,
        kind: str | None = None,
        api_key_hash: str | None = None,
        created_at: str | None = None,
        revoked_at: str | None = None,
        origin: str | None = None,
        environment_id: str | None = None,
        created_by: str | None = None,
    ) -> None:
        self.grants.ensure_agent_identity(
            identity_id,
            parent_human_identity_id=parent_human_identity_id,
            scope=scope,
            expires_at=expires_at,
            revoked=revoked,
            label=label,
            kind=kind,
            api_key_hash=api_key_hash,
            created_at=created_at,
            revoked_at=revoked_at,
            origin=origin,
            environment_id=environment_id,
            created_by=created_by,
        )

    widen_managed_agent_identity_scope = _forward(
        "grants", AgentGrantStore.widen_managed_agent_identity_scope
    )

    authorize_local_mcp_discovery = _forward(
        "grants", AgentGrantStore.authorize_local_mcp_discovery
    )

    get_agent_identity = _forward("grants", AgentGrantStore.get_agent_identity)

    get_agent_identity_by_api_key_hash = _forward(
        "grants", AgentGrantStore.get_agent_identity_by_api_key_hash
    )

    update_agent_identity_client = _forward("grants", AgentGrantStore.update_agent_identity_client)

    bind_local_mcp_workspace = _forward("grants", AgentGrantStore.bind_local_mcp_workspace)

    def create_agent_identity(
        self,
        *,
        identity_id: str,
        parent_human_identity_id: str = "local-human",
        scope: list[str] | None = None,
        expires_at: str | None = None,
        label: str | None = None,
        kind: str | None = None,
        api_key_hash: str | None = None,
        created_at: str | None = None,
        origin: str | None = None,
        environment_id: str | None = None,
        created_by: str | None = None,
    ) -> None:
        self.grants.create_agent_identity(
            identity_id=identity_id,
            parent_human_identity_id=parent_human_identity_id,
            scope=scope,
            expires_at=expires_at,
            label=label,
            kind=kind,
            api_key_hash=api_key_hash,
            created_at=created_at,
            origin=origin,
            environment_id=environment_id,
            created_by=created_by,
        )

    list_agent_identities = _forward("grants", AgentGrantStore.list_agent_identities)

    list_active_agent_identities_for_settings = _forward(
        "grants", AgentGrantStore.list_active_agent_identities_for_settings
    )

    count_active_development_agent_identities = _forward(
        "grants", AgentGrantStore.count_active_development_agent_identities
    )

    revoke_agent_identity = _forward("grants", AgentGrantStore.revoke_agent_identity)

    agent_design_owner = _forward("grants", AgentGrantStore.agent_design_owner)

    agent_has_new_design_preview = _forward("grants", AgentGrantStore.agent_has_new_design_preview)

    insert_agent_action = _forward("audit", AgentActionAuditStore.insert_agent_action)

    complete_agent_action = _forward("audit", AgentActionAuditStore.complete_agent_action)

    reconcile_interrupted_agent_action = _forward(
        "audit", AgentActionAuditStore.reconcile_interrupted_agent_action
    )

    get_retained_agent_action_by_idempotency_hash = _forward(
        "audit", AgentActionAuditStore.get_retained_agent_action_by_idempotency_hash
    )

    insert_audit_record = _forward("audit", AgentActionAuditStore.insert_audit_record)

    insert_agent_artifact = _forward("audit", AgentActionAuditStore.insert_agent_artifact)

    upsert_agent_artifact_for_action = _forward(
        "audit", AgentActionAuditStore.upsert_agent_artifact_for_action
    )

    insert_agent_analysis_run = _forward("audit", AgentActionAuditStore.insert_agent_analysis_run)

    insert_agent_resource_link = _forward("audit", AgentActionAuditStore.insert_agent_resource_link)

    get_agent_action = _forward("audit", AgentActionAuditStore.get_agent_action)

    page_visible_agent_jobs = _forward("audit", AgentActionAuditStore.page_visible_agent_jobs)

    get_visible_agent_job = _forward("audit", AgentActionAuditStore.get_visible_agent_job)

    list_incomplete_agent_actions = _forward(
        "audit", AgentActionAuditStore.list_incomplete_agent_actions
    )

    get_agent_artifact = _forward("audit", AgentActionAuditStore.get_agent_artifact)

    get_agent_analysis_run = _forward("audit", AgentActionAuditStore.get_agent_analysis_run)

    get_agent_resource_link = _forward("audit", AgentActionAuditStore.get_agent_resource_link)

    def list_agent_artifacts(
        self,
        limit: int = 100,
        *,
        agent_identity_id: str | None = None,
    ) -> list[dict[str, Any]]:
        return self.audit.list_agent_artifacts(limit=limit, agent_identity_id=agent_identity_id)

    def list_agent_analysis_runs(
        self,
        limit: int = 100,
        *,
        agent_identity_id: str | None = None,
    ) -> list[dict[str, Any]]:
        return self.audit.list_agent_analysis_runs(limit=limit, agent_identity_id=agent_identity_id)

    def list_agent_resource_links(
        self,
        limit: int = 100,
        *,
        agent_identity_id: str | None = None,
    ) -> list[dict[str, Any]]:
        return self.audit.list_agent_resource_links(
            limit=limit, agent_identity_id=agent_identity_id
        )

    get_audit_records_for_action = _forward(
        "audit", AgentActionAuditStore.get_audit_records_for_action
    )

    get_actions_for_root = _forward("audit", AgentActionAuditStore.get_actions_for_root)

    trace_action_chain = _forward("audit", AgentActionAuditStore.trace_action_chain)

    upsert_external_resource_stub = _forward(
        "external_cache", ExternalResourceCacheStore.upsert_external_resource_stub
    )

    upsert_data_file = _forward("external_cache", ExternalResourceCacheStore.upsert_data_file)

    get_data_file = _forward("external_cache", ExternalResourceCacheStore.get_data_file)

    def touch_data_file(self, sha256: str) -> None:
        self.external_cache.touch_data_file(sha256)

    def list_data_files_by_lru(self, limit: int = 100) -> list[dict[str, Any]]:
        return self.external_cache.list_data_files_by_lru(limit=limit)

    upsert_external_resource = _forward(
        "external_cache", ExternalResourceCacheStore.upsert_external_resource
    )

    get_external_resource = _forward(
        "external_cache", ExternalResourceCacheStore.get_external_resource
    )

    get_external_resource_by_external_id = _forward(
        "external_cache", ExternalResourceCacheStore.get_external_resource_by_external_id
    )

    def list_external_resources(
        self, provider: str | None = None, limit: int = 100
    ) -> list[dict[str, Any]]:
        return self.external_cache.list_external_resources(provider=provider, limit=limit)

    upsert_external_resource_xref = _forward(
        "external_cache", ExternalResourceCacheStore.upsert_external_resource_xref
    )

    def list_external_resource_xrefs(
        self,
        from_resource_id: str | None = None,
        to_resource_id: str | None = None,
        xref_type: str | None = None,
        target_provider: str | None = None,
        limit: int = 100,
    ) -> list[dict[str, Any]]:
        return self.external_cache.list_external_resource_xrefs(
            from_resource_id=from_resource_id,
            to_resource_id=to_resource_id,
            xref_type=xref_type,
            target_provider=target_provider,
            limit=limit,
        )

    upsert_external_resource_binding = _forward(
        "external_cache", ExternalResourceCacheStore.upsert_external_resource_binding
    )

    def list_external_resource_bindings(
        self,
        workspace_id: str,
        source_uri: str | None = None,
        external_resource_id: str | None = None,
        limit: int = 100,
    ) -> list[dict[str, Any]]:
        return self.external_cache.list_external_resource_bindings(
            workspace_id,
            source_uri=source_uri,
            external_resource_id=external_resource_id,
            limit=limit,
        )

    insert_external_fetch_log = _forward(
        "external_cache", ExternalResourceCacheStore.insert_external_fetch_log
    )

    def list_external_fetch_log(
        self,
        provider: str | None = None,
        workspace_id: str | None = None,
        since: str | None = None,
        limit: int = 100,
    ) -> list[dict[str, Any]]:
        return self.external_cache.list_external_fetch_log(
            provider=provider,
            workspace_id=workspace_id,
            since=since,
            limit=limit,
        )

    def ensure_external_fetch_log_archive_schema(self) -> None:
        self.external_cache.ensure_external_fetch_log_archive_schema()

    archive_external_fetch_log_older_than = _forward(
        "external_cache", ExternalResourceCacheStore.archive_external_fetch_log_older_than
    )


_STORE: ControlPlaneStore | None = None


def get_control_plane_store() -> ControlPlaneStore:
    global _STORE
    if _STORE is None:
        _STORE = ControlPlaneStore()
        _STORE.initialize()
    return _STORE


def initialize_control_plane(db_path: Path | str | None = None) -> ControlPlaneStore:
    global _STORE
    if _STORE is not None:
        _STORE.close()
    _STORE = ControlPlaneStore(db_path)
    _STORE.initialize()
    return _STORE


__all__ = [
    "AgentActionAuditStore",
    "AgentActionInput",
    "AgentGrantStore",
    "AgentIdentityInput",
    "AuditRecordInput",
    "CURRENT_SCHEMA_VERSION",
    "ControlPlaneStore",
    "DataFileInput",
    "ExternalFetchLogInput",
    "ExternalResourceBindingInput",
    "ExternalResourceCacheStore",
    "ExternalResourceInput",
    "ExternalResourceXrefInput",
    "MAX_MANAGED_OPERATION_ACTIONS_PER_OPERATION",
    "ManagedDocumentActionAdmission",
    "ManagedOperationStore",
    "NativeDocumentJournalStore",
    "PENDING_MANAGED_DOCUMENT_ACTION_OUTCOMES",
    "ROLLBACK_SQL",
    "SCHEMA_SQL",
    "default_db_path",
    "get_control_plane_store",
    "initialize_control_plane",
    "new_uuid7",
    "utc_now",
]
