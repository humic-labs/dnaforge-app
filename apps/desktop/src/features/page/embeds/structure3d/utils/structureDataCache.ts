import { createIndexedDbCache } from '../../../../../shared/indexed-db-cache';

const CACHE_TTL_MS = 7 * 24 * 60 * 60 * 1000;

interface CachedStructure {
  kind?: 'structure';
  key: string;
  data: string;
  format: 'mmcif' | 'pdb';
  cachedAt: number;
}

interface CachedStructureAlias {
  kind: 'alias';
  key: string;
  targetKey: string;
  cachedAt: number;
}

type CachedStructureEntry = CachedStructure | CachedStructureAlias;

const { open, reset: _resetDBForTesting } = createIndexedDbCache<CachedStructureEntry>(
  'waypoint-structure-cache',
  'structures',
  (store) => store.createIndex('cachedAt', 'cachedAt', { unique: false }),
  (error) => console.error('[structureDataCache] Failed to open database:', error)
);
export { _resetDBForTesting };

export async function _clearAllForTesting(): Promise<void> {
  try {
    const store = await open();
    return store.clear();
  } catch {}
}

function reportRequestError(action: string, error: unknown): never {
  console.error(`[structureDataCache] Failed to ${action}:`, error);
  throw error;
}

export async function getCachedStructure(
  key: string
): Promise<{ data: string; format: 'mmcif' | 'pdb' } | null> {
  try {
    const store = await open();
    return store.get(key).then(
      (entry) => {
        if (!entry) return null;
        if (isExpired(entry) || (isCachedStructureAlias(entry) && entry.targetKey === key)) {
          deleteStructure(key).catch(() => {});
          return null;
        }
        return isCachedStructureAlias(entry)
          ? getCachedStructure(entry.targetKey)
          : { data: entry.data, format: entry.format };
      },
      (error) => reportRequestError('get', error)
    );
  } catch (err) {
    console.error('[structureDataCache] Error getting cached structure:', err);
    return null;
  }
}

export async function getCachedStructureAlias(key: string): Promise<string | null> {
  try {
    const store = await open();
    return store.get(key).then(
      (entry) => {
        if (!entry || !isCachedStructureAlias(entry)) return null;
        if (isExpired(entry) || entry.targetKey === key) {
          deleteStructure(key).catch(() => {});
          return null;
        }
        return entry.targetKey;
      },
      (error) => reportRequestError('get alias', error)
    );
  } catch (err) {
    console.error('[structureDataCache] Error getting cached alias:', err);
    return null;
  }
}

export async function cacheStructure(
  key: string,
  data: string,
  format: 'mmcif' | 'pdb'
): Promise<void> {
  return saveEntry({ kind: 'structure', key, data, format });
}

export async function cacheStructureAlias(key: string, targetKey: string): Promise<void> {
  if (key === targetKey) return;
  return saveEntry({ kind: 'alias', key, targetKey });
}

async function saveEntry(
  entry: Omit<CachedStructure, 'cachedAt'> | Omit<CachedStructureAlias, 'cachedAt'>
): Promise<void> {
  const alias = entry.kind === 'alias';
  try {
    const store = await open();
    return store.put({ ...entry, cachedAt: Date.now() }).then(
      () => {
        console.log(
          alias
            ? `[structureDataCache] Cached alias: ${entry.key} -> ${entry.targetKey}`
            : `[structureDataCache] Cached structure: ${entry.key}`
        );
      },
      (error) => reportRequestError(alias ? 'cache alias' : 'cache', error)
    );
  } catch (err) {
    console.error(`[structureDataCache] Error caching ${alias ? 'alias' : 'structure'}:`, err);
  }
}

function isCachedStructureAlias(entry: CachedStructureEntry): entry is CachedStructureAlias {
  return entry.kind === 'alias' || 'targetKey' in entry;
}

function isExpired(entry: CachedStructureEntry): boolean {
  return Date.now() - entry.cachedAt > CACHE_TTL_MS;
}

async function deleteStructure(key: string): Promise<void> {
  try {
    const store = await open();
    return store.delete(key);
  } catch (err) {
    console.error('[structureDataCache] Error deleting structure:', err);
  }
}

export async function clearExpiredStructures(): Promise<void> {
  try {
    const cache = await open();
    const now = Date.now();

    return new Promise((resolve, reject) => {
      const store = cache.objectStore('readwrite');
      const index = store.index('cachedAt');
      const range = IDBKeyRange.upperBound(now - CACHE_TTL_MS);
      const request = index.openCursor(range);

      request.onerror = () => reject(request.error);
      request.onsuccess = () => {
        const cursor = request.result;
        if (cursor) {
          cursor.delete();
          cursor.continue();
        } else {
          resolve();
        }
      };
    });
  } catch (err) {
    console.error('[structureDataCache] Error clearing expired structures:', err);
  }
}

export async function getCachedKeys(): Promise<string[]> {
  try {
    const store = await open();
    return store.keys();
  } catch (err) {
    console.error('[structureDataCache] Error getting keys:', err);
    return [];
  }
}

import { shouldEnableTestBridge } from '../../../../../lib/test-bridge-gate';

type StructureDataCacheWindow = Window & {
  __structureDataCache?: {
    getCachedKeys: typeof getCachedKeys;
    getCachedStructure: typeof getCachedStructure;
    clearExpiredStructures: typeof clearExpiredStructures;
  };
};

if (typeof window !== 'undefined' && shouldEnableTestBridge(import.meta.env)) {
  (window as StructureDataCacheWindow).__structureDataCache = {
    getCachedKeys,
    getCachedStructure,
    clearExpiredStructures,
  };
}
