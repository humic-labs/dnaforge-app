from __future__ import annotations

import json
import sqlite3
from collections.abc import Callable
from dataclasses import dataclass

from ..agent.manifest_paths import agent_tool_manifest_path
from .base import StoreSession
from .grant_classification import classify_grant_origin
from .schema import (
    MAX_MANAGED_OPERATION_ACTIONS_PER_OPERATION,
    PENDING_MANAGED_DOCUMENT_ACTION_OUTCOMES,
    SCHEMA_SQL,
    utc_now,
)


@dataclass(frozen=True)
class SchemaMigration:
    version: int
    name: str
    apply: Callable[[StoreSession], None]
    needs_repair: Callable[[sqlite3.Connection], bool] | None = None


def _table_columns(conn: sqlite3.Connection, table_name: str) -> set[str]:
    return {
        row["name"]
        for row in conn.execute(f"PRAGMA table_info({table_name})").fetchall()
    }


def _missing_columns(
    conn: sqlite3.Connection, table_name: str, required: set[str]
) -> bool:
    return not required <= _table_columns(conn, table_name)


def _needs_paper_source_kind_repair(conn: sqlite3.Connection) -> bool:
    row = conn.execute("""
        SELECT sql FROM sqlite_master
        WHERE type = 'table' AND name = 'external_resource_binding'
        """).fetchone()
    return row is not None and "'paper'" not in (row["sql"] or "")


def _needs_idempotency_index_repair(conn: sqlite3.Connection) -> bool:
    if _missing_columns(
        conn,
        "agent_action",
        {
            "job_pool",
            "job_cancelable",
            "job_duration",
            "job_turn_id",
            "idempotency_key_hash",
            "idempotency_body_hash",
            "terminal_expires_at",
        },
    ):
        return True
    index_columns = [
        row["name"]
        for row in conn.execute("PRAGMA index_info(agent_action_idempotency)").fetchall()
    ]
    return index_columns != [
        "agent_identity_id",
        "idempotency_key_hash",
        "requested_at",
    ]


def _needs_retention_repair(conn: sqlite3.Connection) -> bool:
    return _missing_columns(
        conn, "managed_operation", {"result_status", "result_reservation_bytes"}
    ) or "expires_at" in _table_columns(conn, "managed_operation_result")


def _needs_version_repair(conn: sqlite3.Connection) -> bool:
    return _missing_columns(
        conn, "managed_operation", {"kind_contract_version"}
    ) or _missing_columns(conn, "managed_operation_result", {"result_schema_version"})


def _needs_identity_management_repair(conn: sqlite3.Connection) -> bool:
    if _missing_columns(
        conn,
        "agent_identity",
        {
            "label",
            "kind",
            "api_key_hash",
            "created_at",
            "revoked_at",
            "origin",
            "environment_id",
            "created_by",
            "client_name",
            "client_version",
            "bound_workspace_id",
            "bound_workspace_label",
            "bound_workspace_roots_json",
        },
    ):
        return True
    row = conn.execute(
        "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'plugin_identity'"
    ).fetchone()
    return row is not None


def _ensure_agent_action_idempotency_index(conn: sqlite3.Connection) -> None:
    index_columns = [
        row["name"]
        for row in conn.execute("PRAGMA index_info(agent_action_idempotency)").fetchall()
    ]
    expected_index_columns = [
        "agent_identity_id",
        "idempotency_key_hash",
        "requested_at",
    ]
    if index_columns != expected_index_columns:
        conn.execute("DROP INDEX IF EXISTS agent_action_idempotency")
        conn.execute("""
            CREATE INDEX agent_action_idempotency
              ON agent_action(agent_identity_id, idempotency_key_hash, requested_at DESC)
            """)
    conn.execute("""
        CREATE INDEX IF NOT EXISTS agent_action_visible_jobs
          ON agent_action(job_duration, requested_at DESC)
          WHERE job_duration IN ('long-running','streaming')
        """)


def _m01_external_resource_binding_paper_source_kind(session: StoreSession) -> None:
    conn = session.conn
    row = conn.execute("""
        SELECT sql FROM sqlite_master
        WHERE type = 'table' AND name = 'external_resource_binding'
        """).fetchone()
    if row is None or "'paper'" in (row["sql"] or ""):
        return

    with session.transaction():
        conn.execute("DROP INDEX IF EXISTS external_resource_binding_resource")
        conn.execute("DROP INDEX IF EXISTS external_resource_binding_source")
        conn.execute("DROP INDEX IF EXISTS external_resource_binding_workspace")
        conn.execute(
            "ALTER TABLE external_resource_binding RENAME TO external_resource_binding_legacy"
        )
        conn.execute("""
            CREATE TABLE external_resource_binding (
              id                    TEXT PRIMARY KEY,
              workspace_id          TEXT NOT NULL,
              source_kind           TEXT NOT NULL CHECK (source_kind IN ('sequence','feature','project','paper')),
              source_uri            TEXT NOT NULL,
              external_resource_id  TEXT NOT NULL REFERENCES external_resource(id) ON DELETE CASCADE,
              relationship          TEXT NOT NULL,
              evidence              TEXT NOT NULL CHECK (evidence IN ('asserted','inferred','predicted')),
              confidence            REAL CHECK (confidence IS NULL OR (confidence >= 0.0 AND confidence <= 1.0)),
              alignment_coords_json TEXT,
              metadata_json         TEXT NOT NULL,
              created_at            TEXT NOT NULL,
              UNIQUE(workspace_id, source_uri, external_resource_id, relationship)
            )
            """)
        conn.execute("""
            INSERT INTO external_resource_binding (
              id, workspace_id, source_kind, source_uri, external_resource_id,
              relationship, evidence, confidence, alignment_coords_json,
              metadata_json, created_at
            )
            SELECT
              id, workspace_id, source_kind, source_uri, external_resource_id,
              relationship, evidence, confidence, alignment_coords_json,
              metadata_json, created_at
            FROM external_resource_binding_legacy
            """)
        conn.execute("DROP TABLE external_resource_binding_legacy")
        conn.execute("""
            CREATE INDEX external_resource_binding_workspace
              ON external_resource_binding(workspace_id, created_at DESC)
            """)
        conn.execute("""
            CREATE INDEX external_resource_binding_source
              ON external_resource_binding(source_uri)
            """)
        conn.execute("""
            CREATE INDEX external_resource_binding_resource
              ON external_resource_binding(external_resource_id)
            """)


def _m02_agent_action_authorized_scope(session: StoreSession) -> None:
    conn = session.conn
    if "authorized_scope_json" not in _table_columns(conn, "agent_action"):
        conn.execute(
            "ALTER TABLE agent_action ADD COLUMN authorized_scope_json TEXT NOT NULL DEFAULT '[]'"
        )


def _m03_agent_action_job_columns(session: StoreSession) -> None:
    conn = session.conn
    columns = _table_columns(conn, "agent_action")
    for column_name, column_type in {
        "job_pool": "TEXT",
        "job_cancelable": "INTEGER",
        "job_duration": "TEXT",
        "job_turn_id": "TEXT",
        "idempotency_key_hash": "TEXT",
        "idempotency_body_hash": "TEXT",
        "terminal_expires_at": "REAL",
    }.items():
        if column_name not in columns:
            conn.execute(
                f"ALTER TABLE agent_action ADD COLUMN {column_name} {column_type}"
            )
    _ensure_agent_action_idempotency_index(conn)


def _m04_agent_action_completion_columns(session: StoreSession) -> None:
    conn = session.conn
    columns = _table_columns(conn, "agent_action")
    if "completion_owner" not in columns:
        conn.execute(
            "ALTER TABLE agent_action ADD COLUMN completion_owner TEXT NOT NULL "
            "DEFAULT 'job' CHECK (completion_owner IN ('job','renderer'))"
        )
        manifest = json.loads(
            agent_tool_manifest_path("renderer-tool-manifest.json").read_text()
        )
        aliases = manifest.get("providerToolNames", {})
        renderer_names = {
            name
            for tool in manifest["tools"]
            if not tool.get("sidecarOrchestrated", False)
            for name in (tool["name"], aliases.get(tool["name"], tool["name"]))
        }
        conn.executemany(
            "UPDATE agent_action SET completion_owner = 'renderer' WHERE tool_name = ?",
            [(name,) for name in renderer_names],
        )
        conn.execute("""
            UPDATE agent_action SET completion_owner = 'renderer'
            WHERE tool_name = 'file_document'
              AND json_type(parameters_json, '$.tabId') = 'text'
              AND json_type(parameters_json, '$.target') IS NULL
              AND json_extract(parameters_json, '$.operation.kind') != 'list-dirty'
            """)
    if "completion_state" not in columns:
        conn.execute(
            "ALTER TABLE agent_action ADD COLUMN completion_state TEXT NOT NULL "
            "DEFAULT 'pending' CHECK (completion_state IN ('pending','unresolved','settled'))"
        )
        conn.execute("""
            UPDATE agent_action SET completion_state = CASE
                WHEN json_extract(error_json, '$.code') = 'OUTCOME_UNRESOLVED' THEN 'unresolved'
                WHEN completed_at IS NOT NULL THEN 'settled'
                ELSE 'pending' END
            """)


def _m05_agent_action_managed_operation_link(session: StoreSession) -> None:
    conn = session.conn
    if "managed_operation_id" not in _table_columns(conn, "agent_action"):
        conn.execute(
            "ALTER TABLE agent_action ADD COLUMN managed_operation_id "
            "TEXT REFERENCES managed_operation(id) ON DELETE SET NULL"
        )
    conn.execute("""
        CREATE INDEX IF NOT EXISTS agent_action_managed_operation
          ON agent_action(managed_operation_id)
        """)


def _m06_managed_operation_cancellation_mode(session: StoreSession) -> None:
    conn = session.conn
    if "cancellation_mode" not in _table_columns(conn, "managed_operation"):
        conn.execute(
            "ALTER TABLE managed_operation ADD COLUMN cancellation_mode "
            "TEXT NOT NULL DEFAULT 'queued_only' "
            "CHECK (cancellation_mode IN ('queued_only','cooperative'))"
        )


def _m07_managed_operation_accepted_input(session: StoreSession) -> None:
    conn = session.conn
    columns = _table_columns(conn, "managed_operation")
    if "accepted_workspace_input_json" not in columns:
        conn.execute(
            "ALTER TABLE managed_operation ADD COLUMN accepted_workspace_input_json TEXT"
        )
    if "input_retention_state" not in columns:
        conn.execute(
            "ALTER TABLE managed_operation ADD COLUMN input_retention_state "
            "TEXT NOT NULL DEFAULT 'none' CHECK (input_retention_state IN "
            "('none','retain_pending','held','release_pending','released'))"
        )


def _m08_managed_operation_retention_schema(session: StoreSession) -> None:
    conn = session.conn
    operation_columns = _table_columns(conn, "managed_operation")
    if "result_status" not in operation_columns:
        conn.execute(
            "ALTER TABLE managed_operation ADD COLUMN result_status "
            "TEXT NOT NULL DEFAULT 'none' "
            "CHECK (result_status IN ('none','available','released','expired'))"
        )
    if "result_reservation_bytes" not in operation_columns:
        conn.execute(
            "ALTER TABLE managed_operation ADD COLUMN result_reservation_bytes "
            "INTEGER NOT NULL DEFAULT 0 CHECK (result_reservation_bytes >= 0)"
        )

    result_columns = _table_columns(conn, "managed_operation_result")
    if "expires_at" in result_columns:
        with session.transaction():
            conn.execute("DROP INDEX IF EXISTS managed_operation_result_expiry")
            conn.execute(
                "ALTER TABLE managed_operation_result "
                "RENAME TO managed_operation_result_with_expiry"
            )
            conn.execute("""
                CREATE TABLE managed_operation_result (
                  operation_id TEXT PRIMARY KEY REFERENCES managed_operation(id) ON DELETE CASCADE,
                  payload_json TEXT NOT NULL,
                  size_bytes   INTEGER NOT NULL CHECK (size_bytes > 0)
                )
                """)
            conn.execute("""
                INSERT INTO managed_operation_result (operation_id, payload_json, size_bytes)
                SELECT operation_id, payload_json,
                       CASE WHEN size_bytes > 0 THEN size_bytes
                            ELSE length(CAST(payload_json AS BLOB)) END
                FROM managed_operation_result_with_expiry
                """)
            conn.execute("DROP TABLE managed_operation_result_with_expiry")

    conn.execute("""
        UPDATE managed_operation
        SET result_status = 'available'
        WHERE EXISTS (
          SELECT 1 FROM managed_operation_result
          WHERE managed_operation_result.operation_id = managed_operation.id
        )
        """)
    conn.execute("""
        UPDATE managed_operation
        SET result_status = 'expired'
        WHERE result_status = 'none' AND result_expires_at IS NOT NULL
          AND NOT EXISTS (
            SELECT 1 FROM managed_operation_result
            WHERE managed_operation_result.operation_id = managed_operation.id
          )
        """)


def _m09_managed_operation_version_schema(session: StoreSession) -> None:
    conn = session.conn
    if "kind_contract_version" not in _table_columns(conn, "managed_operation"):
        conn.execute(
            "ALTER TABLE managed_operation ADD COLUMN kind_contract_version "
            "INTEGER NOT NULL DEFAULT 1 CHECK (kind_contract_version >= 1)"
        )
    if "result_schema_version" not in _table_columns(conn, "managed_operation_result"):
        conn.execute(
            "ALTER TABLE managed_operation_result ADD COLUMN result_schema_version "
            "INTEGER NOT NULL DEFAULT 1 CHECK (result_schema_version >= 1)"
        )


def _m10_managed_operation_recording_schema(session: StoreSession) -> None:
    conn = session.conn
    columns = _table_columns(conn, "managed_operation")
    for column_name, column_type in {
        "origin": "TEXT NOT NULL DEFAULT 'managed' CHECK (origin IN ('managed','recorded'))",
        "reported_run_id": "TEXT",
        "provenance_json": "TEXT",
    }.items():
        if column_name not in columns:
            conn.execute(
                f"ALTER TABLE managed_operation ADD COLUMN {column_name} {column_type}"
            )
    conn.execute("""
        CREATE UNIQUE INDEX IF NOT EXISTS managed_operation_recorded_run
          ON managed_operation(reported_run_id) WHERE origin = 'recorded'
        """)


def _compact_actions_for_migration(conn: sqlite3.Connection, operation_id: str) -> None:
    creator = conn.execute(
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
        return
    obsolete = conn.execute(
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
        return
    conn.executemany(
        "DELETE FROM managed_operation_action WHERE id = ?",
        [(row["id"],) for row in obsolete],
    )
    conn.execute(
        """
        UPDATE managed_operation
        SET action_omitted_count = action_omitted_count + ?
        WHERE id = ?
        """,
        (len(obsolete), operation_id),
    )


def _m11_managed_operation_action_retention(session: StoreSession) -> None:
    conn = session.conn
    if "action_omitted_count" not in _table_columns(conn, "managed_operation"):
        conn.execute(
            "ALTER TABLE managed_operation ADD COLUMN action_omitted_count "
            "INTEGER NOT NULL DEFAULT 0 CHECK (action_omitted_count >= 0)"
        )
    operation_rows = conn.execute(
        """
        SELECT operation_id
        FROM managed_operation_action
        GROUP BY operation_id
        HAVING COUNT(*) > ?
        """,
        (MAX_MANAGED_OPERATION_ACTIONS_PER_OPERATION,),
    ).fetchall()
    for row in operation_rows:
        _compact_actions_for_migration(conn, row["operation_id"])


def _m12_agent_identity_management_and_cleanup(session: StoreSession) -> None:
    conn = session.conn
    columns = _table_columns(conn, "agent_identity")
    for column_name, column_type in {
        "label": "TEXT",
        "kind": "TEXT",
        "api_key_hash": "TEXT",
        "created_at": "TEXT",
        "revoked_at": "TEXT",
        "origin": "TEXT",
        "environment_id": "TEXT",
        "created_by": "TEXT",
        "client_name": "TEXT",
        "client_version": "TEXT",
        "bound_workspace_id": "TEXT",
        "bound_workspace_label": "TEXT",
        "bound_workspace_roots_json": "TEXT",
    }.items():
        if column_name not in columns:
            conn.execute(
                f"ALTER TABLE agent_identity ADD COLUMN {column_name} {column_type}"
            )
    now = utc_now()
    conn.execute(
        """
        UPDATE agent_identity
        SET
          kind = COALESCE(kind, 'stdio-mcp'),
          created_at = COALESCE(created_at, ?),
          revoked_at = CASE
            WHEN revoked = 1 THEN COALESCE(revoked_at, ?)
            ELSE revoked_at
          END
        """,
        (now, now),
    )
    unclassified = conn.execute(
        "SELECT id, label, kind, origin FROM agent_identity WHERE origin IS NULL"
    ).fetchall()
    for row in unclassified:
        origin = classify_grant_origin(
            row["id"],
            label=row["label"],
            kind=row["kind"],
            origin=row["origin"],
        )
        conn.execute(
            "UPDATE agent_identity SET origin = ? WHERE id = ?",
            (origin, row["id"]),
        )
    conn.execute("""
        CREATE UNIQUE INDEX IF NOT EXISTS agent_identity_api_key_hash
          ON agent_identity(api_key_hash) WHERE api_key_hash IS NOT NULL
        """)
    conn.execute(
        "CREATE INDEX IF NOT EXISTS agent_identity_kind ON agent_identity(kind)"
    )
    conn.execute(
        "CREATE INDEX IF NOT EXISTS agent_identity_origin ON agent_identity(origin)"
    )
    conn.execute(
        "CREATE INDEX IF NOT EXISTS agent_identity_environment ON agent_identity(environment_id)"
    )
    conn.execute("DROP TABLE IF EXISTS plugin_identity")


AUDIT_RECORD_COLUMNS = (
    "id",
    "action_id",
    "actor_kind",
    "actor_identity",
    "actor_scope_json",
    "before_state_json",
    "after_state_json",
    "side_effects_json",
    "capability_check_json",
    "plugin_identity_id",
    "recorded_at",
)


def _audit_record_references_plugin_identity(conn: sqlite3.Connection) -> bool:
    return any(
        row["table"] == "plugin_identity"
        for row in conn.execute("PRAGMA foreign_key_list(audit_record)").fetchall()
    )


def _m13_audit_record_without_plugin_identity(session: StoreSession) -> None:
    conn = session.conn
    if not _audit_record_references_plugin_identity(conn):
        return
    columns = ", ".join(AUDIT_RECORD_COLUMNS)
    conn.execute("""
        CREATE TABLE audit_record_rebuild (
          id                    TEXT PRIMARY KEY,
          action_id             TEXT NOT NULL REFERENCES agent_action(id),
          actor_kind            TEXT NOT NULL CHECK (actor_kind IN ('agent','renderer','plugin')),
          actor_identity        TEXT NOT NULL,
          actor_scope_json      TEXT NOT NULL,
          before_state_json     TEXT,
          after_state_json      TEXT,
          side_effects_json     TEXT NOT NULL,
          capability_check_json TEXT NOT NULL,
          plugin_identity_id    TEXT,
          recorded_at           TEXT NOT NULL
        )
        """)
    conn.execute(
        f"INSERT INTO audit_record_rebuild ({columns}) "
        f"SELECT {columns} FROM audit_record"
    )
    conn.execute("DROP TABLE audit_record")
    conn.execute("ALTER TABLE audit_record_rebuild RENAME TO audit_record")
    conn.execute(
        "CREATE INDEX IF NOT EXISTS audit_record_action ON audit_record(action_id)"
    )
    conn.execute(
        "CREATE INDEX IF NOT EXISTS audit_record_recorded "
        "ON audit_record(recorded_at DESC)"
    )


MIGRATIONS: tuple[SchemaMigration, ...] = (
    SchemaMigration(
        1,
        "external_resource_binding_paper_source_kind",
        _m01_external_resource_binding_paper_source_kind,
        _needs_paper_source_kind_repair,
    ),
    SchemaMigration(
        2,
        "agent_action_authorized_scope",
        _m02_agent_action_authorized_scope,
        lambda conn: _missing_columns(conn, "agent_action", {"authorized_scope_json"}),
    ),
    SchemaMigration(
        3,
        "agent_action_job_columns",
        _m03_agent_action_job_columns,
        _needs_idempotency_index_repair,
    ),
    SchemaMigration(
        4,
        "agent_action_completion_columns",
        _m04_agent_action_completion_columns,
        lambda conn: _missing_columns(
            conn, "agent_action", {"completion_owner", "completion_state"}
        ),
    ),
    SchemaMigration(
        5,
        "agent_action_managed_operation_link",
        _m05_agent_action_managed_operation_link,
        lambda conn: _missing_columns(conn, "agent_action", {"managed_operation_id"}),
    ),
    SchemaMigration(
        6,
        "managed_operation_cancellation_mode",
        _m06_managed_operation_cancellation_mode,
        lambda conn: _missing_columns(
            conn, "managed_operation", {"cancellation_mode"}
        ),
    ),
    SchemaMigration(
        7,
        "managed_operation_accepted_input",
        _m07_managed_operation_accepted_input,
        lambda conn: _missing_columns(
            conn,
            "managed_operation",
            {"accepted_workspace_input_json", "input_retention_state"},
        ),
    ),
    SchemaMigration(
        8,
        "managed_operation_retention_schema",
        _m08_managed_operation_retention_schema,
        _needs_retention_repair,
    ),
    SchemaMigration(
        9,
        "managed_operation_version_schema",
        _m09_managed_operation_version_schema,
        _needs_version_repair,
    ),
    SchemaMigration(
        10,
        "managed_operation_recording_schema",
        _m10_managed_operation_recording_schema,
        lambda conn: _missing_columns(
            conn,
            "managed_operation",
            {"origin", "reported_run_id", "provenance_json"},
        ),
    ),
    SchemaMigration(
        11,
        "managed_operation_action_retention",
        _m11_managed_operation_action_retention,
        lambda conn: _missing_columns(
            conn, "managed_operation", {"action_omitted_count"}
        ),
    ),
    SchemaMigration(
        12,
        "agent_identity_management_and_cleanup",
        _m12_agent_identity_management_and_cleanup,
        _needs_identity_management_repair,
    ),
    SchemaMigration(
        13,
        "audit_record_without_plugin_identity",
        _m13_audit_record_without_plugin_identity,
        _audit_record_references_plugin_identity,
    ),
)

CURRENT_SCHEMA_VERSION = MIGRATIONS[-1].version


def get_schema_version(conn: sqlite3.Connection) -> int:
    return int(conn.execute("PRAGMA user_version").fetchone()[0])


def run_migrations(session: StoreSession) -> int:
    conn = session.conn
    conn.executescript(SCHEMA_SQL)
    current = get_schema_version(conn)
    for migration in MIGRATIONS:
        if migration.version > current:
            with session.transaction():
                migration.apply(session)
                conn.execute(f"PRAGMA user_version = {migration.version}")
            current = migration.version
        elif migration.needs_repair is not None and migration.needs_repair(conn):
            with session.transaction():
                migration.apply(session)
    session.commit()
    return current
