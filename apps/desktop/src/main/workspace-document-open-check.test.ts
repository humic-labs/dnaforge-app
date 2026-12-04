import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createTestDb } from './__tests__/test-db';
import { ensureWorkspaceOwnerInDb } from './catalog-projection-commands';
import { rememberDeveloperImportSourceRootsInDb } from './registry-source-eligibility';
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
  let developerSource: string;
  let db: ReturnType<typeof createTestDb>;

  beforeAll(async () => {
    project = await realpath(await mkdtemp(join(tmpdir(), 'dnaforge-open-check-project-')));
    outside = await realpath(await mkdtemp(join(tmpdir(), 'dnaforge-open-check-outside-')));
    developerSource = await realpath(await mkdtemp(join(tmpdir(), 'dnaforge-open-check-dev-')));
    db = createTestDb();
    ensureSchema(db, ':memory:');
    ensureWorkspaceOwnerInDb(db, project);
    rememberDeveloperImportSourceRootsInDb(db, [developerSource]);
    await import('./loose-scientific-open-check');
  }, 120_000);
  afterAll(async () => {
    db?.close();
    await rm(project, { recursive: true, force: true });
    await rm(outside, { recursive: true, force: true });
    await rm(developerSource, { recursive: true, force: true });
  });

  async function write(root: string, relativePath: string, content = genbank): Promise<string> {
    const path = join(root, relativePath);
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, content);
    return path;
  }

  it('checks a sequence in a registered project folder against that project', async () => {
    const path = await write(project, 'sequences/0123abcd/toy.gb');

    await expect(checkWorkspaceDocument(db, { path, package: false })).resolves.toMatchObject({
      state: 'ready',
      kind: 'sequence',
    });
  });

  it('reads a sequence outside every registered project directly instead of refusing it', async () => {
    const path = await write(outside, 'sequences/0123abcd/toy.gb');

    await expect(checkWorkspaceDocument(db, { path, package: false })).resolves.toMatchObject({
      state: 'ready',
      kind: 'sequence',
    });
  });

  it('still reports a damaged sequence outside every project as recognized and malformed', async () => {
    const path = await write(outside, 'cut.gb', genbank.slice(0, -4));

    await expect(checkWorkspaceDocument(db, { path, package: false })).resolves.toMatchObject({
      state: 'blocked',
      code: 'malformed',
      recognized: true,
    });
  });

  it('reads a developer import source preview directly', async () => {
    const path = await write(developerSource, 'Loose source/toy.gb');

    await expect(
      checkWorkspaceDocument(db, { workspaceRoot: developerSource, path, package: false })
    ).resolves.toMatchObject({ state: 'ready', kind: 'sequence' });
  });

  it('leaves an imported source-document package to the reader that opens it', async () => {
    const packageRoot = join(project, 'trace');
    await write(packageRoot, '.forge/source-document.json', '{}');

    await expect(
      checkWorkspaceDocument(db, { workspaceRoot: project, path: packageRoot, package: true })
    ).resolves.toEqual({ state: 'unchecked' });
  });
});
