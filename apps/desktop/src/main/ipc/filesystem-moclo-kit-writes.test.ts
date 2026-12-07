import { createFilesystemIpcEventFactory } from '../../test/fixtures/filesystem-ipc-window';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, readdir, realpath, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import type Database from 'better-sqlite3';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const host = vi.hoisted<{ db: Database.Database | undefined }>(() => ({ db: undefined }));
vi.mock('electron', async () => {
  const { createFilesystemElectronMock } =
    await import('../../test/fixtures/filesystem-ipc-window');
  return createFilesystemElectronMock('moclo-kit-write-unit-appdata');
});
vi.mock('@sentry/electron/main', () => ({ captureMessage: vi.fn(), captureException: vi.fn() }));
vi.mock('./database', () => ({ getDb: () => host.db }));

import { ipcMain, BrowserWindow } from 'electron';
import { createTestDb } from '../__tests__/test-db';
import { ensureSchema } from '../schema';
import { registerFilesystemHandlers } from './filesystem';

const event = createFilesystemIpcEventFactory(new BrowserWindow(), 964);

let root: string;
function handler(channel: string) {
  const fn = new Map(vi.mocked(ipcMain.handle).mock.calls).get(channel);
  if (!fn) throw new Error(`Missing actual ${channel} handler`);
  return fn;
}
function writeAtomic(path: string, content: string, expectedContentHash?: string) {
  return handler('fs:writeWorkspaceTextFileAtomic')(event(), {
    workspaceRoot: root,
    path,
    content,
    mode: expectedContentHash ? 'replace' : 'create',
    ...(expectedContentHash ? { expectedContentHash } : {}),
    artifactNoun: 'MoClo kit',
  });
}
const sha256 = (text: string) => createHash('sha256').update(text).digest('hex');

beforeEach(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), 'moclo-kit-publication-')));
  await mkdir(join(root, '.git'));
  host.db = createTestDb();
  ensureSchema(host.db, ':memory:');
  host.db
    .prepare(
      "INSERT INTO workspaces(id,name,path,repo_uuid,created_at) VALUES(8,'Kit owner',?,'kit-project',1)"
    )
    .run(root);
  vi.mocked(ipcMain.handle).mockClear();
  registerFilesystemHandlers();
});
afterEach(async () => {
  host.db?.close();
  await rm(root, { recursive: true, force: true });
});

describe('MoClo kit definitions in the protected project .forge directory', () => {
  it('creates and then revision-replaces a kit definition through the atomic workspace write', async () => {
    const kitPath = join(root, '.forge', 'moclo-kits', 'my-kit.json');
    const first = '{"id":"my-kit","revision":1}\n';
    expect(await writeAtomic(kitPath, first)).toMatchObject({
      ok: true,
      result: { path: kitPath, contentHash: sha256(first) },
    });
    expect(await readFile(kitPath, 'utf8')).toBe(first);

    const second = '{"id":"my-kit","revision":2}\n';
    expect(await writeAtomic(kitPath, second, sha256(first))).toMatchObject({
      ok: true,
      result: { path: kitPath, contentHash: sha256(second) },
    });
    expect(await readFile(kitPath, 'utf8')).toBe(second);
  });

  it.each([
    ['project identity', ['.forge', 'project.json']],
    ['project catalog', ['.forge', 'catalog.json']],
    ['nested kit directory', ['.forge', 'moclo-kits', 'nested', 'kit.json']],
    ['non-JSON kit sibling', ['.forge', 'moclo-kits', 'kit.txt']],
    ['git internals', ['.git', 'moclo-kits', 'kit.json']],
  ])('still refuses an atomic write to the %s', async (_label, segments) => {
    const path = join(root, ...segments);
    expect(await writeAtomic(path, '{}\n')).toMatchObject({
      ok: false,
      error: { message: expect.stringContaining('PROJECT_FILESYSTEM_AUTHORITY_REQUIRED') },
    });
    await expect(readFile(path)).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('keeps generic renderer directory and file mutations under .forge refused', async () => {
    const directory = join(root, '.forge', 'moclo-kits');
    await expect(handler('fs:mkdir')(event(), directory, { recursive: true })).rejects.toThrow(
      'PROJECT_FILESYSTEM_AUTHORITY_REQUIRED'
    );
    await mkdir(directory, { recursive: true });
    await writeFile(join(directory, 'existing.json'), '{}\n');
    await expect(
      handler('fs:writeTextFile')(event(), join(directory, 'my-kit.json'), '{}\n')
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
