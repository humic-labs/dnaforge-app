// @electron-lane linux
import type { Page } from '@playwright/test';
import { test, expect } from './electron-fixtures';
import { CURRENT_SCHEMA_VERSION } from './helpers/application-schema-version';

async function nativeConnection(page: Page) {
  return page.evaluate(async () => {
    const api = (
      window as unknown as {
        electronAPI: {
          db: {
            health(): Promise<{
              ok: boolean;
              error: string | null;
              connection: {
                journalMode: string;
                foreignKeys: number;
                schemaVersion: number;
              } | null;
            }>;
          };
        };
      }
    ).electronAPI;
    const health = await api.db.health();
    if (!health.ok || health.error) throw new Error(health.error ?? 'Native database is unhealthy');
    return health.connection;
  });
}

test.describe('SQLite Lifecycle', () => {
  test('native connection diagnostics preserve renderer schema authority', async ({ page }) => {
    await expect(page.getByTestId('files-button')).toBeVisible();
    expect(await nativeConnection(page)).toEqual({
      journalMode: 'wal',
      foreignKeys: 1,
      schemaVersion: CURRENT_SCHEMA_VERSION,
    });
    const refusals = await page.evaluate(async () => {
      const db = (
        window as unknown as {
          electronAPI: {
            db: {
              execute(sql: string): Promise<unknown>;
              select(sql: string): Promise<unknown>;
            };
          };
        }
      ).electronAPI.db;
      const errors: string[] = [];
      for (const operation of [
        () => db.execute('CREATE TEMP TABLE e2e4268_forbidden_schema (value TEXT)'),
        () => db.select('PRAGMA foreign_keys'),
      ]) {
        try {
          await operation();
          errors.push('unexpected success');
        } catch (error) {
          errors.push((error as Error).message);
        }
      }
      return errors;
    });
    expect(refusals).toHaveLength(2);
    for (const error of refusals)
      expect(error).toContain(
        'Renderer database statements cannot change database schema or authority'
      );
    expect(await nativeConnection(page)).toEqual({
      journalMode: 'wal',
      foreignKeys: 1,
      schemaVersion: CURRENT_SCHEMA_VERSION,
    });
  });

  test('database health check passes — native module loads and DB works', async ({ page }) => {
    const health = await page.evaluate(async () => {
      return await (
        window as unknown as {
          electronAPI: {
            db: {
              health: () => Promise<{
                ok: boolean;
                dbPath: string;
                nativeModuleArch: string | null;
                error: string | null;
              }>;
            };
          };
        }
      ).electronAPI.db.health();
    });

    expect(health.ok).toBe(true);
    expect(health.error).toBeNull();
    expect(health.dbPath).toContain('dnaforge.db');

    if (process.platform === 'darwin' && process.arch === 'arm64') {
      expect(health.nativeModuleArch).toBe('arm64');
    }
  });

  test('database health check accessible via renderer IPC', async ({ page }) => {
    const health = await page.evaluate(async () => {
      return await (
        window as unknown as { electronAPI: { db: { health: () => Promise<unknown> } } }
      ).electronAPI.db.health();
    });

    const h = health as { ok: boolean; dbPath: string; error: string | null };
    expect(h.ok).toBe(true);
    expect(h.error).toBeNull();
  });

  test('db:execute + db:select round-trip works through IPC', async ({ page }) => {
    await page.evaluate(async () => {
      const api = (
        window as unknown as {
          electronAPI: {
            db: {
              execute: (sql: string, params?: unknown[]) => Promise<{ changes: number }>;
              select: <T>(sql: string, params?: unknown[]) => Promise<T>;
            };
          };
        }
      ).electronAPI;

      const key = `native-round-trip-${crypto.randomUUID()}`;
      const ts = Date.now();
      const result = await api.db.execute(
        'INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?)',
        [key, 'hello-from-e2e', ts]
      );
      if (result.changes !== 1) throw new Error(`Expected 1 change, got ${result.changes}`);

      const rows = await api.db.select<Array<{ key: string; value: string; updated_at: number }>>(
        'SELECT * FROM settings WHERE key = ?',
        [key]
      );
      if (rows.length === 0) throw new Error('No rows returned after insert');
      if (rows[0].value !== 'hello-from-e2e')
        throw new Error(`Expected "hello-from-e2e", got "${rows[0].value}"`);
    });
  });

  test('db:select rejects mutating queries', async ({ page }) => {
    const error = await page.evaluate(async () => {
      const api = (
        window as unknown as {
          electronAPI: {
            db: {
              select: <T>(sql: string, params?: unknown[]) => Promise<T>;
            };
          };
        }
      ).electronAPI;

      try {
        await api.db.select('INSERT INTO settings (key, value) VALUES (?, ?)', [
          'read-only-refusal',
          'should-fail',
        ]);
        return null;
      } catch (e) {
        return (e as Error).message;
      }
    });

    expect(error).toContain('read-only');
  });

  test('WAL mode is enabled', async ({ page }) => {
    const journalMode = (await nativeConnection(page))?.journalMode;

    expect(journalMode).toBe('wal');
  });

  test('foreign keys are enabled', async ({ page }) => {
    const fkEnabled = (await nativeConnection(page))?.foreignKeys;

    expect(fkEnabled).toBe(1);
  });

  test('schema was created by main process before window opened (regression: Plan 1)', async ({
    page,
  }) => {
    const userVersion = (await nativeConnection(page))?.schemaVersion;

    expect(userVersion).toBe(CURRENT_SCHEMA_VERSION);

    const settingsResult = await page.evaluate(async () => {
      const api = (
        window as unknown as {
          electronAPI: { db: { select: <T>(sql: string) => Promise<T> } };
        }
      ).electronAPI;
      return api.db.select<Array<{ value: string }>>(
        "SELECT value FROM settings WHERE key = 'analytics_consent'"
      );
    });
    expect(Array.isArray(settingsResult)).toBe(true);
  });

  test('settings table exists and supports read/write', async ({ page }) => {
    await page.evaluate(async () => {
      const api = (
        window as unknown as {
          electronAPI: {
            db: {
              execute: (sql: string, params?: unknown[]) => Promise<{ changes: number }>;
              select: <T>(sql: string, params?: unknown[]) => Promise<T>;
            };
          };
        }
      ).electronAPI;

      await api.db.execute(
        `INSERT OR REPLACE INTO settings (key, value, updated_at) VALUES (?, ?, strftime('%s','now'))`,
        ['_e2e_test_key', 'test_value']
      );

      const rows = await api.db.select<Array<{ key: string; value: string }>>(
        'SELECT key, value FROM settings WHERE key = ?',
        ['_e2e_test_key']
      );
      if (rows.length === 0) throw new Error('Settings table missing or insert failed');
      if (rows[0].value !== 'test_value')
        throw new Error(`Expected "test_value", got "${rows[0].value}"`);

      await api.db.execute('DELETE FROM settings WHERE key = ?', ['_e2e_test_key']);
    });
  });
});
