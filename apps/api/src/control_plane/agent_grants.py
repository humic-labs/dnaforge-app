from __future__ import annotations

import json
import os
from typing import Any

from ..agent.workspace_authority import snapshot_workspace_roots
from .base import DomainRepository, serialize_store_methods
from .grant_classification import classify_grant_origin
from .schema import row_to_dict, utc_now

_ACTIVE_SETTINGS_AGENT_IDENTITIES_CTE = """
WITH request(managed_identity_id) AS (VALUES (?)),
identities_with_usage AS (
  SELECT
    ai.*,
    usage.last_used_at,
    latest.tool_name AS last_tool_name,
    CASE
      WHEN latest.id IS NULL THEN NULL
      WHEN latest.authorization_state IN ('denied', 'rejected') THEN 'refused'
      WHEN latest.error_json IS NOT NULL THEN 'failed'
      WHEN latest.completed_at IS NOT NULL THEN 'completed'
      ELSE 'pending'
    END AS last_call_status,
    COALESCE(ai.created_at, '') AS sort_at,
    CASE
      WHEN request.managed_identity_id IS NOT NULL
        AND ai.id = request.managed_identity_id THEN 'in-app'
      WHEN ai.kind IN ('in-app', 'stdio-mcp', 'http-api-key') THEN ai.kind
      WHEN substr(ai.id, 1, 11) = 'agent_http_' THEN 'http-api-key'
      ELSE 'stdio-mcp'
    END AS effective_kind
  FROM agent_identity ai
  CROSS JOIN request
  LEFT JOIN (
    SELECT agent_identity_id, MAX(requested_at) AS last_used_at
    FROM agent_action
    GROUP BY agent_identity_id
  ) usage ON usage.agent_identity_id = ai.id
  LEFT JOIN agent_action latest ON latest.id = (
    SELECT action.id
    FROM agent_action action
    WHERE action.agent_identity_id = ai.id
    ORDER BY action.requested_at DESC, action.id DESC
    LIMIT 1
  )
),
classified AS (
  SELECT
    identities_with_usage.*,
    CASE
      WHEN request.managed_identity_id IS NOT NULL
        AND id = request.managed_identity_id THEN 'app'
      WHEN origin IN ('app', 'tool-key', 'local-mcp', 'dev-test') THEN origin
      WHEN effective_kind = 'in-app' THEN 'app'
      WHEN effective_kind = 'http-api-key' THEN 'tool-key'
      ELSE 'local-mcp'
    END AS effective_origin
  FROM identities_with_usage
  CROSS JOIN request
)
"""


@serialize_store_methods
class AgentGrantStore(DomainRepository):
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
        scope_json = json.dumps(scope or [], sort_keys=True)
        created_at = created_at or utc_now()
        revoked_at = revoked_at or (utc_now() if revoked else None)
        resolved_origin = (
            origin
            if origin is not None
            else classify_grant_origin(
                identity_id,
                label=label,
                kind=kind,
                managed_identity_id=os.environ.get("DNAFORGE_MCP_AGENT_IDENTITY"),
            )
        )
        self._conn.execute(
            """
            INSERT INTO agent_identity (
              id, parent_human_identity_id, scope_json, expires_at, revoked,
              label, kind, api_key_hash, created_at, revoked_at,
              origin, environment_id, created_by
            )
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT(id) DO NOTHING
            """,
            (
                identity_id,
                parent_human_identity_id,
                scope_json,
                expires_at,
                1 if revoked else 0,
                label,
                kind,
                api_key_hash,
                created_at,
                revoked_at,
                resolved_origin,
                environment_id,
                created_by,
            ),
        )
        self._commit()

    def widen_managed_agent_identity_scope(
        self,
        identity_id: str,
        *,
        capabilities: list[str],
        environment_id: str | None = None,
    ) -> bool:
        with self.transaction():
            row = self._conn.execute(
                """
                SELECT scope_json
                FROM agent_identity
                WHERE id = ?
                  AND revoked = 0
                  AND api_key_hash IS NULL
                  AND (kind IS NULL OR kind = 'in-app')
                  AND (origin IS NULL OR origin = 'app')
                """,
                (identity_id,),
            ).fetchone()
            if row is None:
                return False

            existing_scope = json.loads(row["scope_json"] or "[]")
            widened_scope = sorted({*existing_scope, *capabilities})
            self._conn.execute(
                """
                UPDATE agent_identity
                SET scope_json = ?,
                    label = COALESCE(label, 'In-app Strider'),
                    kind = 'in-app',
                    origin = 'app',
                    environment_id = COALESCE(environment_id, ?)
                WHERE id = ?
                  AND revoked = 0
                  AND api_key_hash IS NULL
                  AND (kind IS NULL OR kind = 'in-app')
                  AND (origin IS NULL OR origin = 'app')
                """,
                (
                    json.dumps(widened_scope, sort_keys=True),
                    environment_id,
                    identity_id,
                ),
            )
            return True

    def authorize_local_mcp_discovery(
        self, identity_id: str, *, environment_id: str
    ) -> bool:
        with self.transaction():
            row = self._conn.execute(
                """
                SELECT scope_json FROM agent_identity
                WHERE id = ? AND environment_id = ? AND revoked = 0
                  AND kind = 'stdio-mcp' AND origin = 'local-mcp'
                  AND created_by = 'app-owned-mcp-bootstrap'
                  AND api_key_hash IS NOT NULL
                """,
                (identity_id, environment_id),
            ).fetchone()
            if row is None:
                return False
            scopes = json.loads(row["scope_json"] or "[]")
            if not isinstance(scopes, list) or not all(
                isinstance(scope, str) for scope in scopes
            ):
                return False
            scopes = sorted({*scopes, "external-compute:discover"})
            cursor = self._conn.execute(
                """
                UPDATE agent_identity SET scope_json = ?, expires_at = NULL
                WHERE id = ? AND environment_id = ? AND revoked = 0
                  AND kind = 'stdio-mcp' AND origin = 'local-mcp'
                  AND created_by = 'app-owned-mcp-bootstrap'
                  AND api_key_hash IS NOT NULL
                """,
                (json.dumps(scopes, sort_keys=True), identity_id, environment_id),
            )
            return cursor.rowcount == 1

    def get_agent_identity(self, identity_id: str) -> dict[str, Any] | None:
        row = self._conn.execute(
            "SELECT * FROM agent_identity WHERE id = ?", (identity_id,)
        ).fetchone()
        return row_to_dict(row)

    def get_agent_identity_by_api_key_hash(
        self, api_key_hash: str
    ) -> dict[str, Any] | None:
        row = self._conn.execute(
            "SELECT * FROM agent_identity WHERE api_key_hash = ?",
            (api_key_hash,),
        ).fetchone()
        return row_to_dict(row)

    def update_agent_identity_client(
        self, identity_id: str, *, client_name: str, client_version: str
    ) -> bool:
        cursor = self._conn.execute(
            """
            UPDATE agent_identity
            SET client_name = ?, client_version = ?
            WHERE id = ? AND revoked = 0
            """,
            (client_name, client_version, identity_id),
        )
        self._commit()
        return cursor.rowcount == 1

    def bind_local_mcp_workspace(
        self, identity_id: str, *, workspace_id: str, workspace_label: str
    ) -> bool:
        cursor = self._conn.execute(
            """
            UPDATE agent_identity
            SET bound_workspace_roots_json = CASE
                  WHEN bound_workspace_id = ? AND bound_workspace_roots_json IS NOT NULL
                  THEN bound_workspace_roots_json ELSE ? END,
                bound_workspace_id = ?, bound_workspace_label = ?
            WHERE id = ? AND kind = 'stdio-mcp' AND origin = 'local-mcp'
              AND revoked = 0
              AND (expires_at IS NULL OR julianday(expires_at) >= julianday('now'))
            """,
            (
                workspace_id,
                json.dumps(snapshot_workspace_roots(workspace_id)),
                workspace_id,
                workspace_label,
                identity_id,
            ),
        )
        self._commit()
        return cursor.rowcount == 1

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
        scope_json = json.dumps(scope or [], sort_keys=True)
        resolved_origin = (
            origin
            if origin is not None
            else classify_grant_origin(
                identity_id,
                label=label,
                kind=kind,
                managed_identity_id=os.environ.get("DNAFORGE_MCP_AGENT_IDENTITY"),
            )
        )
        self._conn.execute(
            """
            INSERT INTO agent_identity (
              id, parent_human_identity_id, scope_json, expires_at, revoked,
              label, kind, api_key_hash, created_at, revoked_at,
              origin, environment_id, created_by
            )
            VALUES (?, ?, ?, ?, 0, ?, ?, ?, ?, NULL, ?, ?, ?)
            """,
            (
                identity_id,
                parent_human_identity_id,
                scope_json,
                expires_at,
                label,
                kind,
                api_key_hash,
                created_at or utc_now(),
                resolved_origin,
                environment_id,
                created_by,
            ),
        )
        self._commit()

    def list_agent_identities(
        self, *, include_revoked: bool = False, limit: int = 200
    ) -> list[dict[str, Any]]:
        rows = self._conn.execute(
            """
            SELECT
              ai.*,
              usage.last_used_at
            FROM agent_identity ai
            LEFT JOIN (
              SELECT agent_identity_id, MAX(requested_at) AS last_used_at
              FROM agent_action
              GROUP BY agent_identity_id
            ) usage ON usage.agent_identity_id = ai.id
            WHERE (? = 1 OR ai.revoked = 0)
            ORDER BY
              COALESCE(usage.last_used_at, ai.created_at, '') DESC,
              ai.id ASC
            LIMIT ?
            """,
            (1 if include_revoked else 0, limit),
        ).fetchall()
        return [row_to_dict(row) for row in rows if row is not None]

    def list_active_agent_identities_for_settings(
        self,
        *,
        include_development: bool,
        managed_identity_id: str | None,
        limit: int,
        after: tuple[str, str] | None = None,
    ) -> list[dict[str, Any]]:
        if limit < 1 or limit > 201:
            raise ValueError("settings grant page limit must be between 1 and 201")
        rows = self._conn.execute(
            _ACTIVE_SETTINGS_AGENT_IDENTITIES_CTE
            + """
            SELECT *
            FROM classified
            WHERE revoked = 0
              AND (
                expires_at IS NULL
                OR (
                  julianday(expires_at) IS NOT NULL
                  AND julianday(expires_at) >= julianday('now')
                )
              )
              AND (? = 1 OR effective_origin != 'dev-test')
              AND (? IS NULL OR sort_at < ? OR (sort_at = ? AND id > ?))
            ORDER BY sort_at DESC, id ASC
            LIMIT ?
            """,
            (
                managed_identity_id,
                1 if include_development else 0,
                after[0] if after else None,
                after[0] if after else None,
                after[0] if after else None,
                after[1] if after else None,
                limit,
            ),
        ).fetchall()
        return [row_to_dict(row) for row in rows if row is not None]

    def count_active_development_agent_identities(
        self, *, managed_identity_id: str | None
    ) -> int:
        row = self._conn.execute(
            _ACTIVE_SETTINGS_AGENT_IDENTITIES_CTE
            + """
            SELECT COUNT(*) AS grant_count
            FROM classified
            WHERE revoked = 0
              AND effective_origin = 'dev-test'
              AND (
                expires_at IS NULL
                OR (
                  julianday(expires_at) IS NOT NULL
                  AND julianday(expires_at) >= julianday('now')
                )
              )
            """,
            (managed_identity_id,),
        ).fetchone()
        return int(row["grant_count"] if row is not None else 0)

    def revoke_agent_identity(self, identity_id: str) -> bool:
        with self.transaction():
            row = self._conn.execute(
                "SELECT id FROM agent_identity WHERE id = ?", (identity_id,)
            ).fetchone()
            if row is None:
                return False
            self._conn.execute(
                """
                UPDATE agent_identity
                SET revoked = 1, revoked_at = COALESCE(revoked_at, ?)
                WHERE id = ?
                """,
                (utc_now(), identity_id),
            )
            return True

    def agent_design_owner(self, design_id: str) -> str | None:
        with self.transaction():
            row = self._conn.execute(
                "SELECT agent_identity_id FROM agent_design_authority WHERE design_id = ?",
                (design_id,),
            ).fetchone()
            if row:
                return str(row["agent_identity_id"])
            rows = self._conn.execute(
                """SELECT agent_identity_id, MIN(id) AS create_action_id FROM agent_action
                   WHERE tool_name = 'create_design' AND completed_at IS NOT NULL
                     AND error_json IS NULL AND authorization_state IN ('granted', 'approved')
                     AND json_extract(result_json, '$.ok') = 1
                     AND json_extract(result_json, '$.result.designId') = ?
                   GROUP BY agent_identity_id LIMIT 2""",
                (design_id,),
            ).fetchall()
            if len(rows) != 1:
                return None
            owner = str(rows[0]["agent_identity_id"])
            self._conn.execute(
                "INSERT OR IGNORE INTO agent_design_authority VALUES (?, ?, ?)",
                (design_id, owner, rows[0]["create_action_id"]),
            )
            return owner

    def agent_has_new_design_preview(
        self, agent_identity_id: str, design_id: str, version: int, fingerprint: str
    ) -> bool:
        row = self._conn.execute(
            """SELECT 1 FROM agent_action
               WHERE agent_identity_id = ? AND tool_name = 'preview_finalize_design_assembly'
                 AND completed_at IS NOT NULL AND error_json IS NULL
                 AND authorization_state IN ('granted', 'approved')
                 AND json_extract(result_json, '$.ok') = 1
                 AND json_extract(result_json, '$.result.canFinalize') = 1
                 AND json_extract(result_json, '$.result.createsNewConstruct') = 1
                 AND json_extract(result_json, '$.result.designId') = ?
                 AND json_extract(result_json, '$.result.expectedDesignVersion') = ?
                 AND json_extract(result_json, '$.result.previewFingerprint') = ?
               LIMIT 1""",
            (agent_identity_id, design_id, version, fingerprint),
        ).fetchone()
        return row is not None
