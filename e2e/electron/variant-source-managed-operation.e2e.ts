// @electron-lane linux
import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';

import { _electron, expect, test, type ElectronApplication, type Page } from '@playwright/test';

import { resolveDevPython } from '../../apps/desktop/src/main/sidecar-binary';
import {
  createSequenceOnlyNcbiDatasetsReferenceFixture,
  snapshotDirectory,
} from './custom-reference-import/fixtures';
import {
  installOpenDialogQueue,
  restoreOpenDialog,
} from './custom-reference-import/native-open-dialog';
import { createTestWorkspace, type TestWorkspace } from './fixtures/git-workspace';
import {
  closeAndVerifyExited,
  cleanupWebGLElectron,
  createWebGLElectronEnv,
  createWebGLUserData,
  ELECTRON_MAIN,
  prepareWebGLPage,
  printWebGLElectronDiagnostics,
  prepareWebGLElectron,
} from './fixtures/webgl-electron';
import { API_DIR } from './helpers/electron-application-paths';
import { waitForViewerAlive } from './indexed-view/harness';

const repoRoot = resolve(__dirname, '../..');
const apiRoot = API_DIR;
const devPython = resolveDevPython(apiRoot);
const devCli = join(dirname(devPython), process.platform === 'win32' ? 'dnaforge.exe' : 'dnaforge');
const lockHolderSource = `
import os
import sys
import time
from pathlib import Path

from src.services.file_target_lock import file_target_lock
from src.services.variant_queries import _cache_dir, _resolve_source_path, _source_identity

source = _resolve_source_path(sys.argv[1])
os.environ["DNAFORGE_VARIANT_INDEX_CACHE_DIR"] = sys.argv[2]
ready = Path(sys.argv[3])
release = Path(sys.argv[4])
key, _generation = _source_identity(source)
target = _cache_dir() / key
with file_target_lock(target):
    ready.write_text(str(target), encoding="utf-8")
    while not release.exists():
        time.sleep(0.05)
`;

interface HeldTargetLock {
  readonly child: ChildProcess;
  readonly releasePath: string;
  readonly stderr: () => string;
}

interface JourneyApp {
  readonly app: ElectronApplication;
  readonly page: Page;
  readonly userData: string;
}

interface VariantStartReceipt {
  readonly id: string;
  readonly kind: string;
  readonly state: string;
}

interface VariantFileGeneration {
  readonly canonicalPath: string;
  readonly size: number;
  readonly mtimeNs: string;
  readonly ctimeNs: string;
  readonly device: string;
  readonly inode: string;
}

interface PreparedVariantState {
  readonly sourcePath: string;
  readonly queryPath: string;
  readonly indexPath: string;
  readonly matchedReferences: ReadonlyArray<string>;
  readonly sourceGeneration: VariantFileGeneration;
  readonly queryGeneration: VariantFileGeneration;
  readonly indexGeneration: VariantFileGeneration;
  readonly assemblyRevision: string;
}

interface DirectVariantResponse {
  readonly status: number;
  readonly body: unknown;
}

function variantText(
  contigs: ReadonlyArray<{ readonly sourceSeqId: string; readonly lengthBp: number }>,
  positions: readonly [number, number]
): string {
  return [
    '##fileformat=VCFv4.2',
    ...contigs.map((contig) => `##contig=<ID=${contig.sourceSeqId},length=${contig.lengthBp}>`),
    '#CHROM\tPOS\tID\tREF\tALT\tQUAL\tFILTER\tINFO',
    `${contigs[0].sourceSeqId}\t${positions[0]}\tcall-1\tA\tG\t60\tPASS\t.`,
    `${contigs[1].sourceSeqId}\t${positions[1]}\tcall-2\tC\tT\t50\tPASS\t.`,
    '',
  ].join('\n');
}

function createVariantFixture(
  workspace: TestWorkspace,
  contigs: ReadonlyArray<{ readonly sourceSeqId: string; readonly lengthBp: number }>
): { readonly directory: string; readonly path: string; readonly initialSnapshot: unknown } {
  const directory = join(workspace.dir, 'variant-source');
  mkdirSync(directory);
  const path = join(directory, 'calls.vcf');
  writeFileSync(path, variantText(contigs, [101, 301]));
  return { directory, path, initialSnapshot: snapshotDirectory(directory) };
}

function replaceVariantSource(
  sourcePath: string,
  replacementPath: string,
  contigs: ReadonlyArray<{ readonly sourceSeqId: string; readonly lengthBp: number }>
): void {
  writeFileSync(replacementPath, variantText(contigs, [201, 401]));
  const before = statSync(sourcePath, { bigint: true });
  execFileSync(
    devPython,
    [
      '-c',
      [
        'import os, sys',
        'source, replacement = sys.argv[1], sys.argv[2]',
        'before = os.stat(source)',
        'assert os.stat(replacement).st_size == before.st_size',
        'os.replace(replacement, source)',
        'after = os.stat(source)',
        'os.utime(source, ns=(after.st_atime_ns, before.st_mtime_ns))',
      ].join('; '),
      sourcePath,
      replacementPath,
    ],
    { cwd: apiRoot, encoding: 'utf8', timeout: 20_000 }
  );
  const after = statSync(sourcePath, { bigint: true });
  expect(after.size).toBe(before.size);
  expect(after.mtimeNs).toBe(before.mtimeNs);
  expect(`${after.dev}:${after.ino}:${after.ctimeNs}`).not.toBe(
    `${before.dev}:${before.ino}:${before.ctimeNs}`
  );
}

async function holdExactTargetLock(
  sourcePath: string,
  cacheRoot: string,
  probeRoot: string
): Promise<HeldTargetLock> {
  const readyPath = join(probeRoot, 'variant-lock-ready');
  const releasePath = join(probeRoot, 'variant-lock-release');
  const child = spawn(
    devPython,
    ['-c', lockHolderSource, sourcePath, cacheRoot, readyPath, releasePath],
    {
      cwd: apiRoot,
      env: { ...process.env, PYTHONPATH: apiRoot },
      stdio: ['ignore', 'ignore', 'pipe'],
    }
  );
  let stderr = '';
  child.stderr?.setEncoding('utf8');
  child.stderr?.on('data', (chunk: string) => {
    stderr += chunk;
  });
  try {
    await expect
      .poll(
        () => {
          if (existsSync(readyPath)) return 'ready';
          if (child.exitCode !== null) return `exit:${child.exitCode}`;
          return 'waiting';
        },
        { timeout: 30_000, message: 'waiting for the independent variant target lock' }
      )
      .toBe('ready');
  } catch (error) {
    child.kill('SIGKILL');
    throw new Error(`Could not hold the variant target lock. ${stderr}`, { cause: error });
  }
  return { child, releasePath, stderr: () => stderr };
}

async function releaseTargetLock(lock: HeldTargetLock): Promise<void> {
  if (lock.child.exitCode !== null) {
    if (lock.child.exitCode !== 0) {
      throw new Error(`Variant target-lock owner exited ${lock.child.exitCode}. ${lock.stderr()}`);
    }
    return;
  }
  writeFileSync(lock.releasePath, 'release\n');
  await expect.poll(() => lock.child.exitCode, { timeout: 30_000 }).not.toBeNull();
  if (lock.child.exitCode !== 0) {
    throw new Error(`Variant target-lock owner exited ${lock.child.exitCode}. ${lock.stderr()}`);
  }
}

async function launchJourneyApp(
  workspace: TestWorkspace,
  userData: string,
  cacheRoot: string,
  runtimeDirectory: string
): Promise<JourneyApp> {
  let app: ElectronApplication | null = null;
  try {
    app = await _electron.launch({
      args: [
        ELECTRON_MAIN,
        `--workspace=${workspace.dir}`,
        `--user-data-dir=${userData}`,
        '--e2e',
        ...(process.env.CI ? ['--no-sandbox'] : []),
      ],
      env: {
        ...createWebGLElectronEnv(),
        DNAFORGE_HUMAN_OPERATION_TOKEN: 'e2e-human-e2e2797-variant',
        DNAFORGE_OPERATION_RUNTIME_DIR: runtimeDirectory,
        DNAFORGE_VARIANT_INDEX_CACHE_DIR: cacheRoot,
        DNAFORGE_REFERENCE_ASSET_ROOT: join(userData, 'reference-assets'),
      },
      timeout: 30_000,
    });
    await prepareWebGLElectron(app, userData);
    const page = await app.firstWindow();
    await prepareWebGLPage(page);
    await app.evaluate(({ BrowserWindow }) => {
      BrowserWindow.getAllWindows()[0]?.setContentSize(1680, 1200);
    });
    await page.waitForFunction(
      () =>
        typeof (
          window as unknown as {
            __test?: { mountFolderInPlace?: unknown };
          }
        ).__test?.mountFolderInPlace === 'function',
      null,
      { timeout: 30_000 }
    );
    await page.evaluate(async (workspaceRoot) => {
      await (
        window as unknown as {
          __test: { mountFolderInPlace: (path: string) => Promise<void> };
        }
      ).__test.mountFolderInPlace(workspaceRoot);
    }, workspace.dir);
    return { app, page, userData };
  } catch (error) {
    if (app) printWebGLElectronDiagnostics(app);
    await cleanupWebGLElectron(app, userData);
    throw error;
  }
}

async function openFixtureReference(page: Page): Promise<void> {
  await page.getByTestId('reference-picker-open').click();
  const library = page.getByRole('region', { name: 'Reference genome library' });
  await expect(library).toBeVisible();
  await library.getByTestId('reference-import-custom').click();
  const addReferenceModal = page.getByRole('dialog', { name: 'Add reference' });
  await expect(addReferenceModal).toBeVisible();
  await addReferenceModal.getByTestId('reference-import-browse').click();
  await expect(page.getByTestId('indexed-genome-tab')).toBeVisible({ timeout: 120_000 });
  expect(await waitForViewerAlive(page, 60_000)).toBe(true);
}

function cli(environment: NodeJS.ProcessEnv, ...args: string[]): unknown {
  return JSON.parse(
    execFileSync(devCli, ['jobs', ...args, '--json'], {
      cwd: apiRoot,
      env: { ...environment, PYTHONPATH: apiRoot },
      encoding: 'utf8',
      timeout: 20_000,
    })
  );
}

async function readVariantState(page: Page): Promise<PreparedVariantState | null> {
  return page.evaluate(() => {
    const target = window as unknown as {
      __canvasStore?: {
        getState?: () => {
          panels?: Record<
            string,
            {
              tabs?: Array<{
                indexedGenome?: {
                  variantSource?: {
                    sourcePath?: string;
                    queryPath?: string;
                    indexPath?: string;
                    matchedReferences?: string[];
                    sourceGeneration?: VariantFileGeneration;
                    queryGeneration?: VariantFileGeneration;
                    indexGeneration?: VariantFileGeneration;
                    assemblyRevision?: string;
                  };
                };
              }>;
            }
          >;
        };
      };
    };
    const source = Object.values(target.__canvasStore?.getState?.().panels ?? {})
      .flatMap((panel) => panel.tabs ?? [])
      .find((tab) => tab.indexedGenome?.variantSource)?.indexedGenome?.variantSource;
    if (
      !source?.sourcePath ||
      !source.queryPath ||
      !source.indexPath ||
      !source.matchedReferences ||
      !source.sourceGeneration ||
      !source.queryGeneration ||
      !source.indexGeneration ||
      !source.assemblyRevision
    ) {
      return null;
    }
    return source as PreparedVariantState;
  });
}

async function saveTrackView(page: Page, name: string): Promise<string> {
  await page.getByRole('button', { name: 'Save view', exact: true }).click();
  const nameInput = page.getByRole('textbox', { name: 'Track view name' });
  await nameInput.fill(name);
  await page.getByRole('button', { name: 'Save Track view', exact: true }).click();
  await expect(nameInput).toHaveCount(0);
  const saved = await page.evaluate(() => window.electronAPI.trackViews.list());
  expect(saved.errors).toEqual([]);
  expect(saved.views).toHaveLength(1);
  expect(saved.views[0].document.variantSource).toBeTruthy();
  return saved.views[0].document.id;
}

async function reopenSavedTrackView(page: Page, id: string): Promise<void> {
  const library = page.getByRole('region', { name: 'Reference genome library' });
  if (!(await library.isVisible().catch(() => false))) {
    await page.getByTestId('reference-picker-open').click();
  }
  await expect(library).toBeVisible();
  await library.getByTestId(`saved-track-view-${id}`).click();
  await expect(page.getByTestId('indexed-genome-tab')).toBeVisible({ timeout: 120_000 });
  expect(await waitForViewerAlive(page, 60_000)).toBe(true);
}

function observeVariantOperations(
  page: Page,
  starts: VariantStartReceipt[],
  failedOperationResponses: string[],
  pageErrors: string[]
): void {
  page.on('pageerror', (error) => pageErrors.push(error.message));
  page.on('response', (response) => {
    const path = new URL(response.url()).pathname;
    if (path.includes('/operations/') && response.status() >= 400) {
      failedOperationResponses.push(`${response.status()} ${path}`);
    }
    if (
      path === '/operations/variant-source-preparation' &&
      response.request().method() === 'POST' &&
      response.status() === 202
    ) {
      void response
        .json()
        .then((body: VariantStartReceipt) => starts.push(body))
        .catch((error) => pageErrors.push(`Could not read operation start: ${String(error)}`));
    }
  });
}

async function requestVariantPage(
  page: Page,
  source: PreparedVariantState,
  cursor: string | null,
  limit: number
): Promise<DirectVariantResponse> {
  return page.evaluate(
    async ({ sourceState, pageCursor, pageLimit }) => {
      const api = window as unknown as {
        electronAPI: { config: { getApiUrl: () => Promise<string> } };
      };
      const baseUrl = (await api.electronAPI.config.getApiUrl()).replace(/\/+$/u, '');
      const response = await fetch(`${baseUrl}/tiles/variants/page`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          queryPath: sourceState.queryPath,
          indexPath: sourceState.indexPath,
          references: sourceState.matchedReferences,
          sourceGeneration: sourceState.sourceGeneration,
          queryGeneration: sourceState.queryGeneration,
          indexGeneration: sourceState.indexGeneration,
          assemblyRevision: sourceState.assemblyRevision,
          cursor: pageCursor,
          limit: pageLimit,
        }),
      });
      return { status: response.status, body: await response.json() };
    },
    { sourceState: source, pageCursor: cursor, pageLimit: limit }
  );
}

test.describe('managed variant-source lifecycle', () => {
  test.describe.configure({ retries: 0 });
  test.skip(process.platform === 'win32', 'The independent target-lock fixture is POSIX-only.');
  test.setTimeout(4 * 60_000);

  // eslint-disable-next-line no-empty-pattern
  test('@tripwire generation-bound variant preparation survives detach, restart, and replacement', async ({}, testInfo) => {
    const workspace = createTestWorkspace({ name: 'variant-source-operation' });
    const reference = createSequenceOnlyNcbiDatasetsReferenceFixture(workspace.dir);
    const variant = createVariantFixture(workspace, reference.contigs);
    const probeRoot = join(workspace.dir, 'variant-lock-probe');
    mkdirSync(probeRoot);
    const replacementPath = join(probeRoot, 'replacement.vcf');
    const userData = createWebGLUserData('variant-source-operation', { sidecarMode: 'isolated' });
    const cacheRoot = join(userData, 'variant-index-cache');
    const runtimeDirectory = join(userData, 'operation-runtimes');
    const environment: NodeJS.ProcessEnv = {
      ...createWebGLElectronEnv(),
      DNAFORGE_OPERATION_RUNTIME_DIR: runtimeDirectory,
      DNAFORGE_VARIANT_INDEX_CACHE_DIR: cacheRoot,
    };
    const starts: VariantStartReceipt[] = [];
    const failedOperationResponses: string[] = [];
    const pageErrors: string[] = [];
    let heldLock: HeldTargetLock | null = null;
    let journey: JourneyApp | null = null;

    try {
      journey = await launchJourneyApp(workspace, userData, cacheRoot, runtimeDirectory);
      const { app, page } = journey;
      observeVariantOperations(page, starts, failedOperationResponses, pageErrors);
      await installOpenDialogQueue(app, [[reference.zipPath], [variant.path], [variant.path]]);

      await openFixtureReference(page);
      heldLock = await holdExactTargetLock(variant.path, cacheRoot, probeRoot);
      await page.getByTestId('open-mutation-navigator').click();
      const drawer = page.getByTestId('mutation-navigator');
      await expect(drawer).toBeVisible();
      await expect(drawer.getByRole('button', { name: 'Preparing calls…' })).toBeVisible();
      await expect.poll(() => starts.length, { timeout: 30_000 }).toBe(1);

      await page.getByRole('button', { name: 'Close mutations' }).click();
      await expect(drawer).toHaveCount(0);
      await page.getByTestId('jobs-button').click();
      const jobs = page.getByTestId('jobs-sidebar');
      await expect(jobs).toBeVisible();
      const rows = jobs
        .locator('[data-testid^="job-row-"]')
        .filter({ hasText: 'Prepare variant source' });
      await expect(rows).toHaveCount(1);
      await expect(rows.first()).toContainText(/Queued|Running/);
      const rowTestId = await rows.first().getAttribute('data-testid');
      if (!rowTestId) throw new Error('The variant operation has no public Jobs identity.');
      const operationId = rowTestId.slice('job-row-'.length);
      expect(starts[0]).toMatchObject({ id: operationId, kind: 'variant-source-preparation' });

      await expect
        .poll(() => (cli(environment, 'runtimes') as { runtimes: unknown[] }).runtimes.length)
        .toBe(1);
      const runtime = (cli(environment, 'runtimes') as { runtimes: Array<{ id: string }> })
        .runtimes[0];
      const originalOwnerInstance = (
        cli(environment, '--runtime', runtime.id, 'catalog') as { owner_instance_id: string }
      ).owner_instance_id;
      expect(cli(environment, '--runtime', runtime.id, 'get', operationId)).toMatchObject({
        id: operationId,
        state: expect.stringMatching(/queued|running/),
        channel: 'desktop_ui',
      });
      const cliJoin = cli(
        environment,
        '--runtime',
        runtime.id,
        'start',
        'variant-source',
        variant.path,
        ...reference.contigs.flatMap((contig) => [
          '--reference',
          `${contig.sourceSeqId}:${contig.lengthBp}`,
        ]),
        '--submission-key',
        'e2e2797-cli-join'
      );
      expect(cliJoin).toMatchObject({ id: operationId, kind: 'variant-source-preparation' });
      await page
        .screenshot({
          path: testInfo.outputPath('variant-source-running-in-jobs.png'),
          timeout: 5_000,
        })
        .catch(() => undefined);

      await page.getByTestId('jobs-button').click();
      await page.getByTestId('open-mutation-navigator').click();
      await expect(drawer).toBeVisible();
      await expect.poll(() => starts.length, { timeout: 30_000 }).toBe(2);
      expect(starts.map((start) => start.id)).toEqual([operationId, operationId]);

      await releaseTargetLock(heldLock);
      heldLock = null;
      await expect(drawer.getByRole('listitem')).toHaveCount(2, { timeout: 60_000 });
      await page.getByTestId('jobs-button').click();
      await expect(rows).toHaveCount(1);
      await expect(rows.first()).toContainText('Completed');
      const sourceState = await readVariantState(page);
      expect(sourceState).toMatchObject({
        sourcePath: variant.path,
        sourceGeneration: { canonicalPath: variant.path },
        queryGeneration: { canonicalPath: expect.stringContaining('calls.vcf.gz') },
        indexGeneration: { canonicalPath: expect.stringContaining('calls.vcf.gz.tbi') },
        assemblyRevision: expect.stringMatching(/^variant-assembly-v1:sha256:[0-9a-f]{64}$/),
      });
      if (!sourceState) throw new Error('The completed variant source has no durable receipt.');
      expect(cli(environment, '--runtime', runtime.id, 'get', operationId)).toMatchObject({
        id: operationId,
        state: 'succeeded',
        result_status: 'available',
      });
      expect(cli(environment, '--runtime', runtime.id, 'result', operationId)).toMatchObject({
        operation_id: operationId,
        status: 'available',
        result: {
          sourcePath: variant.path,
          sourceGeneration: { canonicalPath: variant.path },
          assemblyRevision: sourceState.assemblyRevision,
        },
      });
      expect(snapshotDirectory(variant.directory)).toEqual(variant.initialSnapshot);
      expect(
        readdirSync(cacheRoot).filter((name) => name.includes('.tmp') || name.includes('.stale'))
      ).toEqual([]);
      expect(failedOperationResponses).toEqual([]);
      expect(pageErrors).toEqual([]);
      await page
        .screenshot({
          path: testInfo.outputPath('variant-source-completed-in-jobs.png'),
          timeout: 5_000,
        })
        .catch(() => undefined);

      await page.getByTestId('jobs-button').click();
      const savedViewId = await saveTrackView(page, 'Generation-bound calls');
      await restoreOpenDialog(app);
      await closeAndVerifyExited(app);
      journey = null;
      await expect
        .poll(() => (cli(environment, 'runtimes') as { runtimes: unknown[] }).runtimes.length, {
          timeout: 30_000,
          message: 'the first desktop runtime did not leave after Electron exited',
        })
        .toBe(0);

      journey = await launchJourneyApp(workspace, userData, cacheRoot, runtimeDirectory);
      const restartedApp = journey.app;
      const restartedPage = journey.page;
      observeVariantOperations(restartedPage, starts, failedOperationResponses, pageErrors);
      await installOpenDialogQueue(restartedApp, [[variant.path]]);
      await expect
        .poll(() => (cli(environment, 'runtimes') as { runtimes: unknown[] }).runtimes.length, {
          timeout: 30_000,
        })
        .toBe(1);
      const restartedRuntime = (cli(environment, 'runtimes') as { runtimes: Array<{ id: string }> })
        .runtimes[0];
      expect(restartedRuntime.id).toBe(runtime.id);
      expect(
        (
          cli(environment, '--runtime', restartedRuntime.id, 'catalog') as {
            owner_instance_id: string;
          }
        ).owner_instance_id
      ).not.toBe(originalOwnerInstance);

      await reopenSavedTrackView(restartedPage, savedViewId);
      await restartedPage.getByTestId('open-mutation-navigator').click();
      const restartedDrawer = restartedPage.getByTestId('mutation-navigator');
      await expect(restartedDrawer.getByRole('listitem')).toHaveCount(2, { timeout: 60_000 });
      await expect(restartedDrawer).toContainText(':101');
      await expect(restartedDrawer).toContainText(':301');
      await expect(restartedDrawer).not.toContainText(':201');
      const restoredState = await readVariantState(restartedPage);
      if (!restoredState) throw new Error('The saved Track view lost its variant-source receipt.');
      expect(restoredState.sourceGeneration).toEqual(sourceState.sourceGeneration);
      expect(restoredState.assemblyRevision).toBe(sourceState.assemblyRevision);

      const firstDirectPage = await requestVariantPage(restartedPage, restoredState, null, 1);
      expect(firstDirectPage.status).toBe(200);
      const oldCursor = (firstDirectPage.body as { nextCursor?: unknown }).nextCursor;
      expect(oldCursor).toEqual(expect.any(String));
      if (typeof oldCursor !== 'string') {
        throw new Error('The one-record direct page did not provide a continuation cursor.');
      }

      replaceVariantSource(variant.path, replacementPath, reference.contigs);
      await restartedDrawer.getByRole('button', { name: 'Change…', exact: true }).click();
      await expect(restartedDrawer.getByRole('listitem')).toHaveCount(2, { timeout: 60_000 });
      await expect(restartedDrawer).toContainText(':201');
      await expect(restartedDrawer).toContainText(':401');
      await expect(restartedDrawer).not.toContainText(':101');
      await expect(restartedDrawer).not.toContainText(':301');

      const replacementState = await readVariantState(restartedPage);
      if (!replacementState) throw new Error('The replacement source has no durable receipt.');
      expect(replacementState.sourceGeneration.mtimeNs).toBe(sourceState.sourceGeneration.mtimeNs);
      expect(replacementState.sourceGeneration.size).toBe(sourceState.sourceGeneration.size);
      expect(replacementState.sourceGeneration.inode).not.toBe(sourceState.sourceGeneration.inode);
      expect(replacementState.queryPath).not.toBe(sourceState.queryPath);

      const staleContinuation = await requestVariantPage(
        restartedPage,
        restoredState,
        oldCursor,
        1
      );
      expect(staleContinuation).toMatchObject({
        status: 409,
        body: { detail: { code: 'VARIANT_SOURCE_CHANGED' } },
      });
      const listed = cli(environment, '--runtime', restartedRuntime.id, 'list') as {
        operations: Array<{ state: string }>;
      };
      expect(
        listed.operations.filter((operation) =>
          ['queued', 'running', 'cancel_requested'].includes(operation.state)
        )
      ).toEqual([]);
      expect(readdirSync(variant.directory)).toEqual(['calls.vcf']);
      expect(
        readdirSync(cacheRoot, { recursive: true })
          .map(String)
          .filter((name) => name.includes('.tmp') || name.includes('.stale'))
      ).toEqual([]);
      expect(failedOperationResponses).toEqual([]);
      expect(pageErrors).toEqual([]);
      await restartedPage
        .screenshot({
          path: testInfo.outputPath('variant-source-replaced-after-restart.png'),
          timeout: 5_000,
        })
        .catch(() => undefined);
    } catch (error) {
      if (journey) printWebGLElectronDiagnostics(journey.app);
      throw error;
    } finally {
      if (heldLock) {
        writeFileSync(heldLock.releasePath, 'release\n');
        await expect
          .poll(() => heldLock?.child.exitCode ?? null, { timeout: 10_000 })
          .not.toBeNull();
      }
      if (journey) await restoreOpenDialog(journey.app).catch(() => undefined);
      await cleanupWebGLElectron(journey?.app ?? null, userData);
      workspace.cleanup();
    }
  });
});

test('compact indexed-genome chrome no longer mounts the mutation navigator', () => {
  const chrome = readFileSync(
    join(repoRoot, 'apps/desktop/src/features/sequence/components/IndexedGenomeTabChrome.tsx'),
    'utf8'
  );
  expect(chrome).not.toMatch(/open-mutation-navigator/);
});
