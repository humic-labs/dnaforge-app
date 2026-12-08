import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { afterEach, beforeEach, vi } from 'vitest';

type IpcHandler = (...args: never[]) => unknown;

const transport = vi.hoisted(() => ({
  handlers: new Map<string, IpcHandler>(),
  owners: new Map<unknown, unknown>(),
  path: vi.fn(async (path: string) => path),
  dialog: vi.fn(),
}));
vi.mock('electron', () => ({
  BrowserWindow: { fromWebContents: (sender: unknown) => transport.owners.get(sender) },
  dialog: { showOpenDialog: transport.dialog },
  Notification: class {
    static isSupported() {
      return false;
    }
  },
  shell: { openExternal: vi.fn() },
  ipcMain: { handle: vi.fn() },
  app: { getPath: () => '/tmp', getVersion: () => 'test', exit: vi.fn() },
}));
vi.mock('../../../shared/ipc-contract', () => ({
  handleGroup: (contract: { name: string }, handlers: Record<string, IpcHandler>) => {
    for (const [name, handler] of Object.entries(handlers))
      transport.handlers.set(contract.name + ':' + name, handler);
    return () => {};
  },
  mainIpc: { on: vi.fn(), handle: vi.fn() },
  sendRendererIpc: vi.fn(),
}));
vi.mock('../../boot-log', () => ({ appendBootLog: vi.fn() }));
vi.mock('../../diagnostics-upload', () => ({ notifyBootSucceeded: vi.fn() }));
vi.mock('../../ipc/path-allowlist', () => ({ assertSafePath: transport.path }));
vi.mock('@sentry/electron/main', () => ({
  captureException: vi.fn(),
  captureMessage: vi.fn(),
  getCurrentScope: () => ({ setTag: vi.fn(), setContext: vi.fn() }),
}));
import { registerBenchlingMigrationHandlers } from '../../ipc/benchling-migration';
import * as nativeOwner from '../../ipc/shell-readiness';
import { createAppendFixture } from './existing-workspace-append';

const cleanup: Array<() => void> = [];
afterEach(() => {
  for (const close of cleanup.splice(0).reverse()) close();
});
beforeEach(() => {
  transport.handlers.clear();
  transport.owners.clear();
  transport.path.mockReset().mockImplementation(async (path: string) => path);
  transport.dialog.mockReset();
});
export async function createMigrationIpcFixture() {
  const f = createAppendFixture(cleanup);
  let destroyed = false;
  const url = 'file:///app/renderer/index.html';
  const frame = { url };
  const contents = Object.assign(new EventEmitter(), {
    id: 42,
    mainFrame: frame,
    isDestroyed: () => destroyed,
    send: vi.fn(),
    getURL: () => frame.url,
  });
  const window = Object.assign(new EventEmitter(), {
    webContents: contents,
    isDestroyed: () => destroyed,
  });
  transport.owners.set(contents, window);
  Reflect.apply(nativeOwner.installShellReadiness, undefined, [window, url]);
  contents.emit(
    'did-start-navigation',
    { isMainFrame: true, isSameDocument: false },
    url,
    false,
    true
  );
  let expected: unknown = window;
  const getMainWindow = () => expected;
  const prepare = vi.fn(async (path: string) => ({
    archivePath: path,
    sourceDisplayName: 'source.zip',
    managed: false,
  }));
  Reflect.apply(registerBenchlingMigrationHandlers, undefined, [
    { coordinator: f.coordinator, getMainWindow, prepareLocalExportSource: prepare },
  ]);
  const handler = transport.handlers.get('benchlingMigration:importLocalBundle');
  assert(handler);
  const event = { sender: contents, senderFrame: frame };
  const call = (ev: unknown = event, request: unknown = { sourcePath: f.zip, workspaceDbId: 7 }) =>
    Reflect.apply(handler, undefined, [ev, request]);
  const invoke = vi.spyOn(f.coordinator, 'importLocalBundleToWorkspace');
  return {
    ...f,
    transport,
    contents,
    frame,
    window,
    event,
    call,
    prepare,
    invoke,
    setExpected(value: unknown) {
      expected = value;
    },
    destroy() {
      destroyed = true;
      contents.emit('destroyed');
    },
  };
}
export function observe(promise: Promise<unknown>) {
  const box: { kind: string; value?: unknown; error?: unknown } = { kind: 'pending' };
  void promise.then(
    (value) => Object.assign(box, { kind: 'resolved', value }),
    (error) => Object.assign(box, { kind: 'rejected', error })
  );
  return box;
}
