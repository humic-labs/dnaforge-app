import { createIndexedDbConnection } from './indexed-db-connection';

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
  const { open, close } = createIndexedDbConnection(
    () => {
      if (typeof indexedDB === 'undefined') throw new Error('IndexedDB unavailable');
      return indexedDB.open(databaseName, version);
    },
    (db) => {
      if (!db.objectStoreNames.contains(storeName)) db.createObjectStore(storeName, { keyPath });
    },
    (error) => error ?? new Error(`${description} database failed`),
    (db) => db,
    `${description} database is blocked`
  );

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

  return { open, run, reset: close };
}
