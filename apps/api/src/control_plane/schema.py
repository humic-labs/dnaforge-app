from __future__ import annotations

import json
import os
import secrets
import sqlite3
import time
import uuid
from dataclasses import dataclass
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Literal, overload

from .managed_operation_rows import ManagedOperationRow, managed_operation_row

MAX_MANAGED_OPERATION_ACTIONS_PER_OPERATION = 256
PENDING_MANAGED_DOCUMENT_ACTION_OUTCOMES = (
    "document_admitted",
    "document_writing",
    "document_outcome_unresolved",
)


@dataclass(frozen=True)
class ManagedDocumentActionAdmission:
    status: Literal[
        "admitted", "existing", "conflict", "busy", "full", "not_found", "unavailable"
    ]
    record: dict[str, Any] | None = None


def utc_now() -> str:
    return datetime.now(timezone.utc).isoformat().replace("+00:00", "Z")


def new_uuid7() -> str:
    timestamp_ms = int(time.time() * 1000) & ((1 << 48) - 1)
    rand_a = secrets.randbits(12)
    rand_b = secrets.randbits(62)
    value = timestamp_ms << 80
    value |= 0x7 << 76
    value |= rand_a << 64
    value |= 0b10 << 62
    value |= rand_b
    return str(uuid.UUID(int=value))


def default_db_path() -> Path:
    override = os.environ.get("DNAFORGE_SIDECAR_DB_PATH")
    if override:
        return Path(override).expanduser()
    return Path.home() / ".dnaforge" / "sidecar-control-plane.sqlite3"


SCHEMA_SQL = """
PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS agent_identity (
  id                       TEXT PRIMARY KEY,
  parent_human_identity_id TEXT NOT NULL,
  scope_json               TEXT NOT NULL,
  expires_at               TEXT,
  revoked                  INTEGER NOT NULL DEFAULT 0,
  label                    TEXT,
  kind                     TEXT,
  api_key_hash             TEXT,
  created_at               TEXT,
  revoked_at               TEXT,
  origin                   TEXT,
  environment_id           TEXT,
  created_by               TEXT,
  client_name              TEXT,
  client_version           TEXT,
  bound_workspace_id       TEXT,
  bound_workspace_label    TEXT,
  bound_workspace_roots_json TEXT
);

CREATE TABLE IF NOT EXISTS agent_action (
  id                    TEXT PRIMARY KEY,
  agent_identity_id     TEXT NOT NULL REFERENCES agent_identity(id),
  tool_name             TEXT NOT NULL,
  parameters_json       TEXT NOT NULL,
  authorized_scope_json TEXT NOT NULL DEFAULT '[]',
  requested_at          TEXT NOT NULL,
  authorization_state   TEXT NOT NULL CHECK (authorization_state IN
                          ('pending','granted','denied','approval_required','approved','rejected')),
  parent_action_id    TEXT REFERENCES agent_action(id),
  root_action_id      TEXT NOT NULL REFERENCES agent_action(id),
  job_pool             TEXT,
  job_cancelable       INTEGER,
  job_duration         TEXT,
  job_turn_id          TEXT,
  idempotency_key_hash TEXT,
  idempotency_body_hash TEXT,
  terminal_expires_at  REAL,
  result_json         TEXT,
  error_json          TEXT,
  completed_at        TEXT,
  completion_owner    TEXT NOT NULL DEFAULT 'job' CHECK (completion_owner IN ('job','renderer')),
  completion_state    TEXT NOT NULL DEFAULT 'pending' CHECK (completion_state IN ('pending','unresolved','settled')),
  managed_operation_id TEXT REFERENCES managed_operation(id) ON DELETE SET NULL
);

CREATE INDEX IF NOT EXISTS agent_action_root ON agent_action(root_action_id);
CREATE INDEX IF NOT EXISTS agent_action_parent ON agent_action(parent_action_id);
CREATE INDEX IF NOT EXISTS agent_action_agent
  ON agent_action(agent_identity_id, requested_at DESC);

CREATE TABLE IF NOT EXISTS agent_design_authority (
  design_id TEXT PRIMARY KEY,
  agent_identity_id TEXT NOT NULL REFERENCES agent_identity(id),
  create_action_id TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS agent_artifact (
  id                  TEXT PRIMARY KEY,
  agent_identity_id   TEXT NOT NULL REFERENCES agent_identity(id),
  action_id           TEXT REFERENCES agent_action(id),
  kind                TEXT NOT NULL CHECK (kind IN ('file','directory','url','external')),
  name                TEXT NOT NULL,
  description         TEXT,
  path                TEXT,
  source_uri          TEXT,
  resource_uri        TEXT NOT NULL UNIQUE,
  mime_type           TEXT,
  size_bytes          INTEGER,
  sha256              TEXT,
  metadata_json       TEXT NOT NULL,
  provenance_json     TEXT NOT NULL,
  tags_json           TEXT NOT NULL,
  created_at          TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS agent_artifact_agent
  ON agent_artifact(agent_identity_id, created_at DESC);
CREATE INDEX IF NOT EXISTS agent_artifact_action
  ON agent_artifact(action_id);
CREATE UNIQUE INDEX IF NOT EXISTS agent_artifact_action_name_unique
  ON agent_artifact(action_id, name) WHERE action_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS agent_analysis_run (
  id                  TEXT PRIMARY KEY,
  agent_identity_id   TEXT NOT NULL REFERENCES agent_identity(id),
  action_id           TEXT REFERENCES agent_action(id),
  name                TEXT NOT NULL,
  status              TEXT NOT NULL CHECK (status IN
                        ('planned','running','completed','failed','canceled')),
  resource_uri        TEXT NOT NULL UNIQUE,
  command_json        TEXT NOT NULL,
  cwd                 TEXT,
  inputs_json         TEXT NOT NULL,
  outputs_json        TEXT NOT NULL,
  metrics_json        TEXT NOT NULL,
  metadata_json       TEXT NOT NULL,
  started_at          TEXT,
  completed_at        TEXT,
  created_at          TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS agent_analysis_run_agent
  ON agent_analysis_run(agent_identity_id, created_at DESC);
CREATE INDEX IF NOT EXISTS agent_analysis_run_action
  ON agent_analysis_run(action_id);
CREATE INDEX IF NOT EXISTS agent_analysis_run_status
  ON agent_analysis_run(status, created_at DESC);

CREATE TABLE IF NOT EXISTS agent_resource_link (
  id                  TEXT PRIMARY KEY,
  agent_identity_id   TEXT NOT NULL REFERENCES agent_identity(id),
  action_id           TEXT REFERENCES agent_action(id),
  source_uri          TEXT NOT NULL,
  target_uri          TEXT NOT NULL,
  relationship        TEXT NOT NULL,
  resource_uri        TEXT NOT NULL UNIQUE,
  metadata_json       TEXT NOT NULL,
  created_at          TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS agent_resource_link_agent
  ON agent_resource_link(agent_identity_id, created_at DESC);
CREATE INDEX IF NOT EXISTS agent_resource_link_source
  ON agent_resource_link(source_uri);
CREATE INDEX IF NOT EXISTS agent_resource_link_target
  ON agent_resource_link(target_uri);

CREATE TABLE IF NOT EXISTS audit_record (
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
);

CREATE INDEX IF NOT EXISTS audit_record_action ON audit_record(action_id);
CREATE INDEX IF NOT EXISTS audit_record_recorded ON audit_record(recorded_at DESC);

CREATE TABLE IF NOT EXISTS data_file (
  sha256          TEXT PRIMARY KEY CHECK (length(sha256) = 64),
  byte_size       INTEGER NOT NULL CHECK (byte_size >= 0),
  mime_type       TEXT,
  source_url      TEXT,
  source_provider TEXT,
  license         TEXT,
  attribution     TEXT,
  fetched_at      TEXT NOT NULL,
  last_used_at    TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS data_file_provider ON data_file(source_provider, fetched_at DESC);
CREATE INDEX IF NOT EXISTS data_file_lru ON data_file(last_used_at);

CREATE TABLE IF NOT EXISTS external_resource (
  id                  TEXT PRIMARY KEY,
  provider            TEXT NOT NULL,
  external_id         TEXT NOT NULL,
  external_url        TEXT,
  data_file_id        TEXT REFERENCES data_file(sha256) ON DELETE SET NULL,
  version_identifier  TEXT,
  etag                TEXT,
  license             TEXT,
  attribution         TEXT,
  metadata_json       TEXT NOT NULL,
  fetched_at          TEXT NOT NULL,
  last_checked        TEXT NOT NULL,
  UNIQUE(provider, external_id)
);
CREATE INDEX IF NOT EXISTS external_resource_provider
  ON external_resource(provider, fetched_at DESC);
CREATE INDEX IF NOT EXISTS external_resource_data_file
  ON external_resource(data_file_id);

CREATE TABLE IF NOT EXISTS external_resource_xref (
  id                    TEXT PRIMARY KEY,
  from_resource_id      TEXT NOT NULL REFERENCES external_resource(id) ON DELETE CASCADE,
  to_resource_id        TEXT NOT NULL REFERENCES external_resource(id) ON DELETE CASCADE,
  xref_type             TEXT NOT NULL,
  evidence              TEXT NOT NULL CHECK (evidence IN ('asserted','inferred','predicted')),
  confidence            REAL CHECK (confidence IS NULL OR (confidence >= 0.0 AND confidence <= 1.0)),
  source_provider       TEXT NOT NULL,
  version               TEXT,
  identity              REAL CHECK (identity IS NULL OR (identity >= 0.0 AND identity <= 1.0)),
  coverage              REAL CHECK (coverage IS NULL OR (coverage >= 0.0 AND coverage <= 1.0)),
  alignment_coords_json TEXT,
  metadata_json         TEXT NOT NULL,
  recorded_at           TEXT NOT NULL,
  UNIQUE(from_resource_id, to_resource_id, xref_type, source_provider)
);
CREATE INDEX IF NOT EXISTS external_resource_xref_from
  ON external_resource_xref(from_resource_id, xref_type);
CREATE INDEX IF NOT EXISTS external_resource_xref_to
  ON external_resource_xref(to_resource_id, xref_type);

CREATE TABLE IF NOT EXISTS external_resource_binding (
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
);
CREATE INDEX IF NOT EXISTS external_resource_binding_workspace
  ON external_resource_binding(workspace_id, created_at DESC);
CREATE INDEX IF NOT EXISTS external_resource_binding_source
  ON external_resource_binding(source_uri);
CREATE INDEX IF NOT EXISTS external_resource_binding_resource
  ON external_resource_binding(external_resource_id);

CREATE TABLE IF NOT EXISTS external_fetch_log (
  id                    TEXT PRIMARY KEY,
  workspace_id          TEXT,
  provider              TEXT NOT NULL,
  endpoint              TEXT NOT NULL,
  method                TEXT NOT NULL,
  status_code           INTEGER CHECK (status_code IS NULL OR (status_code >= 100 AND status_code <= 599)),
  latency_ms            INTEGER CHECK (latency_ms IS NULL OR latency_ms >= 0),
  bytes_received        INTEGER CHECK (bytes_received IS NULL OR bytes_received >= 0),
  cache_hit             INTEGER NOT NULL DEFAULT 0 CHECK (cache_hit IN (0, 1)),
  external_resource_id  TEXT REFERENCES external_resource(id) ON DELETE SET NULL,
  failure_kind          TEXT,
  capability_check_json TEXT NOT NULL,
  recorded_at           TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS external_fetch_log_provider
  ON external_fetch_log(provider, recorded_at DESC);
CREATE INDEX IF NOT EXISTS external_fetch_log_workspace
  ON external_fetch_log(workspace_id, recorded_at DESC);
CREATE INDEX IF NOT EXISTS external_fetch_log_resource
  ON external_fetch_log(external_resource_id);

CREATE TABLE IF NOT EXISTS managed_operation_owner (
  runtime_scope     TEXT PRIMARY KEY,
  owner_instance_id TEXT NOT NULL,
  acquired_at       REAL NOT NULL
);

CREATE TABLE IF NOT EXISTS managed_operation (
  id                      TEXT PRIMARY KEY,
  runtime_scope           TEXT NOT NULL,
  scope_id                 TEXT NOT NULL,
  kind                     TEXT NOT NULL,
  kind_contract_version    INTEGER NOT NULL DEFAULT 1 CHECK (kind_contract_version >= 1),
  origin                   TEXT NOT NULL DEFAULT 'managed' CHECK (origin IN ('managed','recorded')),
  reported_run_id          TEXT,
  subject_id               TEXT NOT NULL,
  input_revision           TEXT NOT NULL,
  accepted_workspace_input_json TEXT,
  input_retention_state    TEXT NOT NULL DEFAULT 'none' CHECK (input_retention_state IN
                            ('none','retain_pending','held','release_pending','released')),
  submission_key           TEXT NOT NULL,
  submission_payload_hash  TEXT NOT NULL,
  actor_kind               TEXT NOT NULL CHECK (actor_kind IN ('human','agent')),
  actor_id                 TEXT NOT NULL,
  channel                  TEXT NOT NULL CHECK (channel IN ('desktop_ui','hosted_browser','managed_cli','agent')),
  cancellation_mode        TEXT NOT NULL CHECK (cancellation_mode IN ('queued_only','cooperative')),
  owner_instance_id        TEXT NOT NULL,
  version                  INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1),
  state                    TEXT NOT NULL CHECK (state IN
                            ('queued','running','stopping','succeeded','failed','canceled','interrupted')),
  created_at               REAL NOT NULL,
  updated_at               REAL NOT NULL,
  started_at               REAL,
  settled_at               REAL,
  cancel_requested_at      REAL,
  result_expires_at        REAL,
  history_expires_at       REAL,
  result_status            TEXT NOT NULL DEFAULT 'none' CHECK (result_status IN
                            ('none','available','released','expired')),
  result_reservation_bytes INTEGER NOT NULL DEFAULT 0 CHECK (result_reservation_bytes >= 0),
  provenance_json           TEXT,
  action_omitted_count      INTEGER NOT NULL DEFAULT 0 CHECK (action_omitted_count >= 0),
  error_json               TEXT,
  UNIQUE(runtime_scope, scope_id, actor_kind, actor_id, submission_key)
);
CREATE INDEX IF NOT EXISTS managed_operation_scope_updated
  ON managed_operation(runtime_scope, scope_id, updated_at DESC);
CREATE INDEX IF NOT EXISTS managed_operation_owner_state
  ON managed_operation(runtime_scope, owner_instance_id, state);
CREATE INDEX IF NOT EXISTS managed_operation_active_identity
  ON managed_operation(runtime_scope, scope_id, kind, subject_id, input_revision, created_at);
CREATE INDEX IF NOT EXISTS managed_operation_history_expiry
  ON managed_operation(history_expires_at);

CREATE TABLE IF NOT EXISTS managed_operation_submission (
  runtime_scope          TEXT NOT NULL,
  scope_id               TEXT NOT NULL,
  actor_kind             TEXT NOT NULL CHECK (actor_kind IN ('human','agent')),
  actor_id               TEXT NOT NULL,
  submission_key         TEXT NOT NULL,
  submission_payload_hash TEXT NOT NULL,
  operation_id           TEXT NOT NULL REFERENCES managed_operation(id) ON DELETE CASCADE,
  submitted_at           REAL NOT NULL,
  PRIMARY KEY(runtime_scope, scope_id, actor_kind, actor_id, submission_key)
);
CREATE INDEX IF NOT EXISTS managed_operation_submission_operation
  ON managed_operation_submission(operation_id, submitted_at);
INSERT OR IGNORE INTO managed_operation_submission (
  runtime_scope, scope_id, actor_kind, actor_id, submission_key,
  submission_payload_hash, operation_id, submitted_at
)
SELECT runtime_scope, scope_id, actor_kind, actor_id, submission_key,
       submission_payload_hash, id, created_at
FROM managed_operation;

CREATE TABLE IF NOT EXISTS managed_operation_result (
  operation_id         TEXT PRIMARY KEY REFERENCES managed_operation(id) ON DELETE CASCADE,
  payload_json         TEXT NOT NULL,
  size_bytes           INTEGER NOT NULL CHECK (size_bytes > 0),
  result_schema_version INTEGER NOT NULL DEFAULT 1 CHECK (result_schema_version >= 1)
);

CREATE TABLE IF NOT EXISTS managed_operation_action (
  id             TEXT PRIMARY KEY,
  operation_id   TEXT NOT NULL REFERENCES managed_operation(id) ON DELETE CASCADE,
  action         TEXT NOT NULL,
  actor_kind     TEXT NOT NULL CHECK (actor_kind IN ('human','agent','system')),
  actor_id       TEXT NOT NULL,
  channel        TEXT NOT NULL CHECK (channel IN ('desktop_ui','hosted_browser','managed_cli','agent','runtime')),
  outcome        TEXT NOT NULL,
  details_json   TEXT NOT NULL DEFAULT '{}',
  recorded_at    REAL NOT NULL
);
CREATE INDEX IF NOT EXISTS managed_operation_action_operation
  ON managed_operation_action(operation_id, recorded_at);
"""


ROLLBACK_SQL = """
DROP INDEX IF EXISTS external_fetch_log_archive_workspace;
DROP INDEX IF EXISTS external_fetch_log_archive_provider;
DROP TABLE IF EXISTS external_fetch_log_archive;
DROP INDEX IF EXISTS external_fetch_log_resource;
DROP INDEX IF EXISTS external_fetch_log_workspace;
DROP INDEX IF EXISTS external_fetch_log_provider;
DROP TABLE IF EXISTS external_fetch_log;
DROP INDEX IF EXISTS external_resource_binding_resource;
DROP INDEX IF EXISTS external_resource_binding_source;
DROP INDEX IF EXISTS external_resource_binding_workspace;
DROP TABLE IF EXISTS external_resource_binding;
DROP INDEX IF EXISTS external_resource_xref_to;
DROP INDEX IF EXISTS external_resource_xref_from;
DROP TABLE IF EXISTS external_resource_xref;
DROP INDEX IF EXISTS external_resource_data_file;
DROP INDEX IF EXISTS external_resource_provider;
DROP TABLE IF EXISTS external_resource;
DROP INDEX IF EXISTS data_file_lru;
DROP INDEX IF EXISTS data_file_provider;
DROP TABLE IF EXISTS data_file;
DROP TABLE IF EXISTS audit_record;
DROP INDEX IF EXISTS audit_record_action;
DROP INDEX IF EXISTS audit_record_recorded;
DROP INDEX IF EXISTS agent_artifact_action_name_unique;
DROP TABLE IF EXISTS agent_artifact;
DROP INDEX IF EXISTS agent_artifact_agent;
DROP INDEX IF EXISTS agent_artifact_action;
DROP TABLE IF EXISTS agent_analysis_run;
DROP INDEX IF EXISTS agent_analysis_run_agent;
DROP INDEX IF EXISTS agent_analysis_run_action;
DROP INDEX IF EXISTS agent_analysis_run_status;
DROP TABLE IF EXISTS agent_resource_link;
DROP INDEX IF EXISTS agent_resource_link_agent;
DROP INDEX IF EXISTS agent_resource_link_source;
DROP INDEX IF EXISTS agent_resource_link_target;
DROP TABLE IF EXISTS agent_design_authority;
DROP TABLE IF EXISTS agent_action;
DROP INDEX IF EXISTS agent_action_root;
DROP INDEX IF EXISTS agent_action_parent;
DROP INDEX IF EXISTS agent_action_agent;
DROP INDEX IF EXISTS agent_action_idempotency;
DROP INDEX IF EXISTS agent_action_managed_operation;
DROP INDEX IF EXISTS managed_operation_action_operation;
DROP TABLE IF EXISTS managed_operation_action;
DROP INDEX IF EXISTS managed_operation_result_expiry;
DROP TABLE IF EXISTS managed_operation_result;
DROP INDEX IF EXISTS managed_operation_submission_operation;
DROP TABLE IF EXISTS managed_operation_submission;
DROP INDEX IF EXISTS managed_operation_recorded_run;
DROP INDEX IF EXISTS managed_operation_history_expiry;
DROP INDEX IF EXISTS managed_operation_owner_state;
DROP INDEX IF EXISTS managed_operation_scope_updated;
DROP TABLE IF EXISTS managed_operation;
DROP TABLE IF EXISTS managed_operation_owner;
DROP TABLE IF EXISTS plugin_identity;
DROP TABLE IF EXISTS agent_identity;
"""


@dataclass(frozen=True)
class AgentIdentityInput:
    id: str
    parent_human_identity_id: str = "local-human"
    scope: list[str] | None = None
    expires_at: str | None = None
    revoked: bool = False
    label: str | None = None
    kind: str | None = None
    api_key_hash: str | None = None
    created_at: str | None = None
    revoked_at: str | None = None


@dataclass(frozen=True)
class AgentActionInput:
    id: str
    agent_identity_id: str
    tool_name: str
    parameters: dict[str, Any]
    authorization_state: str = "granted"
    parent_action_id: str | None = None
    root_action_id: str | None = None


@dataclass(frozen=True)
class AuditRecordInput:
    id: str
    action_id: str
    actor_kind: str
    actor_identity: str
    actor_scope: list[str]
    side_effects: list[dict[str, Any]]
    capability_check: dict[str, Any]
    before_state: dict[str, Any] | None = None
    after_state: dict[str, Any] | None = None
    plugin_identity_id: str | None = None


@dataclass(frozen=True)
class DataFileInput:
    sha256: str
    byte_size: int
    mime_type: str | None = None
    source_url: str | None = None
    source_provider: str | None = None
    license: str | None = None
    attribution: str | None = None


@dataclass(frozen=True)
class ExternalResourceInput:
    provider: str
    external_id: str
    metadata: dict[str, Any]
    external_url: str | None = None
    data_file_id: str | None = None
    version_identifier: str | None = None
    etag: str | None = None
    license: str | None = None
    attribution: str | None = None


@dataclass(frozen=True)
class ExternalResourceXrefInput:
    from_resource_id: str
    to_resource_id: str
    xref_type: str
    evidence: str
    source_provider: str
    confidence: float | None = None
    version: str | None = None
    identity: float | None = None
    coverage: float | None = None
    alignment_coords: dict[str, Any] | None = None
    metadata: dict[str, Any] | None = None


@dataclass(frozen=True)
class ExternalResourceBindingInput:
    workspace_id: str
    source_kind: str
    source_uri: str
    external_resource_id: str
    relationship: str
    evidence: str
    confidence: float | None = None
    alignment_coords: dict[str, Any] | None = None
    metadata: dict[str, Any] | None = None


@dataclass(frozen=True)
class ExternalFetchLogInput:
    provider: str
    endpoint: str
    method: str
    capability_check: dict[str, Any]
    workspace_id: str | None = None
    status_code: int | None = None
    latency_ms: int | None = None
    bytes_received: int | None = None
    cache_hit: bool = False
    external_resource_id: str | None = None
    failure_kind: str | None = None


def row_to_dict(row: sqlite3.Row | None) -> dict[str, Any] | None:
    if row is None:
        return None
    result = dict(row)
    for key, value in list(result.items()):
        if key.endswith("_json") and value is not None:
            result[key] = json.loads(value)
    if "cache_hit" in result and result["cache_hit"] is not None:
        result["cache_hit"] = bool(result["cache_hit"])
    return result


@overload
def to_managed_operation_row(row: sqlite3.Row) -> ManagedOperationRow: ...


@overload
def to_managed_operation_row(row: None) -> None: ...


def to_managed_operation_row(row: sqlite3.Row | None) -> ManagedOperationRow | None:
    if row is None:
        return None
    return managed_operation_row.validate_python(row_to_dict(row), strict=True)
