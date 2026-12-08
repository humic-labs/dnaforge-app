import { EventEmitter } from 'node:events';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, readdir, realpath, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import type Database from 'better-sqlite3';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const host = vi.hoisted<{ db: Database.Database | undefined }>(() => ({ db: undefined }));
vi.mock('electron', async () => {
  const { EventEmitter } = await import('node:events');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  return {
    ipcMain: { handle: vi.fn(), on: vi.fn() },
    app: {
      getPath: (kind: string) =>
        kind === 'home' ? tmpdir() : join(tmpdir(), 'app-project-record-write-unit-appdata'),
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
    id: 965,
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

let root: string;
function handler(channel: string) {
  const fn = new Map(vi.mocked(ipcMain.handle).mock.calls).get(channel);
  if (!fn) throw new Error(`Missing actual ${channel} handler`);
  return fn;
}
function writeText(path: string, content: string, expectedContentHash?: string) {
  return handler('fs:writeWorkspaceTextFileAtomic')(event(), {
    workspaceRoot: root,
    path,
    content,
    mode: expectedContentHash ? 'replace' : 'create',
    ...(expectedContentHash ? { expectedContentHash } : {}),
    artifactNoun: 'spreadsheet sync checkpoint',
  });
}
function writeBinary(path: string, content: Uint8Array) {
  return handler('fs:writeWorkspaceBinaryFileAtomic')(event(), {
    workspaceRoot: root,
    path,
    content,
    artifactNoun: 'import source snapshot',
  });
}
const sha256 = (content: string | Uint8Array) => createHash('sha256').update(content).digest('hex');
const refused = {
  ok: false,
  error: { message: expect.stringContaining('PROJECT_FILESYSTEM_AUTHORITY_REQUIRED') },
};

beforeEach(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), 'app-project-record-publication-')));
  await mkdir(join(root, '.git'));
  host.db = createTestDb();
  ensureSchema(host.db, ':memory:');
  host.db
    .prepare(
      "INSERT INTO workspaces(id,name,path,repo_uuid,created_at) VALUES(9,'Sheet owner',?,'sheet-project',1)"
    )
    .run(root);
  vi.mocked(ipcMain.handle).mockClear();
  registerFilesystemHandlers();
});
afterEach(async () => {
  host.db?.close();
  await rm(root, { recursive: true, force: true });
});

describe('spreadsheet connection and import-set records in the protected project .waypoint directory', () => {
  it('creates and then revision-replaces a spreadsheet connection through the atomic workspace write', async () => {
    const path = join(root, '.waypoint', 'sheet-sync', 'd788e456-ebdf-4672-818c-d5e6a1ff99b4.json');
    const first = '{"id":"d788e456-ebdf-4672-818c-d5e6a1ff99b4","revision":1}\n';
    expect(await writeText(path, first)).toMatchObject({
      ok: true,
      result: { path, contentHash: sha256(first) },
    });
    const second = '{"id":"d788e456-ebdf-4672-818c-d5e6a1ff99b4","revision":2}\n';
    expect(await writeText(path, second, sha256(first))).toMatchObject({
      ok: true,
      result: { path, contentHash: sha256(second) },
    });
    expect(await readFile(path, 'utf8')).toBe(second);
  });

  it('writes the pending row snapshot, the import-set manifest and its source copy', async () => {
    const snapshot = join(root, '.waypoint', 'sheet-sync', 'snapshots', 'abc123.json');
    const manifest = join(root, '.waypoint', 'import-sets', 'import-set-abc', 'manifest.json');
    const source = join(
      root,
      '.waypoint',
      'import-sets',
      'import-set-abc',
      'source',
      '0123456789ab-primers.xlsx'
    );
    const bytes = new Uint8Array([80, 75, 3, 4, 1, 2, 3]);

    expect(await writeText(snapshot, '{"rows":[]}\n')).toMatchObject({ ok: true });
    expect(await writeText(manifest, '{"id":"import-set-abc"}\n')).toMatchObject({ ok: true });
    expect(await writeBinary(source, bytes)).toMatchObject({ ok: true });
    expect(await readFile(snapshot, 'utf8')).toBe('{"rows":[]}\n');
    expect(await readFile(manifest, 'utf8')).toBe('{"id":"import-set-abc"}\n');
    expect(sha256(await readFile(source))).toBe(sha256(bytes));
  });

  it.each([
    ['project app-data folder itself', ['.waypoint']],
    ['spreadsheet sync folder itself', ['.waypoint', 'sheet-sync']],
    ['import-set folder itself', ['.waypoint', 'import-sets']],
    ['other app-data record', ['.waypoint', 'forged-identity']],
    ['registry manifest', ['.waypoint', 'lims', 'manifest.json']],
    ['git internals', ['.git', 'config']],
    ['managed workspace marker', ['.dnaforge-workspace.json']],
    ['project identity', ['.forge', 'project.json']],
    ['app-data lookalike under .dnaforge', ['.dnaforge', 'sheet-sync', 'connection.json']],
  ])('still refuses an atomic write to the %s', async (_label, segments) => {
    const path = join(root, ...segments);
    expect(await writeText(path, '{}\n')).toMatchObject(refused);
    expect(await writeBinary(path, new Uint8Array([1]))).toMatchObject(refused);
    await expect(readFile(path)).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('keeps generic renderer directory and file mutations under .waypoint refused', async () => {
    const directory = join(root, '.waypoint', 'sheet-sync');
    await expect(handler('fs:mkdir')(event(), directory, { recursive: true })).rejects.toThrow(
      'PROJECT_FILESYSTEM_AUTHORITY_REQUIRED'
    );
    await mkdir(directory, { recursive: true });
    await writeFile(join(directory, 'existing.json'), '{}\n');
    await expect(
      handler('fs:writeTextFile')(event(), join(directory, 'connection.json'), '{}\n')
    ).rejects.toThrow('PROJECT_FILESYSTEM_AUTHORITY_REQUIRED');
    await expect(
      handler('fs:rename')(
        event(),
        join(directory, 'existing.json'),
        join(directory, 'renamed.json')
      )
    ).rejects.toThrow('PROJECT_FILESYSTEM_AUTHORITY_REQUIRED');
    expect(await readdir(directory)).toEqual(['existing.json']);
  });
});
