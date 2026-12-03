import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createTestDb } from './__tests__/test-db';
import { ensureWorkspaceOwnerInDb } from './catalog-projection-commands';
import { ensureSchema } from './schema';
import { checkWorkspaceDocument } from './workspace-document-open-check';

vi.mock('./sidecar-session-runtime', () => ({
  sidecarSessionAuthority: { snapshot: () => ({ state: 'ready', generation: 1 }) },
  sidecarFetch: vi.fn(),
}));
vi.mock('electron', () => ({
  app: {
    getPath: (name: string) => (name === 'home' ? homedir() : tmpdir()),
    getAppPath: () => process.cwd(),
    isPackaged: false,
    getVersion: () => 'test',
    on: vi.fn(),
  },
  BrowserWindow: { getAllWindows: () => [] },
  dialog: {},
  ipcMain: { handle: vi.fn() },
}));

const genbank = [
  'LOCUS       TOY                        8 bp    DNA     linear   SYN 01-JAN-2024',
  'FEATURES             Location/Qualifiers',
  'ORIGIN',
  '        1 acgtacgt',
  '//',
  '',
].join('\n');

describe('checkWorkspaceDocument without a mounted project root', () => {
  let project: string;
  let outside: string;
  let db: ReturnType<typeof createTestDb>;

  beforeAll(async () => {
    project = await realpath(await mkdtemp(join(tmpdir(), 'dnaforge-open-check-project-')));
    outside = await realpath(await mkdtemp(join(tmpdir(), 'dnaforge-open-check-outside-')));
    db = createTestDb();
    ensureSchema(db, ':memory:');
    ensureWorkspaceOwnerInDb(db, project);
  });
  afterAll(async () => {
    db?.close();
    await rm(project, { recursive: true, force: true });
    await rm(outside, { recursive: true, force: true });
  });

  async function write(root: string, relativePath: string): Promise<string> {
    const path = join(root, relativePath);
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, genbank);
    return path;
  }

  it('checks a sequence in a registered project folder against that project', async () => {
    const path = await write(project, 'sequences/0123abcd/toy.gb');

    await expect(checkWorkspaceDocument(db, { path, package: false })).resolves.toMatchObject({
      state: 'ready',
      kind: 'sequence',
    });
  });

  it('still refuses a sequence outside every registered project', async () => {
    const path = await write(outside, 'sequences/0123abcd/toy.gb');

    await expect(checkWorkspaceDocument(db, { path, package: false })).resolves.toMatchObject({
      state: 'blocked',
      code: 'project',
    });
  });
});
