from __future__ import annotations

import json
from typing import Any

from .base import DomainRepository, serialize_store_methods
from .schema import new_uuid7, row_to_dict, utc_now


@serialize_store_methods
class ExternalResourceCacheStore(DomainRepository):
    def upsert_external_resource_stub(
        self,
        *,
        provider: str,
        external_id: str,
    ) -> str:
        now = utc_now()
        stub_id = new_uuid7()
        row = self._conn.execute(
            """
            INSERT INTO external_resource (
              id, provider, external_id, external_url, data_file_id,
              version_identifier, etag, license, attribution, metadata_json,
              fetched_at, last_checked
            )
            VALUES (?, ?, ?, NULL, NULL, NULL, NULL, NULL, NULL, ?, ?, ?)
            ON CONFLICT(provider, external_id) DO NOTHING
            RETURNING id
            """,
            (
                stub_id,
                provider,
                external_id,
                json.dumps({"_stub": True}, sort_keys=True),
                now,
                now,
            ),
        ).fetchone()
        self._commit()
        if row is not None:
            return row["id"]

        existing = self._conn.execute(
            "SELECT id FROM external_resource WHERE provider = ? AND external_id = ?",
            (provider, external_id),
        ).fetchone()
        if existing is None:
            return stub_id
        return existing["id"]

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
        now = utc_now()
        self._conn.execute(
            """
            INSERT INTO data_file (
              sha256, byte_size, mime_type, source_url, source_provider,
              license, attribution, fetched_at, last_used_at
            )
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT(sha256) DO UPDATE SET
              last_used_at = excluded.last_used_at
            """,
            (
                sha256,
                byte_size,
                mime_type,
                source_url,
                source_provider,
                license,
                attribution,
                now,
                now,
            ),
        )
        self._commit()
        return sha256

    def get_data_file(self, sha256: str) -> dict[str, Any] | None:
        row = self._conn.execute(
            "SELECT * FROM data_file WHERE sha256 = ?", (sha256,)
        ).fetchone()
        return row_to_dict(row)

    def touch_data_file(self, sha256: str) -> None:
        self._conn.execute(
            "UPDATE data_file SET last_used_at = ? WHERE sha256 = ?",
            (utc_now(), sha256),
        )
        self._commit()

    def list_data_files_by_lru(self, limit: int = 100) -> list[dict[str, Any]]:
        safe_limit = max(1, min(limit, 500))
        rows = self._conn.execute(
            "SELECT * FROM data_file ORDER BY last_used_at ASC LIMIT ?",
            (safe_limit,),
        ).fetchall()
        return [row_to_dict(row) for row in rows if row is not None]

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
        now = utc_now()
        resource_id = resource_id or new_uuid7()
        row = self._conn.execute(
            """
            INSERT INTO external_resource (
              id, provider, external_id, external_url, data_file_id,
              version_identifier, etag, license, attribution, metadata_json,
              fetched_at, last_checked
            )
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT(provider, external_id) DO UPDATE SET
              external_url       = COALESCE(excluded.external_url, external_resource.external_url),
              data_file_id       = COALESCE(excluded.data_file_id, external_resource.data_file_id),
              version_identifier = COALESCE(excluded.version_identifier, external_resource.version_identifier),
              etag               = COALESCE(excluded.etag, external_resource.etag),
              license            = COALESCE(excluded.license, external_resource.license),
              attribution        = COALESCE(excluded.attribution, external_resource.attribution),
              metadata_json      = excluded.metadata_json,
              fetched_at         = excluded.fetched_at,
              last_checked       = excluded.last_checked
            RETURNING id
            """,
            (
                resource_id,
                provider,
                external_id,
                external_url,
                data_file_id,
                version_identifier,
                etag,
                license,
                attribution,
                json.dumps(metadata, sort_keys=True),
                now,
                now,
            ),
        ).fetchone()
        self._commit()
        return row["id"]

    def get_external_resource(self, resource_id: str) -> dict[str, Any] | None:
        row = self._conn.execute(
            "SELECT * FROM external_resource WHERE id = ?", (resource_id,)
        ).fetchone()
        return row_to_dict(row)

    def get_external_resource_by_external_id(
        self, provider: str, external_id: str
    ) -> dict[str, Any] | None:
        row = self._conn.execute(
            "SELECT * FROM external_resource WHERE provider = ? AND external_id = ?",
            (provider, external_id),
        ).fetchone()
        return row_to_dict(row)

    def list_external_resources(
        self, provider: str | None = None, limit: int = 100
    ) -> list[dict[str, Any]]:
        safe_limit = max(1, min(limit, 500))
        if provider:
            rows = self._conn.execute(
                """
                SELECT * FROM external_resource
                WHERE provider = ?
                ORDER BY fetched_at DESC
                LIMIT ?
                """,
                (provider, safe_limit),
            ).fetchall()
        else:
            rows = self._conn.execute(
                "SELECT * FROM external_resource ORDER BY fetched_at DESC LIMIT ?",
                (safe_limit,),
            ).fetchall()
        return [row_to_dict(row) for row in rows if row is not None]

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
        now = utc_now()
        xref_id = xref_id or new_uuid7()
        row = self._conn.execute(
            """
            INSERT INTO external_resource_xref (
              id, from_resource_id, to_resource_id, xref_type, evidence,
              confidence, source_provider, version, identity, coverage,
              alignment_coords_json, metadata_json, recorded_at
            )
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT(from_resource_id, to_resource_id, xref_type, source_provider)
            DO UPDATE SET
              evidence              = excluded.evidence,
              confidence            = excluded.confidence,
              version               = excluded.version,
              identity              = excluded.identity,
              coverage              = excluded.coverage,
              alignment_coords_json = excluded.alignment_coords_json,
              metadata_json         = excluded.metadata_json,
              recorded_at           = excluded.recorded_at
            RETURNING id
            """,
            (
                xref_id,
                from_resource_id,
                to_resource_id,
                xref_type,
                evidence,
                confidence,
                source_provider,
                version,
                identity,
                coverage,
                (
                    json.dumps(alignment_coords, sort_keys=True)
                    if alignment_coords is not None
                    else None
                ),
                json.dumps(metadata or {}, sort_keys=True),
                now,
            ),
        ).fetchone()
        self._commit()
        return row["id"]

    def list_external_resource_xrefs(
        self,
        from_resource_id: str | None = None,
        to_resource_id: str | None = None,
        xref_type: str | None = None,
        target_provider: str | None = None,
        limit: int = 100,
    ) -> list[dict[str, Any]]:
        safe_limit = max(1, min(limit, 500))
        clauses: list[str] = []
        params: list[Any] = []
        if from_resource_id is not None:
            clauses.append("x.from_resource_id = ?")
            params.append(from_resource_id)
        if to_resource_id is not None:
            clauses.append("x.to_resource_id = ?")
            params.append(to_resource_id)
        if xref_type is not None:
            clauses.append("x.xref_type = ?")
            params.append(xref_type)
        if target_provider is not None:
            clauses.append("r.provider = ?")
            params.append(target_provider)
        where = f"WHERE {' AND '.join(clauses)}" if clauses else ""
        params.append(safe_limit)
        rows = self._conn.execute(
            f"""
            SELECT x.* FROM external_resource_xref AS x
            JOIN external_resource AS r ON r.id = x.to_resource_id
            {where}
            ORDER BY x.recorded_at DESC
            LIMIT ?
            """,
            tuple(params),
        ).fetchall()
        return [row_to_dict(row) for row in rows if row is not None]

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
        now = utc_now()
        binding_id = binding_id or new_uuid7()
        row = self._conn.execute(
            """
            INSERT INTO external_resource_binding (
              id, workspace_id, source_kind, source_uri, external_resource_id,
              relationship, evidence, confidence, alignment_coords_json,
              metadata_json, created_at
            )
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT(workspace_id, source_uri, external_resource_id, relationship)
            DO UPDATE SET
              evidence              = excluded.evidence,
              confidence            = excluded.confidence,
              alignment_coords_json = excluded.alignment_coords_json,
              metadata_json         = excluded.metadata_json
            RETURNING id
            """,
            (
                binding_id,
                workspace_id,
                source_kind,
                source_uri,
                external_resource_id,
                relationship,
                evidence,
                confidence,
                (
                    json.dumps(alignment_coords, sort_keys=True)
                    if alignment_coords is not None
                    else None
                ),
                json.dumps(metadata or {}, sort_keys=True),
                now,
            ),
        ).fetchone()
        self._commit()
        return row["id"]

    def list_external_resource_bindings(
        self,
        workspace_id: str,
        source_uri: str | None = None,
        external_resource_id: str | None = None,
        limit: int = 100,
    ) -> list[dict[str, Any]]:
        safe_limit = max(1, min(limit, 500))
        clauses = ["workspace_id = ?"]
        params: list[Any] = [workspace_id]
        if source_uri is not None:
            clauses.append("source_uri = ?")
            params.append(source_uri)
        if external_resource_id is not None:
            clauses.append("external_resource_id = ?")
            params.append(external_resource_id)
        params.append(safe_limit)
        rows = self._conn.execute(
            f"""
            SELECT * FROM external_resource_binding
            WHERE {" AND ".join(clauses)}
            ORDER BY created_at DESC
            LIMIT ?
            """,
            tuple(params),
        ).fetchall()
        return [row_to_dict(row) for row in rows if row is not None]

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
        log_id = log_id or new_uuid7()
        self._conn.execute(
            """
            INSERT INTO external_fetch_log (
              id, workspace_id, provider, endpoint, method, status_code,
              latency_ms, bytes_received, cache_hit, external_resource_id,
              failure_kind, capability_check_json, recorded_at
            )
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                log_id,
                workspace_id,
                provider,
                endpoint,
                method,
                status_code,
                latency_ms,
                bytes_received,
                1 if cache_hit else 0,
                external_resource_id,
                failure_kind,
                json.dumps(capability_check, sort_keys=True),
                utc_now(),
            ),
        )
        self._commit()
        return log_id

    def list_external_fetch_log(
        self,
        provider: str | None = None,
        workspace_id: str | None = None,
        since: str | None = None,
        limit: int = 100,
    ) -> list[dict[str, Any]]:
        safe_limit = max(1, min(limit, 1000))
        clauses: list[str] = []
        params: list[Any] = []
        if provider is not None:
            clauses.append("provider = ?")
            params.append(provider)
        if workspace_id is not None:
            clauses.append("workspace_id = ?")
            params.append(workspace_id)
        if since is not None:
            clauses.append("recorded_at >= ?")
            params.append(since)
        where = f"WHERE {' AND '.join(clauses)}" if clauses else ""
        params.append(safe_limit)
        rows = self._conn.execute(
            f"""
            SELECT * FROM external_fetch_log
            {where}
            ORDER BY recorded_at DESC
            LIMIT ?
            """,
            tuple(params),
        ).fetchall()
        return [row_to_dict(row) for row in rows if row is not None]

    def ensure_external_fetch_log_archive_schema(self) -> None:
        self._conn.executescript("""
            CREATE TABLE IF NOT EXISTS external_fetch_log_archive (
              id                    TEXT PRIMARY KEY,
              workspace_id          TEXT,
              provider              TEXT NOT NULL,
              endpoint              TEXT NOT NULL,
              method                TEXT NOT NULL,
              status_code           INTEGER,
              latency_ms            INTEGER,
              bytes_received        INTEGER,
              cache_hit             INTEGER NOT NULL DEFAULT 0,
              external_resource_id  TEXT,
              failure_kind          TEXT,
              capability_check_json TEXT NOT NULL,
              recorded_at           TEXT NOT NULL,
              archived_at           TEXT NOT NULL
            );
            CREATE INDEX IF NOT EXISTS external_fetch_log_archive_provider
              ON external_fetch_log_archive(provider, recorded_at DESC);
            CREATE INDEX IF NOT EXISTS external_fetch_log_archive_workspace
              ON external_fetch_log_archive(workspace_id, recorded_at DESC);
            """)
        self._commit()

    def archive_external_fetch_log_older_than(self, threshold_iso: str) -> int:
        self.ensure_external_fetch_log_archive_schema()
        archived_at = utc_now()
        with self.transaction():
            self._conn.execute(
                """
                INSERT OR IGNORE INTO external_fetch_log_archive (
                  id, workspace_id, provider, endpoint, method, status_code,
                  latency_ms, bytes_received, cache_hit, external_resource_id,
                  failure_kind, capability_check_json, recorded_at, archived_at
                )
                SELECT
                  id, workspace_id, provider, endpoint, method, status_code,
                  latency_ms, bytes_received, cache_hit, external_resource_id,
                  failure_kind, capability_check_json, recorded_at, ?
                FROM external_fetch_log
                WHERE recorded_at < ?
                """,
                (archived_at, threshold_iso),
            )
            cursor = self._conn.execute(
                "DELETE FROM external_fetch_log WHERE recorded_at < ?",
                (threshold_iso,),
            )
            return cursor.rowcount or 0
