from __future__ import annotations

from pathlib import Path
from typing import Any, Iterator

from ..agent.action_completion import ActionCompletionOwner
from .agent_grants import AgentGrantStore
from .audit import AgentActionAuditStore
from .base import StoreSession, serialize_store_methods
from .external_cache import ExternalResourceCacheStore
from .managed_operation_rows import ManagedOperationRow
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

    def claim_managed_operation_owner(
        self, runtime_scope: str, owner_instance_id: str, *, now: float | None = None
    ) -> str | None:
        return self.operations.claim_managed_operation_owner(
            runtime_scope, owner_instance_id, now=now
        )

    def release_managed_operation_owner(
        self, runtime_scope: str, owner_instance_id: str
    ) -> bool:
        return self.operations.release_managed_operation_owner(
            runtime_scope, owner_instance_id
        )

    def insert_managed_operation(
        self,
        *,
        runtime_scope: str,
        scope_id: str,
        kind: str,
        subject_id: str,
        input_revision: str,
        submission_key: str,
        submission_payload_hash: str,
        actor_kind: str,
        actor_id: str,
        channel: str,
        owner_instance_id: str,
        now: float,
        cancellation_mode: str = "queued_only",
        result_reservation_bytes: int = 0,
        kind_contract_version: int = 1,
        operation_id: str | None = None,
        accepted_workspace_input: dict[str, Any] | None = None,
        retain_input: bool = False,
    ) -> str:
        return self.operations.insert_managed_operation(
            runtime_scope=runtime_scope,
            scope_id=scope_id,
            kind=kind,
            subject_id=subject_id,
            input_revision=input_revision,
            submission_key=submission_key,
            submission_payload_hash=submission_payload_hash,
            actor_kind=actor_kind,
            actor_id=actor_id,
            channel=channel,
            owner_instance_id=owner_instance_id,
            now=now,
            cancellation_mode=cancellation_mode,
            result_reservation_bytes=result_reservation_bytes,
            kind_contract_version=kind_contract_version,
            operation_id=operation_id,
            accepted_workspace_input=accepted_workspace_input,
            retain_input=retain_input,
        )

    def get_managed_operation(self, operation_id: str) -> ManagedOperationRow | None:
        return self.operations.get_managed_operation(operation_id)

    def require_managed_operation_inputs(self, runtime_scope: str) -> None:
        self.operations.require_managed_operation_inputs(runtime_scope)

    def prepare_managed_input_releases(self, runtime_scope: str) -> None:
        self.operations.prepare_managed_input_releases(runtime_scope)

    def list_managed_input_retentions(
        self, runtime_scope: str, state: str
    ) -> list[ManagedOperationRow]:
        return self.operations.list_managed_input_retentions(runtime_scope, state)

    def mark_managed_input_retention(
        self, operation_id: str, *, expected: str, state: str
    ) -> None:
        self.operations.mark_managed_input_retention(
            operation_id, expected=expected, state=state
        )

    def pending_managed_input_release_count(self) -> int:
        return self.operations.pending_managed_input_release_count()

    def insert_recorded_managed_operation(
        self,
        *,
        runtime_scope: str,
        scope_id: str,
        kind: str,
        reported_run_id: str,
        subject_id: str,
        input_revision: str,
        submission_payload_hash: str,
        actor_kind: str,
        actor_id: str,
        channel: str,
        owner_instance_id: str,
        provenance: dict[str, Any],
        now: float,
        kind_contract_version: int = 1,
        operation_id: str | None = None,
    ) -> str:
        return self.operations.insert_recorded_managed_operation(
            runtime_scope=runtime_scope,
            scope_id=scope_id,
            kind=kind,
            reported_run_id=reported_run_id,
            subject_id=subject_id,
            input_revision=input_revision,
            submission_payload_hash=submission_payload_hash,
            actor_kind=actor_kind,
            actor_id=actor_id,
            channel=channel,
            owner_instance_id=owner_instance_id,
            provenance=provenance,
            now=now,
            kind_contract_version=kind_contract_version,
            operation_id=operation_id,
        )

    def get_recorded_managed_operation(
        self, reported_run_id: str
    ) -> ManagedOperationRow | None:
        return self.operations.get_recorded_managed_operation(reported_run_id)

    def get_managed_operation_by_submission(
        self,
        *,
        runtime_scope: str,
        scope_id: str,
        actor_kind: str,
        actor_id: str,
        submission_key: str,
    ) -> ManagedOperationRow | None:
        return self.operations.get_managed_operation_by_submission(
            runtime_scope=runtime_scope,
            scope_id=scope_id,
            actor_kind=actor_kind,
            actor_id=actor_id,
            submission_key=submission_key,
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

    def get_active_managed_operation_by_identity(
        self,
        *,
        runtime_scope: str,
        scope_id: str,
        kind: str,
        subject_id: str,
        input_revision: str,
        actor_kind: str | None = None,
        actor_id: str | None = None,
    ) -> ManagedOperationRow | None:
        return self.operations.get_active_managed_operation_by_identity(
            runtime_scope=runtime_scope,
            scope_id=scope_id,
            kind=kind,
            subject_id=subject_id,
            input_revision=input_revision,
            actor_kind=actor_kind,
            actor_id=actor_id,
        )

    def list_managed_operations(
        self,
        *,
        runtime_scope: str,
        scope_id: str,
        subject_id: str | None = None,
        actor_kind: str | None = None,
        actor_id: str | None = None,
        limit: int = 100,
        offset: int = 0,
    ) -> list[ManagedOperationRow]:
        return self.operations.list_managed_operations(
            runtime_scope=runtime_scope,
            scope_id=scope_id,
            subject_id=subject_id,
            actor_kind=actor_kind,
            actor_id=actor_id,
            limit=limit,
            offset=offset,
        )

    def page_managed_operations(
        self,
        *,
        runtime_scope: str,
        scope_id: str,
        subject_id: str | None = None,
        actor_kind: str | None = None,
        actor_id: str | None = None,
        limit: int = 100,
        offset: int = 0,
    ) -> tuple[list[ManagedOperationRow], int, int | None]:
        return self.operations.page_managed_operations(
            runtime_scope=runtime_scope,
            scope_id=scope_id,
            subject_id=subject_id,
            actor_kind=actor_kind,
            actor_id=actor_id,
            limit=limit,
            offset=offset,
        )

    def managed_operation_initial_collection(
        self,
        *,
        runtime_scope: str,
        scope_id: str,
        terminal_limit: int,
        actor_kind: str | None = None,
        actor_id: str | None = None,
    ) -> tuple[list[ManagedOperationRow], int, int]:
        return self.operations.managed_operation_initial_collection(
            runtime_scope=runtime_scope,
            scope_id=scope_id,
            terminal_limit=terminal_limit,
            actor_kind=actor_kind,
            actor_id=actor_id,
        )

    def managed_operation_counts(
        self,
        *,
        runtime_scope: str,
        scope_id: str,
        actor_kind: str | None = None,
        actor_id: str | None = None,
    ) -> tuple[int, int]:
        return self.operations.managed_operation_counts(
            runtime_scope=runtime_scope,
            scope_id=scope_id,
            actor_kind=actor_kind,
            actor_id=actor_id,
        )

    def list_managed_operations_by_states(
        self,
        *,
        runtime_scope: str,
        owner_instance_id: str,
        states: set[str] | frozenset[str],
    ) -> list[ManagedOperationRow]:
        return self.operations.list_managed_operations_by_states(
            runtime_scope=runtime_scope,
            owner_instance_id=owner_instance_id,
            states=states,
        )

    def count_managed_operations_in_state(
        self, *, runtime_scope: str, state: str
    ) -> int:
        return self.operations.count_managed_operations_in_state(
            runtime_scope=runtime_scope, state=state
        )

    def managed_operation_storage_usage(self) -> dict[str, int]:
        return self.operations.managed_operation_storage_usage()

    def transition_managed_operation(
        self,
        operation_id: str,
        *,
        expected_states: set[str] | frozenset[str],
        state: str,
        owner_instance_id: str,
        now: float,
        history_expires_at: float | None = None,
        result_expires_at: float | None = None,
        result_status: str | None = None,
        clear_result_reservation: bool = False,
        error: dict[str, object] | None = None,
        mark_started: bool = False,
        mark_cancel_requested: bool = False,
        mark_settled: bool = False,
    ) -> ManagedOperationRow | None:
        return self.operations.transition_managed_operation(
            operation_id,
            expected_states=expected_states,
            state=state,
            owner_instance_id=owner_instance_id,
            now=now,
            history_expires_at=history_expires_at,
            result_expires_at=result_expires_at,
            result_status=result_status,
            clear_result_reservation=clear_result_reservation,
            error=error,
            mark_started=mark_started,
            mark_cancel_requested=mark_cancel_requested,
            mark_settled=mark_settled,
        )

    def interrupt_managed_operations(
        self,
        *,
        runtime_scope: str,
        previous_owner_instance_id: str,
        new_owner_instance_id: str,
        now: float,
    ) -> list[dict[str, Any]]:
        return self.operations.interrupt_managed_operations(
            runtime_scope=runtime_scope,
            previous_owner_instance_id=previous_owner_instance_id,
            new_owner_instance_id=new_owner_instance_id,
            now=now,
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

    def get_managed_operation_result(self, operation_id: str) -> dict[str, Any] | None:
        return self.operations.get_managed_operation_result(operation_id)

    def delete_managed_operation_result(self, operation_id: str) -> bool:
        return self.operations.delete_managed_operation_result(operation_id)

    def mark_managed_operation_result_released(
        self, operation_id: str, *, runtime_scope: str, now: float
    ) -> ManagedOperationRow | None:
        return self.operations.mark_managed_operation_result_released(
            operation_id, runtime_scope=runtime_scope, now=now
        )

    def admit_managed_document_action(
        self,
        *,
        operation_id: str,
        runtime_scope: str,
        action_id: str,
        actor_kind: str,
        actor_id: str,
        channel: str,
        target_document_id: str,
        native_owner_instance_id: str,
        request_sha256: str,
        recorded_at: float,
        max_pending: int,
    ) -> ManagedDocumentActionAdmission:
        return self.native_documents.admit_managed_document_action(
            operation_id=operation_id,
            runtime_scope=runtime_scope,
            action_id=action_id,
            actor_kind=actor_kind,
            actor_id=actor_id,
            channel=channel,
            target_document_id=target_document_id,
            native_owner_instance_id=native_owner_instance_id,
            request_sha256=request_sha256,
            recorded_at=recorded_at,
            max_pending=max_pending,
        )

    def has_pending_managed_document_action(self, operation_id: str) -> bool:
        return self.native_documents.has_pending_managed_document_action(operation_id)

    def get_managed_operation_action(self, action_id: str) -> dict[str, Any] | None:
        return self.native_documents.get_managed_operation_action(action_id)

    def page_pending_managed_document_actions(
        self,
        *,
        runtime_scope: str,
        limit: int = 32,
        after_action_id: str | None = None,
    ) -> tuple[list[dict[str, Any]], str | None]:
        return self.native_documents.page_pending_managed_document_actions(
            runtime_scope=runtime_scope,
            limit=limit,
            after_action_id=after_action_id,
        )

    def transition_managed_document_action(
        self,
        *,
        action_id: str,
        expected_outcome: str,
        outcome: str,
        details: dict[str, Any],
    ) -> dict[str, Any] | None:
        return self.native_documents.transition_managed_document_action(
            action_id=action_id,
            expected_outcome=expected_outcome,
            outcome=outcome,
            details=details,
        )

    def insert_managed_operation_action(
        self,
        *,
        operation_id: str,
        action: str,
        actor_kind: str,
        actor_id: str,
        channel: str,
        outcome: str,
        recorded_at: float,
        details: dict[str, Any] | None = None,
        action_id: str | None = None,
    ) -> str:
        return self.operations.insert_managed_operation_action(
            operation_id=operation_id,
            action=action,
            actor_kind=actor_kind,
            actor_id=actor_id,
            channel=channel,
            outcome=outcome,
            recorded_at=recorded_at,
            details=details,
            action_id=action_id,
        )

    def _compact_managed_operation_actions(self, operation_id: str) -> int:
        return self.operations._compact_managed_operation_actions(operation_id)

    def list_managed_operation_actions(
        self, operation_id: str, *, limit: int = 200
    ) -> list[dict[str, Any]]:
        return self.operations.list_managed_operation_actions(operation_id, limit=limit)

    def page_managed_operation_actions(
        self,
        operation_id: str,
        *,
        limit: int = 100,
        offset: int = 0,
    ) -> tuple[list[dict[str, Any]], int, int | None, int]:
        return self.operations.page_managed_operation_actions(
            operation_id, limit=limit, offset=offset
        )

    def link_agent_action_to_managed_operation(
        self, action_id: str, operation_id: str
    ) -> bool:
        return self.operations.link_agent_action_to_managed_operation(
            action_id, operation_id
        )

    def link_agent_action_operation(self, action_id: str, operation_id: str) -> bool:
        return self.operations.link_agent_action_operation(action_id, operation_id)

    def prune_managed_operations(
        self,
        *,
        runtime_scope: str,
        now: float,
        max_terminal_history: int,
    ) -> list[str]:
        return self.operations.prune_managed_operations(
            runtime_scope=runtime_scope,
            now=now,
            max_terminal_history=max_terminal_history,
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

    def widen_managed_agent_identity_scope(
        self,
        identity_id: str,
        *,
        capabilities: list[str],
        environment_id: str | None = None,
    ) -> bool:
        return self.grants.widen_managed_agent_identity_scope(
            identity_id, capabilities=capabilities, environment_id=environment_id
        )

    def authorize_local_mcp_discovery(
        self, identity_id: str, *, environment_id: str
    ) -> bool:
        return self.grants.authorize_local_mcp_discovery(
            identity_id, environment_id=environment_id
        )

    def get_agent_identity(self, identity_id: str) -> dict[str, Any] | None:
        return self.grants.get_agent_identity(identity_id)

    def get_agent_identity_by_api_key_hash(
        self, api_key_hash: str
    ) -> dict[str, Any] | None:
        return self.grants.get_agent_identity_by_api_key_hash(api_key_hash)

    def update_agent_identity_client(
        self, identity_id: str, *, client_name: str, client_version: str
    ) -> bool:
        return self.grants.update_agent_identity_client(
            identity_id, client_name=client_name, client_version=client_version
        )

    def bind_local_mcp_workspace(
        self, identity_id: str, *, workspace_id: str, workspace_label: str
    ) -> bool:
        return self.grants.bind_local_mcp_workspace(
            identity_id, workspace_id=workspace_id, workspace_label=workspace_label
        )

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

    def list_agent_identities(
        self, *, include_revoked: bool = False, limit: int = 200
    ) -> list[dict[str, Any]]:
        return self.grants.list_agent_identities(
            include_revoked=include_revoked, limit=limit
        )

    def list_active_agent_identities_for_settings(
        self,
        *,
        include_development: bool,
        managed_identity_id: str | None,
        limit: int,
        after: tuple[str, str] | None = None,
    ) -> list[dict[str, Any]]:
        return self.grants.list_active_agent_identities_for_settings(
            include_development=include_development,
            managed_identity_id=managed_identity_id,
            limit=limit,
            after=after,
        )

    def count_active_development_agent_identities(
        self, *, managed_identity_id: str | None
    ) -> int:
        return self.grants.count_active_development_agent_identities(
            managed_identity_id=managed_identity_id
        )

    def revoke_agent_identity(self, identity_id: str) -> bool:
        return self.grants.revoke_agent_identity(identity_id)

    def agent_design_owner(self, design_id: str) -> str | None:
        return self.grants.agent_design_owner(design_id)

    def agent_has_new_design_preview(
        self, agent_identity_id: str, design_id: str, version: int, fingerprint: str
    ) -> bool:
        return self.grants.agent_has_new_design_preview(
            agent_identity_id, design_id, version, fingerprint
        )

    def insert_agent_action(
        self,
        *,
        agent_identity_id: str,
        tool_name: str,
        parameters: dict[str, Any],
        authorized_scope: list[str] | None = None,
        action_id: str | None = None,
        authorization_state: str = "granted",
        parent_action_id: str | None = None,
        root_action_id: str | None = None,
        job_pool: str | None = None,
        job_cancelable: bool | None = None,
        job_duration: str | None = None,
        job_turn_id: str | None = None,
        idempotency_key_hash: str | None = None,
        idempotency_body_hash: str | None = None,
        completion_owner: ActionCompletionOwner = "job",
    ) -> str:
        return self.audit.insert_agent_action(
            agent_identity_id=agent_identity_id,
            tool_name=tool_name,
            parameters=parameters,
            authorized_scope=authorized_scope,
            action_id=action_id,
            authorization_state=authorization_state,
            parent_action_id=parent_action_id,
            root_action_id=root_action_id,
            job_pool=job_pool,
            job_cancelable=job_cancelable,
            job_duration=job_duration,
            job_turn_id=job_turn_id,
            idempotency_key_hash=idempotency_key_hash,
            idempotency_body_hash=idempotency_body_hash,
            completion_owner=completion_owner,
        )

    def complete_agent_action(
        self,
        action_id: str,
        *,
        result: dict[str, Any] | None = None,
        error: dict[str, Any] | None = None,
        terminal_expires_at: float | None = None,
        completion_owner: ActionCompletionOwner = "job",
    ) -> bool:
        return self.audit.complete_agent_action(
            action_id,
            result=result,
            error=error,
            terminal_expires_at=terminal_expires_at,
            completion_owner=completion_owner,
        )

    def reconcile_interrupted_agent_action(
        self,
        action_id: str,
        *,
        error: dict[str, Any],
        terminal_expires_at: float,
    ) -> dict[str, Any] | None:
        return self.audit.reconcile_interrupted_agent_action(
            action_id, error=error, terminal_expires_at=terminal_expires_at
        )

    def get_retained_agent_action_by_idempotency_hash(
        self,
        agent_identity_id: str,
        key_hash: str,
        *,
        now: float,
        include_unresolved: bool = False,
    ) -> dict[str, Any] | None:
        return self.audit.get_retained_agent_action_by_idempotency_hash(
            agent_identity_id,
            key_hash,
            now=now,
            include_unresolved=include_unresolved,
        )

    def insert_audit_record(
        self,
        *,
        action_id: str,
        actor_kind: str,
        actor_identity: str,
        actor_scope: list[str] | None = None,
        side_effects: list[dict[str, Any]] | None = None,
        capability_check: dict[str, Any] | None = None,
        before_state: dict[str, Any] | None = None,
        after_state: dict[str, Any] | None = None,
        plugin_identity_id: str | None = None,
        audit_id: str | None = None,
    ) -> str:
        return self.audit.insert_audit_record(
            action_id=action_id,
            actor_kind=actor_kind,
            actor_identity=actor_identity,
            actor_scope=actor_scope,
            side_effects=side_effects,
            capability_check=capability_check,
            before_state=before_state,
            after_state=after_state,
            plugin_identity_id=plugin_identity_id,
            audit_id=audit_id,
        )

    def insert_agent_artifact(
        self,
        *,
        agent_identity_id: str,
        kind: str,
        name: str,
        action_id: str | None = None,
        description: str | None = None,
        path: str | None = None,
        source_uri: str | None = None,
        resource_uri: str | None = None,
        mime_type: str | None = None,
        size_bytes: int | None = None,
        sha256: str | None = None,
        metadata: dict[str, Any] | None = None,
        provenance: dict[str, Any] | None = None,
        tags: list[str] | None = None,
        artifact_id: str | None = None,
    ) -> str:
        return self.audit.insert_agent_artifact(
            agent_identity_id=agent_identity_id,
            kind=kind,
            name=name,
            action_id=action_id,
            description=description,
            path=path,
            source_uri=source_uri,
            resource_uri=resource_uri,
            mime_type=mime_type,
            size_bytes=size_bytes,
            sha256=sha256,
            metadata=metadata,
            provenance=provenance,
            tags=tags,
            artifact_id=artifact_id,
        )

    def upsert_agent_artifact_for_action(
        self,
        *,
        agent_identity_id: str,
        action_id: str,
        kind: str,
        name: str,
        description: str | None = None,
        path: str | None = None,
        source_uri: str | None = None,
        mime_type: str | None = None,
        size_bytes: int | None = None,
        sha256: str | None = None,
        metadata: dict[str, Any] | None = None,
        provenance: dict[str, Any] | None = None,
        tags: list[str] | None = None,
    ) -> str:
        return self.audit.upsert_agent_artifact_for_action(
            agent_identity_id=agent_identity_id,
            action_id=action_id,
            kind=kind,
            name=name,
            description=description,
            path=path,
            source_uri=source_uri,
            mime_type=mime_type,
            size_bytes=size_bytes,
            sha256=sha256,
            metadata=metadata,
            provenance=provenance,
            tags=tags,
        )

    def insert_agent_analysis_run(
        self,
        *,
        agent_identity_id: str,
        name: str,
        status: str,
        command: dict[str, Any],
        action_id: str | None = None,
        resource_uri: str | None = None,
        cwd: str | None = None,
        inputs: list[dict[str, Any]] | None = None,
        outputs: list[dict[str, Any]] | None = None,
        metrics: dict[str, Any] | None = None,
        metadata: dict[str, Any] | None = None,
        started_at: str | None = None,
        completed_at: str | None = None,
        analysis_run_id: str | None = None,
    ) -> str:
        return self.audit.insert_agent_analysis_run(
            agent_identity_id=agent_identity_id,
            name=name,
            status=status,
            command=command,
            action_id=action_id,
            resource_uri=resource_uri,
            cwd=cwd,
            inputs=inputs,
            outputs=outputs,
            metrics=metrics,
            metadata=metadata,
            started_at=started_at,
            completed_at=completed_at,
            analysis_run_id=analysis_run_id,
        )

    def insert_agent_resource_link(
        self,
        *,
        agent_identity_id: str,
        source_uri: str,
        target_uri: str,
        relationship: str,
        action_id: str | None = None,
        resource_uri: str | None = None,
        metadata: dict[str, Any] | None = None,
        resource_link_id: str | None = None,
    ) -> str:
        return self.audit.insert_agent_resource_link(
            agent_identity_id=agent_identity_id,
            source_uri=source_uri,
            target_uri=target_uri,
            relationship=relationship,
            action_id=action_id,
            resource_uri=resource_uri,
            metadata=metadata,
            resource_link_id=resource_link_id,
        )

    def get_agent_action(self, action_id: str) -> dict[str, Any] | None:
        return self.audit.get_agent_action(action_id)

    def page_visible_agent_jobs(
        self,
        *,
        parent_human_identity_id: str,
        environment_id: str,
        limit: int = 100,
        offset: int = 0,
    ) -> tuple[list[dict[str, Any]], int, int, int, int | None]:
        return self.audit.page_visible_agent_jobs(
            parent_human_identity_id=parent_human_identity_id,
            environment_id=environment_id,
            limit=limit,
            offset=offset,
        )

    def get_visible_agent_job(
        self,
        action_id: str,
        *,
        parent_human_identity_id: str,
        environment_id: str,
    ) -> dict[str, Any] | None:
        return self.audit.get_visible_agent_job(
            action_id,
            parent_human_identity_id=parent_human_identity_id,
            environment_id=environment_id,
        )

    def list_incomplete_agent_actions(self) -> list[dict[str, Any]]:
        return self.audit.list_incomplete_agent_actions()

    def get_agent_artifact(self, artifact_id: str) -> dict[str, Any] | None:
        return self.audit.get_agent_artifact(artifact_id)

    def get_agent_analysis_run(self, analysis_run_id: str) -> dict[str, Any] | None:
        return self.audit.get_agent_analysis_run(analysis_run_id)

    def get_agent_resource_link(self, resource_link_id: str) -> dict[str, Any] | None:
        return self.audit.get_agent_resource_link(resource_link_id)

    def list_agent_artifacts(
        self,
        limit: int = 100,
        *,
        agent_identity_id: str | None = None,
    ) -> list[dict[str, Any]]:
        return self.audit.list_agent_artifacts(
            limit=limit, agent_identity_id=agent_identity_id
        )

    def list_agent_analysis_runs(
        self,
        limit: int = 100,
        *,
        agent_identity_id: str | None = None,
    ) -> list[dict[str, Any]]:
        return self.audit.list_agent_analysis_runs(
            limit=limit, agent_identity_id=agent_identity_id
        )

    def list_agent_resource_links(
        self,
        limit: int = 100,
        *,
        agent_identity_id: str | None = None,
    ) -> list[dict[str, Any]]:
        return self.audit.list_agent_resource_links(
            limit=limit, agent_identity_id=agent_identity_id
        )

    def get_audit_records_for_action(self, action_id: str) -> list[dict[str, Any]]:
        return self.audit.get_audit_records_for_action(action_id)

    def get_actions_for_root(self, root_action_id: str) -> list[dict[str, Any]]:
        return self.audit.get_actions_for_root(root_action_id)

    def trace_action_chain(self, action_id: str) -> list[dict[str, Any]]:
        return self.audit.trace_action_chain(action_id)

    def upsert_external_resource_stub(
        self,
        *,
        provider: str,
        external_id: str,
    ) -> str:
        return self.external_cache.upsert_external_resource_stub(
            provider=provider, external_id=external_id
        )

    def upsert_data_file(
        self,
        *,
        sha256: str,
        byte_size: int,
        mime_type: str | None = None,
        source_url: str | None = None,
        source_provider: str | None = None,
        license: str | None = None,
        attribution: str | None = None,
    ) -> str:
        return self.external_cache.upsert_data_file(
            sha256=sha256,
            byte_size=byte_size,
            mime_type=mime_type,
            source_url=source_url,
            source_provider=source_provider,
            license=license,
            attribution=attribution,
        )

    def get_data_file(self, sha256: str) -> dict[str, Any] | None:
        return self.external_cache.get_data_file(sha256)

    def touch_data_file(self, sha256: str) -> None:
        self.external_cache.touch_data_file(sha256)

    def list_data_files_by_lru(self, limit: int = 100) -> list[dict[str, Any]]:
        return self.external_cache.list_data_files_by_lru(limit=limit)

    def upsert_external_resource(
        self,
        *,
        provider: str,
        external_id: str,
        metadata: dict[str, Any],
        external_url: str | None = None,
        data_file_id: str | None = None,
        version_identifier: str | None = None,
        etag: str | None = None,
        license: str | None = None,
        attribution: str | None = None,
        resource_id: str | None = None,
    ) -> str:
        return self.external_cache.upsert_external_resource(
            provider=provider,
            external_id=external_id,
            metadata=metadata,
            external_url=external_url,
            data_file_id=data_file_id,
            version_identifier=version_identifier,
            etag=etag,
            license=license,
            attribution=attribution,
            resource_id=resource_id,
        )

    def get_external_resource(self, resource_id: str) -> dict[str, Any] | None:
        return self.external_cache.get_external_resource(resource_id)

    def get_external_resource_by_external_id(
        self, provider: str, external_id: str
    ) -> dict[str, Any] | None:
        return self.external_cache.get_external_resource_by_external_id(
            provider, external_id
        )

    def list_external_resources(
        self, provider: str | None = None, limit: int = 100
    ) -> list[dict[str, Any]]:
        return self.external_cache.list_external_resources(
            provider=provider, limit=limit
        )

    def upsert_external_resource_xref(
        self,
        *,
        from_resource_id: str,
        to_resource_id: str,
        xref_type: str,
        evidence: str,
        source_provider: str,
        confidence: float | None = None,
        version: str | None = None,
        identity: float | None = None,
        coverage: float | None = None,
        alignment_coords: dict[str, Any] | None = None,
        metadata: dict[str, Any] | None = None,
        xref_id: str | None = None,
    ) -> str:
        return self.external_cache.upsert_external_resource_xref(
            from_resource_id=from_resource_id,
            to_resource_id=to_resource_id,
            xref_type=xref_type,
            evidence=evidence,
            source_provider=source_provider,
            confidence=confidence,
            version=version,
            identity=identity,
            coverage=coverage,
            alignment_coords=alignment_coords,
            metadata=metadata,
            xref_id=xref_id,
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

    def upsert_external_resource_binding(
        self,
        *,
        workspace_id: str,
        source_kind: str,
        source_uri: str,
        external_resource_id: str,
        relationship: str,
        evidence: str,
        confidence: float | None = None,
        alignment_coords: dict[str, Any] | None = None,
        metadata: dict[str, Any] | None = None,
        binding_id: str | None = None,
    ) -> str:
        return self.external_cache.upsert_external_resource_binding(
            workspace_id=workspace_id,
            source_kind=source_kind,
            source_uri=source_uri,
            external_resource_id=external_resource_id,
            relationship=relationship,
            evidence=evidence,
            confidence=confidence,
            alignment_coords=alignment_coords,
            metadata=metadata,
            binding_id=binding_id,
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

    def insert_external_fetch_log(
        self,
        *,
        provider: str,
        endpoint: str,
        method: str,
        capability_check: dict[str, Any],
        workspace_id: str | None = None,
        status_code: int | None = None,
        latency_ms: int | None = None,
        bytes_received: int | None = None,
        cache_hit: bool = False,
        external_resource_id: str | None = None,
        failure_kind: str | None = None,
        log_id: str | None = None,
    ) -> str:
        return self.external_cache.insert_external_fetch_log(
            provider=provider,
            endpoint=endpoint,
            method=method,
            capability_check=capability_check,
            workspace_id=workspace_id,
            status_code=status_code,
            latency_ms=latency_ms,
            bytes_received=bytes_received,
            cache_hit=cache_hit,
            external_resource_id=external_resource_id,
            failure_kind=failure_kind,
            log_id=log_id,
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

    def archive_external_fetch_log_older_than(self, threshold_iso: str) -> int:
        return self.external_cache.archive_external_fetch_log_older_than(threshold_iso)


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
