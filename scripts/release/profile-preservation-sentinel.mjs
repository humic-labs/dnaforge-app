#!/usr/bin/env node
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

function validate(databasePath, key, value) {
  assert.ok(databasePath, 'database path is required');
  assert.match(key ?? '', /^[a-z][a-z0-9_.:-]{2,127}$/u, 'sentinel key is invalid');
  assert.ok(
    typeof value === 'string' && value.length >= 8 && value.length <= 512,
    'sentinel value is invalid'
  );
}

function openSettings(databasePath, { readOnly = false } = {}) {
  const resolvedPath = resolve(databasePath);
  if (readOnly && !existsSync(resolvedPath)) {
    throw new Error('predecessor database is missing');
  }
  const database = new DatabaseSync(resolvedPath, { readOnly });
  database.exec('PRAGMA busy_timeout = 10000');
  const row = database
    .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'settings'")
    .get();
  if (row?.name !== 'settings') {
    database.close();
    throw new Error('predecessor database has no settings table');
  }
  return database;
}

export function seedProfileSentinel(databasePath, key, value) {
  validate(databasePath, key, value);
  const database = openSettings(databasePath);
  try {
    database
      .prepare('INSERT OR REPLACE INTO settings (key, value, updated_at) VALUES (?, ?, ?)')
      .run(key, value, Date.now());
    const stored = database.prepare('SELECT value FROM settings WHERE key = ?').get(key)?.value;
    assert.equal(stored, value, 'database sentinel was not committed');
  } finally {
    database.close();
  }
}

export function assertProfileSentinel(databasePath, key, value) {
  validate(databasePath, key, value);
  const database = openSettings(databasePath, { readOnly: true });
  try {
    const stored = database.prepare('SELECT value FROM settings WHERE key = ?').get(key)?.value;
    assert.equal(stored, value, 'database sentinel was not preserved');
  } finally {
    database.close();
  }
}

function main() {
  const [mode, databasePath, key, value] = process.argv.slice(2);
  if (mode === 'seed') {
    seedProfileSentinel(databasePath, key, value);
    return;
  }
  if (mode === 'assert') {
    assertProfileSentinel(databasePath, key, value);
    return;
  }
  throw new Error(
    'usage: profile-preservation-sentinel.mjs <seed|assert> <database> <key> <value>'
  );
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    main();
  } catch (error) {
    console.error('::error::' + error.message);
    process.exit(1);
  }
}
