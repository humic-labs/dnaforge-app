import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import test from 'node:test';

import { assertProfileSentinel, seedProfileSentinel } from './profile-preservation-sentinel.mjs';

function freshDatabase(path) {
  const database = new DatabaseSync(path);
  database.exec(
    'CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at INTEGER NOT NULL)'
  );
  database.close();
}

test('database sentinel survives ordinary writes but rejects a fresh replacement database', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'profile-sentinel-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const path = join(root, 'dnaforge.db');
  const key = 'release.acceptance.profile';
  const value = 'retained-profile-value-0.9.1';
  freshDatabase(path);
  seedProfileSentinel(path, key, value);
  assert.doesNotThrow(() => assertProfileSentinel(path, key, value));

  rmSync(path);
  freshDatabase(path);
  assert.throws(
    () => assertProfileSentinel(path, key, value),
    /database sentinel was not preserved/u
  );
});

test('refuses to synthesize a settings schema in a malformed predecessor database', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'profile-sentinel-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const path = join(root, 'dnaforge.db');
  const database = new DatabaseSync(path);
  database.exec('CREATE TABLE unrelated (id INTEGER PRIMARY KEY)');
  database.close();
  assert.throws(
    () => seedProfileSentinel(path, 'release.acceptance.profile', 'retained-profile-value'),
    /no settings table/u
  );
});

test('a read-only assertion does not create a missing predecessor database', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'profile-sentinel-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const path = join(root, 'missing.db');

  assert.throws(
    () => assertProfileSentinel(path, 'release.acceptance.profile', 'retained-profile-value'),
    /database is missing/u
  );
  assert.equal(existsSync(path), false);
});
