from __future__ import annotations

import json
from typing import Any

from ..agent.action_completion import ActionCompletionOwner
from .base import DomainRepository, serialize_store_methods
from .schema import new_uuid7, row_to_dict, utc_now


@serialize_store_methods
class AgentActionAuditStore(DomainRepository):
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
        action_id = action_id or new_uuid7()
        root_action_id = root_action_id or action_id
        if authorized_scope is None:
            identity_row = self._conn.execute(
                "SELECT scope_json FROM agent_identity WHERE id = ?",
                (agent_identity_id,),
            ).fetchone()
            identity = row_to_dict(identity_row)
            identity_scope = identity.get("scope_json") if identity else []
            authorized_scope = (
                identity_scope if isinstance(identity_scope, list) else []
            )
        self._conn.execute(
            """
            INSERT INTO agent_action (
              id, agent_identity_id, tool_name, parameters_json, authorized_scope_json,
              requested_at, authorization_state, parent_action_id, root_action_id,
              job_pool, job_cancelable, job_duration, job_turn_id,
              idempotency_key_hash, idempotency_body_hash, completion_owner
            )
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                action_id,
                agent_identity_id,
                tool_name,
                json.dumps(parameters, sort_keys=True),
                json.dumps(authorized_scope, sort_keys=True),
                utc_now(),
                authorization_state,
                parent_action_id,
                root_action_id,
                job_pool,
                None if job_cancelable is None else int(job_cancelable),
                job_duration,
                job_turn_id,
                idempotency_key_hash,
                idempotency_body_hash,
                completion_owner,
            ),
        )
        self._commit()
        return action_id

    def complete_agent_action(
        self,
        action_id: str,
        *,
        result: dict[str, Any] | None = None,
        error: dict[str, Any] | None = None,
        terminal_expires_at: float | None = None,
        completion_owner: ActionCompletionOwner = "job",
    ) -> bool:
        with self.transaction():
            cursor = self._conn.execute(
                """
                UPDATE agent_action
                SET result_json = ?, error_json = ?, completed_at = ?, terminal_expires_at = ?,
                    completion_state = 'settled'
                WHERE id = ? AND completion_owner = ?
                  AND completion_state IN ('pending','unresolved')
                """,
                (
                    json.dumps(result, sort_keys=True) if result is not None else None,
                    json.dumps(error, sort_keys=True) if error is not None else None,
                    utc_now(),
                    terminal_expires_at,
                    action_id,
                    completion_owner,
                ),
            )
            if cursor.rowcount == 0:
                return False
            if error is None and isinstance(result, dict) and result.get("ok") is True:
                payload = result.get("result")
                action = self.get_agent_action(action_id)
                if (
                    action
                    and action["tool_name"] == "create_design"
                    and action["authorization_state"] in {"granted", "approved"}
                    and isinstance(payload, dict)
                    and isinstance(payload.get("designId"), str)
                    and payload["designId"]
                ):
                    self._conn.execute(
                        "INSERT OR IGNORE INTO agent_design_authority VALUES (?, ?, ?)",
                        (payload["designId"], action["agent_identity_id"], action_id),
                    )
            return True

    def reconcile_interrupted_agent_action(
        self,
        action_id: str,
        *,
        error: dict[str, Any],
        terminal_expires_at: float,
    ) -> dict[str, Any] | None:
        with self.transaction():
            self._conn.execute(
                """
                UPDATE agent_action
                SET result_json = NULL, error_json = ?, completed_at = ?, terminal_expires_at = ?,
                    completion_state = 'unresolved'
                WHERE id = ?
                  AND completion_state IN ('pending','unresolved')
                """,
                (
                    json.dumps(error, sort_keys=True),
                    utc_now(),
                    terminal_expires_at,
                    action_id,
                ),
            )
            return self.get_agent_action(action_id)

    def get_retained_agent_action_by_idempotency_hash(
        self,
        agent_identity_id: str,
        key_hash: str,
        *,
        now: float,
        include_unresolved: bool = False,
    ) -> dict[str, Any] | None:
        row = self._conn.execute(
            """
            SELECT * FROM agent_action
            WHERE agent_identity_id = ?
              AND idempotency_key_hash = ?
              AND ((terminal_expires_at > ? AND completed_at IS NOT NULL)
                OR (? AND (completed_at IS NULL
                  OR completion_state = 'unresolved')))
            ORDER BY requested_at DESC
            LIMIT 1
            """,
            (agent_identity_id, key_hash, now, include_unresolved),
        ).fetchone()
        return row_to_dict(row)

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
        audit_id = audit_id or new_uuid7()
        self._conn.execute(
            """
            INSERT INTO audit_record (
              id, action_id, actor_kind, actor_identity, actor_scope_json,
              before_state_json, after_state_json, side_effects_json,
              capability_check_json, plugin_identity_id, recorded_at
            )
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                audit_id,
                action_id,
                actor_kind,
                actor_identity,
                json.dumps(actor_scope or [], sort_keys=True),
                (
                    json.dumps(before_state, sort_keys=True)
                    if before_state is not None
                    else None
                ),
                (
                    json.dumps(after_state, sort_keys=True)
                    if after_state is not None
                    else None
                ),
                json.dumps(side_effects or [], sort_keys=True),
                json.dumps(capability_check or {}, sort_keys=True),
                plugin_identity_id,
                utc_now(),
            ),
        )
        self._commit()
        return audit_id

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
        artifact_id = artifact_id or new_uuid7()
        resource_uri = resource_uri or f"waypoint://artifact/{artifact_id}"
        self._conn.execute(
            """
            INSERT INTO agent_artifact (
              id, agent_identity_id, action_id, kind, name, description, path,
              source_uri, resource_uri, mime_type, size_bytes, sha256,
              metadata_json, provenance_json, tags_json, created_at
            )
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                artifact_id,
                agent_identity_id,
                action_id,
                kind,
                name,
                description,
                path,
                source_uri,
                resource_uri,
                mime_type,
                size_bytes,
                sha256,
                json.dumps(metadata or {}, sort_keys=True),
                json.dumps(provenance or {}, sort_keys=True),
                json.dumps(tags or [], sort_keys=True),
                utc_now(),
            ),
        )
        self._commit()
        return artifact_id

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
        if not action_id:
            raise ValueError(
                "upsert_agent_artifact_for_action requires a non-null action_id; "
                "use insert_agent_artifact for action-less artifacts."
            )
        artifact_id = new_uuid7()
        resource_uri = f"waypoint://artifact/{artifact_id}"
        cursor = self._conn.execute(
            """
            INSERT INTO agent_artifact (
              id, agent_identity_id, action_id, kind, name, description, path,
              source_uri, resource_uri, mime_type, size_bytes, sha256,
              metadata_json, provenance_json, tags_json, created_at
            )
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT(action_id, name) WHERE action_id IS NOT NULL
            DO NOTHING
            RETURNING id
            """,
            (
                artifact_id,
                agent_identity_id,
                action_id,
                kind,
                name,
                description,
                path,
                source_uri,
                resource_uri,
                mime_type,
                size_bytes,
                sha256,
                json.dumps(metadata or {}, sort_keys=True),
                json.dumps(provenance or {}, sort_keys=True),
                json.dumps(tags or [], sort_keys=True),
                utc_now(),
            ),
        )
        row = cursor.fetchone()
        if row is not None:
            self._commit()
            return row["id"]

        existing = self._conn.execute(
            "SELECT id FROM agent_artifact WHERE action_id = ? AND name = ?",
            (action_id, name),
        ).fetchone()
        if existing is None:
            raise RuntimeError(
                f"agent_artifact upsert produced no id for (action_id={action_id!r}, name={name!r})"
            )
        return existing["id"]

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
        analysis_run_id = analysis_run_id or new_uuid7()
        resource_uri = resource_uri or f"waypoint://analysis-run/{analysis_run_id}"
        self._conn.execute(
            """
            INSERT INTO agent_analysis_run (
              id, agent_identity_id, action_id, name, status, resource_uri,
              command_json, cwd, inputs_json, outputs_json, metrics_json,
              metadata_json, started_at, completed_at, created_at
            )
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                analysis_run_id,
                agent_identity_id,
                action_id,
                name,
                status,
                resource_uri,
                json.dumps(command, sort_keys=True),
                cwd,
                json.dumps(inputs or [], sort_keys=True),
                json.dumps(outputs or [], sort_keys=True),
                json.dumps(metrics or {}, sort_keys=True),
                json.dumps(metadata or {}, sort_keys=True),
                started_at,
                completed_at,
                utc_now(),
            ),
        )
        self._commit()
        return analysis_run_id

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
        resource_link_id = resource_link_id or new_uuid7()
        resource_uri = resource_uri or f"waypoint://resource-link/{resource_link_id}"
        self._conn.execute(
            """
            INSERT INTO agent_resource_link (
              id, agent_identity_id, action_id, source_uri, target_uri,
              relationship, resource_uri, metadata_json, created_at
            )
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                resource_link_id,
                agent_identity_id,
                action_id,
                source_uri,
                target_uri,
                relationship,
                resource_uri,
                json.dumps(metadata or {}, sort_keys=True),
                utc_now(),
            ),
        )
        self._commit()
        return resource_link_id

    def get_agent_action(self, action_id: str) -> dict[str, Any] | None:
        row = self._conn.execute(
            "SELECT * FROM agent_action WHERE id = ?", (action_id,)
        ).fetchone()
        return row_to_dict(row)

    def page_visible_agent_jobs(
        self,
        *,
        parent_human_identity_id: str,
        environment_id: str,
        limit: int = 100,
        offset: int = 0,
    ) -> tuple[list[dict[str, Any]], int, int, int, int | None]:
        safe_limit = max(1, min(limit, 200))
        safe_offset = max(0, offset)
        filters = """
            identity.parent_human_identity_id = ?
            AND identity.environment_id = ?
            AND action.job_duration IN ('long-running','streaming')
            AND action.managed_operation_id IS NULL
        """
        with self.transaction():
            count_row = self._conn.execute(
                f"""
                SELECT
                  COUNT(*) AS count,
                  COUNT(*) FILTER (WHERE action.completed_at IS NULL) AS active_count
                FROM agent_action action
                JOIN agent_identity identity ON identity.id = action.agent_identity_id
                WHERE {filters}
                """,
                (parent_human_identity_id, environment_id),
            ).fetchone()
            rows = self._conn.execute(
                f"""
                SELECT
                  action.id,
                  action.agent_identity_id,
                  action.tool_name,
                  action.requested_at,
                  action.job_pool,
                  action.job_cancelable,
                  action.job_duration,
                  action.error_json,
                  action.completed_at,
                  identity.label AS agent_label,
                  identity.kind AS agent_kind
                FROM agent_action action
                JOIN agent_identity identity ON identity.id = action.agent_identity_id
                WHERE {filters}
                ORDER BY
                  action.completed_at IS NOT NULL ASC,
                  action.requested_at DESC,
                  action.id DESC
                LIMIT ? OFFSET ?
                """,
                (
                    parent_human_identity_id,
                    environment_id,
                    safe_limit + 1,
                    safe_offset,
                ),
            ).fetchall()
        total = int(count_row["count"] if count_row is not None else 0)
        active_count = int(count_row["active_count"] if count_row is not None else 0)
        terminal_count = total - active_count
        has_more = len(rows) > safe_limit
        values = [row_to_dict(row) for row in rows[:safe_limit] if row is not None]
        next_offset = safe_offset + len(values) if has_more else None
        return values, total, active_count, terminal_count, next_offset

    def get_visible_agent_job(
        self,
        action_id: str,
        *,
        parent_human_identity_id: str,
        environment_id: str,
    ) -> dict[str, Any] | None:
        row = self._conn.execute(
            """
            SELECT
              action.id,
              action.agent_identity_id,
              action.tool_name,
              action.requested_at,
              action.job_pool,
              action.job_cancelable,
              action.job_duration,
              action.error_json,
              action.completed_at,
              identity.label AS agent_label,
              identity.kind AS agent_kind
            FROM agent_action action
            JOIN agent_identity identity ON identity.id = action.agent_identity_id
            WHERE action.id = ?
              AND identity.parent_human_identity_id = ?
              AND identity.environment_id = ?
              AND action.job_duration IN ('long-running','streaming')
              AND action.managed_operation_id IS NULL
            """,
            (action_id, parent_human_identity_id, environment_id),
        ).fetchone()
        return row_to_dict(row)

    def list_incomplete_agent_actions(self) -> list[dict[str, Any]]:
        rows = self._conn.execute("""
            SELECT * FROM agent_action
            WHERE completed_at IS NULL
            ORDER BY requested_at ASC, id ASC
            """).fetchall()
        return [row_to_dict(row) for row in rows if row is not None]

    def get_agent_artifact(self, artifact_id: str) -> dict[str, Any] | None:
        row = self._conn.execute(
            "SELECT * FROM agent_artifact WHERE id = ?", (artifact_id,)
        ).fetchone()
        return row_to_dict(row)

    def get_agent_analysis_run(self, analysis_run_id: str) -> dict[str, Any] | None:
        row = self._conn.execute(
            "SELECT * FROM agent_analysis_run WHERE id = ?", (analysis_run_id,)
        ).fetchone()
        return row_to_dict(row)

    def get_agent_resource_link(self, resource_link_id: str) -> dict[str, Any] | None:
        row = self._conn.execute(
            "SELECT * FROM agent_resource_link WHERE id = ?", (resource_link_id,)
        ).fetchone()
        return row_to_dict(row)

    def list_agent_artifacts(
        self,
        limit: int = 100,
        *,
        agent_identity_id: str | None = None,
    ) -> list[dict[str, Any]]:
        safe_limit = max(1, min(limit, 500))
        if agent_identity_id is None:
            rows = self._conn.execute(
                """
                SELECT * FROM agent_artifact
                ORDER BY created_at DESC
                LIMIT ?
                """,
                (safe_limit,),
            ).fetchall()
        else:
            rows = self._conn.execute(
                """
                SELECT * FROM agent_artifact
                WHERE agent_identity_id = ?
                ORDER BY created_at DESC
                LIMIT ?
                """,
                (agent_identity_id, safe_limit),
            ).fetchall()
        return [row_to_dict(row) for row in rows if row is not None]

    def list_agent_analysis_runs(
        self,
        limit: int = 100,
        *,
        agent_identity_id: str | None = None,
    ) -> list[dict[str, Any]]:
        safe_limit = max(1, min(limit, 500))
        if agent_identity_id is None:
            rows = self._conn.execute(
                """
                SELECT * FROM agent_analysis_run
                ORDER BY created_at DESC
                LIMIT ?
                """,
                (safe_limit,),
            ).fetchall()
        else:
            rows = self._conn.execute(
                """
                SELECT * FROM agent_analysis_run
                WHERE agent_identity_id = ?
                ORDER BY created_at DESC
                LIMIT ?
                """,
                (agent_identity_id, safe_limit),
            ).fetchall()
        return [row_to_dict(row) for row in rows if row is not None]

    def list_agent_resource_links(
        self,
        limit: int = 100,
        *,
        agent_identity_id: str | None = None,
    ) -> list[dict[str, Any]]:
        safe_limit = max(1, min(limit, 500))
        if agent_identity_id is None:
            rows = self._conn.execute(
                """
                SELECT * FROM agent_resource_link
                ORDER BY created_at DESC
                LIMIT ?
                """,
                (safe_limit,),
            ).fetchall()
        else:
            rows = self._conn.execute(
                """
                SELECT * FROM agent_resource_link
                WHERE agent_identity_id = ?
                ORDER BY created_at DESC
                LIMIT ?
                """,
                (agent_identity_id, safe_limit),
            ).fetchall()
        return [row_to_dict(row) for row in rows if row is not None]

    def get_audit_records_for_action(self, action_id: str) -> list[dict[str, Any]]:
        rows = self._conn.execute(
            "SELECT * FROM audit_record WHERE action_id = ? ORDER BY recorded_at",
            (action_id,),
        ).fetchall()
        return [row_to_dict(row) for row in rows if row is not None]

    def get_actions_for_root(self, root_action_id: str) -> list[dict[str, Any]]:
        rows = self._conn.execute(
            "SELECT * FROM agent_action WHERE root_action_id = ? ORDER BY requested_at",
            (root_action_id,),
        ).fetchall()
        return [row_to_dict(row) for row in rows if row is not None]

    def trace_action_chain(self, action_id: str) -> list[dict[str, Any]]:
        rows = self._conn.execute(
            """
            WITH RECURSIVE chain AS (
              SELECT * FROM agent_action WHERE id = ?
              UNION ALL
              SELECT a.* FROM agent_action a JOIN chain c ON a.id = c.parent_action_id
            )
            SELECT * FROM chain
            """,
            (action_id,),
        ).fetchall()
        return [row_to_dict(row) for row in rows if row is not None]
