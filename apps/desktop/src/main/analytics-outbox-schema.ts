import type Database from 'better-sqlite3';

export function createAnalyticsEventOutboxTable(db: Database.Database): void {
  db.exec(`CREATE TABLE IF NOT EXISTS analytics_event_outbox (
    event_id TEXT PRIMARY KEY NOT NULL,
    event_name TEXT NOT NULL CHECK(length(event_name) BETWEEN 1 AND 96),
    payload_schema_version INTEGER NOT NULL CHECK(payload_schema_version >= 1),
    reference_kind TEXT NOT NULL CHECK(length(reference_kind) BETWEEN 1 AND 64),
    reference_id TEXT NOT NULL CHECK(length(reference_id) BETWEEN 1 AND 512),
    properties_json TEXT NOT NULL CHECK(json_valid(properties_json)),
    created_at_ms INTEGER NOT NULL CHECK(created_at_ms >= 0),
    send_attempts INTEGER NOT NULL DEFAULT 0 CHECK(send_attempts >= 0),
    last_attempt_at_ms INTEGER,
    sent_at_ms INTEGER,
    origin_json TEXT
  );
  CREATE INDEX IF NOT EXISTS idx_analytics_event_outbox_delivery
    ON analytics_event_outbox(sent_at_ms, created_at_ms, event_id);
  CREATE INDEX IF NOT EXISTS idx_analytics_event_outbox_reference
    ON analytics_event_outbox(reference_kind, reference_id);`);
}
