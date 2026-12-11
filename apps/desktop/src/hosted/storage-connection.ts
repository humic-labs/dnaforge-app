import { createIndexedDbConnection } from '../shared/indexed-db-connection';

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

export function openHostedStorage(
  factory: IDBFactory | null | undefined,
  name: string,
  stores: readonly string[],
  errors: { unavailable: string; open: string; blocked: string }
) {
  return createIndexedDbConnection(
    () => {
      if (!factory) throw new Error(errors.unavailable);
      return factory.open(name, 1);
    },
    (db) => {
      for (const store of stores) {
        if (!db.objectStoreNames.contains(store)) db.createObjectStore(store);
      }
    },
    (error) => error ?? new Error(errors.open),
    (db) => db,
    errors.blocked
  );
}
