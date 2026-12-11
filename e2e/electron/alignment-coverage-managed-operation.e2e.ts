// @electron-lane macos-gpu
import {
  chmodSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { _electron, expect, test, type ElectronApplication, type Page } from '@playwright/test';

import {
  createSequenceOnlyNcbiDatasetsReferenceFixture,
  createUnindexedBamFixture,
} from './custom-reference-import/fixtures';
import {
  installOpenDialogQueue,
  restoreOpenDialog,
} from './custom-reference-import/native-open-dialog';
import { readImportedBamLane } from './custom-reference-import/pileup-payload';
import { createTestWorkspace, type TestWorkspace } from './fixtures/git-workspace';
import { createElectronMcpStdioTransport } from './helpers/mcp-stdio-launch';
import {
  cleanupWebGLElectron,
  createWebGLElectronEnv,
  createWebGLUserData,
  ELECTRON_MAIN,
  prepareWebGLPage,
  printWebGLElectronDiagnostics,
  prepareWebGLElectron,
} from './fixtures/webgl-electron';
import { waitForViewerAlive } from './indexed-view/harness';

const repoRoot = resolve(__dirname, '../..');
const helperSuffix =
  process.platform === 'darwin' && process.arch === 'arm64'
    ? 'aarch64-apple-darwin'
    : process.platform === 'darwin' && process.arch === 'x64'
      ? 'x86_64-apple-darwin'
      : process.platform === 'linux' && process.arch === 'arm64'
        ? 'aarch64-unknown-linux-musl'
        : process.platform === 'linux' && process.arch === 'x64'
          ? 'x86_64-unknown-linux-musl'
          : null;

function usableExecutable(path: string | undefined): string | null {
  if (!path || !existsSync(path)) return null;
  try {
    return statSync(path).isFile() && statSync(path).size > 10_000 ? path : null;
  } catch {
    return null;
  }
}

const realCoverage =
  usableExecutable(process.env.E2E2794_REAL_COVERAGE) ??
  usableExecutable(process.env.DNA_COVERAGE_PATH) ??
  (helperSuffix
    ? usableExecutable(
        join(repoRoot, 'apps', 'desktop', 'resources', 'helpers', `dna-coverage-${helperSuffix}`)
      )
    : null) ??
  usableExecutable(join(repoRoot, 'target', 'release', 'dna-coverage'));
const probeRoot = mkdtempSync(join(tmpdir(), 'e2e2794-coverage-operation-'));
const controlledCoverage = join(probeRoot, 'dna-coverage');
const startedPath = join(probeRoot, 'started.log');
const pidPath = join(probeRoot, 'held.pid');

writeFileSync(
  controlledCoverage,
  `#!/bin/sh
set -eu
if [ "\${1:-}" = "build-base" ] && [ "\${2:-}" != "--help" ]; then
  echo $$ >> "$E2E2794_COVERAGE_PROBE_ROOT/started.log"
  if mkdir "$E2E2794_COVERAGE_PROBE_ROOT/held-once" 2>/dev/null; then
    echo $$ > "$E2E2794_COVERAGE_PROBE_ROOT/held.pid"
    kill -STOP $$
  fi
fi
exec "$E2E2794_REAL_COVERAGE" "$@"
`
);
chmodSync(controlledCoverage, 0o755);

interface JourneyApp {
  readonly app: ElectronApplication;
  readonly page: Page;
  readonly userData: string;
}

function heldCoveragePid(): number | null {
  if (!existsSync(pidPath)) return null;
  const pid = Number(readFileSync(pidPath, 'utf8').trim());
  return Number.isSafeInteger(pid) && pid > 0 ? pid : null;
}

function heldCoverageIsAlive(): boolean {
  const pid = heldCoveragePid();
  if (pid === null) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

function releaseHeldCoverage(): void {
  const pid = heldCoveragePid();
  if (pid === null) return;
  try {
    process.kill(pid, 'SIGCONT');
  } catch {}
}

async function launchJourneyApp(workspace: TestWorkspace): Promise<JourneyApp> {
  if (!realCoverage) throw new Error('The dna-coverage helper is unavailable.');
  const userData = createWebGLUserData('alignment-coverage-operation', {
    sidecarMode: 'isolated',
  });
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
        DNAFORGE_HUMAN_OPERATION_TOKEN: 'e2e-human-e2e2794-coverage',
        DNA_COVERAGE_PATH: controlledCoverage,
        E2E2794_REAL_COVERAGE: realCoverage,
        E2E2794_COVERAGE_PROBE_ROOT: probeRoot,
        WAYPOINT_ALIGNMENT_INDEX_DIR: join(userData, 'alignment-index-cache'),
        WAYPOINT_COVERAGE_CACHE_DIR: join(userData, 'coverage-cache'),
        WAYPOINT_COVERAGE_PYRAMID_CACHE_DIR: join(userData, 'coverage-pyramid-cache'),
        WAYPOINT_COVERAGE_PRECOMPUTE_WORKERS: '1',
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
    await cleanupWebGLElectron(app, userData);
    throw error;
  }
}

test.describe('managed aligned-read coverage lifecycle', () => {
  test.describe.configure({ retries: 0 });
  test.skip(process.platform === 'win32', 'The controlled coverage wrapper is POSIX-only.');
  test.skip(!realCoverage, 'A built dna-coverage helper is required for the lifecycle proof.');
  test.setTimeout(3 * 60_000);

  // eslint-disable-next-line no-empty-pattern
  test('keeps one Jobs operation alive while its assembly tab closes and reopens', async ({}) => {
    const workspace = createTestWorkspace({ name: 'alignment-coverage-operation' });
    const reference = createSequenceOnlyNcbiDatasetsReferenceFixture(workspace.dir);
    const bam = createUnindexedBamFixture({
      workspaceRoot: workspace.dir,
      directoryName: 'alignment-source',
      fileStem: 'managed-reads',
      contigs: reference.contigs,
      readContig: reference.contigs[0].sourceSeqId,
      readStartBp: 2_000,
      readCount: 24,
      readLengthBp: 80,
    });
    let journey: JourneyApp | null = null;

    try {
      journey = await launchJourneyApp(workspace);
      const { app, page } = journey;
      await installOpenDialogQueue(app, [[reference.zipPath], [bam.bamPath]]);

      await page.getByTestId('reference-picker-open').click();
      const referenceLibrary = page.getByRole('region', { name: 'Reference genome library' });
      await expect(referenceLibrary).toBeVisible();
      await referenceLibrary.getByTestId('reference-import-custom').click();
      const addReferenceModal = page.getByRole('dialog', { name: 'Add reference' });
      await expect(addReferenceModal).toBeVisible();
      await addReferenceModal.getByTestId('reference-import-browse').click();
      await expect(page.getByTestId('indexed-genome-tab')).toBeVisible({ timeout: 120_000 });
      expect(await waitForViewerAlive(page, 60_000)).toBe(true);

      const addTrack = page.getByTestId('track-gutter-add').first();
      await addTrack.scrollIntoViewIfNeeded();
      await addTrack.click();
      const addData = page.getByRole('dialog', { name: 'Add data' });
      await expect(addData).toBeVisible();
      await addData.getByTestId('add-data-files-tab').click();
      await addData.getByTestId('add-data-files-choose').click();
      await expect(addData.getByTestId('add-bam-track-notice')).toContainText(
        'Indexed 1 BAM file. Added 1 aligned-read track.',
        { timeout: 120_000 }
      );

      await expect
        .poll(() => readImportedBamLane(page, bam.bamPath), {
          timeout: 30_000,
          message: 'waiting for the admitted aligned-read lane',
        })
        .not.toBeNull();
      const originalLane = await readImportedBamLane(page, bam.bamPath);
      if (!originalLane) throw new Error('The admitted aligned-read lane disappeared.');
      await addData.getByRole('button', { name: 'Close data picker' }).click();

      // Adding a BAM no longer prepares coverage, and jobs the viewer starts belong to one view.
      // Start the durable job the way an agent or the CLI does, so it must outlive the tab.
      const mcp = new Client({ name: 'alignment-coverage-operation-e2e', version: '0.0.0' });
      await mcp.connect(await createElectronMcpStdioTransport(page));
      try {
        const started = await mcp.callTool({
          name: 'operations_alignment_coverage_preparation_start',
          arguments: { assemblyId: originalLane.assemblyId, trackId: originalLane.trackId },
        });
        expect((started as { isError?: boolean }).isError, JSON.stringify(started)).not.toBe(true);
      } finally {
        await mcp.close();
      }
      await expect.poll(() => existsSync(startedPath), { timeout: 120_000 }).toBe(true);
      expect(heldCoverageIsAlive()).toBe(true);

      await page.getByTestId('jobs-button').click();
      const jobs = page.getByTestId('jobs-sidebar');
      await expect(jobs).toBeVisible();
      const coverageRows = jobs
        .locator('[data-testid^="job-row-"]')
        .filter({ hasText: 'Prepare alignment coverage' });
      await expect(coverageRows).toHaveCount(1);
      await expect(coverageRows.first()).toContainText(/Queued|Running/);
      const rowTestId = await coverageRows.first().getAttribute('data-testid');
      if (!rowTestId) throw new Error('The coverage operation has no public Jobs identity.');
      expect(heldCoverageIsAlive()).toBe(true);

      await page.getByRole('button', { name: 'Save view', exact: true }).click();
      await page.getByRole('textbox', { name: 'Track view name' }).fill('Managed reads');
      await page.getByRole('button', { name: 'Save Track view', exact: true }).click();
      await expect(page.locator('[role="tab"][aria-selected="true"]')).toContainText(
        'Managed reads'
      );
      const savedViews = await page.evaluate(() => window.electronAPI.trackViews.list());
      expect(savedViews.errors).toEqual([]);
      expect(savedViews.views).toHaveLength(1);
      const savedView = savedViews.views[0];
      expect(savedView.document.bamTracks).toHaveLength(1);
      expect(savedView.document.bamTracks[0]?.source.bamPath).toBe(bam.bamPath);

      const selectedTab = page.locator('[role="tab"][data-tab-id][aria-selected="true"]');
      const tabId = await selectedTab.getAttribute('data-tab-id');
      if (!tabId) throw new Error('The indexed assembly has no stable tab identity.');
      await selectedTab.hover();
      await page.getByTestId(`tab-close-${tabId}`).click();
      expect(heldCoverageIsAlive()).toBe(true);
      await expect(page.getByTestId('indexed-genome-tab')).toHaveCount(0);
      expect(heldCoverageIsAlive()).toBe(true);
      if (!(await jobs.isVisible().catch(() => false))) {
        await page.getByTestId('jobs-button').click();
      }
      await expect(jobs).toBeVisible();
      await expect(coverageRows).toHaveCount(1);

      if (!(await referenceLibrary.isVisible().catch(() => false))) {
        await page.getByTestId('reference-picker-open').click();
      }
      await expect(referenceLibrary).toBeVisible();
      await referenceLibrary.getByTestId(`saved-track-view-${savedView.document.id}`).click();
      await expect(page.getByTestId('indexed-genome-tab')).toBeVisible({ timeout: 120_000 });
      await expect
        .poll(() => readImportedBamLane(page, bam.bamPath), {
          timeout: 30_000,
          message: 'waiting for the persisted aligned-read lane after reopening',
        })
        .toMatchObject({ assemblyId: originalLane.assemblyId });

      if (!(await jobs.isVisible().catch(() => false))) {
        await page.getByTestId('jobs-button').click();
      }
      await expect(coverageRows).toHaveCount(1);
      expect(await coverageRows.first().getAttribute('data-testid')).toBe(rowTestId);

      releaseHeldCoverage();
      await expect.poll(heldCoverageIsAlive, { timeout: 30_000 }).toBe(false);
      await expect(coverageRows.first()).toContainText('Completed', { timeout: 90_000 });
      expect(readFileSync(startedPath, 'utf8').trim().split('\n')).toHaveLength(
        reference.contigs.length
      );
    } catch (error) {
      if (journey) printWebGLElectronDiagnostics(journey.app);
      throw error;
    } finally {
      releaseHeldCoverage();
      if (journey) {
        await restoreOpenDialog(journey.app).catch(() => undefined);
        await cleanupWebGLElectron(journey.app, journey.userData);
      }
      workspace.cleanup();
    }
  });
});

test.afterAll(() => {
  releaseHeldCoverage();
  const pid = heldCoveragePid();
  if (pid !== null) {
    try {
      process.kill(pid, 0);
      process.kill(pid, 'SIGKILL');
    } catch {}
  }
  rmSync(probeRoot, { recursive: true, force: true });
});
