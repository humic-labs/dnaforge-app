type ObserveRequest = <T>(request: IDBRequest<T>, handle: (value: T) => void) => void;

export function commitBrowserWrite<T>(
  db: IDBDatabase,
  stores: string | string[],
  interrupted: string,
  committed: () => T,
  write: (transaction: IDBTransaction, observe: ObserveRequest) => void
): Promise<T> {
  return new Promise((resolve, reject) => {
    const transaction = db.transaction(stores, 'readwrite', { durability: 'strict' });
    let failure: unknown;
    const abort = (error: unknown) => {
      failure = error;
      try {
        transaction.abort();
      } catch {}
    };
    const observe: ObserveRequest = (request, handle) => {
      request.onsuccess = () => {
        try {
          handle(request.result);
        } catch (error) {
          abort(error);
        }
      };
      request.onerror = () => abort(request.error);
    };
    try {
      write(transaction, observe);
    } catch (error) {
      abort(error);
    }
    transaction.oncomplete = () => {
      try {
        resolve(committed());
      } catch (error) {
        reject(error);
      }
    };
    transaction.onabort = () => reject(failure ?? transaction.error ?? new Error(interrupted));
    transaction.onerror = () => reject(failure ?? transaction.error);
  });
}

export class HostedStorageConnection {
  private database: Promise<IDBDatabase> | null = null;

  constructor(
    private readonly factory: IDBFactory | null | undefined,
    private readonly name: string,
    private readonly stores: readonly string[],
    private readonly errors: { unavailable: string; open: string; blocked: string }
  ) {}

  open(): Promise<IDBDatabase> {
    const factory = this.factory;
    if (!factory) return Promise.reject(new Error(this.errors.unavailable));
    if (this.database) return this.database;
    const opening = new Promise<IDBDatabase>((resolve, reject) => {
      let settled = false;
      const fail = (error: unknown) => {
        if (settled) return;
        settled = true;
        if (this.database === opening) this.database = null;
        reject(error);
      };
      const request = factory.open(this.name, 1);
      request.onupgradeneeded = () => {
        for (const store of this.stores) {
          if (!request.result.objectStoreNames.contains(store)) {
            request.result.createObjectStore(store);
          }
        }
      };
      request.onsuccess = () => {
        const db = request.result;
        if (settled) {
          db.close();
          return;
        }
        settled = true;
        db.onversionchange = () => {
          db.close();
          if (this.database === opening) this.database = null;
        };
        db.onclose = () => {
          if (this.database === opening) this.database = null;
        };
        resolve(db);
      };
      request.onerror = () => {
        fail(request.error ?? new Error(this.errors.open));
      };
      request.onblocked = () => {
        fail(new Error(this.errors.blocked));
      };
    });
    this.database = opening;
    return opening;
  }

  async close(): Promise<void> {
    const pending = this.database;
    this.database = null;
    if (!pending) return;
    try {
      (await pending).close();
    } catch {}
  }
}
