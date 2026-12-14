import { randomUUID } from 'node:crypto';
import { expect, type ElectronApplication, type Page } from '@playwright/test';
import { setMetadataFixtureProjectAccess } from './search-native-fixture-oracles';

type MetadataSetupOperation = {
  state: 'pending' | 'fulfilled' | 'rejected';
  nativeReplyPending: boolean;
  promise?: Promise<void>;
  error?: { name: string; message: string; stack?: string };
};

type MetadataSetupWindow = typeof window & {
  __dnaforgeMetadataSetupOperations?: Map<string, MetadataSetupOperation>;
};

const READBACK_SQL = 'SELECT access_mode,archived_at FROM workspaces WHERE path=? AND ?=?';

async function holdMetadataReadback(
  electronApp: ElectronApplication,
  root: string,
  operationId: string
) {
  return electronApp.evaluateHandle(
    ({ ipcMain }, input) => {
      const handlers: unknown = Reflect.get(ipcMain, '_invokeHandlers');
      if (!(handlers instanceof Map)) throw new Error('Native invoke handlers are unavailable.');
      const channel = 'db:select';
      const original: unknown = handlers.get(channel);
      if (typeof original !== 'function')
        throw new Error('Native database readback is unavailable.');
      let seen = false;
      let released = false;
      let release!: () => void;
      const pending = new Promise<void>((resolve) => {
        release = resolve;
      });
      const replacement = async (event: Electron.IpcMainInvokeEvent, ...args: unknown[]) => {
        const result = await Reflect.apply(original, ipcMain, [event, ...args]);
        const params = args[1];
        if (
          !seen &&
          args[0] === input.query &&
          Array.isArray(params) &&
          params.length === 3 &&
          params[0] === input.root &&
          params[1] === input.operationId &&
          params[2] === input.operationId
        ) {
          seen = true;
          await pending;
        }
        return result;
      };
      ipcMain.removeHandler(channel);
      ipcMain.handle(channel, replacement);
      return {
        isPending: () => seen && !released,
        release: () => {
          released = true;
          release();
        },
        restore: () => {
          released = true;
          release();
          if (handlers.get(channel) !== replacement)
            throw new Error('Native Metadata readback ownership changed.');
          ipcMain.removeHandler(channel);
          Reflect.apply(ipcMain.handle, ipcMain, [channel, original]);
          if (handlers.get(channel) !== original)
            throw new Error('Native Metadata readback restoration failed.');
        },
      };
    },
    { root, operationId, query: READBACK_SQL }
  );
}

export function readMetadataSetupOperation(page: Page, operationId: string) {
  return page.evaluate((id) => {
    const operation = (window as MetadataSetupWindow).__dnaforgeMetadataSetupOperations?.get(id);
    return operation
      ? {
          state: operation.state,
          nativeReplyPending: operation.nativeReplyPending,
          retainedPromise: operation.promise instanceof Promise,
        }
      : null;
  }, operationId);
}

export async function setMetadataProjectAccess(
  electronApp: ElectronApplication,
  page: Page,
  root: string,
  access: 'writable' | 'reference',
  archived = false,
  whileNativeReplyPending?: (operationId: string) => Promise<void>
): Promise<void> {
  await setMetadataFixtureProjectAccess(electronApp, root, access, archived);
  const operationId = randomUUID();
  const gate = whileNativeReplyPending
    ? await holdMetadataReadback(electronApp, root, operationId)
    : null;
  const failures: unknown[] = [];
  try {
    await page.evaluate(
      ({ path, access, archived, operationId, query }) => {
        const scope = window as MetadataSetupWindow;
        const pending = (scope.__dnaforgeMetadataSetupOperations ??= new Map());
        const operation: MetadataSetupOperation = { state: 'pending', nativeReplyPending: false };
        pending.set(operationId, operation);
        operation.promise = (async () => {
          try {
            operation.nativeReplyPending = true;
            const owners = await window.electronAPI.db.select<
              Array<{ access_mode: string; archived_at: number | null }>
            >(query, [path, operationId, operationId]);
            operation.nativeReplyPending = false;
            if (
              owners.length !== 1 ||
              owners[0].access_mode !== access ||
              (owners[0].archived_at !== null) !== archived
            )
              throw new Error('Native Metadata setup did not reach its requested project state.');
            window.__workspaceStore.setState((state) => ({
              folders: state.folders.map((folder) =>
                folder.path === path
                  ? {
                      ...folder,
                      name: access === 'reference' ? 'Reference sequences' : 'Editable sequences',
                      pinned: access === 'reference',
                    }
                  : folder
              ),
            }));
            window.__workspaceStore.getState().bumpFileTreeRefresh();
            operation.state = 'fulfilled';
          } catch (cause) {
            operation.nativeReplyPending = false;
            operation.error =
              cause instanceof Error
                ? { name: cause.name, message: cause.message, stack: cause.stack }
                : { name: 'Error', message: String(cause) };
            operation.state = 'rejected';
          }
        })();
      },
      { path: root, access, archived, operationId, query: READBACK_SQL }
    );
    if (gate && whileNativeReplyPending) {
      await expect.poll(() => gate.evaluate((control) => control.isPending())).toBe(true);
      await whileNativeReplyPending(operationId);
      await gate.evaluate((control) => control.release());
    }
    const settled = await page.waitForFunction((id) => {
      const operation = (window as MetadataSetupWindow).__dnaforgeMetadataSetupOperations?.get(id);
      if (!operation) throw new Error('Native metadata setup operation is unavailable.');
      return operation.state !== 'pending';
    }, operationId);
    await settled.dispose();
    const error = await page.evaluate((id) => {
      const operation = (window as MetadataSetupWindow).__dnaforgeMetadataSetupOperations?.get(id);
      if (!operation || operation.state === 'pending') {
        throw new Error('Native metadata setup has not completed.');
      }
      return operation.error;
    }, operationId);
    if (error) throw Object.assign(new Error(error.message), error);
  } catch (error) {
    failures.push(error);
  } finally {
    if (gate) {
      try {
        await gate.evaluate((control) => control.restore());
      } catch (error) {
        failures.push(error);
      } finally {
        try {
          await gate.dispose();
        } catch (error) {
          failures.push(error);
        }
      }
    }
    try {
      await page.evaluate(async (id) => {
        const scope = window as MetadataSetupWindow;
        await scope.__dnaforgeMetadataSetupOperations?.get(id)?.promise;
        scope.__dnaforgeMetadataSetupOperations?.delete(id);
        if (scope.__dnaforgeMetadataSetupOperations?.size === 0) {
          delete scope.__dnaforgeMetadataSetupOperations;
        }
      }, operationId);
    } catch (error) {
      failures.push(error);
    }
  }
  if (failures.length === 1) throw failures[0];
  if (failures.length > 1)
    throw new AggregateError(failures, 'Native Metadata setup and cleanup failed.');
}
