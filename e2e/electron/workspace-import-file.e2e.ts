// @electron-lane linux
import { ELECTRON_MAIN, BUILD_ENV_LOCAL } from './helpers/electron-application-paths';
import { test, expect, type ElectronApplication } from '@playwright/test';
import { join } from 'path';
import {
  mkdtempSync,
  mkdirSync,
  writeFileSync,
  readFileSync,
  readdirSync,
  existsSync,
  rmSync,
} from 'fs';
import { homedir } from 'os';
import { MOLECULAR_DOCUMENT_SCHEMA } from '../../apps/desktop/src/shared/molecular-document';
import { assertCanvasHasContentEventually } from '../helpers/canvas-pixel-assertions';
import { closeAndVerifyExited, launchFixtureElectron } from './electron-fixtures';

const TEST_API_PORT = '8099';

const TEST_USERDATA_ROOT = join(homedir(), '.waypoint-test');
const PUC19 = readFileSync(
  join(__dirname, '../../test-fixtures/sequences/circular/pUC19.gb'),
  'utf8'
);
const IMPORTED_GB = readFileSync(
  join(__dirname, '../../test-fixtures/sequences/circular/forward-strand-two-exon-synthetic.gb'),
  'utf8'
);

function launchEnv(): NodeJS.ProcessEnv {
  const { DESKTOP_DEV_PORT: _unused, ...rest } = process.env;
  return rest;
}

async function launchElectron(userDataDir: string): Promise<ElectronApplication> {
  return launchFixtureElectron(userDataDir, {
    args: [
      ELECTRON_MAIN,
      `--user-data-dir=${userDataDir}`,
      '--e2e',
      ...(process.env.CI ? ['--no-sandbox'] : []),
    ],
    cwd: process.cwd(),
    env: { ...launchEnv(), ELECTRON_DISABLE_GPU: '1', NODE_ENV: 'test', WAYPOINT_TEST: '1' },
    timeout: 30_000,
  });
}

type TestBridge = {
  openWorkspaceFolder?: (path: string) => Promise<unknown>;
  importFileIntoActiveWorkspace?: (
    sourcePath: string
  ) => Promise<{ ok: boolean; targetRoot?: string }>;
};
type WorkspaceApi = {
  electronAPI: {
    workspace: {
      importFile: (req: { targetRoot: string; sourcePath: string }) => Promise<{
        destPath: string;
        relPath: string;
        committed: boolean;
        packageProductPaths?: string[];
      }>;
      indexManagedHead: (req: {
        repoPath: string;
      }) => Promise<{ headCommit: string | null; files: Array<{ relPath: string }> }>;
    };
    cloudSync: {
      previewUpload: (workspaceUuid: string) => Promise<
        | {
            ok: true;
            includedFiles: Array<{ relativePath: string; kind: string }>;
          }
        | { ok: false; code: string; message: string }
      >;
    };
  };
};

type WorkspaceSyncUploadPreviewResult = Awaited<
  ReturnType<WorkspaceApi['electronAPI']['cloudSync']['previewUpload']>
>;

test('single-file import copies a loose file into the managed repo, commits it, and opens it', async () => {
  mkdirSync(TEST_USERDATA_ROOT, { recursive: true });
  const userDataDir = mkdtempSync(join(TEST_USERDATA_ROOT, 'import-file-'));
  writeFileSync(join(userDataDir, '.welcome-seen'), new Date().toISOString());
  writeFileSync(BUILD_ENV_LOCAL, `API_PORT=${TEST_API_PORT}\n`);

  const sourceDir = mkdtempSync(join(TEST_USERDATA_ROOT, 'import-file-src-'));
  writeFileSync(join(sourceDir, 'pUC19.gb'), PUC19);
  const looseDir = mkdtempSync(join(TEST_USERDATA_ROOT, 'import-file-loose-'));
  const loosePath = join(looseDir, 'two-exon.gb');
  writeFileSync(loosePath, IMPORTED_GB);

  let app: ElectronApplication | null = null;
  let realUserData = '';
  try {
    app = await launchElectron(userDataDir);
    const page = await app.firstWindow();
    await page.waitForLoadState('domcontentloaded');
    await page.waitForSelector('[data-testid="files-button"]', { timeout: 20_000 });
    await page.waitForFunction(
      () => Boolean((window as unknown as { __test?: TestBridge }).__test?.openWorkspaceFolder),
      null,
      { timeout: 20_000 }
    );
    await page.evaluate(
      (src) => (window as unknown as { __test: TestBridge }).__test.openWorkspaceFolder!(src),
      sourceDir
    );

    realUserData = (await app.evaluate(({ app }) => app.getPath('userData'))) as string;
    const managedRoot = join(realUserData, 'managed-workspaces');
    await expect
      .poll(() => (existsSync(managedRoot) ? readdirSync(managedRoot).length : 0), {
        timeout: 20_000,
        message: 'managed repo was not created on mount',
      })
      .toBeGreaterThan(0);
    const repoPath = join(managedRoot, readdirSync(managedRoot)[0], 'repo');

    const result = await page.evaluate(
      ({ targetRoot, sourcePath }) =>
        (window as unknown as WorkspaceApi).electronAPI.workspace.importFile({
          targetRoot,
          sourcePath,
        }),
      { targetRoot: repoPath, sourcePath: loosePath }
    );

    expect(result.relPath).toBe('two-exon/two-exon.gb');
    expect(result.committed).toBe(true);
    expect(existsSync(join(repoPath, 'two-exon', 'two-exon.gb'))).toBe(true);
    expect(readFileSync(join(repoPath, 'two-exon', 'two-exon.gb'), 'utf8')).toBe(IMPORTED_GB);
    expect(existsSync(join(repoPath, 'two-exon', '.forge', 'plasmid.json'))).toBe(true);

    const head = await page.evaluate(
      (repo) =>
        (window as unknown as WorkspaceApi).electronAPI.workspace.indexManagedHead({
          repoPath: repo,
        }),
      repoPath
    );
    expect(head.headCommit).toMatch(/^[0-9a-f]{40}$/);
    expect(head.files.map((f) => f.relPath)).toEqual(
      expect.arrayContaining(['two-exon/two-exon.gb', 'two-exon/.forge/plasmid.json'])
    );

    const second = await page.evaluate(
      ({ targetRoot, sourcePath }) =>
        (window as unknown as WorkspaceApi).electronAPI.workspace.importFile({
          targetRoot,
          sourcePath,
        }),
      { targetRoot: repoPath, sourcePath: loosePath }
    );
    expect(second.relPath).toBe('two-exon (1)/two-exon.gb');
    expect(existsSync(join(repoPath, 'two-exon', 'two-exon.gb'))).toBe(true);
    expect(existsSync(join(repoPath, 'two-exon (1)', 'two-exon.gb'))).toBe(true);

    await page.reload();
    await page.waitForSelector('[data-testid="files-button"]', { timeout: 20_000 });
    const importedRow = page.locator(
      `[data-testid="file-tree-item"][data-entry-path="${join(repoPath, 'two-exon')}"]`
    );
    await expect(importedRow).toHaveAttribute(
      'data-document-availability',
      /^(ready|needs-index)$/,
      {
        timeout: 15_000,
      }
    );
    await importedRow.dblclick();
    await page.waitForSelector('[data-testid="sequence-viewer-container"]', { timeout: 15_000 });
    await page.waitForSelector('[data-testid="sequence-wrap-mode"]');
    await page.waitForSelector('[data-testid="sequence-viewer-container"]', { timeout: 5_000 });
    await assertCanvasHasContentEventually(
      page,
      'sequence-viewer-container',
      {
        canvasSelector: 'canvas[data-testid="sequence-canvas-main"]',
        minNonBackground: 200,
      },
      { timeout: 15_000 }
    );
  } finally {
    if (app) await closeAndVerifyExited(app);
    if (existsSync(BUILD_ENV_LOCAL)) rmSync(BUILD_ENV_LOCAL, { force: true });
    rmSync(userDataDir, { recursive: true, force: true });
    rmSync(sourceDir, { recursive: true, force: true });
    rmSync(looseDir, { recursive: true, force: true });
    if (realUserData && existsSync(realUserData))
      rmSync(realUserData, { recursive: true, force: true });
  }
});

test('single-file import turns a .pdb into a molecular view package', async () => {
  const viewFile = '1FS0.dnaforge-molecular.json';
  const relativeViewPath = join('1FS0', viewFile);

  mkdirSync(TEST_USERDATA_ROOT, { recursive: true });
  const userDataDir = mkdtempSync(join(TEST_USERDATA_ROOT, 'import-pdb-'));
  writeFileSync(join(userDataDir, '.welcome-seen'), new Date().toISOString());
  writeFileSync(BUILD_ENV_LOCAL, `API_PORT=${TEST_API_PORT}\n`);

  const sourceDir = mkdtempSync(join(TEST_USERDATA_ROOT, 'import-pdb-src-'));
  writeFileSync(join(sourceDir, 'pUC19.gb'), PUC19);
  const looseDir = mkdtempSync(join(TEST_USERDATA_ROOT, 'import-pdb-loose-'));
  const loosePath = join(looseDir, '1FS0.pdb');
  const coordinates = readFileSync(
    join(__dirname, '../../test-fixtures/structure-complexes/rcsb/1FS0.pdb'),
    'utf8'
  );
  writeFileSync(loosePath, coordinates);

  let app: ElectronApplication | null = null;
  let realUserData = '';
  try {
    app = await launchElectron(userDataDir);
    const page = await app.firstWindow();
    await page.waitForLoadState('domcontentloaded');
    await page.waitForSelector('[data-testid="files-button"]', { timeout: 20_000 });
    await page.waitForFunction(
      () => Boolean((window as unknown as { __test?: TestBridge }).__test?.openWorkspaceFolder),
      null,
      { timeout: 20_000 }
    );
    await page.evaluate(
      (src) => (window as unknown as { __test: TestBridge }).__test.openWorkspaceFolder!(src),
      sourceDir
    );

    realUserData = (await app.evaluate(({ app }) => app.getPath('userData'))) as string;
    const managedRoot = join(realUserData, 'managed-workspaces');
    await expect
      .poll(() => (existsSync(managedRoot) ? readdirSync(managedRoot).length : 0), {
        timeout: 20_000,
      })
      .toBeGreaterThan(0);
    const repoPath = join(managedRoot, readdirSync(managedRoot)[0], 'repo');

    const result = await page.evaluate(
      ({ targetRoot, sourcePath }) =>
        (window as unknown as WorkspaceApi).electronAPI.workspace.importFile({
          targetRoot,
          sourcePath,
        }),
      { targetRoot: repoPath, sourcePath: loosePath }
    );

    expect(result.relPath).toBe(relativeViewPath);
    expect(existsSync(join(repoPath, '1FS0.pdb'))).toBe(false);
    expect(existsSync(loosePath)).toBe(true);
    const view = JSON.parse(readFileSync(join(repoPath, result.relPath), 'utf8'));
    expect(view).toMatchObject({ schema: MOLECULAR_DOCUMENT_SCHEMA, name: '1FS0' });
    expect(Object.values(view.coordinateAssets)).toEqual([coordinates]);
  } finally {
    if (app) await closeAndVerifyExited(app);
    if (existsSync(BUILD_ENV_LOCAL)) rmSync(BUILD_ENV_LOCAL, { force: true });
    rmSync(userDataDir, { recursive: true, force: true });
    rmSync(sourceDir, { recursive: true, force: true });
    rmSync(looseDir, { recursive: true, force: true });
    if (realUserData && existsSync(realUserData))
      rmSync(realUserData, { recursive: true, force: true });
  }
});

test('cloud backup preview keeps a .gbff plasmid product with its hidden build record', async () => {
  test.skip(
    true,
    'known issue: previewUpload requires a signed-in session and this test never signs in.'
  );
  mkdirSync(TEST_USERDATA_ROOT, { recursive: true });
  const userDataDir = mkdtempSync(join(TEST_USERDATA_ROOT, 'import-gbff-backup-'));
  writeFileSync(join(userDataDir, '.welcome-seen'), new Date().toISOString());
  writeFileSync(BUILD_ENV_LOCAL, `API_PORT=${TEST_API_PORT}\n`);

  const sourceDir = mkdtempSync(join(TEST_USERDATA_ROOT, 'import-gbff-backup-src-'));
  const packageRoot = join(sourceDir, 'Chromosome IV');
  mkdirSync(join(packageRoot, '.forge'), { recursive: true });
  writeFileSync(join(packageRoot, 'Chromosome IV.gbff'), PUC19);
  writeFileSync(
    join(packageRoot, '.forge', 'plasmid.json'),
    `${JSON.stringify(
      {
        schema: 'waypoint.plasmid.v1',
        kind: 'plasmid',
        id: 'plasmid-chriv',
        name: 'Chromosome IV',
        updatedAt: '2026-07-26T00:00:00.000Z',
        product: { file: 'Chromosome IV.gbff', topology: 'linear' },
      },
      null,
      2
    )}\n`
  );

  let app: ElectronApplication | null = null;
  let realUserData = '';
  try {
    app = await launchElectron(userDataDir);
    const page = await app.firstWindow();
    await page.waitForLoadState('domcontentloaded');
    await page.waitForSelector('[data-testid="files-button"]', { timeout: 20_000 });
    await page.waitForFunction(
      () => Boolean((window as unknown as { __test?: TestBridge }).__test?.openWorkspaceFolder),
      null,
      { timeout: 20_000 }
    );
    await page.evaluate(
      (src) => (window as unknown as { __test: TestBridge }).__test.openWorkspaceFolder!(src),
      sourceDir
    );

    realUserData = (await app.evaluate(({ app }) => app.getPath('userData'))) as string;
    const managedRoot = join(realUserData, 'managed-workspaces');
    await expect
      .poll(() => (existsSync(managedRoot) ? readdirSync(managedRoot).length : 0), {
        timeout: 20_000,
        message: 'managed repo was not created on mount',
      })
      .toBeGreaterThan(0);
    const repoPath = join(managedRoot, readdirSync(managedRoot)[0], 'repo');
    const marker = JSON.parse(readFileSync(join(repoPath, '.dnaforge-workspace.json'), 'utf8')) as {
      workspaceUuid: string;
    };

    let preview: WorkspaceSyncUploadPreviewResult | undefined;
    await expect
      .poll(
        async () => {
          preview = await page.evaluate(
            (workspaceUuid) =>
              (window as unknown as WorkspaceApi).electronAPI.cloudSync.previewUpload(
                workspaceUuid
              ),
            marker.workspaceUuid
          );
          if (preview.ok) return 'ready';
          if (preview.message.includes('WORKSPACE_SYNC_MUTATION_BUSY')) return 'mutation-busy';
          throw new Error(preview.message);
        },
        {
          timeout: 15_000,
          intervals: [100, 250, 500],
          message: 'cloud backup preview must resume after workspace import settles',
        }
      )
      .toBe('ready');

    if (!preview?.ok) throw new Error(preview?.message ?? 'Cloud backup preview did not run.');
    expect(preview.includedFiles).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          relativePath: 'Chromosome IV/.forge/plasmid.json',
          kind: 'assembly-sidecar',
        }),
        expect.objectContaining({
          relativePath: 'Chromosome IV/Chromosome IV.gbff',
          kind: 'genbank',
        }),
      ])
    );
  } finally {
    if (app) await closeAndVerifyExited(app);
    if (existsSync(BUILD_ENV_LOCAL)) rmSync(BUILD_ENV_LOCAL, { force: true });
    rmSync(userDataDir, { recursive: true, force: true });
    rmSync(sourceDir, { recursive: true, force: true });
    if (realUserData && existsSync(realUserData))
      rmSync(realUserData, { recursive: true, force: true });
  }
});

test('the full renderer import flow (root resolution → gate → reconcile → open) imports + opens a file', async () => {
  mkdirSync(TEST_USERDATA_ROOT, { recursive: true });
  const userDataDir = mkdtempSync(join(TEST_USERDATA_ROOT, 'import-file-flow-'));
  writeFileSync(join(userDataDir, '.welcome-seen'), new Date().toISOString());
  writeFileSync(BUILD_ENV_LOCAL, `API_PORT=${TEST_API_PORT}\n`);

  const sourceDir = mkdtempSync(join(TEST_USERDATA_ROOT, 'import-file-flow-src-'));
  writeFileSync(join(sourceDir, 'pUC19.gb'), PUC19);
  const looseDir = mkdtempSync(join(TEST_USERDATA_ROOT, 'import-file-flow-loose-'));
  const loosePath = join(looseDir, 'two-exon.gb');
  writeFileSync(loosePath, IMPORTED_GB);

  let app: ElectronApplication | null = null;
  let realUserData = '';
  try {
    app = await launchElectron(userDataDir);
    const page = await app.firstWindow();
    await page.waitForLoadState('domcontentloaded');
    await page.waitForSelector('[data-testid="files-button"]', { timeout: 20_000 });
    await page.waitForFunction(
      () => Boolean((window as unknown as { __test?: TestBridge }).__test?.openWorkspaceFolder),
      null,
      { timeout: 20_000 }
    );
    await page.evaluate(
      (src) => (window as unknown as { __test: TestBridge }).__test.openWorkspaceFolder!(src),
      sourceDir
    );

    realUserData = (await app.evaluate(({ app }) => app.getPath('userData'))) as string;
    const managedRoot = join(realUserData, 'managed-workspaces');
    await expect
      .poll(() => (existsSync(managedRoot) ? readdirSync(managedRoot).length : 0), {
        timeout: 20_000,
      })
      .toBeGreaterThan(0);
    const repoPath = join(managedRoot, readdirSync(managedRoot)[0], 'repo');

    await page.waitForFunction(
      () =>
        Boolean(
          (window as unknown as { __test?: TestBridge }).__test?.importFileIntoActiveWorkspace
        ),
      null,
      { timeout: 20_000 }
    );
    const outcome = await page.evaluate(
      (src) =>
        (window as unknown as { __test: TestBridge }).__test.importFileIntoActiveWorkspace!(src),
      loosePath
    );
    expect(outcome.ok).toBe(true);
    expect(outcome.targetRoot).toBe(repoPath);
    expect(existsSync(join(repoPath, 'two-exon', 'two-exon.gb'))).toBe(true);

    await page.waitForSelector('[data-testid="sequence-viewer-container"]', { timeout: 15_000 });
    await page.waitForSelector('[data-testid="sequence-wrap-mode"]');
    await page.waitForSelector('[data-testid="sequence-viewer-container"]', { timeout: 5_000 });
    await assertCanvasHasContentEventually(
      page,
      'sequence-viewer-container',
      {
        canvasSelector: 'canvas[data-testid="sequence-canvas-main"]',
        minNonBackground: 200,
      },
      { timeout: 15_000 }
    );
  } finally {
    if (app) await closeAndVerifyExited(app);
    if (existsSync(BUILD_ENV_LOCAL)) rmSync(BUILD_ENV_LOCAL, { force: true });
    rmSync(userDataDir, { recursive: true, force: true });
    rmSync(sourceDir, { recursive: true, force: true });
    rmSync(looseDir, { recursive: true, force: true });
    if (realUserData && existsSync(realUserData))
      rmSync(realUserData, { recursive: true, force: true });
  }
});

test('folder import keeps BOM-prefixed FASTA descriptions attached to the correct products', async () => {
  test.skip(
    true,
    'known issue: product — E2E-3701. Folder import leaves many.fasta unconverted on dev since before W2.3.'
  );
  mkdirSync(TEST_USERDATA_ROOT, { recursive: true });
  const userDataDir = mkdtempSync(join(TEST_USERDATA_ROOT, 'import-fasta-bom-'));
  writeFileSync(join(userDataDir, '.welcome-seen'), new Date().toISOString());
  writeFileSync(BUILD_ENV_LOCAL, `API_PORT=${TEST_API_PORT}\n`);

  const sourceDir = mkdtempSync(join(TEST_USERDATA_ROOT, 'import-fasta-bom-src-'));
  const fasta =
    '\uFEFF>first plasmid DNA alpha\nACGTACGTACGTACGTACGT\n' +
    '>second plasmid DNA beta\nTTTTCCCCAAAAGGGGTTTT\n';
  writeFileSync(join(sourceDir, 'many.fasta'), fasta);

  let app: ElectronApplication | null = null;
  let realUserData = '';
  try {
    app = await launchElectron(userDataDir);
    const page = await app.firstWindow();
    await page.waitForLoadState('domcontentloaded');
    await page.waitForSelector('[data-testid="files-button"]', { timeout: 20_000 });
    await page.waitForFunction(
      () => Boolean((window as unknown as { __test?: TestBridge }).__test?.openWorkspaceFolder),
      null,
      { timeout: 20_000 }
    );

    await page.evaluate(
      (src) => (window as unknown as { __test: TestBridge }).__test.openWorkspaceFolder!(src),
      sourceDir
    );

    realUserData = (await app.evaluate(({ app }) => app.getPath('userData'))) as string;
    const managedRoot = join(realUserData, 'managed-workspaces');
    await expect
      .poll(() => (existsSync(managedRoot) ? readdirSync(managedRoot).length : 0), {
        timeout: 20_000,
      })
      .toBeGreaterThan(0);
    const repoPath = join(managedRoot, readdirSync(managedRoot)[0], 'repo');

    expect(existsSync(join(repoPath, 'many.fasta'))).toBe(false);
    const first = readFileSync(join(repoPath, 'first', 'first.gb'), 'utf8');
    const second = readFileSync(join(repoPath, 'second', 'second.gb'), 'utf8');
    expect(first).toContain('DEFINITION  first plasmid DNA alpha');
    expect(second).toContain('DEFINITION  second plasmid DNA beta');

    const head = await page.evaluate(
      (repo) =>
        (window as unknown as WorkspaceApi).electronAPI.workspace.indexManagedHead({
          repoPath: repo,
        }),
      repoPath
    );
    expect(head.files.map((file) => file.relPath)).toEqual(
      expect.arrayContaining([
        'first/first.gb',
        'first/.forge/plasmid.json',
        'second/second.gb',
        'second/.forge/plasmid.json',
      ])
    );
    expect(head.files.map((file) => file.relPath)).not.toContain('many.fasta');
  } finally {
    if (app) await closeAndVerifyExited(app);
    if (existsSync(BUILD_ENV_LOCAL)) rmSync(BUILD_ENV_LOCAL, { force: true });
    rmSync(userDataDir, { recursive: true, force: true });
    rmSync(sourceDir, { recursive: true, force: true });
    if (realUserData && existsSync(realUserData))
      rmSync(realUserData, { recursive: true, force: true });
  }
});
