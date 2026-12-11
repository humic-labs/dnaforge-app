import { configureSavedFileBlobRoot } from '../saved-file-sources';
import Database from 'better-sqlite3';
import path from 'path';
import { fileURLToPath } from 'url';
import { mkdtempSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const NATIVE_BINDING = path.join(__dirname, '__fixtures__', 'better_sqlite3_node.node');

function disposableDatabase(db: Database.Database) {
  return Object.assign(db, {
    [Symbol.dispose]() {
      db.close();
    },
  });
}

export function createTestDb() {
  const db = new Database(':memory:', { nativeBinding: NATIVE_BINDING });
  let root: string | undefined;
  configureSavedFileBlobRoot(
    db,
    () => (root ??= mkdtempSync(path.join(tmpdir(), 'dnaforge-test-file-blobs-')))
  );
  const close = db.close.bind(db);
  db.close = () => {
    const result = close();
    if (root) rmSync(root, { recursive: true, force: true });
    return result;
  };
  return disposableDatabase(db);
}

export function openFileTestDb(filePath: string) {
  return disposableDatabase(new Database(filePath, { nativeBinding: NATIVE_BINDING }));
}

export function openReadonlyFileTestDb(filePath: string) {
  return disposableDatabase(
    new Database(filePath, {
      nativeBinding: NATIVE_BINDING,
      readonly: true,
      fileMustExist: true,
    })
  );
}

export function createFileTestDb(name = 'test', initialDatabase?: Buffer) {
  const dir = mkdtempSync(path.join(tmpdir(), `waypoint-test-${name}-`));
  const dbPath = path.join(dir, 'dnaforge.db');
  if (initialDatabase) writeFileSync(dbPath, initialDatabase);
  const db = new Database(dbPath, { nativeBinding: NATIVE_BINDING });
  db.pragma('journal_mode = WAL');
  db.pragma('foreign_keys = ON');
  function cleanup() {
    try {
      db.close();
    } catch {}
    try {
      rmSync(dir, { recursive: true, force: true });
    } catch {}
  }
  return { db, dbPath, tmpDir: dir, cleanup, [Symbol.dispose]: cleanup };
}

export function insertWorkspaceRow(
  db: Database.Database,
  name: string,
  path: string,
  createdAt: number,
  fields: {
    id?: number;
    repo_uuid?: string | null;
    origin_path?: string | null;
    last_opened_at?: number | null;
    archived_at?: number | null;
    trashed_at?: number | null;
    access_mode?: string;
  } = {}
): Database.RunResult {
  const row = { name, path, created_at: createdAt, ...fields };
  const columns = Object.keys(row).map((column) => `"${column.replaceAll('"', '""')}"`);
  const placeholders = columns.map(() => '?').join(', ');
  return db
    .prepare(`INSERT INTO workspaces (${columns.join(', ')}) VALUES (${placeholders})`)
    .run(...Object.values(row));
}
