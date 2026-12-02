import Database from 'better-sqlite3';

export const SQLITE_BUSY_TIMEOUT_MS = 5000;

export function openSqliteConnection(
  path: string,
  options: Database.Options = {}
): Database.Database {
  const timeout = options.timeout ?? SQLITE_BUSY_TIMEOUT_MS;
  const db = new Database(path, { ...options, timeout });
  db.pragma(`busy_timeout = ${timeout}`);
  return db;
}
