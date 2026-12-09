export const sharedTableSql = {
  chat_message_queue: `CREATE TABLE IF NOT EXISTS chat_message_queue (
      id TEXT PRIMARY KEY,
      conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
      payload TEXT NOT NULL
    )`,
  chat_composer_drafts: `CREATE TABLE IF NOT EXISTS chat_composer_drafts (
      conversation_id TEXT PRIMARY KEY REFERENCES conversations(id) ON DELETE CASCADE,
      draft_json TEXT NOT NULL
    )`,
  entity_projection_sources: `CREATE TABLE IF NOT EXISTS entity_projection_sources (
    adapter_kind TEXT NOT NULL,
    entity_id TEXT NOT NULL,
    workspace_key TEXT NOT NULL,
    relative_path TEXT NOT NULL,
    projection_version INTEGER NOT NULL CHECK(projection_version >= 1),
    synchronized_fingerprint TEXT NOT NULL,
    synchronized_at INTEGER NOT NULL,
    PRIMARY KEY(adapter_kind, entity_id, workspace_key, relative_path, projection_version)
  )`,
  pages: `CREATE TABLE IF NOT EXISTS pages (
      id TEXT PRIMARY KEY,
      title TEXT NOT NULL,
      content TEXT NOT NULL,
      date INTEGER,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    )`,
  settings: `CREATE TABLE IF NOT EXISTS settings (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL,
        updated_at INTEGER NOT NULL
      )`,
  workspaces: `CREATE TABLE IF NOT EXISTS workspaces (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        name TEXT NOT NULL,
        path TEXT NOT NULL UNIQUE,
        created_at INTEGER NOT NULL,
        last_opened_at INTEGER
      )`,
  conversations: `CREATE TABLE IF NOT EXISTS conversations (
        id TEXT PRIMARY KEY,
        title TEXT NOT NULL,
        workspace_path TEXT,
        pinned INTEGER NOT NULL DEFAULT 0,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      )`,
  messages: `CREATE TABLE IF NOT EXISTS messages (
        id TEXT PRIMARY KEY,
        conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
        role TEXT NOT NULL,
        content TEXT NOT NULL,
        tool_name TEXT,
        tool_call_id TEXT,
        created_at INTEGER NOT NULL
      )`,
  catalog_entities: `CREATE TABLE IF NOT EXISTS catalog_entities (
      id TEXT PRIMARY KEY,
      type TEXT NOT NULL,
      name TEXT NOT NULL,
      locator TEXT NOT NULL UNIQUE,
      storage_type TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'active',
      workspace_id INTEGER REFERENCES workspaces(id) ON DELETE SET NULL,
      metadata TEXT,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    )`,
  chat_turns: `CREATE TABLE IF NOT EXISTS chat_turns (
      id TEXT PRIMARY KEY,
      conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
      route_kind TEXT NOT NULL,
      host_id TEXT NOT NULL,
      provider TEXT,
      model TEXT,
      transport TEXT,
      authority_profile_id TEXT,
      permission_mode TEXT,
      route_snapshot_json TEXT NOT NULL,
      status TEXT NOT NULL,
      terminal_reason TEXT,
      error TEXT,
      started_at INTEGER NOT NULL,
      completed_at INTEGER
    )`,
};
