import { commitBrowserWrite, HostedStorageConnection } from './storage-connection';
import type {
  WorkspaceSessionFileWrite,
  WorkspaceSessionIndex,
  WorkspaceSessionSnapshot,
} from '@waypoint/domain-services';

export interface HostedPendingWrite extends WorkspaceSessionFileWrite {
  readonly contentSha256: string;
}

export type HostedRetryReason = 'offline' | 'server-retrying' | 'connection-unavailable';

export interface HostedPendingOperation {
  readonly id: string;
  readonly createdAt: string;
  readonly base: WorkspaceSessionSnapshot;
  readonly writes: readonly HostedPendingWrite[];
  readonly removePaths: readonly string[];
  readonly state: 'queued' | 'sending' | 'conflict' | 'blocked';
  readonly error?: string;
  readonly retryReason?: HostedRetryReason;
  readonly recoveryIntentId?: string;
  readonly recovery?: {
    readonly id: string;
    readonly expiresAt: string;
    readonly coverage: 'captured-bytes' | 'incomplete';
  };
}

export interface HostedSyncRecord {
  readonly accountId: string;
  readonly workspaceId: string;
  readonly accepted: WorkspaceSessionSnapshot;
  readonly operations: readonly HostedPendingOperation[];
  readonly acknowledgements?: Readonly<Record<string, WorkspaceSessionSnapshot>>;
  readonly supersessions?: Readonly<Record<string, string>>;
  readonly rebasedOperationIds?: Readonly<Record<string, true>>;
}

export interface HostedSyncStoreOptions {
  readonly maxBytesCacheSize?: number;
  readonly maxBytesCacheEntries?: number;
}

interface StoredBytesEntry {
  readonly bytes: Uint8Array;
  readonly touchedAt: number;
}

const DEFAULT_MAX_BYTES_CACHE_SIZE = 64 * 1024 * 1024;
const DEFAULT_MAX_BYTES_CACHE_ENTRIES = 512;

function decodeStoredBytes(value: unknown): Uint8Array | undefined {
  if (value instanceof Uint8Array) return value;
  if (
    value &&
    typeof value === 'object' &&
    'bytes' in value &&
    (value as { bytes?: unknown }).bytes instanceof Uint8Array
  ) {
    return (value as StoredBytesEntry).bytes;
  }
  return undefined;
}

function storedBytesTouchTime(value: unknown): number {
  if (
    value &&
    typeof value === 'object' &&
    'touchedAt' in value &&
    typeof (value as { touchedAt?: unknown }).touchedAt === 'number'
  ) {
    return (value as StoredBytesEntry).touchedAt;
  }
  return 0;
}

function isAccountScopedKey(key: IDBValidKey, accountId: string): boolean {
  return Array.isArray(key) && key[0] === accountId;
}

function keySignature(key: readonly [string, string, string, string]): string {
  return JSON.stringify(key);
}

export class HostedSyncStore {
  private readonly connection: HostedStorageConnection;
  private readonly maxBytesCacheSize: number;
  private readonly maxBytesCacheEntries: number;
  private touchSequence = 0;

  constructor(
    name = 'dnaforge-hosted-sync-v1',
    factory: IDBFactory | undefined = globalThis.indexedDB,
    options: HostedSyncStoreOptions = {}
  ) {
    this.connection = new HostedStorageConnection(
      factory,
      name,
      ['metadata', 'workspaces', 'bytes'],
      {
        unavailable: 'Durable browser storage is unavailable. This draft has not been saved.',
        open: 'Browser storage could not be opened.',
        blocked: 'Browser storage upgrade is blocked by another DNAForge tab.',
      }
    );
    this.maxBytesCacheSize = options.maxBytesCacheSize ?? DEFAULT_MAX_BYTES_CACHE_SIZE;
    this.maxBytesCacheEntries = options.maxBytesCacheEntries ?? DEFAULT_MAX_BYTES_CACHE_ENTRIES;
  }

  private async read<T>(store: string, key: IDBValidKey): Promise<T | undefined> {
    const db = await this.connection.open();
    return new Promise((resolve, reject) => {
      const transaction = db.transaction(store, 'readonly');
      const request = transaction.objectStore(store).get(key);
      request.onsuccess = () => resolve(request.result as T | undefined);
      request.onerror = () => reject(request.error);
      transaction.onabort = () =>
        reject(transaction.error ?? new Error('Browser storage read was interrupted.'));
    });
  }

  private async put(
    store: string,
    key: IDBValidKey,
    value: unknown,
    canWrite?: () => boolean
  ): Promise<void> {
    const db = await this.connection.open();
    if (canWrite && !canWrite())
      throw new Error('The account changed before browser storage could save its selection.');
    return commitBrowserWrite(
      db,
      store,
      'Browser storage write was interrupted.',
      () => {},
      (transaction) => {
        if (canWrite && !canWrite())
          throw new Error('The account changed before browser storage could save its selection.');
        transaction.objectStore(store).put(value, key);
      }
    );
  }

  async saveIndex(index: WorkspaceSessionIndex, canWrite?: () => boolean): Promise<void> {
    if (!index.principal) throw new Error('Hosted index has no account identity.');
    await this.put('metadata', 'index', index, canWrite);
  }

  loadIndex(): Promise<WorkspaceSessionIndex | undefined> {
    return this.read('metadata', 'index');
  }

  async clearIndex(): Promise<void> {
    await this.put('metadata', 'index', null);
  }

  async clearAccount(accountId?: string): Promise<void> {
    const db = await this.connection.open();
    return commitBrowserWrite(
      db,
      ['metadata', 'workspaces', 'bytes'],
      'Browser storage cleanup was interrupted.',
      () => {},
      (transaction, observe) => {
        transaction.objectStore('metadata').put(null, 'index');
        for (const name of ['workspaces', 'bytes']) {
          const store = transaction.objectStore(name);
          if (accountId === undefined) store.clear();
          else
            observe(store.getAllKeys(), (keys) => {
              for (const key of keys) if (isAccountScopedKey(key, accountId)) store.delete(key);
            });
        }
      }
    );
  }

  load(accountId: string, workspaceId: string): Promise<HostedSyncRecord | undefined> {
    return this.read('workspaces', [accountId, workspaceId]);
  }

  async update(
    accountId: string,
    workspaceId: string,
    update: (current: HostedSyncRecord | undefined) => HostedSyncRecord,
    canWrite?: () => boolean
  ): Promise<HostedSyncRecord> {
    const db = await this.connection.open();
    if (canWrite && !canWrite())
      throw new Error('The account changed before browser storage could save this draft.');
    let result: HostedSyncRecord;
    return commitBrowserWrite(
      db,
      'workspaces',
      'Browser save was interrupted.',
      () => result,
      (transaction, observe) => {
        const store = transaction.objectStore('workspaces');
        observe(store.get([accountId, workspaceId]), (current) => {
          if (canWrite && !canWrite())
            throw new Error('The account changed before browser storage could save this draft.');
          result = update(current as HostedSyncRecord | undefined);
          if (result.accountId !== accountId || result.workspaceId !== workspaceId)
            throw new Error('Browser queue ownership mismatch.');
          store.put(result, [accountId, workspaceId]);
        });
      }
    );
  }

  async readBytes(
    accountId: string,
    workspaceId: string,
    revision: string,
    path: string
  ): Promise<Uint8Array | undefined> {
    const raw = await this.read<unknown>('bytes', [accountId, workspaceId, revision, path]);
    return decodeStoredBytes(raw);
  }

  async saveBytes(
    accountId: string,
    workspaceId: string,
    revision: string,
    path: string,
    bytes: Uint8Array,
    canWrite?: () => boolean
  ): Promise<void> {
    const key: [string, string, string, string] = [accountId, workspaceId, revision, path];
    const entry: StoredBytesEntry = {
      bytes: bytes.slice(),
      touchedAt: Date.now() * 1000 + (++this.touchSequence % 1000),
    };
    await this.put('bytes', key, entry, canWrite);
    await this.evictBytesCache(keySignature(key), canWrite);
  }

  async pruneWorkspaceBytes(
    accountId: string,
    workspaceId: string,
    retainedRevisionPaths: ReadonlySet<string>
  ): Promise<number> {
    const db = await this.connection.open();
    let deleted = 0;
    return commitBrowserWrite(
      db,
      'bytes',
      'Browser cache cleanup was interrupted.',
      () => deleted,
      (transaction, observe) => {
        const store = transaction.objectStore('bytes');
        observe(store.getAllKeys(), (keys) => {
          for (const key of keys) {
            if (!Array.isArray(key) || key.length < 4) continue;
            if (key[0] !== accountId || key[1] !== workspaceId) continue;
            const signature = `${String(key[2])}\u0000${String(key[3])}`;
            if (!retainedRevisionPaths.has(signature)) {
              store.delete(key);
              deleted += 1;
            }
          }
        });
      }
    );
  }

  private async evictBytesCache(protectedKey: string, canWrite?: () => boolean): Promise<void> {
    if (canWrite && !canWrite()) return;
    const db = await this.connection.open();
    return commitBrowserWrite(
      db,
      'bytes',
      'Browser cache eviction was interrupted.',
      () => {},
      (transaction, observe) => {
        const store = transaction.objectStore('bytes');
        const entries: Array<{
          key: IDBValidKey;
          signature: string;
          size: number;
          touchedAt: number;
        }> = [];
        let totalBytes = 0;
        observe(store.openCursor(), (cursor) => {
          if (cursor) {
            const decoded = decodeStoredBytes(cursor.value);
            const size = decoded?.byteLength ?? 0;
            const signature = Array.isArray(cursor.key)
              ? JSON.stringify(cursor.key)
              : String(cursor.key);
            entries.push({
              key: cursor.key,
              signature,
              size,
              touchedAt: storedBytesTouchTime(cursor.value),
            });
            totalBytes += size;
            cursor.continue();
            return;
          }
          if (entries.length <= this.maxBytesCacheEntries && totalBytes <= this.maxBytesCacheSize) {
            return;
          }
          let count = entries.length;
          const evictable = entries
            .filter((item) => item.signature !== protectedKey)
            .sort((a, b) => a.touchedAt - b.touchedAt);
          for (const item of evictable) {
            if (count <= this.maxBytesCacheEntries && totalBytes <= this.maxBytesCacheSize) break;
            store.delete(item.key);
            count -= 1;
            totalBytes -= item.size;
          }
        });
      }
    );
  }

  async listPending(accountId: string): Promise<HostedSyncRecord[]> {
    const db = await this.connection.open();
    return new Promise((resolve, reject) => {
      const request = db.transaction('workspaces', 'readonly').objectStore('workspaces').getAll();
      request.onsuccess = () =>
        resolve(
          (request.result as HostedSyncRecord[]).filter(
            (record) => record.accountId === accountId && record.operations.length > 0
          )
        );
      request.onerror = () => reject(request.error);
    });
  }

  close(): Promise<void> {
    return this.connection.close();
  }
}
