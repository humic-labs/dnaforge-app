// @vitest-environment node

import { execFileSync } from 'node:child_process';
import { readdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createFileTestDb, openReadonlyFileTestDb } from './__tests__/test-db';

vi.mock('electron', () => ({
  ipcMain: { handle: vi.fn() },
  dialog: { showErrorBox: vi.fn() },
  app: { getPath: vi.fn(() => '/tmp'), getVersion: vi.fn(() => '1.0.0'), exit: vi.fn() },
}));
vi.mock('./analytics', () => ({ trackEvent: vi.fn() }));

import { ensureSchema } from './schema';

const nativeBinding = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  '__tests__',
  '__fixtures__',
  'better_sqlite3_node.node'
);
const betterSqlite = createRequire(import.meta.url).resolve('better-sqlite3');
const takeDatabaseExclusively = `
const Database = require(process.argv[1]);
const db = new Database(process.argv[3], { nativeBinding: process.argv[2], timeout: 0 });
try {
  db.pragma('locking_mode = EXCLUSIVE');
  db.prepare('SELECT count(*) FROM sqlite_master').get();
  process.stdout.write('taken');
} catch (error) {
  if (error.code !== 'SQLITE_BUSY') throw error;
  process.stdout.write('busy');
} finally {
  db.close();
}
`;

function anotherProcessCanTakeDatabase(dbPath: string): boolean {
  return (
    execFileSync(
      process.execPath,
      ['-e', takeDatabaseExclusively, betterSqlite, nativeBinding, dbPath],
      {
        encoding: 'utf8',
      }
    ) === 'taken'
  );
}

let cleanup: (() => void) | undefined;

afterEach(() => {
  cleanup?.();
  cleanup = undefined;
});

describe('upgrade backup of the open desktop database', () => {
  it('keeps the open connection registered as a database user while it backs up and migrates', () => {
    const ctx = createFileTestDb('backup-database-lock');
    cleanup = ctx.cleanup;
    expect(ctx.db.pragma('user_version', { simple: true })).toBe(0);
    expect(anotherProcessCanTakeDatabase(ctx.dbPath)).toBe(false);

    ensureSchema(ctx.db, ctx.dbPath);

    const backups = readdirSync(ctx.tmpDir).filter((name) =>
      /^dnaforge-backup-v0-\d+\.db$/u.test(name)
    );
    expect(backups).toHaveLength(1);
    const backup = openReadonlyFileTestDb(path.join(ctx.tmpDir, backups[0]));
    try {
      expect(backup.pragma('quick_check(1)', { simple: true })).toBe('ok');
      expect(backup.pragma('user_version', { simple: true })).toBe(0);
    } finally {
      backup.close();
    }
    expect(anotherProcessCanTakeDatabase(ctx.dbPath)).toBe(false);
  });
});
