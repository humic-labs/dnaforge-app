interface IndexedDbStoreOptions {
  databaseName: string;
  version: number;
  storeName: string;
  keyPath: string;
  description: string;
}

export function createIndexedDbStore({
  databaseName,
  version,
  storeName,
  keyPath,
  description,
}: IndexedDbStoreOptions) {
  let dbPromise: Promise<IDBDatabase> | null = null;

  function open(): Promise<IDBDatabase> {
    if (dbPromise) return dbPromise;
    if (typeof indexedDB === 'undefined') return Promise.reject(new Error('IndexedDB unavailable'));
    const pending = new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open(databaseName, version);
      request.onupgradeneeded = () => {
        if (!request.result.objectStoreNames.contains(storeName)) {
          request.result.createObjectStore(storeName, { keyPath });
        }
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error ?? new Error(`${description} database failed`));
      request.onblocked = () => reject(new Error(`${description} database is blocked`));
    });
    const tracked = pending.catch((error: unknown) => {
      if (dbPromise === tracked) dbPromise = null;
      throw error;
    });
    dbPromise = tracked;
    return tracked;
  }

  async function run<T>(
    mode: IDBTransactionMode,
    operate: (store: IDBObjectStore) => IDBRequest<T>
  ): Promise<T> {
    const db = await open();
    return new Promise<T>((resolve, reject) => {
      const transaction = db.transaction(storeName, mode);
      const request = operate(transaction.objectStore(storeName));
      let result: T;
      request.onsuccess = () => {
        result = request.result;
      };
      transaction.oncomplete = () => resolve(result);
      transaction.onerror = () =>
        reject(transaction.error ?? new Error(`${description} database failed`));
      transaction.onabort = () =>
        reject(transaction.error ?? new Error(`${description} write aborted`));
    });
  }

  function reset(): void {
    void dbPromise?.then((db) => db.close()).catch(() => undefined);
    dbPromise = null;
  }

  return { open, run, reset };
}
