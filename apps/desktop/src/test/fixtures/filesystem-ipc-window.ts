import { EventEmitter } from 'node:events';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { BrowserWindow, IpcMainInvokeEvent } from 'electron';
import { vi } from 'vitest';

export function createFilesystemElectronMock(userDataDirectory: string) {
  return {
    ipcMain: { handle: vi.fn(), on: vi.fn() },
    app: {
      getPath: (kind: string) => (kind === 'home' ? tmpdir() : join(tmpdir(), userDataDirectory)),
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
}

export function createFilesystemIpcEventFactory(window: BrowserWindow, id: number) {
  const sender = Object.assign(window, {
    webContents: Object.assign(new EventEmitter(), {
      id,
      mainFrame: { url: 'file:///fixture/index.html' },
      getURL: () => 'file:///fixture/index.html',
      isDestroyed: () => false,
      send: vi.fn(),
    }),
  }).webContents;
  return () =>
    ({
      sender,
      senderFrame: sender.mainFrame,
      type: 'frame',
      frameId: 0,
      processId: 0,
      preventDefault: vi.fn(),
      defaultPrevented: false,
    }) satisfies IpcMainInvokeEvent;
}
