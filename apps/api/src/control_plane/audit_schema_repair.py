from __future__ import annotations

import sqlite3


def needs_audit_schema_repair(conn: sqlite3.Connection) -> bool:
    return any(
        row[2] == "plugin_identity" and row[3] == "plugin_identity_id"
        for row in conn.execute("PRAGMA foreign_key_list(audit_record)")
    )


def repair_audit_schema(conn: sqlite3.Connection, schema_sql: str) -> None:
    """Remove the retired plugin foreign key without losing audit history.

    The caller owns the transaction. Foreign key enforcement stays enabled.
    """
    if not needs_audit_schema_repair(conn):
        return
    if not conn.in_transaction:
        raise RuntimeError("Audit schema repair requires a transaction")

    indexes_and_triggers = [
        row[0]
        for row in conn.execute(
            "SELECT sql FROM sqlite_master WHERE tbl_name = 'audit_record' "
            "AND type IN ('index', 'trigger') AND sql IS NOT NULL"
        )
    ]
    missing_parent = conn.execute(
        "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'plugin_identity'"
    ).fetchone() is None
    if missing_parent:
        # SQLite resolves the old parent when dropping the legacy child table.
        # This empty compatibility table exists only inside this transaction.
        conn.execute("CREATE TABLE plugin_identity (id TEXT PRIMARY KEY)")

    definition = schema_sql.split(
        "CREATE TABLE IF NOT EXISTS audit_record (", 1
    )[1].split(");", 1)[0]
    conn.execute("CREATE TABLE audit_record_repaired (" + definition + ")")
    conn.execute("INSERT INTO audit_record_repaired SELECT * FROM audit_record")
    conn.execute("DROP TABLE audit_record")
    conn.execute("ALTER TABLE audit_record_repaired RENAME TO audit_record")
    for statement in indexes_and_triggers:
        conn.execute(statement)
    if missing_parent:
        conn.execute("DROP TABLE plugin_identity")
