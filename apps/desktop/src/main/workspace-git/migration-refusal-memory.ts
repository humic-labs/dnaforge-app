import { randomUUID } from 'node:crypto';
import { promises as fs } from 'node:fs';
import { dirname } from 'node:path';

type MigrationRefusalScope = 'sequence' | 'coordinate' | 'molecular-view';

interface RefusalFileIdentity {
  readonly identity: string;
  readonly fileIdentity: string;
}

interface RememberedRefusalEntry {
  identity: string;
  fileIdentity: string;
  reason: string;
}

interface RefusalMemoryStore {
  loadPromise: Promise<void> | null;
  dirty: boolean;
  entries: Map<string, RememberedRefusalEntry>;
  writeQueue: Promise<void>;
}

const REFUSAL_STORE_SCHEMA_VERSION = 1;
const MAX_REMEMBERED_REFUSALS = 10_000;

const inMemoryStore: RefusalMemoryStore = {
  loadPromise: Promise.resolve(),
  dirty: false,
  entries: new Map(),
  writeQueue: Promise.resolve(),
};

const fileStores = new Map<string, RefusalMemoryStore>();

function storeKey(scope: MigrationRefusalScope, path: string): string {
  return `${scope}:${path}`;
}

function getStore(storePath?: string): RefusalMemoryStore {
  if (!storePath) return inMemoryStore;
  let store = fileStores.get(storePath);
  if (!store) {
    store = {
      loadPromise: null,
      dirty: false,
      entries: new Map(),
      writeQueue: Promise.resolve(),
    };
    fileStores.set(storePath, store);
  }
  return store;
}

function trimEntries(entries: Map<string, RememberedRefusalEntry>): void {
  while (entries.size > MAX_REMEMBERED_REFUSALS) {
    const oldestKey = entries.keys().next().value;
    if (oldestKey === undefined) break;
    entries.delete(oldestKey);
  }
}

async function ensureStoreLoaded(storePath?: string): Promise<RefusalMemoryStore> {
  const store = getStore(storePath);
  if (!storePath) return store;
  if (!store.loadPromise) {
    store.loadPromise = (async () => {
      try {
        const raw = await fs.readFile(storePath, 'utf8');
        const parsed: unknown = JSON.parse(raw);
        if (!parsed || typeof parsed !== 'object') return;
        const record = parsed as { version?: unknown; entries?: unknown };
        if (
          record.version !== REFUSAL_STORE_SCHEMA_VERSION ||
          !record.entries ||
          typeof record.entries !== 'object'
        ) {
          return;
        }
        for (const [key, value] of Object.entries(record.entries as Record<string, unknown>)) {
          if (!value || typeof value !== 'object') continue;
          const entry = value as { identity?: unknown; fileIdentity?: unknown; reason?: unknown };
          if (
            typeof entry.identity === 'string' &&
            typeof entry.fileIdentity === 'string' &&
            typeof entry.reason === 'string' &&
            entry.identity.length > 0 &&
            entry.fileIdentity.length > 0 &&
            entry.reason.length > 0
          ) {
            store.entries.set(key, {
              identity: entry.identity,
              fileIdentity: entry.fileIdentity,
              reason: entry.reason,
            });
          }
        }
        trimEntries(store.entries);
      } catch {
        // Missing or unreadable cache file starts clean.
      }
    })();
  }
  await store.loadPromise;
  return store;
}

export async function readRefusalFileIdentity(path: string): Promise<RefusalFileIdentity | null> {
  try {
    const [file, parent] = await Promise.all([
      fs.stat(path, { bigint: true }),
      fs.stat(dirname(path), { bigint: true }),
    ]);
    const fileIdentity = [file.dev, file.ino, file.size, file.mtimeNs, file.ctimeNs].join(':');
    return {
      identity: `${fileIdentity}:${parent.mtimeNs}`,
      fileIdentity,
    };
  } catch {
    return null;
  }
}

type RefusalLookupResult =
  | { status: 'unchanged'; reason: string }
  | { status: 'parent-changed'; reason: string }
  | { status: 'changed' };

export async function lookupRememberedRefusal(
  scope: MigrationRefusalScope,
  path: string,
  current: RefusalFileIdentity | null,
  storePath?: string
): Promise<RefusalLookupResult> {
  const store = await ensureStoreLoaded(storePath);
  const key = storeKey(scope, path);
  const remembered = store.entries.get(key);
  if (!current || !remembered) {
    if (remembered) {
      store.entries.delete(key);
      store.dirty = true;
    }
    return { status: 'changed' };
  }
  if (remembered.identity === current.identity) {
    store.entries.delete(key);
    store.entries.set(key, remembered);
    return { status: 'unchanged', reason: remembered.reason };
  }
  if (remembered.fileIdentity === current.fileIdentity) {
    return { status: 'parent-changed', reason: remembered.reason };
  }
  store.entries.delete(key);
  store.dirty = true;
  return { status: 'changed' };
}

export async function rememberMigrationRefusal(
  scope: MigrationRefusalScope,
  path: string,
  current: RefusalFileIdentity | null,
  reason: string,
  storePath?: string
): Promise<void> {
  if (!current || !reason) return;
  const store = await ensureStoreLoaded(storePath);
  const key = storeKey(scope, path);
  store.entries.delete(key);
  store.entries.set(key, {
    identity: current.identity,
    fileIdentity: current.fileIdentity,
    reason,
  });
  trimEntries(store.entries);
  store.dirty = true;
}

export async function forgetMigrationRefusal(
  scope: MigrationRefusalScope,
  path: string,
  storePath?: string
): Promise<void> {
  const store = await ensureStoreLoaded(storePath);
  if (store.entries.delete(storeKey(scope, path))) {
    store.dirty = true;
  }
}

export async function flushMigrationRefusalMemory(storePath?: string): Promise<void> {
  if (!storePath) return;
  const store = fileStores.get(storePath);
  if (!store || !store.dirty) return;
  store.dirty = false;
  const snapshot = JSON.stringify({
    version: REFUSAL_STORE_SCHEMA_VERSION,
    entries: Object.fromEntries(store.entries),
  });
  const write = store.writeQueue.then(async () => {
    const tempPath = `${storePath}.tmp-${process.pid}-${randomUUID()}`;
    try {
      await fs.mkdir(dirname(storePath), { recursive: true });
      await fs.writeFile(tempPath, snapshot, 'utf8');
      await fs.rename(tempPath, storePath);
    } catch {
      await fs.unlink(tempPath).catch(() => undefined);
    }
  });
  store.writeQueue = write;
  await write;
}

export function resetMigrationRefusalMemoryCacheForTest(): void {
  inMemoryStore.entries.clear();
  inMemoryStore.dirty = false;
  fileStores.clear();
}
