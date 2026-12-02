from __future__ import annotations

import json
from typing import Any

from .base import DomainRepository, StoreSession, serialize_store_methods
from .operations import ManagedOperationStore
from .schema import (
    PENDING_MANAGED_DOCUMENT_ACTION_OUTCOMES,
    ManagedDocumentActionAdmission,
    row_to_dict,
)


@serialize_store_methods
class NativeDocumentJournalStore(DomainRepository):
    def __init__(
        self,
        session: StoreSession,
        *,
        operations: ManagedOperationStore | None = None,
    ) -> None:
        super().__init__(session)
        self._operations = operations or ManagedOperationStore(session)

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
        if (
            not isinstance(max_pending, int)
            or isinstance(max_pending, bool)
            or max_pending < 1
        ):
            raise ValueError("Pending document action capacity must be positive")
        if (actor_kind, channel) not in {
            ("human", "desktop_ui"),
            ("human", "managed_cli"),
            ("agent", "agent"),
        }:
            raise ValueError("Document action actor and channel are inconsistent")
        if any(
            not value.strip()
            for value in (
                action_id,
                actor_id,
                target_document_id,
                native_owner_instance_id,
            )
        ):
            raise ValueError("Document action identities must not be empty")
        if (
            len(action_id) > 128
            or len(actor_id) > 256
            or len(target_document_id) > 1024
            or len(native_owner_instance_id) > 128
            or not request_sha256.startswith("sha256:")
            or len(request_sha256) != 71
            or any(value not in "0123456789abcdef" for value in request_sha256[7:])
        ):
            raise ValueError("Document action identity or request digest is invalid")
        with self.transaction():
            operation = self._operations.get_managed_operation(operation_id)
            if operation is None or operation["runtime_scope"] != runtime_scope:
                return ManagedDocumentActionAdmission("not_found")
            existing = row_to_dict(
                self._conn.execute(
                    "SELECT * FROM managed_operation_action WHERE id = ?", (action_id,)
                ).fetchone()
            )
            if existing is not None:
                details = existing["details_json"]
                matches = (
                    isinstance(details, dict)
                    and existing["operation_id"] == operation_id
                    and existing["action"] == "apply_to_document"
                    and existing["actor_kind"] == actor_kind
                    and existing["actor_id"] == actor_id
                    and existing["channel"] == channel
                    and details.get("target_document_id") == target_document_id
                    and details.get("request_sha256") == request_sha256
                )
                return ManagedDocumentActionAdmission(
                    "existing" if matches else "conflict", existing if matches else None
                )
            if operation["subject_id"] != target_document_id:
                return ManagedDocumentActionAdmission("conflict")
            if (
                operation["state"] != "succeeded"
                or operation["result_status"] != "available"
                or self._operations.get_managed_operation_result(operation_id) is None
            ):
                return ManagedDocumentActionAdmission("unavailable")
            if self.has_pending_managed_document_action(operation_id):
                return ManagedDocumentActionAdmission("busy")
            pending = self._conn.execute(
                """
                SELECT COUNT(*) FROM managed_operation_action action
                JOIN managed_operation operation ON operation.id = action.operation_id
                WHERE operation.runtime_scope = ? AND action.outcome IN (?, ?, ?)
                """,
                (runtime_scope, *PENDING_MANAGED_DOCUMENT_ACTION_OUTCOMES),
            ).fetchone()[0]
            if pending >= max_pending:
                return ManagedDocumentActionAdmission("full")
            self._operations.insert_managed_operation_action(
                operation_id=operation_id,
                action="apply_to_document",
                actor_kind=actor_kind,
                actor_id=actor_id,
                channel=channel,
                outcome="document_admitted",
                recorded_at=recorded_at,
                action_id=action_id,
                details={
                    "target_document_id": target_document_id,
                    "native_owner_instance_id": native_owner_instance_id,
                    "request_sha256": request_sha256,
                    "admitted_at": recorded_at,
                },
            )
            record = row_to_dict(
                self._conn.execute(
                    "SELECT * FROM managed_operation_action WHERE id = ?", (action_id,)
                ).fetchone()
            )
            return ManagedDocumentActionAdmission("admitted", record)

    def has_pending_managed_document_action(self, operation_id: str) -> bool:
        row = self._conn.execute(
            """
            SELECT 1 FROM managed_operation_action
            WHERE operation_id = ? AND outcome IN (?, ?, ?)
            LIMIT 1
            """,
            (operation_id, *PENDING_MANAGED_DOCUMENT_ACTION_OUTCOMES),
        ).fetchone()
        return row is not None

    def get_managed_operation_action(self, action_id: str) -> dict[str, Any] | None:
        return row_to_dict(
            self._conn.execute(
                "SELECT * FROM managed_operation_action WHERE id = ?", (action_id,)
            ).fetchone()
        )

    def page_pending_managed_document_actions(
        self,
        *,
        runtime_scope: str,
        limit: int = 32,
        after_action_id: str | None = None,
    ) -> tuple[list[dict[str, Any]], str | None]:
        if (
            isinstance(limit, bool)
            or not isinstance(limit, int)
            or not 1 <= limit <= 32
        ):
            raise ValueError("Pending document pages must contain 1 to 32 actions")
        if after_action_id is not None and (
            not isinstance(after_action_id, str) or not 1 <= len(after_action_id) <= 128
        ):
            raise ValueError("The pending action cursor is invalid")
        rows = self._conn.execute(
            """
            SELECT action.*, operation.kind AS operation_kind
            FROM managed_operation_action action
            JOIN managed_operation operation ON operation.id = action.operation_id
            WHERE operation.runtime_scope = ? AND action.action = 'apply_to_document'
              AND action.outcome IN (?, ?, ?) AND action.id > ?
            ORDER BY action.id LIMIT ?
            """,
            (
                runtime_scope,
                *PENDING_MANAGED_DOCUMENT_ACTION_OUTCOMES,
                after_action_id or "",
                limit + 1,
            ),
        ).fetchall()
        next_action_id = rows[limit - 1]["id"] if len(rows) > limit else None
        return [row_to_dict(row) for row in rows[:limit]], next_action_id

    def transition_managed_document_action(
        self,
        *,
        action_id: str,
        expected_outcome: str,
        outcome: str,
        details: dict[str, Any],
    ) -> dict[str, Any] | None:
        with self.transaction():
            cursor = self._conn.execute(
                """
                UPDATE managed_operation_action SET outcome = ?, details_json = ?
                WHERE id = ? AND action = 'apply_to_document' AND outcome = ?
                """,
                (
                    outcome,
                    json.dumps(details, sort_keys=True),
                    action_id,
                    expected_outcome,
                ),
            )
            if not cursor.rowcount:
                return None
            return self.get_managed_operation_action(action_id)
