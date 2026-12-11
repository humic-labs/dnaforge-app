export function createIndexedDbConnection<T>(
  requestDatabase: () => IDBOpenDBRequest,
  upgrade: (db: IDBDatabase) => void,
  openError: (cause: DOMException | null) => unknown,
  access: (db: IDBDatabase) => T,
  blocked?: string
) {
  let current: { ready: Promise<T>; close: () => void } | undefined;

  function open(): Promise<T> {
    if (current) return current.ready;
    let database: IDBDatabase | undefined;
    const opening = new Promise<T>((resolve, reject) => {
      const request = requestDatabase();
      let refused = false;
      request.onupgradeneeded = () => upgrade(request.result);
      request.onerror = () => reject(openError(request.error));
      if (blocked)
        request.onblocked = () => {
          refused = true;
          reject(new Error(blocked));
        };
      request.onsuccess = () => {
        const db = request.result;
        if (refused) {
          db.close();
          return;
        }
        db.onclose = forget;
        db.onversionchange = () => {
          db.close();
          forget();
        };
        database = db;
        resolve(access(db));
      };
    });
    function forget() {
      if (current?.ready === opening) current = undefined;
    }
    current = { ready: opening, close: () => database?.close() };
    void opening.catch(forget);
    return opening;
  }

  async function close(): Promise<void> {
    const handle = current;
    current = undefined;
    if (handle) await handle.ready.then(handle.close, () => {});
  }

  return { open, close };
}
