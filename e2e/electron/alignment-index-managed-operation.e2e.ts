// @electron-lane linux
import { spawn, type ChildProcess } from 'node:child_process';
import { execFileSync } from 'node:child_process';
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join, resolve } from 'node:path';

import {
  _electron,
  expect,
  test,
  type ElectronApplication,
  type Locator,
  type Page,
} from '@playwright/test';

import { resolveDevPython } from '../../apps/desktop/src/main/sidecar-binary';
import { alignedReadSourceGenerationKey } from '../../apps/desktop/src/shared/aligned-read-source-generation';
import {
  createSequenceOnlyNcbiDatasetsReferenceFixture,
  createUnindexedBamFixture,
  snapshotDirectory,
} from './custom-reference-import/fixtures';
import {
  installOpenDialogQueue,
  restoreOpenDialog,
} from './custom-reference-import/native-open-dialog';
import {
  frameAssemblyLocus,
  readImportedBamLane,
  readPileupTruth,
  type PileupTruth,
} from './custom-reference-import/pileup-payload';
import { createTestWorkspace, type TestWorkspace } from './fixtures/git-workspace';
import {
  createFakeSshBoundary,
  readFakeSshForwards,
  readFakeSshProcesses,
} from './fixtures/fake-ssh-boundary';
import {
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
const lockHolderSource = `
import os
import sys
import time
from pathlib import Path

from src.aligned_read_file_generation import capture_aligned_read_file_generation
from src.services.alignment_index_lock import alignment_index_target_lock
from src.services.pileup import _managed_index_target

source = Path(sys.argv[1])
os.environ["WAYPOINT_ALIGNMENT_INDEX_DIR"] = sys.argv[2]
ready = Path(sys.argv[3])
release = Path(sys.argv[4])
generation = capture_aligned_read_file_generation(source)
target = _managed_index_target(source, generation)
with alignment_index_target_lock(target):
    ready.write_text(str(target), encoding="utf-8")
    while not release.exists():
        time.sleep(0.05)
`;

interface HeldTargetLock {
  readonly child: ChildProcess;
  readonly readyPath: string;
  readonly releasePath: string;
  readonly targetPath: string;
  readonly stderr: () => string;
}

interface JourneyApp {
  readonly app: ElectronApplication;
  readonly page: Page;
  readonly userData: string;
}

interface RemotePileupLane {
  readonly trackId: string;
  readonly bamUrl: string;
  readonly indexPath: string;
  readonly sessionId: string | null;
  readonly locator: {
    readonly contract: string;
    readonly endpointId: string;
    readonly target: string;
    readonly alignmentPath: string;
    readonly indexPath: string;
  };
}

interface IndexStartReceipt {
  readonly id: string;
  readonly kind: string;
  readonly state: string;
  readonly subject: {
    readonly subject_id: string;
  };
}

async function holdExactTargetLock(
  bamPath: string,
  cacheRoot: string,
  probeRoot: string
): Promise<HeldTargetLock> {
  const readyPath = join(probeRoot, 'lock-ready');
  const releasePath = join(probeRoot, 'lock-release');
  const child = spawn(
    devPython,
    ['-c', lockHolderSource, bamPath, cacheRoot, readyPath, releasePath],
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
        { timeout: 30_000, message: 'waiting for the independent target-lock owner' }
      )
      .toBe('ready');
  } catch (error) {
    child.kill('SIGKILL');
    throw new Error(`Could not hold the managed index target lock. ${stderr}`, { cause: error });
  }
  return {
    child,
    readyPath,
    releasePath,
    targetPath: readFileSync(readyPath, 'utf8'),
    stderr: () => stderr,
  };
}

async function releaseTargetLock(lock: HeldTargetLock): Promise<void> {
  if (lock.child.exitCode !== null) {
    if (lock.child.exitCode !== 0) {
      throw new Error(`Target-lock owner exited ${lock.child.exitCode}. ${lock.stderr()}`);
    }
    return;
  }
  writeFileSync(lock.releasePath, 'release\n');
  await expect.poll(() => lock.child.exitCode, { timeout: 30_000 }).not.toBeNull();
  if (lock.child.exitCode !== 0) {
    throw new Error(`Target-lock owner exited ${lock.child.exitCode}. ${lock.stderr()}`);
  }
}

async function launchJourneyApp(
  workspace: TestWorkspace,
  userData: string,
  cacheRoot: string,
  envOverrides: NodeJS.ProcessEnv = {}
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
        DNAFORGE_HUMAN_OPERATION_TOKEN: 'e2e-human-e2e2796-index',
        DNA_COVERAGE_PATH:
          process.env.DNA_COVERAGE_PATH?.trim() ||
          join(repoRoot, 'target', 'release', 'dna-coverage'),
        DNA_INDEXER_PATH:
          process.env.DNA_INDEXER_PATH?.trim() ||
          join(repoRoot, 'target', 'release', 'dna-indexer'),
        DNA_INDEXER_USE_RUST: '1',
        WAYPOINT_ALIGNMENT_INDEX_DIR: cacheRoot,
        WAYPOINT_COVERAGE_CACHE_DIR: join(userData, 'coverage-cache'),
        WAYPOINT_COVERAGE_PYRAMID_CACHE_DIR: join(userData, 'coverage-pyramid-cache'),
        WAYPOINT_COVERAGE_PRECOMPUTE_WORKERS: '1',
        DNAFORGE_REFERENCE_ASSET_ROOT: join(userData, 'reference-assets'),
        ...envOverrides,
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
    if (app) {
      printWebGLElectronDiagnostics(app);
      const bootLog = join(userData, 'logs', 'main-boot.log');
      if (existsSync(bootLog)) {
        process.stderr.write(`[alignment-index-main-boot]\n${readFileSync(bootLog, 'utf8')}\n`);
      }
    }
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

async function beginBamImport(page: Page): Promise<Locator> {
  const addTrack = page.getByTestId('track-gutter-add').first();
  await addTrack.scrollIntoViewIfNeeded();
  await addTrack.click();
  const dialog = page.getByRole('dialog', { name: 'Add data' });
  await expect(dialog).toBeVisible();
  await dialog.getByTestId('add-data-files-tab').click();
  await dialog.getByTestId('add-data-files-choose').click();
  return dialog;
}

async function closePendingBamImport(dialog: Locator): Promise<void> {
  await expect(dialog.getByTestId('add-data-files-choose')).toBeDisabled();
  await expect(
    dialog.getByRole('progressbar', { name: 'Aligned-read import progress' })
  ).toHaveAttribute('aria-valuetext', 'Checking index', { timeout: 30_000 });
  const close = dialog.getByRole('button', { name: 'Close data picker' });
  await expect(close).toBeEnabled();
  await close.click();
  await expect(dialog).toHaveCount(0);
}

async function saveTrackView(page: Page, name: string): Promise<string> {
  await page.getByRole('button', { name: 'Save view', exact: true }).click();
  await page.getByRole('textbox', { name: 'Track view name' }).fill(name);
  await page.getByRole('button', { name: 'Save Track view', exact: true }).click();

  await expect(page.getByRole('dialog', { name: 'Save Track view' })).toHaveCount(0);
  const saved = await page.evaluate(() => window.electronAPI.trackViews.list());
  expect(saved.errors).toEqual([]);
  expect(saved.views).toHaveLength(1);
  expect(saved.views[0].document.name).toBe(name);
  return saved.views[0].document.id;
}

async function closeActiveTab(page: Page): Promise<void> {
  const tab = page.locator('[role="tab"][data-tab-id][aria-selected="true"]');
  const tabId = await tab.getAttribute('data-tab-id');
  if (!tabId) throw new Error('The indexed assembly has no stable tab identity.');
  await tab.hover();
  await page.getByTestId(`tab-close-${tabId}`).click();
  await expect(page.getByTestId('indexed-genome-tab')).toHaveCount(0);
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

async function readRemotePileupLane(
  page: Page,
  alignmentPath: string
): Promise<RemotePileupLane | null> {
  return page.evaluate((expectedAlignmentPath) => {
    const store = (
      window as unknown as {
        __laneContractStore?: {
          getState: () => {
            lanesByOwnerId: Record<
              string,
              Array<{
                visible: boolean;
                dataset: {
                  trackId: string;
                  source?: {
                    bamPath?: string;
                    indexPath?: string;
                    remote?: {
                      sessionId?: string;
                      locator?: {
                        contract: string;
                        endpointId: string;
                        target: string;
                        alignmentPath: string;
                        indexPath: string;
                      };
                    };
                  };
                };
              }>
            >;
          };
        };
      }
    ).__laneContractStore;
    if (!store) return null;
    for (const lanes of Object.values(store.getState().lanesByOwnerId)) {
      const lane = lanes.find(
        (candidate) =>
          candidate.visible &&
          candidate.dataset.source?.remote?.locator?.alignmentPath === expectedAlignmentPath
      );
      const source = lane?.dataset.source;
      const locator = source?.remote?.locator;
      if (lane && source?.bamPath && source.indexPath && locator) {
        return {
          trackId: lane.dataset.trackId,
          bamUrl: source.bamPath,
          indexPath: source.indexPath,
          sessionId: source.remote?.sessionId ?? null,
          locator,
        };
      }
    }
    return null;
  }, alignmentPath);
}

async function countRemotePileupLanes(page: Page): Promise<number> {
  return page.evaluate(() => {
    const store = (
      window as unknown as {
        __laneContractStore?: {
          getState: () => {
            lanesByOwnerId: Record<
              string,
              Array<{ visible: boolean; dataset: { source?: { remote?: unknown } } }>
            >;
          };
        };
      }
    ).__laneContractStore;
    if (!store) return 0;
    return Object.values(store.getState().lanesByOwnerId)
      .flat()
      .filter((lane) => lane.visible && lane.dataset.source?.remote).length;
  });
}

function exactReadsArePainted(truth: PileupTruth, expectedCount: number): boolean {
  return (
    truth.driverComposedRecordCount === expectedCount &&
    truth.driverVisiblePayloadRecordCount >= expectedCount &&
    truth.storeRecordCount === expectedCount &&
    truth.paintedRecordCount === expectedCount &&
    truth.rowsMeshRecordCount === expectedCount &&
    truth.rowsVertexCount > 0 &&
    truth.rowsMeshVisible &&
    truth.rowsMeshAlpha > 0.5 &&
    truth.bounds !== null &&
    truth.bounds.heightPx > 0
  );
}

test.describe('managed alignment-index lifecycle', () => {
  test.skip(process.platform === 'win32', 'The independent target-lock fixture is POSIX-only.');
  test.setTimeout(4 * 60_000);

  // eslint-disable-next-line no-empty-pattern
  test('saved BAM views fill readable viewport flanks after cold and warm pans without false settings errors', async ({}, testInfo) => {
    const workspace = createTestWorkspace({ name: 'readable-bam-viewport' });
    const reference = createSequenceOnlyNcbiDatasetsReferenceFixture(workspace.dir);
    const bam = createUnindexedBamFixture({
      workspaceRoot: workspace.dir,
      directoryName: 'readable-bam-source',
      fileStem: 'distributed-reads',
      contigs: reference.contigs,
      readContig: reference.contigs[0].sourceSeqId,
      readStartBp: 20_000,
      readCount: 1_200,
      readLengthBp: 150,
      readStartStepBp: 100,
    });
    const userData = createWebGLUserData('readable-bam-viewport', { sidecarMode: 'isolated' });
    let journey: JourneyApp | null = null;
    const pageErrors: string[] = [];
    const requestFailures: string[] = [];
    const observations: Array<Record<string, unknown>> = [];
    try {
      journey = await launchJourneyApp(
        workspace,
        userData,
        join(userData, 'alignment-index-cache')
      );
      const { app, page } = journey;
      page.on('pageerror', (error) => pageErrors.push(error.message));
      await page.evaluate(() => {
        (window as unknown as { __dnaforgeExposePileupRows?: boolean }).__dnaforgeExposePileupRows =
          true;
      });
      page.on('requestfailed', (request) => {
        if (/\/tiles\//u.test(request.url()) && request.failure()?.errorText !== 'net::ERR_ABORTED')
          requestFailures.push(`${request.url()} ${request.failure()?.errorText}`);
      });
      await installOpenDialogQueue(app, [[reference.zipPath], [bam.bamPath]]);
      await openFixtureReference(page);
      const dialog = await beginBamImport(page);
      await expect
        .poll(() => readImportedBamLane(page, bam.bamPath), { timeout: 60_000 })
        .not.toBeNull();
      await dialog.getByRole('button', { name: 'Close data picker' }).click();
      const lane = await readImportedBamLane(page, bam.bamPath);
      if (!lane) throw new Error('The admitted fixture BAM has no live lane.');
      if (!lane.generationKey)
        throw new Error('The admitted fixture BAM has no source generation.');
      const generationKey = alignedReadSourceGenerationKey(JSON.parse(lane.generationKey));
      if (await page.getByRole('tree', { name: 'Project files' }).isVisible())
        await page.getByTestId('files-button').click();

      const viewport = () =>
        page.evaluate(() => {
          const renderer = (
            window as unknown as {
              __webglRenderer?: {
                getCurrentPathMapper?: () => {
                  pixelsPerBp: number;
                  model: { viewStartBp: number; viewEndBp: number };
                };
              };
            }
          ).__webglRenderer;
          const mapper = renderer?.getCurrentPathMapper?.();
          if (!mapper) throw new Error('The actual indexed camera is unavailable.');
          return {
            start: mapper.model.viewStartBp,
            end: mapper.model.viewEndBp,
            physicalReadPx: 150 * mapper.pixelsPerBp,
          };
        });
      const frame = async (start: number, end: number) => {
        await frameAssemblyLocus(page, { start, end });
        await expect
          .poll(async () => {
            const camera = await viewport();
            return Math.max(Math.abs(camera.start - start), Math.abs(camera.end - end));
          })
          .toBeLessThanOrEqual(2);
      };
      const requireCompleteReadWindow = async (label: string) => {
        let latest: PileupTruth | null = null;
        try {
          await expect
            .poll(
              async () => {
                const truth = await readPileupTruth(page, lane.trackId);
                latest = truth;
                const diagnostic = truth.forensics.diagnostic as Record<string, unknown>;
                const composition = (
                  truth.forensics.driver as { readComposition?: Record<string, unknown> } | null
                )?.readComposition;
                const camera = await viewport();
                const samples = (diagnostic.visibleReadSamples ?? []) as Array<{
                  start: number;
                  end: number;
                }>;
                const span = camera.end - camera.start;
                return {
                  sourceComplete: diagnostic.readSourceWindowCoversViewport === true,
                  meshComplete: Number(diagnostic.rowsMeshViewportCoverageFraction) >= 0.999,
                  currentGeneration: String(diagnostic.rowsMeshGenerationKey).includes(
                    generationKey
                  ),
                  untruncated: diagnostic.readSourceTruncated === false,
                  tilesComplete:
                    composition?.readyCoversViewport === true &&
                    composition?.readCoversViewport === true &&
                    composition?.errorTileCount === 0,
                  flankReadsWhenFullyReadable:
                    camera.physicalReadPx < 3.6 ||
                    (samples.some((read) => read.start < camera.start + span * 0.1) &&
                      samples.some((read) => read.end > camera.end - span * 0.1)),
                  settled:
                    diagnostic.rowsAssignmentBuildInProgress === false &&
                    diagnostic.rowsMeshBuildInProgress === false,
                  visible:
                    truth.rowsMeshVisible &&
                    truth.rowsVertexCount > 0 &&
                    truth.rowsMeshAlpha > 0.02,
                  stableBand: truth.driverStableBandReady,
                  densityRetiredWhenFullyReadable:
                    camera.physicalReadPx < 3.6 ||
                    Number(diagnostic.renderedReadDensityAlpha) <= 0.02,
                  densityPresentDuringBlend:
                    camera.physicalReadPx >= 3.6 ||
                    Number(diagnostic.renderedReadDensityAlpha) > 0.02,
                  visibleDensityCoversCurrentViewport:
                    Number(diagnostic.renderedReadDensityAlpha) <= 0.02 ||
                    (Number(diagnostic.coverageSignalStartBp) <= camera.start &&
                      Number(diagnostic.coverageSignalEndBp) >= camera.end),
                };
              },
              {
                timeout: 30_000,
                message: `${label}: exact reads must eventually cover both viewport flanks`,
              }
            )
            .toEqual({
              sourceComplete: true,
              meshComplete: true,
              currentGeneration: true,
              untruncated: true,
              tilesComplete: true,
              flankReadsWhenFullyReadable: true,
              settled: true,
              visible: true,
              stableBand: true,
              densityRetiredWhenFullyReadable: true,
              densityPresentDuringBlend: true,
              visibleDensityCoversCurrentViewport: true,
            });
        } finally {
          observations.push({ label, camera: await viewport(), truth: latest });
          await testInfo.attach(label, { body: await page.screenshot(), contentType: 'image/png' });
        }
      };
      const panReadableWindow = async (label: string, span: number) => {
        await frame(60_000, 60_000 + span);
        const before = await viewport();
        expect(before.physicalReadPx).toBeGreaterThanOrEqual(1.5);
        const panBp = Math.round(span * 0.12);
        await frameAssemblyLocus(page, { start: before.start + panBp, end: before.end + panBp });
        await expect
          .poll(async () => Math.abs((await viewport()).start - before.start))
          .toBeGreaterThan(1);
        const after = await viewport();
        expect(Math.abs(after.end - after.start - span)).toBeLessThanOrEqual(2);
        if (span === 26_612) expect(after.physicalReadPx).toBeGreaterThanOrEqual(3.6);
        if (span === 44_000) expect(after.physicalReadPx).toBeLessThan(3.6);
        await requireCompleteReadWindow(label);
      };

      await panReadableWindow('cold-26612bp-pan', 26_612);
      await frame(70_000, 74_000);
      await requireCompleteReadWindow('warm-4000bp-precondition');
      await panReadableWindow('warm-26612bp-pan', 26_612);
      await app.evaluate(({ BrowserWindow }) => {
        BrowserWindow.getAllWindows()[0]?.setContentSize(1024, 1200);
      });
      await panReadableWindow('readable-44000bp-pan', 44_000);
      await app.evaluate(({ BrowserWindow }) => {
        BrowserWindow.getAllWindows()[0]?.setContentSize(1680, 1200);
      });

      const laneLabel = await page.evaluate((trackId) => {
        const state = (
          window as unknown as {
            __laneContractStore: {
              getState: () => {
                lanesByOwnerId: Record<
                  string,
                  Array<{ dataset: { trackId: string; label: string } }>
                >;
              };
            };
          }
        ).__laneContractStore.getState();
        return Object.values(state.lanesByOwnerId)
          .flat()
          .find((candidate) => candidate.dataset.trackId === trackId)?.dataset.label;
      }, lane.trackId);
      if (!laneLabel) throw new Error('The admitted BAM label is unavailable.');
      await page.getByLabel(`Open settings for ${laneLabel}`).click();
      const settings = page.getByRole('region', { name: `Settings for ${laneLabel}` });
      const cutoff = settings.getByRole('spinbutton', {
        name: `Exact coverage cutoff for ${laneLabel}`,
      });
      await cutoff.fill('80');
      await cutoff.press('Enter');
      await settings
        .getByRole('button', { name: `Use automatic coverage cutoff for ${laneLabel}` })
        .click();
      await expect(settings.getByRole('alert')).toHaveCount(0);
      await expect(
        settings.getByRole('button', { name: `Use automatic coverage cutoff for ${laneLabel}` })
      ).toHaveAttribute('aria-pressed', 'true');
      await page.keyboard.press('Escape');
      await page.getByRole('button', { name: 'Save view', exact: true }).click();
      const save = page.getByTestId('track-view-save-dialog');
      await expect(save).toBeVisible();
      await save.getByTestId(`track-view-picker-folder-${workspace.dir}`).click();
      await save.getByRole('textbox', { name: 'Track view name' }).fill('Readable saved BAM');
      await save.getByRole('button', { name: 'Save Track view', exact: true }).click();
      await expect(save).toHaveCount(0);
      const saved = await page.evaluate(() => window.electronAPI.trackViews.list());
      const document = saved.views.find((view) => view.document.name === 'Readable saved BAM');
      if (!document) throw new Error('The native BAM view was not saved.');
      expect(document.document.bamTracks).toEqual([
        expect.objectContaining({
          trackId: lane.trackId,
          coverageCutoffDepth: 0,
          admittedSource: expect.any(Object),
        }),
      ]);
      await closeActiveTab(page);
      if (!(await page.getByRole('tree', { name: 'Project files' }).isVisible()))
        await page.getByTestId('files-button').click();
      const projectRoot = page
        .getByRole('tree', { name: 'Project files' })
        .locator(`[data-entry-path=${JSON.stringify(workspace.dir)}]`);
      if (
        (await projectRoot.count()) &&
        (await projectRoot.getAttribute('aria-expanded')) === 'false'
      )
        await projectRoot.click();
      const file = page
        .getByRole('tree', { name: 'Project files' })
        .locator(`[data-entry-path=${JSON.stringify(document.path)}]`);
      await expect(file).toBeVisible();
      await file.dblclick();
      await expect(page.getByTestId('indexed-genome-tab')).toBeVisible({ timeout: 60_000 });
      await expect
        .poll(() => readImportedBamLane(page, bam.bamPath), { timeout: 30_000 })
        .toMatchObject({ trackId: lane.trackId });
      await panReadableWindow('reopened-26612bp-pan', 26_612);
      expect(pageErrors).toEqual([]);
      expect(requestFailures).toEqual([]);
      await testInfo.attach('saved-native-BAM-view', {
        body: JSON.stringify(document, null, 2),
        contentType: 'application/json',
      });
    } finally {
      await testInfo.attach('read-window-observations', {
        body: JSON.stringify({ observations, pageErrors, requestFailures }, null, 2),
        contentType: 'application/json',
      });
      if (journey) {
        await restoreOpenDialog(journey.app).catch(() => undefined);
        await cleanupWebGLElectron(journey.app, journey.userData);
      }
      workspace.cleanup();
    }
  });

  // eslint-disable-next-line no-empty-pattern
  test('@tripwire closes, rejoins, renders, and persists one alignment-index Jobs operation', async ({}, testInfo) => {
    const workspace = createTestWorkspace({ name: 'alignment-index-operation' });
    const reference = createSequenceOnlyNcbiDatasetsReferenceFixture(workspace.dir);
    const bam = createUnindexedBamFixture({
      workspaceRoot: workspace.dir,
      directoryName: 'alignment-index-source',
      fileStem: 'managed-index-reads',
      contigs: reference.contigs,
      readContig: reference.contigs[0].sourceSeqId,
      readStartBp: 2_000,
      readCount: 24,
      readLengthBp: 80,
    });
    const probeRoot = mkdtempSync(join(tmpdir(), 'e2e2796-alignment-index-operation-'));
    const userData = createWebGLUserData('alignment-index-operation', { sidecarMode: 'isolated' });
    const cacheRoot = join(userData, 'alignment-index-cache');
    let heldLock: HeldTargetLock | null = null;
    let journey: JourneyApp | null = null;

    try {
      journey = await launchJourneyApp(workspace, userData, cacheRoot);
      const { app, page } = journey;
      const starts: IndexStartReceipt[] = [];
      const failedOperationResponses: string[] = [];
      const pageErrors: string[] = [];
      page.on('pageerror', (error) => pageErrors.push(error.message));
      page.on('response', (response) => {
        const path = new URL(response.url()).pathname;
        if (path.includes('/operations/') && response.status() >= 400) {
          failedOperationResponses.push(`${response.status()} ${path}`);
        }
        if (
          path === '/operations/alignment-index-preparation' &&
          response.request().method() === 'POST' &&
          response.status() === 202
        ) {
          void response
            .json()
            .then((body: IndexStartReceipt) => starts.push(body))
            .catch((error) => pageErrors.push(`Could not read operation start: ${String(error)}`));
        }
      });
      await installOpenDialogQueue(app, [[reference.zipPath], [bam.bamPath], [bam.bamPath]]);

      await openFixtureReference(page);
      heldLock = await holdExactTargetLock(bam.bamPath, cacheRoot, probeRoot);
      const firstImportDialog = await beginBamImport(page);
      await expect.poll(() => starts.length, { timeout: 30_000 }).toBe(1);
      const targetDigest = basename(heldLock.targetPath).split('.')[0];
      expect(starts[0].subject.subject_id).toBe(`aligned-read-file-v1:sha256:${targetDigest}`);
      await closePendingBamImport(firstImportDialog);

      await page.getByTestId('jobs-button').click();
      const jobs = page.getByTestId('jobs-sidebar');
      await expect(jobs).toBeVisible();
      const indexRows = jobs
        .locator('[data-testid^="job-row-"]')
        .filter({ hasText: 'Prepare alignment index' });
      await expect(indexRows).toHaveCount(1);
      await expect(indexRows.first().getByText(/^(Waiting|Running)$/)).toBeVisible();
      const rowTestId = await indexRows.first().getAttribute('data-testid');
      if (!rowTestId) throw new Error('The alignment-index operation has no public Jobs identity.');
      const operationId = rowTestId.slice('job-row-'.length);
      expect(starts[0]).toMatchObject({
        id: operationId,
        kind: 'alignment-index-preparation',
      });
      await page.screenshot({ path: testInfo.outputPath('alignment-index-running-in-jobs.png') });

      await page.getByTestId('jobs-button').click();
      await expect(jobs).toHaveCount(0);
      const savedViewId = await saveTrackView(page, 'Managed index reads');
      const beforeClose = await page.evaluate(() => window.electronAPI.trackViews.list());
      expect(beforeClose.views[0].document.bamTracks).toHaveLength(0);
      await closeActiveTab(page);

      await page.getByTestId('jobs-button').click();
      await expect(jobs).toBeVisible();
      await expect(indexRows).toHaveCount(1);
      expect(await indexRows.first().getAttribute('data-testid')).toBe(rowTestId);
      await reopenSavedTrackView(page, savedViewId);

      const secondImportDialog = await beginBamImport(page);
      await expect.poll(() => starts.length, { timeout: 30_000 }).toBe(2);
      expect(starts.map((start) => start.id)).toEqual([operationId, operationId]);
      await closePendingBamImport(secondImportDialog);
      if (!(await jobs.isVisible().catch(() => false))) {
        await page.getByTestId('jobs-button').click();
      }
      await expect(indexRows).toHaveCount(1);
      expect(await indexRows.first().getAttribute('data-testid')).toBe(rowTestId);

      await releaseTargetLock(heldLock);
      heldLock = null;
      await expect(indexRows.first()).toContainText('Completed', { timeout: 90_000 });
      await page.getByTestId('jobs-button').click();

      await expect
        .poll(() => readImportedBamLane(page, bam.bamPath), {
          timeout: 60_000,
          message: 'waiting for the reopened view to attach the indexed BAM',
        })
        .not.toBeNull();
      const lane = await readImportedBamLane(page, bam.bamPath);
      if (!lane) throw new Error('The reopened view lost its aligned-read lane.');
      expect(lane.indexPath).toBe(readFileSync(join(probeRoot, 'lock-ready'), 'utf8'));
      expect(existsSync(lane.indexPath ?? '')).toBe(true);
      expect(snapshotDirectory(bam.directory)).toEqual(bam.initialDirectorySnapshot);
      expect(readdirSync(cacheRoot).filter((name) => name.endsWith('.tmp'))).toEqual([]);

      await frameAssemblyLocus(page, {
        start: bam.readStartBp - 200,
        end: bam.readStartBp + 1_000,
      });
      let painted: PileupTruth | null = null;
      try {
        await expect
          .poll(
            async () => {
              painted = await readPileupTruth(page, lane.trackId);
              return exactReadsArePainted(painted, bam.readCount);
            },
            { timeout: 60_000, message: 'waiting for all fixture reads to paint' }
          )
          .toBe(true);
      } catch (error) {
        process.stderr.write(
          `[alignment-index-paint-truth] ${JSON.stringify({
            driverComposedRecordCount: painted?.driverComposedRecordCount,
            driverVisiblePayloadRecordCount: painted?.driverVisiblePayloadRecordCount,
            storeRecordCount: painted?.storeRecordCount,
            paintedRecordCount: painted?.paintedRecordCount,
            rowsMeshRecordCount: painted?.rowsMeshRecordCount,
            rowsVertexCount: painted?.rowsVertexCount,
            rowsMeshVisible: painted?.rowsMeshVisible,
            rowsMeshAlpha: painted?.rowsMeshAlpha,
            bounds: painted?.bounds,
          })}\n`
        );
        throw error;
      }

      const indexedReadCount = Number(
        execFileSync(
          devPython,
          [
            '-c',
            'import pysam,sys; f=pysam.AlignmentFile(sys.argv[1], "rb", index_filename=sys.argv[2]); print(sum(1 for _ in f.fetch(sys.argv[3], int(sys.argv[4]), int(sys.argv[5])))); f.close()',
            bam.bamPath,
            lane.indexPath ?? '',
            bam.readContig,
            String(bam.readStartBp - 1),
            String(bam.readStartBp + 1_000),
          ],
          { cwd: apiRoot, encoding: 'utf8' }
        ).trim()
      );
      expect(indexedReadCount).toBe(bam.readCount);

      await page.keyboard.press(process.platform === 'darwin' ? 'Meta+s' : 'Control+s');
      const expectedViewport = { start0: bam.readStartBp - 200, end0: bam.readStartBp + 1_000 };
      await expect
        .poll(async () => {
          const saved = await page.evaluate(() => window.electronAPI.trackViews.list());
          return saved.views.find((view) => view.document.id === savedViewId)?.document;
        })
        .toMatchObject({
          viewport: expectedViewport,
          bamTracks: [expect.objectContaining({ trackId: lane.trackId })],
        });
      await closeActiveTab(page);
      await reopenSavedTrackView(page, savedViewId);
      await expect
        .poll(() => readImportedBamLane(page, bam.bamPath), {
          timeout: 60_000,
          message: 'waiting for the saved aligned-read lane after reload',
        })
        .toMatchObject({ indexPath: lane.indexPath, generationKey: lane.generationKey });
      const reloadedLane = await readImportedBamLane(page, bam.bamPath);
      if (!reloadedLane) throw new Error('The saved aligned-read lane did not reload.');
      await expect
        .poll(() =>
          page.evaluate(() => {
            const runtime: Window & {
              __test?: {
                workspaceViewer?: {
                  getLastViewportRange(): { start: number; end: number } | null;
                };
              };
            } = window;
            const range = runtime.__test?.workspaceViewer?.getLastViewportRange();
            return range ? { start0: range.start, end0: range.end } : null;
          })
        )
        .toEqual(expectedViewport);
      let reloadedPainted: PileupTruth | null = null;
      try {
        await expect
          .poll(
            async () => {
              reloadedPainted = await readPileupTruth(page, reloadedLane.trackId);
              return exactReadsArePainted(reloadedPainted, bam.readCount);
            },
            { timeout: 60_000, message: 'waiting for saved fixture reads to repaint' }
          )
          .toBe(true);
      } catch (error) {
        process.stderr.write(
          `[alignment-index-reloaded-paint-truth] ${JSON.stringify({
            driverComposedRecordCount: reloadedPainted?.driverComposedRecordCount,
            driverVisiblePayloadRecordCount: reloadedPainted?.driverVisiblePayloadRecordCount,
            storeRecordCount: reloadedPainted?.storeRecordCount,
            paintedRecordCount: reloadedPainted?.paintedRecordCount,
            rowsMeshRecordCount: reloadedPainted?.rowsMeshRecordCount,
            rowsVertexCount: reloadedPainted?.rowsVertexCount,
            rowsMeshVisible: reloadedPainted?.rowsMeshVisible,
            rowsMeshAlpha: reloadedPainted?.rowsMeshAlpha,
            bounds: reloadedPainted?.bounds,
          })}\n`
        );
        throw error;
      }

      expect(failedOperationResponses).toEqual([]);
      expect(pageErrors).toEqual([]);
      await testInfo.attach('alignment-index-operation-proof.json', {
        body: Buffer.from(
          JSON.stringify(
            {
              schema: 'dnaforge.alignment-index-operation-proof.v1',
              operationId,
              startOperationIds: starts.map((start) => start.id),
              rowTestId,
              indexPath: lane.indexPath,
              indexedReadCount,
              savedViewId,
              painted,
              reloadedPainted,
              failedOperationResponses,
              pageErrors,
            },
            null,
            2
          )
        ),
        contentType: 'application/json',
      });
    } catch (error) {
      if (journey) printWebGLElectronDiagnostics(journey.app);
      throw error;
    } finally {
      if (heldLock) {
        writeFileSync(heldLock.releasePath, 'release\n');
        await expect
          .poll(() => heldLock?.child.exitCode, { timeout: 10_000 })
          .not.toBeNull()
          .catch(() => {
            heldLock?.child.kill('SIGKILL');
          });
      }
      if (journey) {
        await restoreOpenDialog(journey.app).catch(() => undefined);
        await cleanupWebGLElectron(journey.app, journey.userData);
      }
      workspace.cleanup();
      rmSync(probeRoot, { recursive: true, force: true });
    }
  });

  // eslint-disable-next-line no-empty-pattern
  test('streams an indexed BAM through the SSH process boundary, persists its locator, reconnects it, and reports authentication failure', async ({}) => {
    const workspace = createTestWorkspace({ name: 'remote-ssh-pileup' });
    const reference = createSequenceOnlyNcbiDatasetsReferenceFixture(workspace.dir);
    const remoteBam = createUnindexedBamFixture({
      workspaceRoot: workspace.dir,
      directoryName: 'remote-cluster-data',
      fileStem: 'remote-cluster-reads',
      contigs: reference.contigs,
      readContig: reference.contigs[0].sourceSeqId,
      readStartBp: 2_000,
      readCount: 32,
      readLengthBp: 100,
    });
    const remoteIndexPath = `${remoteBam.bamPath}.bai`;
    execFileSync(
      devPython,
      [
        '-c',
        'import pysam,sys; pysam.index("-b", sys.argv[1], sys.argv[2])',
        remoteBam.bamPath,
        remoteIndexPath,
      ],
      { cwd: apiRoot, env: { ...process.env, PYTHONPATH: apiRoot }, stdio: 'pipe' }
    );
    expect(existsSync(remoteIndexPath)).toBe(true);

    const fakeSsh = createFakeSshBoundary(workspace.dir);
    const userData = createWebGLUserData('remote-ssh-pileup', { sidecarMode: 'isolated' });
    const cacheRoot = join(userData, 'alignment-index-cache');
    const unintendedSidecarIndex = join(apiRoot, 'alignment.bam.bai');
    expect(existsSync(unintendedSidecarIndex)).toBe(false);
    let journey: JourneyApp | null = null;

    try {
      journey = await launchJourneyApp(workspace, userData, cacheRoot, {
        DNAFORGE_SSH_PATH: fakeSsh.executablePath,
        DNAFORGE_FAKE_SSH_BRIDGE: fakeSsh.bridgePath,
        DNAFORGE_FAKE_SSH_LOG: fakeSsh.logPath,
        DNAFORGE_FAKE_SSH_FAIL_MARKER: fakeSsh.failureMarkerPath,
      });
      const { app, page } = journey;
      const pageErrors: string[] = [];
      page.on('pageerror', (error) => pageErrors.push(error.message));
      await installOpenDialogQueue(app, [[reference.zipPath]]);
      await openFixtureReference(page);
      await page.evaluate(() => {
        (window as unknown as { __dnaforgeExposePileupRows?: boolean }).__dnaforgeExposePileupRows =
          true;
      });

      await page.getByTestId('track-gutter-add').first().click();
      let dialog = page.getByRole('dialog', { name: 'Add data' });
      await expect(dialog).toBeVisible();
      await dialog.getByRole('tab', { name: 'Remote cluster' }).click();
      await dialog.getByRole('textbox', { name: 'SSH target' }).fill('fake-hpc');
      await dialog.getByRole('textbox', { name: 'Remote alignment path' }).fill(remoteBam.bamPath);
      await dialog.getByRole('textbox', { name: 'Remote index path' }).fill(remoteIndexPath);
      await dialog.getByRole('button', { name: 'Connect and attach' }).click();
      await expect
        .poll(
          async () => (await readRemotePileupLane(page, remoteBam.bamPath))?.sessionId ?? null,
          {
            timeout: 60_000,
            message: 'waiting for an admitted SSH lease on the BAM lane',
          }
        )
        .not.toBeNull();
      const firstLane = await readRemotePileupLane(page, remoteBam.bamPath);
      if (!firstLane?.sessionId) {
        throw new Error(`Remote BAM lane has no live SSH session: ${JSON.stringify(firstLane)}`);
      }
      expect(firstLane.bamUrl).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/v1\//u);
      expect(firstLane.indexPath).not.toBe(remoteIndexPath);
      expect(existsSync(firstLane.indexPath)).toBe(true);
      expect(firstLane.locator).toMatchObject({
        contract: 'remote-alignment-locator.v1',
        target: 'fake-hpc',
        alignmentPath: remoteBam.bamPath,
        indexPath: remoteIndexPath,
      });
      const firstSshInvocation = readFakeSshProcesses(fakeSsh.logPath, 'fake-hpc')[0].args;
      expect(firstSshInvocation).toMatch(
        /^-T -o BatchMode=yes -o ExitOnForwardFailure=yes -o ServerAliveInterval=15 -o ServerAliveCountMax=2 -o ClearAllForwardings=yes -S \/tmp\/dfs-ctrl-[^ /]+\/control -o ControlMaster=yes -o ControlPersist=no fake-hpc python3 -u -$/u
      );

      expect(readFakeSshForwards(fakeSsh.logPath, 'fake-hpc')).toHaveLength(1);
      await dialog.getByRole('button', { name: 'Close data picker' }).click();

      await frameAssemblyLocus(page, {
        start: remoteBam.readStartBp - 200,
        end: remoteBam.readStartBp + 1_000,
      });
      await expect
        .poll(
          async () => {
            const truth = await readPileupTruth(page, firstLane.trackId);
            return (
              exactReadsArePainted(truth, remoteBam.readCount) &&
              truth.coverageSignalMaxDepth > 0 &&
              truth.coverageSignalNonzeroBinCount > 0
            );
          },
          { timeout: 90_000, message: 'waiting for SSH-streamed reads and coverage to paint' }
        )
        .toBe(true);

      const savedViewId = await saveTrackView(page, 'Remote cluster reads');
      const savedViews = await page.evaluate(() => window.electronAPI.trackViews.list());
      expect(savedViews.errors).toEqual([]);
      const savedView = savedViews.views.find((view) => view.document.id === savedViewId);
      expect(savedView?.document.bamTracks).toHaveLength(1);
      expect(savedView?.document.bamTracks[0].source).toMatchObject({
        bamPath: remoteBam.bamPath,
        indexPath: remoteIndexPath,
        remote: {
          contract: 'remote-alignment-locator.v1',
          target: 'fake-hpc',
          alignmentPath: remoteBam.bamPath,
          indexPath: remoteIndexPath,
        },
      });
      const durableDocument = JSON.stringify(savedView?.document);
      expect(durableDocument).not.toContain('127.0.0.1');
      expect(durableDocument).not.toContain('sessionId');
      expect(durableDocument).not.toContain('dnaforge-remote-range.v1');

      await closeActiveTab(page);
      await expect
        .poll(() => existsSync(firstLane.indexPath), {
          timeout: 10_000,
          message: 'closing the remote track must remove its session-scoped index cache',
        })
        .toBe(false);
      writeFileSync(fakeSsh.failureMarkerPath, 'offline', 'utf8');
      await reopenSavedTrackView(page, savedViewId);
      const failedStatus = page.getByTestId(`aligned-read-gutter-status-${firstLane.trackId}`);
      await expect(failedStatus).toHaveAttribute('data-status-phase', 'blocked', {
        timeout: 60_000,
      });
      await expect(failedStatus).toContainText('institution’s supported login procedure');
      await failedStatus.getByRole('button', { name: /^Connection details for /u }).click();
      const connectionDetails = page.getByRole('dialog', {
        name: /^Connection details for /u,
      });
      await expect(connectionDetails.getByText('fake-hpc', { exact: true })).toBeVisible();
      await expect(connectionDetails.getByText(remoteBam.bamPath, { exact: true })).toBeVisible();
      await expect(connectionDetails.getByText(remoteIndexPath, { exact: true })).toBeVisible();
      await expect(connectionDetails.getByTestId('ssh-terminal-login')).toContainText(
        'Sign in and check SSH access in Remote hosts.'
      );
      await expect(
        connectionDetails.getByRole('button', { name: 'Manage Remote hosts', exact: true })
      ).toBeVisible();
      await connectionDetails.getByRole('button', { name: 'Close connection details' }).click();
      const repairButton = failedStatus.getByRole('button', { name: /^Repair /u });
      await expect(repairButton).toBeVisible();
      expect((await readRemotePileupLane(page, remoteBam.bamPath))?.sessionId ?? null).toBeNull();

      await repairButton.click();
      await expect(page.getByTestId('aligned-read-repair-notice')).toHaveAttribute(
        'data-notice-kind',
        'error',
        { timeout: 30_000 }
      );
      await expect(failedStatus).toHaveAttribute('data-status-phase', 'blocked');
      await expect(repairButton).toBeVisible();

      unlinkSync(fakeSsh.failureMarkerPath);
      await repairButton.click();
      await expect(page.getByTestId('aligned-read-repair-notice')).toHaveAttribute(
        'data-notice-kind',
        'success',
        { timeout: 60_000 }
      );
      await expect
        .poll(() => readRemotePileupLane(page, remoteBam.bamPath), {
          timeout: 60_000,
          message: 'waiting for Repair to reconnect the saved remote locator',
        })
        .not.toBeNull();
      const restoredLane = await readRemotePileupLane(page, remoteBam.bamPath);
      if (!restoredLane?.sessionId) {
        throw new Error(
          `Restored remote BAM lane has no live SSH session: ${JSON.stringify(restoredLane)}`
        );
      }
      expect(restoredLane.trackId).toBe(firstLane.trackId);
      expect(restoredLane.sessionId).not.toBe(firstLane.sessionId);
      expect(restoredLane.indexPath).not.toBe(firstLane.indexPath);
      expect(existsSync(restoredLane.indexPath)).toBe(true);
      await expect
        .poll(
          () =>
            readFileSync(fakeSsh.logPath, 'utf8')
              .split(/\r?\n/u)
              .filter((line) => /(?:^|\s)fake-hpc(?:\s|$)/u.test(line)).length,
          { timeout: 30_000, message: 'waiting for saved-view reconnect to launch SSH again' }
        )
        .toBeGreaterThanOrEqual(2);
      await frameAssemblyLocus(page, {
        start: remoteBam.readStartBp - 200,
        end: remoteBam.readStartBp + 1_000,
      });
      await expect
        .poll(
          async () => {
            const truth = await readPileupTruth(page, restoredLane.trackId);
            return (
              exactReadsArePainted(truth, remoteBam.readCount) &&
              truth.coverageSignalMaxDepth > 0 &&
              truth.coverageSignalNonzeroBinCount > 0
            );
          },
          { timeout: 60_000, message: 'waiting for reconnected SSH pileup to repaint' }
        )
        .toBe(true);

      await page.getByTestId('track-gutter-add').first().click();
      dialog = page.getByRole('dialog', { name: 'Add data' });
      await dialog.getByRole('tab', { name: 'Remote cluster' }).click();
      await dialog.getByRole('textbox', { name: 'SSH target' }).fill('denied-hpc');
      await dialog.getByRole('textbox', { name: 'Remote alignment path' }).fill(remoteBam.bamPath);
      await dialog.getByRole('textbox', { name: 'Remote index path' }).fill(remoteIndexPath);
      const laneCountBeforeFailure = await countRemotePileupLanes(page);
      await dialog.getByRole('button', { name: 'Connect and attach' }).click();
      await expect(dialog.getByTestId('add-bam-track-notice')).toContainText(
        'institution’s supported login procedure',
        { timeout: 30_000 }
      );
      await expect(dialog.getByTestId('ssh-terminal-login')).toContainText(
        'Sign in and check SSH access in Remote hosts.'
      );
      await expect(
        dialog.getByRole('button', { name: 'Manage Remote hosts', exact: true })
      ).toBeVisible();
      expect(await countRemotePileupLanes(page)).toBe(laneCountBeforeFailure);
      expect(existsSync(unintendedSidecarIndex)).toBe(false);
      expect(pageErrors).toEqual([]);
    } catch (error) {
      if (journey) printWebGLElectronDiagnostics(journey.app);
      throw error;
    } finally {
      if (journey) {
        await restoreOpenDialog(journey.app).catch(() => undefined);
        await cleanupWebGLElectron(journey.app, journey.userData);
      }
      workspace.cleanup();
    }
  });
});
