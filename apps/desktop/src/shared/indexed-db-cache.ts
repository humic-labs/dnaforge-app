export function createIndexedDbCache<Entry>(
  databaseName: string,
  storeName: string,
  onCreate?: (store: IDBObjectStore) => void,
  onOpenError?: (error: DOMException | null) => void
) {
  function access(db: IDBDatabase) {
    const objectStore = (mode: IDBTransactionMode) =>
      db.transaction(storeName, mode).objectStore(storeName);

    function request<T>(
      mode: IDBTransactionMode,
      start: (store: IDBObjectStore) => IDBRequest<T>
    ): Promise<T> {
      return new Promise((resolve, reject) => {
        const operation = start(objectStore(mode));
        operation.onerror = () => reject(operation.error);
        operation.onsuccess = () => resolve(operation.result);
      });
    }

    return {
      objectStore,
      get: (key: string): Promise<Entry | undefined> =>
        request('readonly', (store) => store.get(key)),
      all: (): Promise<Entry[]> => request('readonly', (store) => store.getAll()),
      keys: (): Promise<string[]> =>
        request('readonly', (store) => store.getAllKeys()) as Promise<string[]>,
      put: (value: Entry) => request('readwrite', (store) => store.put(value)),
      delete: (key: string) => request('readwrite', (store) => store.delete(key)),
      clear: () => request('readwrite', (store) => store.clear()),
    };
  }

  let pending: Promise<ReturnType<typeof access>> | null = null;
  function open() {
    if (pending) return pending;
    pending = new Promise((resolve, reject) => {
      if (typeof window === 'undefined' || !window.indexedDB) {
        reject(new Error('IndexedDB not available'));
        return;
      }
      const request = indexedDB.open(databaseName, 1);
      request.onerror = () => {
        onOpenError?.(request.error);
        reject(request.error);
      };
      request.onsuccess = () => resolve(access(request.result));
      request.onupgradeneeded = () => {
        const db = request.result;
        if (!db.objectStoreNames.contains(storeName)) {
          const store = db.createObjectStore(storeName, { keyPath: 'key' });
          onCreate?.(store);
        }
      };
    });
    return pending;
  }
  return {
    open,
    reset: () => {
      pending = null;
    },
  };
}
