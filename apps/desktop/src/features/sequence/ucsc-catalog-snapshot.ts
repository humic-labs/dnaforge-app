import { createIndexedDbStore } from '../../shared/indexed-db-store';
import type { UcscCatalogSnapshot } from './ucsc-track-client';

const STORE_NAME = 'hosted-catalogs';
const SNAPSHOT_VERSION = 1;
const MAX_SNAPSHOT_AGE_MS = 30 * 24 * 60 * 60 * 1000;

interface StoredSnapshot {
  readonly key: string;
  readonly version: number;
  readonly savedAt: number;
  readonly snapshot: UcscCatalogSnapshot;
}

const { open: openDb, reset } = createIndexedDbStore({
  databaseName: 'dnaforge-ucsc-catalog',
  version: 1,
  storeName: STORE_NAME,
  keyPath: 'key',
  description: 'Catalog snapshot',
});

function keyFor(genome: string): string {
  return `ucsc-native\u0000${genome}`;
}

export async function readHostedUcscCatalogSnapshot(
  genome: string
): Promise<{ snapshot: UcscCatalogSnapshot; savedAt: number } | null> {
  const db = await openDb();
  const entry = await new Promise<StoredSnapshot | undefined>((resolve, reject) => {
    const request = db
      .transaction(STORE_NAME, 'readonly')
      .objectStore(STORE_NAME)
      .get(keyFor(genome));
    request.onsuccess = () => resolve(request.result as StoredSnapshot | undefined);
    request.onerror = () => reject(request.error ?? new Error('Catalog snapshot read failed'));
  });
  if (
    !entry ||
    entry.version !== SNAPSHOT_VERSION ||
    entry.key !== keyFor(genome) ||
    entry.snapshot?.genome !== genome ||
    entry.snapshot.hubUrl !== undefined ||
    !Array.isArray(entry.snapshot.tracks) ||
    !Number.isFinite(entry.savedAt) ||
    entry.savedAt > Date.now() ||
    Date.now() - entry.savedAt > MAX_SNAPSHOT_AGE_MS
  ) {
    return null;
  }
  return { snapshot: entry.snapshot, savedAt: entry.savedAt };
}

export async function writeHostedUcscCatalogSnapshot(
  snapshot: UcscCatalogSnapshot,
  savedAt = Date.now()
): Promise<void> {
  if (snapshot.hubUrl !== undefined) return;
  const db = await openDb();
  await new Promise<void>((resolve, reject) => {
    const transaction = db.transaction(STORE_NAME, 'readwrite');
    transaction.objectStore(STORE_NAME).put({
      key: keyFor(snapshot.genome),
      version: SNAPSHOT_VERSION,
      savedAt,
      snapshot,
    } satisfies StoredSnapshot);
    transaction.oncomplete = () => resolve();
    transaction.onerror = () =>
      reject(transaction.error ?? new Error('Catalog snapshot write failed'));
    transaction.onabort = () =>
      reject(transaction.error ?? new Error('Catalog snapshot write aborted'));
  });
}

export function resetHostedUcscCatalogSnapshotDbForTests(): void {
  reset();
}
