import { EventEmitter } from 'node:events';
import { mkdir, mkdtemp, readFile, realpath, rm, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import type Database from 'better-sqlite3';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const host = vi.hoisted<{ db: Database.Database | undefined; packaged: boolean }>(() => ({
  db: undefined,
  packaged: false,
}));
vi.mock('electron', async () => {
  const { EventEmitter } = await import('node:events');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  return {
    ipcMain: { handle: vi.fn(), on: vi.fn() },
    app: {
      get isPackaged() {
        return host.packaged;
      },
      getAppPath: () => tmpdir(),
      getPath: (kind: string) =>
        kind === 'home' ? tmpdir() : join(tmpdir(), 'dev-scenario-root-unit-appdata'),
      getVersion: () => 'test',
      on: vi.fn(),
    },
    BrowserWindow: class extends EventEmitter {
      static getAllWindows() {
        return [];
      }
      static fromWebContents() {
        return null;
      }
    },
    dialog: { showErrorBox: vi.fn() },
  };
});
vi.mock('@sentry/electron/main', () => ({ captureMessage: vi.fn(), captureException: vi.fn() }));
vi.mock('./database', () => ({ getDb: () => host.db }));

import { ipcMain, BrowserWindow, type IpcMainInvokeEvent } from 'electron';
import { createTestDb } from '../__tests__/test-db';
import { ensureSchema } from '../schema';
import { registerFilesystemHandlers } from './filesystem';

const sender = Object.assign(new BrowserWindow(), {
  webContents: Object.assign(new EventEmitter(), {
    id: 966,
    mainFrame: { url: 'file:///fixture/index.html' },
    getURL: () => 'file:///fixture/index.html',
    isDestroyed: () => false,
    send: vi.fn(),
  }),
}).webContents;
const event = () =>
  ({
    sender,
    senderFrame: sender.mainFrame,
    type: 'frame',
    frameId: 0,
    processId: 0,
    preventDefault: vi.fn(),
    defaultPrevented: false,
  }) satisfies IpcMainInvokeEvent;

function handler(channel: string) {
  const fn = new Map(vi.mocked(ipcMain.handle).mock.calls).get(channel);
  if (!fn) throw new Error(`Missing actual ${channel} handler`);
  return fn;
}

let checkout: string;

beforeEach(async () => {
  checkout = await realpath(await mkdtemp(join(tmpdir(), 'dev-scenario-checkout-')));
  await mkdir(join(checkout, '.git'));
  vi.spyOn(process, 'cwd').mockReturnValue(checkout);
  host.packaged = false;
  host.db = createTestDb();
  ensureSchema(host.db, ':memory:');
  vi.mocked(ipcMain.handle).mockClear();
  registerFilesystemHandlers();
});
afterEach(async () => {
  vi.restoreAllMocks();
  host.db?.close();
  await rm(checkout, { recursive: true, force: true });
});

describe('DevPanel scenario folders in the development checkout', () => {
  it('creates an unregistered reference folder and its files in an unpackaged build', async () => {
    const reference = join(checkout, 'test-results', 'dev-scenarios', 'preset', 'reference-a');
    const file = join(reference, 'fixtures', 'note.txt');

    await handler('fs:mkdir')(event(), join(reference, 'fixtures'), { recursive: true });
    await handler('fs:writeTextFile')(event(), file, 'fixture\n');

    expect((await stat(reference)).isDirectory()).toBe(true);
    expect(await readFile(file, 'utf8')).toBe('fixture\n');
  });

  it('still refuses unregistered folders elsewhere in the checkout', async () => {
    const outside = join(checkout, 'test-results', 'other', 'reference-a');

    await expect(handler('fs:mkdir')(event(), outside, { recursive: true })).rejects.toThrow(
      'PROJECT_FILESYSTEM_AUTHORITY_REQUIRED'
    );
    await expect(stat(outside)).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('refuses the scenario folder in a packaged build', async () => {
    host.packaged = true;
    const reference = join(checkout, 'test-results', 'dev-scenarios', 'preset', 'reference-a');

    await expect(handler('fs:mkdir')(event(), reference, { recursive: true })).rejects.toThrow(
      'PROJECT_FILESYSTEM_AUTHORITY_REQUIRED'
    );
    await expect(stat(reference)).rejects.toMatchObject({ code: 'ENOENT' });
  });
});
