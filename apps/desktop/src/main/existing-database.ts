import type Database from 'better-sqlite3';
import { existsSync, statSync } from 'node:fs';
import { openSqliteConnection } from './sqlite-connection';

export interface ExistingDatabaseDependencies {
  openDatabase?: (
    path: string,
    options: { readonly: boolean; fileMustExist: boolean }
  ) => Database.Database;
}

export function openExistingDatabase(path: string, deps: ExistingDatabaseDependencies) {
  return (deps.openDatabase ?? openSqliteConnection)(path, { readonly: true, fileMustExist: true });
}

export function readDatabaseSchemaVersion(
  path: string,
  deps: ExistingDatabaseDependencies = {},
  compatibility?: { maximum: number; expected: number | undefined }
): number | null {
  if (!compatibility && !existsSync(path)) return null;
  let db: Database.Database | undefined;
  try {
    if (compatibility && !statSync(path).isFile()) return null;
    db = openExistingDatabase(path, deps);
    if (compatibility && db.pragma('quick_check(1)', { simple: true }) !== 'ok') return null;
    const version = db.pragma('user_version', { simple: true }) as number;
    if (!Number.isInteger(version) || version < 0) return null;
    if (compatibility && version > compatibility.maximum) return null;
    if (compatibility?.expected !== undefined && version !== compatibility.expected) return null;
    return version;
  } catch {
    return null;
  } finally {
    db?.close();
  }
}
