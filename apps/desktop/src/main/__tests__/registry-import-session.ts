import type Database from 'better-sqlite3';
import { vi } from 'vitest';
import { createLimsTestBridge } from './lims-bridge-for-db';

vi.mock('electron', () => ({
  ipcMain: { handle: vi.fn() },
  dialog: {},
  app: { getPath: vi.fn(() => '/tmp'), getVersion: vi.fn(() => '1.0.0'), exit: vi.fn() },
}));

type RegistrySession = ReturnType<typeof createLimsTestBridge>;
export let db: RegistrySession['db'];
export let lims: RegistrySession['lims'];

vi.mock('../../platform', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../platform')>()),
  platform: () => ({ lims }),
}));

export function createRegistryImportSession() {
  const session = createLimsTestBridge();
  ({ db, lims } = session);
  return session;
}

export async function seedRegistryImportSession(): Promise<void> {
  vi.clearAllMocks();
  createRegistryImportSession();
  await lims.ensureSeeded();
}

export function activeEntityCount(db: Database.Database): number {
  return (
    db.prepare('SELECT COUNT(*) AS n FROM lims_entity WHERE tombstone = 0').get() as { n: number }
  ).n;
}

export function linksOfType(db: Database.Database, type: string): number {
  return (
    db
      .prepare('SELECT COUNT(*) AS n FROM lims_link WHERE type = ? AND tombstone = 0')
      .get(type) as {
      n: number;
    }
  ).n;
}

export function auditCount(db: Database.Database): number {
  return (db.prepare('SELECT COUNT(*) AS n FROM lims_audit').get() as { n: number }).n;
}
