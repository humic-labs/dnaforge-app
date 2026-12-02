from __future__ import annotations

import json
import time
from typing import Any

from .base import DomainRepository, serialize_store_methods
from .managed_operation_rows import ManagedOperationRow
from .schema import (
    MAX_MANAGED_OPERATION_ACTIONS_PER_OPERATION,
    PENDING_MANAGED_DOCUMENT_ACTION_OUTCOMES,
    new_uuid7,
    row_to_dict,
    to_managed_operation_row,
)


@serialize_store_methods
class ManagedOperationStore(DomainRepository):
    def claim_managed_operation_owner(
        self, runtime_scope: str, owner_instance_id: str, *, now: float | None = None
    ) -> str | None:
        with self.transaction():
            previous = self._conn.execute(
                "SELECT owner_instance_id FROM managed_operation_owner WHERE runtime_scope = ?",
                (runtime_scope,),
            ).fetchone()
            self._conn.execute(
                """
                INSERT INTO managed_operation_owner (runtime_scope, owner_instance_id, acquired_at)
                VALUES (?, ?, ?)
                ON CONFLICT(runtime_scope) DO UPDATE SET
                  owner_instance_id = excluded.owner_instance_id,
                  acquired_at = excluded.acquired_at
                """,
                (runtime_scope, owner_instance_id, time.time() if now is None else now),
            )
            return previous["owner_instance_id"] if previous is not None else None

    def release_managed_operation_owner(
        self, runtime_scope: str, owner_instance_id: str
    ) -> bool:
        cursor = self._conn.execute(
            "DELETE FROM managed_operation_owner WHERE runtime_scope = ? AND owner_instance_id = ?",
            (runtime_scope, owner_instance_id),
        )
        self._commit()
        return bool(cursor.rowcount)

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
        operation_id = operation_id or new_uuid7()
        with self.transaction():
            self._conn.execute(
                """
                INSERT INTO managed_operation (
                  id, runtime_scope, scope_id, kind, kind_contract_version,
                  subject_id, input_revision, submission_key,
                  submission_payload_hash, actor_kind, actor_id, channel,
                  cancellation_mode, owner_instance_id, version, state,
                  created_at, updated_at, result_reservation_bytes, accepted_workspace_input_json,
                  input_retention_state
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, 'queued', ?, ?, ?, ?, ?)
                """,
                (
                    operation_id,
                    runtime_scope,
                    scope_id,
                    kind,
                    kind_contract_version,
                    subject_id,
                    input_revision,
                    submission_key,
                    submission_payload_hash,
                    actor_kind,
                    actor_id,
                    channel,
                    cancellation_mode,
                    owner_instance_id,
                    now,
                    now,
                    result_reservation_bytes,
                    (
                        json.dumps(
                            accepted_workspace_input,
                            sort_keys=True,
                            separators=(",", ":"),
                        )
                        if accepted_workspace_input is not None
                        else None
                    ),
                    "retain_pending" if retain_input else "none",
                ),
            )
            self.insert_managed_operation_submission(
                runtime_scope=runtime_scope,
                scope_id=scope_id,
                actor_kind=actor_kind,
                actor_id=actor_id,
                submission_key=submission_key,
                submission_payload_hash=submission_payload_hash,
                operation_id=operation_id,
                submitted_at=now,
            )
        return operation_id

    def get_managed_operation(self, operation_id: str) -> ManagedOperationRow | None:
        row = self._conn.execute(
            "SELECT * FROM managed_operation WHERE id = ?", (operation_id,)
        ).fetchone()
        return to_managed_operation_row(row)

    def require_managed_operation_inputs(self, runtime_scope: str) -> None:
        self._conn.execute(
            """
            UPDATE managed_operation SET input_retention_state = 'retain_pending'
            WHERE runtime_scope = ? AND accepted_workspace_input_json IS NOT NULL
              AND input_retention_state = 'none'
              AND (state IN ('queued','running','stopping') OR result_status = 'available')
            """,
            (runtime_scope,),
        )
        self._commit()

    def prepare_managed_input_releases(self, runtime_scope: str) -> None:
        self._conn.execute(
            """
            UPDATE managed_operation SET input_retention_state = 'release_pending'
            WHERE runtime_scope = ? AND input_retention_state IN ('retain_pending','held')
              AND state IN ('succeeded','failed','canceled','interrupted')
              AND result_status != 'available'
            """,
            (runtime_scope,),
        )
        self._commit()

    def list_managed_input_retentions(
        self, runtime_scope: str, state: str
    ) -> list[ManagedOperationRow]:
        return [
            to_managed_operation_row(row)
            for row in self._conn.execute(
                "SELECT * FROM managed_operation WHERE runtime_scope = ? AND input_retention_state = ? "
                "ORDER BY created_at, id",
                (runtime_scope, state),
            )
        ]

    def mark_managed_input_retention(
        self, operation_id: str, *, expected: str, state: str
    ) -> None:
        cursor = self._conn.execute(
            "UPDATE managed_operation SET input_retention_state = ? "
            "WHERE id = ? AND input_retention_state = ?",
            (state, operation_id, expected),
        )
        self._commit()
        if cursor.rowcount != 1:
            raise RuntimeError(
                "Operation input retention changed during reconciliation"
            )

    def pending_managed_input_release_count(self) -> int:
        return self._conn.execute(
            "SELECT count(*) FROM managed_operation WHERE input_retention_state "
            "IN ('retain_pending','held','release_pending') "
            "AND state IN ('succeeded','failed','canceled','interrupted') AND result_status != 'available'"
        ).fetchone()[0]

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
        operation_id = operation_id or new_uuid7()
        submission_key = f"recorded:{reported_run_id}"
        with self.transaction():
            self._conn.execute(
                """
                INSERT INTO managed_operation (
                  id, runtime_scope, scope_id, kind, kind_contract_version,
                  origin, reported_run_id, subject_id, input_revision, submission_key,
                  submission_payload_hash, actor_kind, actor_id, channel,
                  cancellation_mode, owner_instance_id, version, state,
                  created_at, updated_at, settled_at, result_status,
                  result_reservation_bytes, provenance_json
                ) VALUES (
                  ?, ?, ?, ?, ?, 'recorded', ?, ?, ?, ?, ?, ?, ?, ?,
                  'queued_only', ?, 1, 'succeeded', ?, ?, ?, 'available', 0, ?
                )
                """,
                (
                    operation_id,
                    runtime_scope,
                    scope_id,
                    kind,
                    kind_contract_version,
                    reported_run_id,
                    subject_id,
                    input_revision,
                    submission_key,
                    submission_payload_hash,
                    actor_kind,
                    actor_id,
                    channel,
                    owner_instance_id,
                    now,
                    now,
                    now,
                    json.dumps(provenance, sort_keys=True, separators=(",", ":")),
                ),
            )
            self.insert_managed_operation_submission(
                runtime_scope=runtime_scope,
                scope_id=scope_id,
                actor_kind=actor_kind,
                actor_id=actor_id,
                submission_key=submission_key,
                submission_payload_hash=submission_payload_hash,
                operation_id=operation_id,
                submitted_at=now,
            )
        return operation_id

    def get_recorded_managed_operation(
        self, reported_run_id: str
    ) -> ManagedOperationRow | None:
        row = self._conn.execute(
            """
            SELECT * FROM managed_operation
            WHERE origin = 'recorded' AND reported_run_id = ?
            """,
            (reported_run_id,),
        ).fetchone()
        return to_managed_operation_row(row)

    def get_managed_operation_by_submission(
        self,
        *,
        runtime_scope: str,
        scope_id: str,
        actor_kind: str,
        actor_id: str,
        submission_key: str,
    ) -> ManagedOperationRow | None:
        row = self._conn.execute(
            """
            SELECT operation.*,
                   submission.submission_payload_hash AS matched_submission_payload_hash
            FROM managed_operation_submission AS submission
            JOIN managed_operation AS operation ON operation.id = submission.operation_id
            WHERE submission.runtime_scope = ? AND submission.scope_id = ?
              AND submission.actor_kind = ? AND submission.actor_id = ?
              AND submission.submission_key = ?
            """,
            (runtime_scope, scope_id, actor_kind, actor_id, submission_key),
        ).fetchone()
        return to_managed_operation_row(row)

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
        self._conn.execute(
            """
            INSERT INTO managed_operation_submission (
              runtime_scope, scope_id, actor_kind, actor_id, submission_key,
              submission_payload_hash, operation_id, submitted_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                runtime_scope,
                scope_id,
                actor_kind,
                actor_id,
                submission_key,
                submission_payload_hash,
                operation_id,
                submitted_at,
            ),
        )
        self._commit()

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
        if (actor_kind is None) != (actor_id is None):
            raise ValueError("actor_kind and actor_id must be provided together")
        clauses = [
            "runtime_scope = ?",
            "scope_id = ?",
            "kind = ?",
            "subject_id = ?",
            "input_revision = ?",
            "state IN ('queued', 'running', 'stopping')",
        ]
        parameters: list[Any] = [
            runtime_scope,
            scope_id,
            kind,
            subject_id,
            input_revision,
        ]
        if actor_kind is not None and actor_id is not None:
            clauses.extend(["actor_kind = ?", "actor_id = ?"])
            parameters.extend([actor_kind, actor_id])
        row = self._conn.execute(
            f"""
            SELECT * FROM managed_operation
            WHERE {" AND ".join(clauses)}
            ORDER BY created_at ASC, id ASC
            LIMIT 1
            """,
            parameters,
        ).fetchone()
        return to_managed_operation_row(row)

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
        rows, _total, _next_offset = self.page_managed_operations(
            runtime_scope=runtime_scope,
            scope_id=scope_id,
            subject_id=subject_id,
            actor_kind=actor_kind,
            actor_id=actor_id,
            limit=limit,
            offset=offset,
        )
        return rows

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
        if (actor_kind is None) != (actor_id is None):
            raise ValueError("actor_kind and actor_id must be provided together")
        safe_limit = max(1, min(limit, 500))
        safe_offset = max(0, offset)
        clauses = ["runtime_scope = ?", "scope_id = ?"]
        parameters: list[Any] = [runtime_scope, scope_id]
        if subject_id is not None:
            clauses.append("subject_id = ?")
            parameters.append(subject_id)
        if actor_kind is not None and actor_id is not None:
            clauses.extend(["actor_kind = ?", "actor_id = ?"])
            parameters.extend([actor_kind, actor_id])
        predicate = " AND ".join(clauses)
        with self.transaction():
            count_row = self._conn.execute(
                f"SELECT COUNT(*) AS count FROM managed_operation WHERE {predicate}",
                parameters,
            ).fetchone()
            rows = self._conn.execute(
                f"""
                SELECT * FROM managed_operation
                WHERE {predicate}
                ORDER BY created_at DESC, id DESC
                LIMIT ? OFFSET ?
                """,
                (*parameters, safe_limit + 1, safe_offset),
            ).fetchall()
        total = int(count_row["count"] if count_row is not None else 0)
        has_more = len(rows) > safe_limit
        values = [
            to_managed_operation_row(row) for row in rows[:safe_limit] if row is not None
        ]
        next_offset = safe_offset + len(values) if has_more else None
        return values, total, next_offset

    def managed_operation_initial_collection(
        self,
        *,
        runtime_scope: str,
        scope_id: str,
        terminal_limit: int,
        actor_kind: str | None = None,
        actor_id: str | None = None,
    ) -> tuple[list[ManagedOperationRow], int, int]:
        if (actor_kind is None) != (actor_id is None):
            raise ValueError("actor_kind and actor_id must be provided together")
        clauses = ["runtime_scope = ?", "scope_id = ?"]
        parameters: list[Any] = [runtime_scope, scope_id]
        if actor_kind is not None and actor_id is not None:
            clauses.extend(["actor_kind = ?", "actor_id = ?"])
            parameters.extend([actor_kind, actor_id])
        predicate = " AND ".join(clauses)
        with self.transaction():
            active = self._conn.execute(
                f"""
                SELECT * FROM managed_operation
                WHERE {predicate}
                  AND state IN ('queued','running','stopping')
                ORDER BY created_at DESC, id DESC
                """,
                parameters,
            ).fetchall()
            terminal_count_row = self._conn.execute(
                f"""
                SELECT COUNT(*) AS count FROM managed_operation
                WHERE {predicate}
                  AND state IN ('succeeded','failed','canceled','interrupted')
                """,
                parameters,
            ).fetchone()
            terminal = self._conn.execute(
                f"""
                SELECT * FROM managed_operation
                WHERE {predicate}
                  AND state IN ('succeeded','failed','canceled','interrupted')
                ORDER BY created_at DESC, id DESC
                LIMIT ?
                """,
                (*parameters, max(1, terminal_limit)),
            ).fetchall()
        values = [
            to_managed_operation_row(row)
            for row in (*active, *terminal)
            if row is not None
        ]
        values.sort(key=lambda row: (row["created_at"], row["id"]), reverse=True)
        terminal_count = int(
            terminal_count_row["count"] if terminal_count_row is not None else 0
        )
        return values, len(active), terminal_count

    def managed_operation_counts(
        self,
        *,
        runtime_scope: str,
        scope_id: str,
        actor_kind: str | None = None,
        actor_id: str | None = None,
    ) -> tuple[int, int]:
        if (actor_kind is None) != (actor_id is None):
            raise ValueError("actor_kind and actor_id must be provided together")
        clauses = ["runtime_scope = ?", "scope_id = ?"]
        parameters: list[Any] = [runtime_scope, scope_id]
        if actor_kind is not None and actor_id is not None:
            clauses.extend(["actor_kind = ?", "actor_id = ?"])
            parameters.extend([actor_kind, actor_id])
        row = self._conn.execute(
            f"""
            SELECT
              SUM(CASE WHEN state IN ('queued','running','stopping') THEN 1 ELSE 0 END)
                AS active_count,
              SUM(CASE WHEN state IN ('succeeded','failed','canceled','interrupted') THEN 1 ELSE 0 END)
                AS terminal_count
            FROM managed_operation
            WHERE {" AND ".join(clauses)}
            """,
            parameters,
        ).fetchone()
        return (
            int(row["active_count"] or 0) if row is not None else 0,
            int(row["terminal_count"] or 0) if row is not None else 0,
        )

    def list_managed_operations_by_states(
        self,
        *,
        runtime_scope: str,
        owner_instance_id: str,
        states: set[str] | frozenset[str],
    ) -> list[ManagedOperationRow]:
        if not states:
            return []
        placeholders = ",".join("?" for _ in states)
        rows = self._conn.execute(
            f"""
            SELECT * FROM managed_operation
            WHERE runtime_scope = ? AND owner_instance_id = ?
              AND state IN ({placeholders})
            ORDER BY created_at, id
            """,
            (runtime_scope, owner_instance_id, *sorted(states)),
        ).fetchall()
        return [to_managed_operation_row(row) for row in rows if row is not None]

    def count_managed_operations_in_state(
        self, *, runtime_scope: str, state: str
    ) -> int:
        row = self._conn.execute(
            "SELECT COUNT(*) AS count FROM managed_operation WHERE runtime_scope = ? AND state = ?",
            (runtime_scope, state),
        ).fetchone()
        return int(row["count"] if row is not None else 0)

    def managed_operation_storage_usage(self) -> dict[str, int]:
        row = self._conn.execute("""
            SELECT
              COALESCE((SELECT SUM(size_bytes) FROM managed_operation_result), 0)
                AS retained_bytes,
              COALESCE((SELECT SUM(result_reservation_bytes) FROM managed_operation), 0)
                AS reserved_bytes,
              (SELECT COUNT(*) FROM managed_operation_result) AS retained_count,
              (SELECT COUNT(*) FROM managed_operation
               WHERE result_reservation_bytes > 0) AS reserved_count
            """).fetchone()
        return {
            "retained_bytes": int(row["retained_bytes"] if row is not None else 0),
            "reserved_bytes": int(row["reserved_bytes"] if row is not None else 0),
            "retained_count": int(row["retained_count"] if row is not None else 0),
            "reserved_count": int(row["reserved_count"] if row is not None else 0),
        }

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
        if not expected_states:
            return None
        placeholders = ",".join("?" for _ in expected_states)
        values: list[Any] = [
            state,
            owner_instance_id,
            now,
            now if mark_started else None,
            now if mark_cancel_requested else None,
            now if mark_settled else None,
            history_expires_at,
            result_expires_at,
            result_status,
            1 if clear_result_reservation else 0,
            json.dumps(error, sort_keys=True) if error is not None else None,
            operation_id,
            owner_instance_id,
            *sorted(expected_states),
        ]
        cursor = self._conn.execute(
            f"""
            UPDATE managed_operation
            SET state = ?, owner_instance_id = ?, version = version + 1,
                updated_at = ?,
                started_at = COALESCE(started_at, ?),
                cancel_requested_at = COALESCE(cancel_requested_at, ?),
                settled_at = COALESCE(settled_at, ?),
                history_expires_at = COALESCE(?, history_expires_at),
                result_expires_at = COALESCE(?, result_expires_at),
                result_status = COALESCE(?, result_status),
                result_reservation_bytes = CASE WHEN ? THEN 0 ELSE result_reservation_bytes END,
                error_json = ?
            WHERE id = ? AND owner_instance_id = ? AND state IN ({placeholders})
            """,
            values,
        )
        self._commit()
        if not cursor.rowcount:
            return None
        return self.get_managed_operation(operation_id)

    def interrupt_managed_operations(
        self,
        *,
        runtime_scope: str,
        previous_owner_instance_id: str,
        new_owner_instance_id: str,
        now: float,
    ) -> list[dict[str, Any]]:
        with self.transaction():
            rows = self._conn.execute(
                """
                SELECT id FROM managed_operation
                WHERE runtime_scope = ? AND owner_instance_id = ?
                  AND state IN ('queued','running','stopping')
                """,
                (runtime_scope, previous_owner_instance_id),
            ).fetchall()
            recovered: list[dict[str, Any]] = []
            error = {
                "code": "OWNER_INTERRUPTED",
                "message": "The managed runtime stopped before this operation settled.",
            }
            for row in rows:
                operation_id = row["id"]
                updated = self._conn.execute(
                    """
                    UPDATE managed_operation
                    SET state = 'interrupted', owner_instance_id = ?,
                        version = version + 1, updated_at = ?, settled_at = ?,
                        result_reservation_bytes = 0, error_json = ?
                    WHERE id = ? AND owner_instance_id = ?
                      AND state IN ('queued','running','stopping')
                    """,
                    (
                        new_owner_instance_id,
                        now,
                        now,
                        json.dumps(error, sort_keys=True),
                        operation_id,
                        previous_owner_instance_id,
                    ),
                )
                if updated.rowcount:
                    self.insert_managed_operation_action(
                        operation_id=operation_id,
                        action="owner_reconciled",
                        actor_kind="system",
                        actor_id=new_owner_instance_id,
                        channel="runtime",
                        outcome="interrupted",
                        recorded_at=now,
                    )
                    value = self.get_managed_operation(operation_id)
                    if value is not None:
                        recovered.append(value)
            return recovered

    def put_managed_operation_result(
        self,
        operation_id: str,
        *,
        payload: dict[str, Any],
        size_bytes: int,
        result_schema_version: int = 1,
    ) -> None:
        self._conn.execute(
            """
            INSERT INTO managed_operation_result (
              operation_id, payload_json, size_bytes, result_schema_version
            ) VALUES (?, ?, ?, ?)
            ON CONFLICT(operation_id) DO UPDATE SET
              payload_json = excluded.payload_json,
              size_bytes = excluded.size_bytes,
              result_schema_version = excluded.result_schema_version
            """,
            (
                operation_id,
                json.dumps(payload, sort_keys=True, separators=(",", ":")),
                size_bytes,
                result_schema_version,
            ),
        )
        self._commit()

    def get_managed_operation_result(self, operation_id: str) -> dict[str, Any] | None:
        row = self._conn.execute(
            "SELECT * FROM managed_operation_result WHERE operation_id = ?",
            (operation_id,),
        ).fetchone()
        return row_to_dict(row)

    def delete_managed_operation_result(self, operation_id: str) -> bool:
        cursor = self._conn.execute(
            "DELETE FROM managed_operation_result WHERE operation_id = ?",
            (operation_id,),
        )
        self._commit()
        return bool(cursor.rowcount)

    def mark_managed_operation_result_released(
        self, operation_id: str, *, runtime_scope: str, now: float
    ) -> ManagedOperationRow | None:
        cursor = self._conn.execute(
            """
            UPDATE managed_operation
            SET result_status = 'released', version = version + 1, updated_at = ?
            WHERE id = ? AND runtime_scope = ? AND state = 'succeeded'
              AND result_status = 'available'
            """,
            (now, operation_id, runtime_scope),
        )
        self._commit()
        if not cursor.rowcount:
            return None
        return self.get_managed_operation(operation_id)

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
        action_id = action_id or new_uuid7()
        with self.transaction():
            self._conn.execute(
                """
                INSERT INTO managed_operation_action (
                  id, operation_id, action, actor_kind, actor_id, channel,
                  outcome, details_json, recorded_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    action_id,
                    operation_id,
                    action,
                    actor_kind,
                    actor_id,
                    channel,
                    outcome,
                    json.dumps(details or {}, sort_keys=True),
                    recorded_at,
                ),
            )
            self._compact_managed_operation_actions(operation_id)
        return action_id

    def _compact_managed_operation_actions(self, operation_id: str) -> int:
        creator = self._conn.execute(
            """
            SELECT id
            FROM managed_operation_action
            WHERE operation_id = ?
            ORDER BY
              CASE
                WHEN action = 'submit' AND outcome = 'accepted' THEN 0
                WHEN action = 'import_recorded' AND outcome = 'imported' THEN 0
                ELSE 1
              END,
              recorded_at,
              id
            LIMIT 1
            """,
            (operation_id,),
        ).fetchone()
        if creator is None:
            return 0
        obsolete = self._conn.execute(
            """
            SELECT id
            FROM managed_operation_action
            WHERE operation_id = ? AND id <> ?
              AND outcome NOT IN (?, ?, ?)
            ORDER BY recorded_at DESC, id DESC
            LIMIT -1 OFFSET ?
            """,
            (
                operation_id,
                creator["id"],
                *PENDING_MANAGED_DOCUMENT_ACTION_OUTCOMES,
                MAX_MANAGED_OPERATION_ACTIONS_PER_OPERATION - 1,
            ),
        ).fetchall()
        if not obsolete:
            return 0
        self._conn.executemany(
            "DELETE FROM managed_operation_action WHERE id = ?",
            [(row["id"],) for row in obsolete],
        )
        self._conn.execute(
            """
            UPDATE managed_operation
            SET action_omitted_count = action_omitted_count + ?
            WHERE id = ?
            """,
            (len(obsolete), operation_id),
        )
        return len(obsolete)

    def list_managed_operation_actions(
        self, operation_id: str, *, limit: int = 200
    ) -> list[dict[str, Any]]:
        rows, _total, _next_offset, _omitted_count = (
            self.page_managed_operation_actions(operation_id, limit=limit, offset=0)
        )
        return rows

    def page_managed_operation_actions(
        self,
        operation_id: str,
        *,
        limit: int = 100,
        offset: int = 0,
    ) -> tuple[list[dict[str, Any]], int, int | None, int]:
        safe_limit = max(1, min(limit, 200))
        safe_offset = max(0, offset)
        with self.transaction():
            count_row = self._conn.execute(
                """
                SELECT
                  (SELECT COUNT(*) FROM managed_operation_action
                   WHERE operation_id = ?) AS count,
                  COALESCE(
                    (SELECT action_omitted_count FROM managed_operation WHERE id = ?),
                    0
                  ) AS omitted_count
                """,
                (operation_id, operation_id),
            ).fetchone()
            rows = self._conn.execute(
                """
                SELECT * FROM managed_operation_action
                WHERE operation_id = ?
                ORDER BY recorded_at, id
                LIMIT ? OFFSET ?
                """,
                (operation_id, safe_limit + 1, safe_offset),
            ).fetchall()
        total = int(count_row["count"] if count_row is not None else 0)
        omitted_count = int(count_row["omitted_count"] if count_row is not None else 0)
        has_more = len(rows) > safe_limit
        values = [row_to_dict(row) for row in rows[:safe_limit] if row is not None]
        next_offset = safe_offset + len(values) if has_more else None
        return values, total, next_offset, omitted_count

    def link_agent_action_to_managed_operation(
        self, action_id: str, operation_id: str
    ) -> bool:
        cursor = self._conn.execute(
            "UPDATE agent_action SET managed_operation_id = ? WHERE id = ?",
            (operation_id, action_id),
        )
        self._commit()
        return bool(cursor.rowcount)

    def link_agent_action_operation(self, action_id: str, operation_id: str) -> bool:
        return self.link_agent_action_to_managed_operation(action_id, operation_id)

    def prune_managed_operations(
        self,
        *,
        runtime_scope: str,
        now: float,
        max_terminal_history: int,
    ) -> list[str]:
        with self.transaction():
            del now
            retained = self._conn.execute(
                """
                SELECT id FROM managed_operation
                WHERE runtime_scope = ?
                  AND state IN ('succeeded','failed','canceled','interrupted')
                  AND input_retention_state IN ('none','released')
                  AND NOT EXISTS (
                    SELECT 1 FROM managed_operation_result
                    WHERE managed_operation_result.operation_id = managed_operation.id
                  )
                ORDER BY settled_at DESC, id DESC
                LIMIT -1 OFFSET ?
                """,
                (runtime_scope, max(1, max_terminal_history)),
            ).fetchall()
            if retained:
                self._conn.executemany(
                    "DELETE FROM managed_operation WHERE id = ?",
                    [(row["id"],) for row in retained],
                )
        return [str(row["id"]) for row in retained]
