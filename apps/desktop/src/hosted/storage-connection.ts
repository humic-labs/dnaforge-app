export function abortTransaction(transaction: IDBTransaction): void {
  try {
    transaction.abort();
  } catch {}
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
