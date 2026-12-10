// @electron-lane manual: needs samtools and the genome sidecar profile; set WAYPOINT_CUSTOM_REFERENCE_PILEUP_E2E=1
import { execFileSync } from 'node:child_process';
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { dirname, isAbsolute, join, relative } from 'node:path';
import { gunzipSync } from 'node:zlib';

import { _electron, expect, test, type ElectronApplication, type Page } from '@playwright/test';

import { createTestWorkspace, fixturePath, type TestWorkspace } from './fixtures/git-workspace';
import {
  createFakeSshBoundary,
  fakeSshProcessHasExited,
  readFakeSshProcesses,
  readFakeSshForwards,
} from './fixtures/fake-ssh-boundary';
import {
  loopbackPortIsReleased,
  processLoopbackListenerUrls,
} from './fixtures/loopback-port-state';
import {
  cleanupWebGLElectron,
  createWebGLElectronEnv,
  createWebGLUserData,
  ELECTRON_MAIN,
  prepareWebGLPage,
} from './fixtures/webgl-electron';
import {
  cacheHasPreparedBgzfGzipIndex,
  cacheHasPreparedFastaIndex,
  createUnindexedBamFixture,
  recursiveFileNames,
  snapshotDirectory,
  snapshotFileTree,
} from './custom-reference-import/fixtures';
import {
  installOpenDialogQueue,
  readOpenDialogCalls,
  restoreOpenDialog,
} from './custom-reference-import/native-open-dialog';
import {
  frameAssemblyLocus,
  isPositiveCoverageAndExactReads,
  readImportedBamLane,
  readPileupTruth,
  type PileupTruth,
} from './custom-reference-import/pileup-payload';
import { API_DIR } from './helpers/electron-application-paths';
import { waitForViewerAlive } from './indexed-view/harness';

const ENABLED = process.env.WAYPOINT_CUSTOM_REFERENCE_PILEUP_E2E === '1';
const PUC19_LENGTH_BP = 2_686;
const PUC19_CONTIG = 'puc19';
const READ_START_BP = 650;
const READ_COUNT = 32;
const READ_LENGTH_BP = 100;
const INTERACTIVE_IMPORT_BUDGET_MS = 30_000;
const BAM_TO_VISIBLE_PILEUP_BUDGET_MS = 30_000;

interface RawReferenceFixture {
  readonly directory: string;
  readonly fastaPath: string;
  readonly gff3Path: string;
  readonly initialDirectorySnapshot: Readonly<Record<string, string>>;
}

interface JourneyApp {
  readonly app: ElectronApplication;
  readonly page: Page;
  readonly userData: string;
  readonly referenceCacheRoot: string;
}

function requireRuntimePrerequisites(): void {
  try {
    execFileSync('samtools', ['--version'], { stdio: 'ignore' });
  } catch {
    throw new Error('WAYPOINT_CUSTOM_REFERENCE_PILEUP_E2E requires samtools on PATH.');
  }
  for (const fixture of [
    fixturePath('puc19IndexedDir'),
    join(fixturePath('puc19IndexedDir'), 'pUC19.fa'),
    join(fixturePath('puc19IndexedDir'), 'pUC19.gff3.gz'),
  ]) {
    if (!existsSync(fixture)) {
      throw new Error(`Required hydrated pUC19 fixture is missing: ${fixture}`);
    }
  }
}

function createRawReferenceFixture(workspaceRoot: string): RawReferenceFixture {
  const directory = join(workspaceRoot, 'raw-reference-source');
  mkdirSync(directory, { recursive: false });
  const fastaPath = join(directory, 'pUC19.fa');
  const gff3Path = join(directory, 'pUC19.gff3');
  const indexedFixtureRoot = fixturePath('puc19IndexedDir');
  copyFileSync(join(indexedFixtureRoot, 'pUC19.fa'), fastaPath);
  writeFileSync(gff3Path, gunzipSync(readFileSync(join(indexedFixtureRoot, 'pUC19.gff3.gz'))));

  const initialDirectorySnapshot = snapshotDirectory(directory);
  expect(Object.keys(initialDirectorySnapshot).sort()).toEqual(['pUC19.fa', 'pUC19.gff3']);
  return { directory, fastaPath, gff3Path, initialDirectorySnapshot };
}

async function launchJourneyApp(
  workspace: TestWorkspace,
  options: Readonly<{ userData?: string; envOverrides?: NodeJS.ProcessEnv }> = {}
): Promise<JourneyApp> {
  const userData =
    options.userData ??
    createWebGLUserData('custom-reference-pileup', {
      sidecarMode: 'isolated',
    });
  const referenceCacheRoot = join(userData, 'reference-assets');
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
        DNAFORGE_REFERENCE_ASSET_ROOT: referenceCacheRoot,
        ...options.envOverrides,
      },
      timeout: 30_000,
    });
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
      const bridge = (
        window as unknown as {
          __test: { mountFolderInPlace: (path: string) => Promise<void> };
        }
      ).__test;
      await bridge.mountFolderInPlace(workspaceRoot);
    }, workspace.dir);
    await page.waitForFunction(
      (workspaceRoot) =>
        (
          window as unknown as {
            __test?: { getWorkspaceRootPaths?: () => string[] };
          }
        ).__test
          ?.getWorkspaceRootPaths?.()
          .includes(workspaceRoot) ?? false,
      workspace.dir,
      { timeout: 30_000 }
    );

    await page.evaluate(() => {
      const runtime = window as unknown as {
        __webglExposeForTests?: boolean;
        __webglTraceStart?: () => unknown;
      };
      runtime.__webglExposeForTests = true;
      runtime.__webglTraceStart?.();
    });
    return { app, page, userData, referenceCacheRoot };
  } catch (error) {
    await cleanupWebGLElectron(app, userData);
    throw error;
  }
}

async function observeReferencePreparationProgress(page: Page): Promise<void> {
  await page.evaluate(() => {
    const scope = window as unknown as {
      __customReferenceProgressTexts?: string[];
      __customReferenceProgressObserver?: MutationObserver;
    };
    scope.__customReferenceProgressObserver?.disconnect();
    scope.__customReferenceProgressTexts = [];
    const capture = (): void => {
      const text = document
        .querySelector('[data-testid="reference-import-progress"]')
        ?.textContent?.replace(/\s+/g, ' ')
        .trim();
      if (text && scope.__customReferenceProgressTexts?.at(-1) !== text) {
        scope.__customReferenceProgressTexts?.push(text);
      }
    };
    scope.__customReferenceProgressObserver = new MutationObserver(capture);
    scope.__customReferenceProgressObserver.observe(document.body, {
      childList: true,
      subtree: true,
      characterData: true,
    });
    capture();
  });
}

async function stopAndReadReferencePreparationProgress(page: Page): Promise<readonly string[]> {
  return page.evaluate(() => {
    const scope = window as unknown as {
      __customReferenceProgressTexts?: string[];
      __customReferenceProgressObserver?: MutationObserver;
    };
    scope.__customReferenceProgressObserver?.disconnect();
    delete scope.__customReferenceProgressObserver;
    return [...(scope.__customReferenceProgressTexts ?? [])];
  });
}

async function readBamImportTimeline(page: Page, startedAt: number): Promise<unknown> {
  return page
    .evaluate((origin) => {
      const scope = window as unknown as {
        __alignedReadPhaseTimes?: Array<{ phase: string; at: number }>;
        __alignedReadRequestLog?: Array<{
          path: string;
          startedAt: number;
          ms: number;
          status: number | string;
        }>;
      };
      const requests = scope.__alignedReadRequestLog ?? [];
      return {
        phases: (scope.__alignedReadPhaseTimes ?? []).map(({ phase, at }) => ({
          phase,
          atMs: at - origin,
        })),
        requestCount: requests.length,
        slowestRequests: [...requests]
          .sort((left, right) => right.ms - left.ms)
          .slice(0, 10)
          .map(({ path, startedAt: requestStartedAt, ms, status }) => ({
            path,
            startMs: requestStartedAt - origin,
            ms,
            status,
          })),
      };
    }, startedAt)
    .catch((error: unknown) => ({ diagnosticReadFailed: String(error) }));
}

async function frameReadLocus(page: Page): Promise<void> {
  await frameAssemblyLocus(page, {
    start: READ_START_BP - 150,
    end: READ_START_BP + READ_COUNT * 3 + READ_LENGTH_BP + 150,
  });
}

interface ReadGesturePoint {
  readonly pageX: number;
  readonly pageY: number;
  readonly readId: string;
  readonly identity: string;
  readonly bodyWidth: number;
  readonly bodyHeight: number;
}

async function findReadGesturePoint(
  page: Page,
  trackId: string,
  excludeIdentity?: string
): Promise<ReadGesturePoint> {
  const point = await page.evaluate(
    ({ targetTrackId, excluded }) => {
      const renderer = (
        window as unknown as {
          __webglRenderer?: {
            app?: { canvas?: HTMLCanvasElement };
            getState?: () => { width: number; height: number };
            getTrackDiagnostics?: (id: string) => {
              visibleReadSamples?: Array<{
                x0Px: number;
                x1Px: number;
                yPx: number;
              }>;
            } | null;
            hitTestReadEvent?: (
              x: number,
              y: number
            ) => {
              trackId: string;
              sourceGenerationKey: string;
              readId: string;
              chrom: string;
              referenceStart: number;
              flag?: number;
              pair?: { readNumber?: 1 | 2 };
              event?: unknown;
              bodyRect: { width: number; height: number };
            } | null;
          };
        }
      ).__webglRenderer;
      const canvas = renderer?.app?.canvas;
      const state = renderer?.getState?.();
      const samples = renderer?.getTrackDiagnostics?.(targetTrackId)?.visibleReadSamples ?? [];
      if (!renderer?.hitTestReadEvent || !canvas || !state) return null;
      const canvasRect = canvas.getBoundingClientRect();
      const scaleX = canvasRect.width / state.width;
      const scaleY = canvasRect.height / state.height;
      for (const sample of samples) {
        const startX = Math.max(0, Math.ceil(Math.min(sample.x0Px, sample.x1Px) + 1));
        const endX = Math.min(state.width, Math.floor(Math.max(sample.x0Px, sample.x1Px) - 1));
        for (let localX = startX; localX <= endX; localX += 2) {
          const hit = renderer.hitTestReadEvent(localX, sample.yPx);
          if (!hit || hit.event !== undefined || hit.flag === undefined) continue;
          const identity = [
            hit.trackId,
            hit.sourceGenerationKey,
            hit.readId,
            hit.chrom,
            hit.referenceStart,
            hit.flag,
            hit.pair?.readNumber ?? '',
          ].join('\x00');
          if (identity === excluded) continue;
          return {
            pageX: canvasRect.left + localX * scaleX,
            pageY: canvasRect.top + sample.yPx * scaleY,
            readId: hit.readId,
            identity,
            bodyWidth: hit.bodyRect.width,
            bodyHeight: hit.bodyRect.height,
          };
        }
      }
      return null;
    },
    { targetTrackId: trackId, excluded: excludeIdentity }
  );
  if (!point)
    throw new Error('Could not resolve a whole-read gesture point in the real pUC19 BAM.');
  return point;
}

async function exerciseReadDetails(page: Page, trackId: string): Promise<void> {
  const first = await findReadGesturePoint(page, trackId);
  await page.mouse.move(first.pageX, first.pageY);

  const tooltip = page.getByTestId('indexed-read-tooltip');
  const hoverHighlight = page.getByTestId('indexed-read-hover-highlight');
  await expect(tooltip).toContainText(first.readId);
  await expect(tooltip).toContainText('MAPQ');
  await expect(hoverHighlight).toBeVisible();
  expect(
    await hoverHighlight.evaluate((element) => Number.parseFloat(getComputedStyle(element).width))
  ).toBeCloseTo(first.bodyWidth, 1);
  expect(
    await hoverHighlight.evaluate((element) => Number.parseFloat(getComputedStyle(element).height))
  ).toBeCloseTo(first.bodyHeight, 1);
  const hoverPresentation = await hoverHighlight.evaluate((element) => ({
    backdropFilter: getComputedStyle(element).backdropFilter,
    boxShadow: getComputedStyle(element).boxShadow,
  }));
  const firstHoverBounds = await hoverHighlight.boundingBox();
  if (!firstHoverBounds) throw new Error('The first read hover markup has no screen bounds.');

  const firstResponsePromise = page.waitForResponse(
    (response) =>
      response.request().method() === 'POST' && response.url().endsWith('/tiles/alignment/read')
  );
  await page.mouse.click(
    firstHoverBounds.x + firstHoverBounds.width / 2,
    firstHoverBounds.y + firstHoverBounds.height / 2
  );
  const firstResponse = await firstResponsePromise;
  expect(firstResponse.status()).toBe(200);
  const firstBody = (await firstResponse.json()) as {
    readId?: string;
    cigar?: string;
    seq?: string;
    baseQualities?: number[];
  };
  expect(firstBody).toMatchObject({ readId: first.readId, cigar: `${READ_LENGTH_BP}M` });
  expect(firstBody.seq).toHaveLength(READ_LENGTH_BP);
  expect(firstBody.baseQualities).toEqual(Array(READ_LENGTH_BP).fill(40));

  const details = page.getByTestId('indexed-read-details');
  const selection = page.getByTestId('indexed-read-selection');
  await expect(details).toContainText(first.readId);
  await expect(selection).toBeVisible();
  await expect(hoverHighlight).toHaveCount(0);
  const selectionPresentation = await selection.evaluate((element) => ({
    backdropFilter: getComputedStyle(element).backdropFilter,
    boxShadow: getComputedStyle(element).boxShadow,
  }));
  expect(selectionPresentation).not.toEqual(hoverPresentation);
  expect(selectionPresentation.boxShadow).not.toBe('none');

  const qualityBases = details.getByTestId('indexed-read-sequence-base');
  await expect(qualityBases).toHaveCount(READ_LENGTH_BP);
  expect(
    await qualityBases.evaluateAll((bases) => bases.map((base) => base.dataset.phred))
  ).toEqual(Array(READ_LENGTH_BP).fill('40'));
  const copyButton = page.getByRole('button', { name: 'Copy all read details' });
  await expect(copyButton).toHaveText('');
  await expect(copyButton).toHaveAttribute('data-copy-state', 'idle');
  const copyButtonBounds = await copyButton.boundingBox();
  expect(copyButtonBounds?.width).toBeLessThanOrEqual(20);
  expect(copyButtonBounds?.height).toBeLessThanOrEqual(20);
  await copyButton.click();
  await expect(copyButton).toHaveAttribute('data-copy-state', 'copied');

  const replacement = await findReadGesturePoint(page, trackId, first.identity);
  await page.mouse.move(replacement.pageX, replacement.pageY);
  await expect(tooltip).toContainText(replacement.readId);
  await expect(hoverHighlight).toBeVisible();
  const replacementHoverBounds = await hoverHighlight.boundingBox();
  if (!replacementHoverBounds)
    throw new Error('The replacement read hover markup has no screen bounds.');
  const replacementResponsePromise = page.waitForResponse(
    (response) =>
      response.request().method() === 'POST' && response.url().endsWith('/tiles/alignment/read')
  );
  await page.mouse.click(
    replacementHoverBounds.x + replacementHoverBounds.width / 2,
    replacementHoverBounds.y + replacementHoverBounds.height / 2
  );
  expect((await replacementResponsePromise).status()).toBe(200);
  await expect(details).toContainText(replacement.readId);
  await expect(details).toHaveCount(1);

  await page.mouse.move(2, 2);
  await expect(tooltip).toHaveCount(0);
  await expect(details).toBeVisible();
  await page.getByRole('button', { name: 'Close read details' }).click();
  await expect(details).toHaveCount(0);
  await expect(selection).toHaveCount(0);
}
function readFastaBases(fastaPath: string): string {
  return readFileSync(fastaPath, 'utf8')
    .split(/\r?\n/u)
    .filter((line) => line.length > 0 && !line.startsWith('>'))
    .join('')
    .replace(/\s/gu, '')
    .toUpperCase();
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

async function readRemotePileupLane(
  page: Page,
  alignmentPath: string,
  target?: string
): Promise<RemotePileupLane | null> {
  return page.evaluate(
    ({ expectedAlignmentPath, expectedTarget }) => {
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
            candidate.dataset.source?.remote?.locator?.alignmentPath === expectedAlignmentPath &&
            (!expectedTarget || candidate.dataset.source.remote.locator.target === expectedTarget)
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
    },
    { expectedAlignmentPath: alignmentPath, expectedTarget: target }
  );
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

test.describe('custom reference import through real BAM pileup', () => {
  test.describe.configure({ retries: 0 });
  test.skip(
    !ENABLED,
    'opt-in: WAYPOINT_CUSTOM_REFERENCE_PILEUP_E2E=1 (native indexer + real sidecar)'
  );
  test.setTimeout(3 * 60_000);

  // eslint-disable-next-line no-empty-pattern
  test('imports one standalone FASTA through the native source picker and reopens its real indexed content', async ({}, testInfo) => {
    const workspace = createTestWorkspace({ name: 'standalone-fasta-reference' });
    const rawReference = createRawReferenceFixture(workspace.dir);
    const sourceBases = readFastaBases(rawReference.fastaPath);
    expect(sourceBases).toHaveLength(PUC19_LENGTH_BP);
    const searchableDna = sourceBases.slice(1_100, 1_130);
    let journey: JourneyApp | null = null;

    try {
      journey = await launchJourneyApp(workspace);
      await installOpenDialogQueue(journey.app, [[rawReference.fastaPath]]);
      await observeReferencePreparationProgress(journey.page);

      await journey.page.getByTestId('reference-picker-open').click();
      const referenceLibrary = journey.page.getByRole('region', {
        name: 'Reference genome library',
      });
      await expect(referenceLibrary).toBeVisible();
      await referenceLibrary.getByTestId('reference-import-custom').click();
      const addReferenceModal = journey.page.getByRole('dialog', { name: 'Add reference' });
      await expect(addReferenceModal).toBeVisible();
      await addReferenceModal.getByTestId('reference-import-browse').click();

      const importError = journey.page.getByTestId('reference-import-error');
      const indexedTab = journey.page.getByTestId('indexed-genome-tab');
      await expect
        .poll(
          async () => {
            if (await indexedTab.isVisible().catch(() => false)) return 'ready';
            if (await importError.isVisible().catch(() => false)) {
              return `error:${(await importError.textContent())?.trim() ?? 'unknown'}`;
            }
            return 'preparing';
          },
          {
            timeout: 120_000,
            intervals: [100, 250, 500],
            message: 'waiting for standalone FASTA preparation to open or fail visibly',
          }
        )
        .toBe('ready');
      await expect(journey.page.getByTestId('indexed-genome-toolbar')).toBeVisible({
        timeout: 60_000,
      });
      expect(await stopAndReadReferencePreparationProgress(journey.page)).toEqual(
        expect.arrayContaining([expect.stringMatching(/Standalone FASTA recognized/i)])
      );
      await expect(journey.page.getByTestId('indexed-genome-identity')).toContainText('pUC19', {
        timeout: 60_000,
      });
      await expect(journey.page.getByTestId('indexed-genome-identity')).toContainText('2,686 bp');
      expect(
        await waitForViewerAlive(journey.page, 60_000),
        'the standalone FASTA never produced a live indexed-genome frame'
      ).toBe(true);

      const findButton = journey.page.getByRole('button', { name: 'Find DNA sequence' });
      await expect(findButton).toBeEnabled();
      await findButton.click();
      await journey.page.getByLabel('Search pattern').fill(searchableDna);
      await expect(journey.page.getByRole('button', { name: 'Next match' })).toBeEnabled({
        timeout: 30_000,
      });
      await expect(journey.page.getByTestId('findbar-aa-result-row').first()).toHaveAttribute(
        'data-match-type',
        'nucleotide'
      );

      await journey.page.getByTestId('reference-picker-open').click();
      await expect(referenceLibrary).toBeVisible();
      const importedReferenceRow = referenceLibrary
        .locator('[data-testid^="reference-local-"]')
        .filter({ hasText: 'pUC19' })
        .first();
      await expect(importedReferenceRow).toBeVisible();
      await expect(importedReferenceRow.getByRole('button', { name: /^Open /u })).toBeEnabled();
      await importedReferenceRow.getByRole('button', { name: /^Open /u }).click();
      await expect(referenceLibrary).not.toBeVisible();
      expect(
        await waitForViewerAlive(journey.page, 30_000),
        'the persisted standalone FASTA row did not reopen through the indexed-genome path'
      ).toBe(true);

      const dialogCalls = await readOpenDialogCalls(journey.app);
      expect(dialogCalls).toHaveLength(1);
      expect(dialogCalls[0]).toMatchObject({
        title: 'Add reference',
        properties: ['openFile', 'openDirectory'],
        returnedPaths: [rawReference.fastaPath],
      });
      expect(snapshotDirectory(rawReference.directory)).toEqual(
        rawReference.initialDirectorySnapshot
      );

      const importedReferences = await journey.page.evaluate(() =>
        window.electronAPI.referenceAssets.listLocal()
      );
      expect(importedReferences).toHaveLength(1);
      const importedReference = importedReferences[0];
      if (!importedReference) throw new Error('The standalone FASTA import was not published.');

      const cacheBeforeRestart = snapshotFileTree(journey.referenceCacheRoot, {
        ignoreReferenceGenerationLeases: true,
      });
      expect(Object.keys(cacheBeforeRestart).length).toBeGreaterThan(0);
      expect(cacheHasPreparedFastaIndex(Object.keys(cacheBeforeRestart))).toBe(true);
      const userData = journey.userData;
      await restoreOpenDialog(journey.app);
      await journey.app.close();
      journey = null;

      const unavailableSourceDirectory = join(workspace.dir, 'standalone-fasta-source-unavailable');
      renameSync(rawReference.directory, unavailableSourceDirectory);
      expect(existsSync(rawReference.directory)).toBe(false);
      expect(snapshotDirectory(unavailableSourceDirectory)).toEqual(
        rawReference.initialDirectorySnapshot
      );

      journey = await launchJourneyApp(workspace, { userData });
      await journey.page.getByTestId('reference-picker-open').click();
      const restartedReferenceLibrary = journey.page.getByRole('region', {
        name: 'Reference genome library',
      });
      await expect(restartedReferenceLibrary).toBeVisible();
      const restartedReferenceRow = restartedReferenceLibrary.getByTestId(
        `reference-local-${importedReference.id}`
      );
      await expect(restartedReferenceRow).toBeVisible();
      await expect(restartedReferenceRow.getByRole('button', { name: /^Open /u })).toBeEnabled();
      await restartedReferenceRow.getByRole('button', { name: /^Open /u }).click();
      await expect(restartedReferenceLibrary).not.toBeVisible();
      await expect(journey.page.getByTestId('indexed-genome-identity')).toContainText('pUC19', {
        timeout: 60_000,
      });
      expect(
        await waitForViewerAlive(journey.page, 60_000),
        'the cached standalone FASTA did not reopen after its original source became unavailable'
      ).toBe(true);
      const restartedFindButton = journey.page.getByRole('button', { name: 'Find DNA sequence' });
      await expect(restartedFindButton).toBeEnabled();
      await restartedFindButton.click();
      await journey.page.getByLabel('Search pattern').fill(searchableDna);
      await expect(journey.page.getByTestId('findbar-aa-result-row').first()).toHaveAttribute(
        'data-match-type',
        'nucleotide',
        { timeout: 30_000 }
      );
      expect(
        snapshotFileTree(journey.referenceCacheRoot, { ignoreReferenceGenerationLeases: true })
      ).toEqual(cacheBeforeRestart);
      expect(existsSync(rawReference.directory)).toBe(false);

      await journey.page.getByRole('button', { name: 'Save view', exact: true }).click();
      await journey.page.getByRole('textbox', { name: 'Track view name' }).fill('Standalone locus');
      await journey.page.getByRole('button', { name: 'Save Track view', exact: true }).click();
      await expect(journey.page.getByRole('textbox', { name: 'Track view name' })).toHaveCount(0);
      await journey.page.getByRole('button', { name: 'Track view actions' }).click();
      await journey.page.getByRole('menuitem', { name: 'Save As…' }).click();
      await journey.page.getByRole('textbox', { name: 'Track view name' }).fill('Standalone copy');
      await journey.page.getByTestId(`track-view-picker-folder-${workspace.dir}`).click();
      await journey.page.getByRole('button', { name: 'Save Track view', exact: true }).click();
      await expect(journey.page.getByTestId('track-view-save-dialog')).toHaveCount(0);
      const savedViews = await journey.page.evaluate(() => window.electronAPI.trackViews.list());
      expect(savedViews.errors).toEqual([]);
      expect(savedViews.views).toHaveLength(2);
      const copy = savedViews.views.find((view) => view.document.name === 'Standalone copy');
      if (!copy) throw new Error('Save As did not create an independent view file.');
      expect(copy.path).toBe(join(workspace.dir, 'Standalone copy.dnaforge-track-view.json'));
      expect(copy.document.portableReference).toMatchObject({
        kind: 'workspace-reference',
        assemblyId: importedReference.id,
      });
      for (let remaining = 0; remaining < 2; remaining += 1) {
        const active = journey.page.locator('[role="tab"][aria-selected="true"]');
        await active.getByRole('button', { name: /^Close /u }).click();
      }
      await installOpenDialogQueue(journey.app, [[copy.path]]);
      await journey.page.getByTestId('reference-picker-open').click();
      await journey.page.getByTestId('reference-picker-open-saved-view').click();
      await expect(journey.page.locator('[role="tab"][aria-selected="true"]')).toContainText(
        'Standalone copy'
      );
      expect(
        await waitForViewerAlive(journey.page, 30_000),
        'the Save As file did not reopen through the native file and recovery path'
      ).toBe(true);
      expect(await readOpenDialogCalls(journey.app)).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            title: 'Open DNAForge genome view',
            returnedPaths: [copy.path],
          }),
        ])
      );
      await journey.page
        .locator('[role="tab"][aria-selected="true"]')
        .getByRole('button', { name: /^Close /u })
        .click();
      await journey.page
        .locator('[data-testid="file-tree-item"]')
        .filter({ hasText: 'Standalone copy.dnaforge-track-view.json' })
        .dblclick();
      await expect(journey.page.locator('[role="tab"][aria-selected="true"]')).toContainText(
        'Standalone copy'
      );
      expect(await waitForViewerAlive(journey.page, 30_000)).toBe(true);

      const receipt = {
        contract: 'dnaforge.custom-reference-user-journey.v1',
        entrance: 'user-supplied-standalone-fasta',
        assemblyId: importedReference.id,
        totalLengthBp: PUC19_LENGTH_BP,
        sourceSha256: rawReference.initialDirectorySnapshot['pUC19.fa'],
        sourceUnavailableBeforeRestart: true,
        storageBoundary: 'electron-userData/reference-assets',
        cacheFileCount: Object.keys(cacheBeforeRestart).length,
        cacheWasByteAndMtimeIdentical: true,
        viewerAliveAfterRestart: true,
        nucleotideSearchMatchedAfterRestart: true,
        saveAsFileReopened: true,
        projectFileReopened: true,
      };
      await testInfo.attach('standalone-fasta-reference-journey.json', {
        body: Buffer.from(`${JSON.stringify(receipt, null, 2)}\n`),
        contentType: 'application/json',
      });
      console.log(`[custom-reference-user-journey] ${JSON.stringify(receipt)}`);
    } finally {
      if (journey) {
        await restoreOpenDialog(journey.app).catch(() => undefined);
        await cleanupWebGLElectron(journey.app, journey.userData);
      }
      workspace.cleanup();
    }
  });

  // eslint-disable-next-line no-empty-pattern
  test('opens raw pUC19 sources and paints an unindexed BAM without mutating either source folder', async ({}, testInfo) => {
    requireRuntimePrerequisites();
    const workspace = createTestWorkspace({
      name: 'custom-reference-pileup',
    });
    const rawReference = createRawReferenceFixture(workspace.dir);
    const rawBam = createUnindexedBamFixture({
      workspaceRoot: workspace.dir,
      directoryName: 'raw-bam-source',
      fileStem: 'pUC19-reads',
      contigs: [{ sourceSeqId: PUC19_CONTIG, lengthBp: PUC19_LENGTH_BP }],
      readContig: PUC19_CONTIG,
      readStartBp: READ_START_BP,
      readCount: READ_COUNT,
      readLengthBp: READ_LENGTH_BP,
    });
    const relocatedBamDirectory = join(workspace.dir, 'relocated-bam-source');
    mkdirSync(relocatedBamDirectory, { recursive: false });
    const relocatedBamPath = join(relocatedBamDirectory, 'pUC19-reads-relocated.bam');
    copyFileSync(rawBam.bamPath, relocatedBamPath);
    const relocatedBamSnapshot = snapshotDirectory(relocatedBamDirectory);
    let journey: JourneyApp | null = null;

    try {
      journey = await launchJourneyApp(workspace);
      const activeJourney = journey;
      const pageErrors: string[] = [];
      const consoleErrors: string[] = [];
      const failedRequests: string[] = [];
      const errorResponses: string[] = [];
      const errorResponseDetails: string[] = [];
      const pendingResponseCaptures: Promise<void>[] = [];
      journey.page.on('pageerror', (error) => pageErrors.push(error.message));
      journey.page.on('console', (message) => {
        const text = message.text();
        if (
          message.type() === 'error' &&
          !/\/tiles\/coverage-corridor-floor.*status of 425 \(Too Early\)/i.test(text)
        ) {
          consoleErrors.push(text);
        }
      });
      journey.page.on('requestfailed', (request) => {
        const reason = request.failure()?.errorText ?? 'unknown failure';
        if (
          /\/(?:genome|tiles|annotation|operations)(?:\/|\?|$)/i.test(request.url()) &&
          !/aborted|cancelled|canceled/i.test(reason)
        ) {
          failedRequests.push(`${reason} ${request.url()}`);
        }
      });
      journey.page.on('response', (response) => {
        if (
          response.status() >= 400 &&
          /\/(?:genome|tiles|annotation|operations)(?:\/|\?|$)/i.test(response.url()) &&
          !(
            response.status() === 425 &&
            /\/tiles\/coverage-corridor-floor(?:\?|$)/i.test(response.url())
          )
        ) {
          errorResponses.push(`${response.status()} ${response.url()}`);
          const capture = response
            .text()
            .then((body) => {
              errorResponseDetails.push(
                `${response.status()} ${response.url()}\n${body.slice(0, 8_000)}`
              );
            })
            .catch((error) => {
              errorResponseDetails.push(
                `${response.status()} ${response.url()}\n<response body unavailable: ${String(error)}>`
              );
            });
          pendingResponseCaptures.push(capture);
        }
      });

      await installOpenDialogQueue(journey.app, [
        [rawReference.directory],
        [rawBam.bamPath],
        [relocatedBamPath],
      ]);

      await expect(journey.page.getByTestId('indexed-genome-tab')).toHaveCount(0);
      await journey.page.getByTestId('reference-picker-open').click();
      const referenceLibrary = journey.page.getByRole('region', {
        name: 'Reference genome library',
      });
      await expect(referenceLibrary).toBeVisible();
      await observeReferencePreparationProgress(journey.page);
      await referenceLibrary.getByTestId('reference-import-custom').click();
      const addReferenceModal = journey.page.getByRole('dialog', { name: 'Add reference' });
      await expect(addReferenceModal).toBeVisible();
      const importStartedAt = Date.now();
      await addReferenceModal.getByTestId('reference-import-browse').click();

      const indexedTab = journey.page.getByTestId('indexed-genome-tab');
      const importError = journey.page.getByTestId('reference-import-error');
      await expect
        .poll(
          async () => {
            if (await indexedTab.isVisible()) return 'ready';
            if (await importError.isVisible()) {
              return `error:${(await importError.textContent())?.trim() ?? 'unknown'}`;
            }
            return 'preparing';
          },
          {
            timeout: 120_000,
            intervals: [100, 250, 500],
            message: 'waiting for custom reference preparation to either open or report an error',
          }
        )
        .toBe('ready');
      await expect(referenceLibrary).not.toBeVisible();
      await expect(importError).toHaveCount(0);
      const progressTexts = await stopAndReadReferencePreparationProgress(journey.page);
      expect(
        progressTexts,
        'the visible preparation status never advanced beyond the initial click'
      ).toEqual(
        expect.arrayContaining([
          expect.stringMatching(
            /Inspecting selected reference source|FASTA and GFF3 folder recognized|Indexing reference/i
          ),
        ])
      );

      await expect(journey.page.getByTestId('indexed-genome-toolbar')).toBeVisible({
        timeout: 60_000,
      });
      const identity = journey.page.getByTestId('indexed-genome-identity');
      await expect(identity).toContainText('pUC19', { timeout: 60_000 });
      await expect(identity).toContainText('2,686 bp');
      await expect(identity).toContainText('Indexed');
      expect(
        await waitForViewerAlive(journey.page, 60_000),
        'the imported pUC19 viewer never produced a live WebGL frame'
      ).toBe(true);
      const importToLiveViewerMs = Date.now() - importStartedAt;
      expect(
        importToLiveViewerMs,
        'a small local reference must become interactively visible within the product budget'
      ).toBeLessThan(INTERACTIVE_IMPORT_BUDGET_MS);
      const cacheFiles = recursiveFileNames(journey.referenceCacheRoot);
      expect(cacheHasPreparedFastaIndex(cacheFiles)).toBe(true);
      expect(cacheHasPreparedBgzfGzipIndex(cacheFiles)).toBe(true);
      expect(cacheFiles.some((path) => path.endsWith('.gff3.gz.tbi'))).toBe(true);
      expect(
        cacheFiles.some((path) => path.endsWith('prepared-reference-definition.v1.json'))
      ).toBe(true);
      expect(cacheFiles.some((path) => path.endsWith('current-reference-assets.v1.json'))).toBe(
        true
      );
      expect(snapshotDirectory(rawReference.directory)).toEqual(
        rawReference.initialDirectorySnapshot
      );

      await journey.page.evaluate(
        ({ targetBamPath, repairBamPath }) => {
          const scope = window as unknown as {
            __e2e119ExposePileupRows?: boolean;
            __dnaforgeExposePileupRows?: boolean;
            __alignedReadLifecyclePhases?: string[];
            __alignedReadPhaseTimes?: Array<{ phase: string; at: number }>;
            __alignedReadRequestLog?: Array<{
              path: string;
              startedAt: number;
              ms: number;
              status: number | string;
            }>;
            __alignedReadLifecycleObserver?: MutationObserver;
            __alignedReadOriginalFetch?: typeof fetch;
            __alignedReadRequestKeys?: string[];
            __alignedReadAllowTransientFailure?: boolean;
            __alignedReadInjectedFailures?: Array<{
              status: 404 | 429;
              url: string;
              bamPath: string;
              requestKey: string;
            }>;
          };
          scope.__e2e119ExposePileupRows = true;
          scope.__dnaforgeExposePileupRows = true;
          scope.__alignedReadLifecycleObserver?.disconnect();
          scope.__alignedReadLifecyclePhases = [];
          scope.__alignedReadPhaseTimes = [];
          scope.__alignedReadRequestLog = [];
          scope.__alignedReadRequestKeys = [];
          scope.__alignedReadAllowTransientFailure = false;
          scope.__alignedReadInjectedFailures = [];
          const originalFetch = window.fetch.bind(window);
          scope.__alignedReadOriginalFetch = originalFetch;
          window.fetch = async (
            input: RequestInfo | URL,
            init?: RequestInit
          ): Promise<Response> => {
            const requestUrl =
              typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
            if (/\/tiles\/alignment\/\d+\/\d+(?:\?|$)/.test(requestUrl)) {
              let bamPath = '';
              try {
                const body = JSON.parse(typeof init?.body === 'string' ? init.body : '{}') as {
                  bamPath?: unknown;
                };
                if (typeof body.bamPath === 'string') bamPath = body.bamPath;
              } catch {}
              const requestKey = `${requestUrl}\n${bamPath}`;
              scope.__alignedReadRequestKeys?.push(requestKey);
              const injectedCount = scope.__alignedReadInjectedFailures?.length ?? 0;
              if (injectedCount === 0 && bamPath === targetBamPath) {
                scope.__alignedReadInjectedFailures?.push({
                  status: 404,
                  url: requestUrl,
                  bamPath,
                  requestKey,
                });
                return new Response(
                  JSON.stringify({
                    detail: 'E2E-2241 deterministic permanent alignment failure',
                  }),
                  {
                    status: 404,
                    headers: { 'Content-Type': 'application/json' },
                  }
                );
              }
              if (
                injectedCount === 1 &&
                scope.__alignedReadAllowTransientFailure &&
                bamPath === repairBamPath
              ) {
                scope.__alignedReadInjectedFailures?.push({
                  status: 429,
                  url: requestUrl,
                  bamPath,
                  requestKey,
                });
                return new Response(
                  JSON.stringify({
                    detail: 'E2E-2241 deterministic one-shot alignment throttle',
                  }),
                  {
                    status: 429,
                    headers: { 'Content-Type': 'application/json' },
                  }
                );
              }
            }
            let path = requestUrl;
            try {
              path = new URL(requestUrl, window.location.href).pathname;
            } catch {}
            const startedAt = Date.now();
            const record = (status: number | string): void => {
              const log = scope.__alignedReadRequestLog;
              if (log && log.length < 500) {
                log.push({ path, startedAt, ms: Date.now() - startedAt, status });
              }
            };
            try {
              const response = await originalFetch(input, init);
              record(response.status);
              return response;
            } catch (error) {
              record(String(error));
              throw error;
            }
          };
          const capture = (): void => {
            const phases = Array.from(
              document.querySelectorAll<HTMLElement>(
                '[data-testid^="aligned-read-gutter-status-"][data-status-phase]'
              )
            ).map((element) => element.dataset.statusPhase ?? '');
            for (const phase of phases) {
              if (phase && scope.__alignedReadLifecyclePhases?.at(-1) !== phase) {
                scope.__alignedReadLifecyclePhases?.push(phase);
                scope.__alignedReadPhaseTimes?.push({ phase, at: Date.now() });
              }
            }
          };
          scope.__alignedReadLifecycleObserver = new MutationObserver(capture);
          scope.__alignedReadLifecycleObserver.observe(document.body, {
            attributes: true,
            attributeFilter: ['data-status-phase'],
            childList: true,
            subtree: true,
            characterData: true,
          });
          capture();
        },
        { targetBamPath: rawBam.bamPath, repairBamPath: relocatedBamPath }
      );

      const addTrack = journey.page.getByTestId('track-gutter-add').first();
      await addTrack.click();
      const bamDialog = journey.page.getByRole('dialog', {
        name: 'Add data',
      });
      await expect(bamDialog).toBeVisible();
      const bamImportStartedAt = Date.now();
      await bamDialog.getByTestId('add-data-files-tab').click();
      await bamDialog.getByTestId('add-data-files-choose').click();
      try {
        await expect(bamDialog.getByTestId('add-bam-track-notice')).toHaveText(
          'Coverage preparation started for pUC19-reads.bam. Follow it in Jobs.',
          {
            timeout: 120_000,
          }
        );
      } catch (error) {
        await testInfo.attach('bam-import-stall-timeline.json', {
          body: Buffer.from(
            `${JSON.stringify(await readBamImportTimeline(journey.page, bamImportStartedAt), null, 2)}\n`
          ),
          contentType: 'application/json',
        });
        throw error;
      }
      const bamChooseToCoverageNoticeMs = Date.now() - bamImportStartedAt;
      const bamImportTimeline = await readBamImportTimeline(journey.page, bamImportStartedAt);

      const dialogCalls = await readOpenDialogCalls(journey.app);
      expect(dialogCalls).toHaveLength(2);
      expect(dialogCalls[0]).toMatchObject({
        title: 'Add reference',
        returnedPaths: [rawReference.directory],
      });
      expect(dialogCalls[0]?.properties).toEqual(['openFile', 'openDirectory']);
      expect(dialogCalls[0]?.filters).toEqual([
        {
          name: 'Reference sequence or NCBI package',
          extensions: ['fa', 'fasta', 'fna', 'ffn', 'frn', 'gz', 'zip'],
        },
      ]);
      expect(dialogCalls[1]?.title).toMatch(/^Add data to pUC19/);
      expect(dialogCalls[1]?.properties).toEqual(
        expect.arrayContaining(['openFile', 'multiSelections'])
      );
      expect(dialogCalls[1]?.returnedPaths).toEqual([rawBam.bamPath]);

      await expect
        .poll(() => readImportedBamLane(activeJourney.page, rawBam.bamPath), {
          timeout: 30_000,
          message: 'waiting for the imported BAM lane contract',
        })
        .not.toBeNull();
      const lane = await readImportedBamLane(activeJourney.page, rawBam.bamPath);
      expect(lane).not.toBeNull();
      if (!lane?.indexPath) {
        throw new Error(`Imported BAM has no managed index: ${JSON.stringify(lane)}`);
      }
      expect(existsSync(lane.indexPath)).toBe(true);
      const managedIndexRoot = join(journey.userData, 'alignment-index-cache');
      const relativeIndexPath = relative(managedIndexRoot, lane.indexPath);
      expect(
        !relativeIndexPath.startsWith('..') && !isAbsolute(relativeIndexPath),
        `${lane.indexPath} must be owned by the isolated app-data index cache`
      ).toBe(true);
      expect(snapshotDirectory(rawBam.directory)).toEqual(rawBam.initialDirectorySnapshot);
      execFileSync(
        'samtools',
        [
          'view',
          '-c',
          '-X',
          rawBam.bamPath,
          lane.indexPath,
          `${PUC19_CONTIG}:${READ_START_BP}-${READ_START_BP + 500}`,
        ],
        { stdio: 'pipe' }
      );
      await bamDialog.getByRole('button', { name: 'Close data picker' }).click();

      const permanentFailure = await activeJourney.page.evaluate(
        () =>
          (
            window as unknown as {
              __alignedReadInjectedFailures?: Array<{
                status: 404 | 429;
                url: string;
                bamPath: string;
                requestKey: string;
              }>;
            }
          ).__alignedReadInjectedFailures?.[0] ?? null
      );
      expect(
        permanentFailure,
        'the real alignment tile path never reached the deterministic 404 seam'
      ).not.toBeNull();
      if (!permanentFailure) {
        throw new Error('The deterministic permanent alignment failure was not injected.');
      }
      const lifecycleStatus = journey.page.getByTestId(
        `aligned-read-gutter-status-${lane.trackId}`
      );
      await expect(lifecycleStatus).toHaveAttribute('data-status-phase', 'blocked', {
        timeout: 10_000,
      });
      const permanentRequestCount = await activeJourney.page.evaluate(
        (requestKey) =>
          (
            (window as unknown as { __alignedReadRequestKeys?: string[] })
              .__alignedReadRequestKeys ?? []
          ).filter((key) => key === requestKey).length,
        permanentFailure.requestKey
      );
      const blockedStateAfterRendererTurnover = await activeJourney.page.evaluate(
        async ({ requestKey, expectedRequestCount, lifecycleTestId }) => {
          const readState = () => ({
            requestCount: (
              (window as unknown as { __alignedReadRequestKeys?: string[] })
                .__alignedReadRequestKeys ?? []
            ).filter((key) => key === requestKey).length,
            phase:
              document
                .querySelector(`[data-testid="${lifecycleTestId}"]`)
                ?.getAttribute('data-status-phase') ?? null,
          });

          let presentedTurns = 0;
          while (presentedTurns < 8) {
            await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
            presentedTurns += 1;
            const current = readState();
            if (current.requestCount !== expectedRequestCount || current.phase !== 'blocked') {
              return { ...current, presentedTurns };
            }
          }
          return { ...readState(), presentedTurns };
        },
        {
          requestKey: permanentFailure.requestKey,
          expectedRequestCount: permanentRequestCount,
          lifecycleTestId: `aligned-read-gutter-status-${lane.trackId}`,
        }
      );
      expect(
        blockedStateAfterRendererTurnover,
        'a permanent source failure must stay blocked until the user asks to retry'
      ).toEqual({
        requestCount: permanentRequestCount,
        phase: 'blocked',
        presentedTurns: 8,
      });
      await activeJourney.page.evaluate(() => {
        (
          window as unknown as { __alignedReadAllowTransientFailure?: boolean }
        ).__alignedReadAllowTransientFailure = true;
      });
      await lifecycleStatus.getByRole('button', { name: /^Repair / }).click();
      const repairNotice = activeJourney.page.getByTestId('aligned-read-repair-notice');
      await expect(repairNotice).toHaveAttribute('data-notice-kind', 'success', {
        timeout: 120_000,
      });
      await expect(repairNotice).toContainText('pUC19-reads.bam');
      await expect
        .poll(() => readImportedBamLane(activeJourney.page, relocatedBamPath), {
          timeout: 30_000,
          message: 'waiting for Repair to atomically adopt the relocated BAM generation',
        })
        .toMatchObject({ trackId: lane.trackId, bamPath: relocatedBamPath });
      const repairedLane = await readImportedBamLane(activeJourney.page, relocatedBamPath);
      expect(repairedLane?.generationKey).not.toBe(lane.generationKey);
      const repairDialogCalls = await readOpenDialogCalls(journey.app);
      expect(repairDialogCalls).toHaveLength(3);
      expect(repairDialogCalls[2]).toMatchObject({
        title: 'Repair pUC19: pUC19-reads.bam',
        properties: ['openFile'],
        returnedPaths: [relocatedBamPath],
      });
      await expect
        .poll(
          () =>
            activeJourney.page.evaluate(
              () =>
                (
                  window as unknown as {
                    __alignedReadInjectedFailures?: Array<{
                      status: 404 | 429;
                      url: string;
                      bamPath: string;
                      requestKey: string;
                    }>;
                  }
                ).__alignedReadInjectedFailures?.[1] ?? null
            ),
          {
            timeout: 10_000,
            intervals: [100, 250, 500],
            message: 'waiting for the repaired source to reach the one-shot 429 seam',
          }
        )
        .not.toBeNull();
      const transientFailure = await activeJourney.page.evaluate(
        () =>
          (
            window as unknown as {
              __alignedReadInjectedFailures?: Array<{
                status: 404 | 429;
                url: string;
                bamPath: string;
                requestKey: string;
              }>;
            }
          ).__alignedReadInjectedFailures?.[1] ?? null
      );
      if (!transientFailure) {
        throw new Error('The deterministic transient alignment failure was not injected.');
      }
      try {
        await expect
          .poll(
            () =>
              activeJourney.page.evaluate(
                (requestKey) =>
                  (
                    (window as unknown as { __alignedReadRequestKeys?: string[] })
                      .__alignedReadRequestKeys ?? []
                  ).filter((key) => key === requestKey).length,
                transientFailure.requestKey
              ),
            {
              timeout: 10_000,
              intervals: [100, 250, 500],
              message:
                'waiting for an automatic retry of the identical failed tile without a viewport gesture',
            }
          )
          .toBeGreaterThanOrEqual(2);
      } catch (error) {
        const lifecycleDiagnostics = await activeJourney.page.evaluate((trackId) => {
          const runtime = window as unknown as {
            __alignedReadLifecyclePhases?: string[];
            __alignedReadLifecycleDebugEvents?: unknown[];
            __alignedReadRequestKeys?: string[];
          };
          const status = document.querySelector<HTMLElement>(
            `[data-testid="aligned-read-gutter-status-${trackId}"]`
          );
          return {
            phase: status?.dataset.statusPhase ?? null,
            text: status?.textContent?.replace(/\s+/g, ' ').trim() ?? null,
            history: [...(runtime.__alignedReadLifecyclePhases ?? [])],
            events: [...(runtime.__alignedReadLifecycleDebugEvents ?? [])],
            requests: [...(runtime.__alignedReadRequestKeys ?? [])],
          };
        }, lane.trackId);
        throw new Error(
          `${String(error)}\nLifecycle: ${JSON.stringify(lifecycleDiagnostics)}\n` +
            `Error responses: ${JSON.stringify(errorResponses)}\n` +
            `Error details: ${JSON.stringify(errorResponseDetails)}`
        );
      }
      await expect
        .poll(
          () =>
            activeJourney.page.evaluate(() => [
              ...((window as unknown as { __alignedReadLifecyclePhases?: string[] })
                .__alignedReadLifecyclePhases ?? []),
            ]),
          {
            timeout: 30_000,
            message: 'waiting for the visible aligned-read lifecycle to recover and present',
          }
        )
        .toEqual(expect.arrayContaining(['recovering', 'ready']));
      const recoveryEvents = await activeJourney.page.evaluate(() => [
        ...((window as unknown as { __alignedReadLifecycleDebugEvents?: unknown[] })
          .__alignedReadLifecycleDebugEvents ?? []),
      ]);
      expect(recoveryEvents).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            classification: 'permanent',
          }),
          expect.objectContaining({
            reason: 'queue-full',
            classification: 'transient',
          }),
        ])
      );
      await expect(lifecycleStatus).toHaveAttribute('data-status-phase', 'ready');
      await expect(lifecycleStatus).toHaveText('Reads');
      await expect
        .poll(
          async () =>
            isPositiveCoverageAndExactReads(
              await readPileupTruth(activeJourney.page, lane.trackId),
              READ_COUNT
            ),
          {
            timeout: 30_000,
            intervals: [100, 250, 500],
            message:
              'waiting for the automatically recovered tile to become a presented read pileup',
          }
        )
        .toBe(true);

      await journey.page.getByTestId('indexed-genome-visible-viewer').scrollIntoViewIfNeeded();
      await frameReadLocus(journey.page);

      let lastTruth: PileupTruth | null = null;
      await expect
        .poll(
          async () => {
            const unexpectedAlignmentErrors = errorResponses.filter((entry) =>
              entry.includes('/tiles/alignment/')
            );
            if (unexpectedAlignmentErrors.length > 0) {
              await Promise.allSettled(pendingResponseCaptures);
              throw new Error(
                `alignment tile failed before pileup presentation: ${JSON.stringify(errorResponseDetails)}`
              );
            }
            lastTruth = await readPileupTruth(activeJourney.page, lane.trackId);
            return isPositiveCoverageAndExactReads(lastTruth, READ_COUNT);
          },
          {
            timeout: 90_000,
            intervals: [250, 500, 1_000],
            message: 'waiting for positive coverage and the exact pUC19 read mesh in one track',
          }
        )
        .toBe(true);
      if (!lastTruth) {
        throw new Error('Pileup diagnostics never became available.');
      }
      expect(lastTruth.coverageSignalMaxDepth).toBeGreaterThan(0);
      expect(lastTruth.coverageSignalNonzeroBinCount).toBeGreaterThan(0);
      expect(lastTruth.rowsMeshRecordCount).toBe(READ_COUNT);
      expect(lastTruth.rowsMeshVisible).toBe(true);
      const bamToVisiblePileupMs = Date.now() - bamImportStartedAt;

      await testInfo.attach('custom-reference-pileup-timings.json', {
        body: Buffer.from(
          `${JSON.stringify(
            {
              importToLiveViewerMs,
              bamChooseToCoverageNoticeMs,
              bamToVisiblePileupMs,
              bamImportTimeline,
            },
            null,
            2
          )}\n`
        ),
        contentType: 'application/json',
      });
      expect(
        bamToVisiblePileupMs,
        'a small unindexed BAM must reach a visible pileup within the product budget'
      ).toBeLessThan(BAM_TO_VISIBLE_PILEUP_BUDGET_MS);
      await exerciseReadDetails(activeJourney.page, lane.trackId);

      const recoveryEventCount = recoveryEvents.length;
      await frameAssemblyLocus(journey.page, { start: 1_800, end: 2_200 });
      await expect(lifecycleStatus).toHaveAttribute('data-status-phase', 'ready', {
        timeout: 30_000,
      });
      try {
        await expect(lifecycleStatus).toHaveText('No reads here', { timeout: 10_000 });
      } catch (error) {
        const emptyDiagnostics = await activeJourney.page.evaluate((trackId) => {
          const runtime = window as unknown as {
            __test?: {
              workspaceViewer?: {
                getLastViewportRange?: () => unknown;
              };
            };
            __tileEngineDebug?: () => Record<string, unknown>;
            __tileEngineFeed?: unknown;
            __webglStateSnapshot?: () => unknown;
            __alignedReadLifecyclePhases?: string[];
            __alignedReadRequestKeys?: string[];
          };
          const driver = runtime.__tileEngineDebug?.()?.[trackId] as
            | {
                ownerPresentation?: unknown;
                readComposition?: unknown;
                coverageComposition?: unknown;
                alignedReadLifecycle?: unknown;
              }
            | undefined;
          const feed = runtime.__tileEngineFeed as
            | {
                trackId?: unknown;
                ownerPresentationKind?: unknown;
                lifecyclePresentationAccepted?: unknown;
                currentRange?: unknown;
                feedViewRange?: unknown;
              }
            | undefined;
          const webgl = runtime.__webglStateSnapshot?.() as
            | {
                visible?: unknown;
                frameCount?: unknown;
                frameCircuit?: unknown;
              }
            | undefined;
          return {
            viewport: runtime.__test?.workspaceViewer?.getLastViewportRange?.() ?? null,
            driver: driver
              ? {
                  ownerPresentation: driver.ownerPresentation ?? null,
                  readComposition: driver.readComposition ?? null,
                  coverageComposition: driver.coverageComposition ?? null,
                  alignedReadLifecycle: driver.alignedReadLifecycle ?? null,
                }
              : null,
            feed: feed
              ? {
                  trackId: feed.trackId ?? null,
                  ownerPresentationKind: feed.ownerPresentationKind ?? null,
                  lifecyclePresentationAccepted: feed.lifecyclePresentationAccepted ?? null,
                  currentRange: feed.currentRange ?? null,
                  feedViewRange: feed.feedViewRange ?? null,
                }
              : null,
            webgl: webgl
              ? {
                  visible: webgl.visible ?? null,
                  frameCount: webgl.frameCount ?? null,
                  frameCircuit: webgl.frameCircuit ?? null,
                }
              : null,
            lifecycle: [...(runtime.__alignedReadLifecyclePhases ?? [])],
            requests: [...(runtime.__alignedReadRequestKeys ?? [])],
          };
        }, lane.trackId);
        throw new Error(
          `${String(error)}\nEmpty-locus diagnostics: ${JSON.stringify(emptyDiagnostics)}`
        );
      }
      let emptyTruth: PileupTruth | null = null;
      try {
        await expect
          .poll(
            async () => {
              emptyTruth = await readPileupTruth(activeJourney.page, lane.trackId);
              return (
                emptyTruth.driverVisiblePayloadRecordCount === 0 &&
                emptyTruth.visibleReadSampleCount === 0 &&
                emptyTruth.coverageSignalMaxDepth === 0 &&
                emptyTruth.coverageSignalNonzeroBinCount === 0
              );
            },
            {
              timeout: 30_000,
              intervals: [100, 250, 500],
              message: 'waiting for a successful zero-read tile band to present as empty',
            }
          )
          .toBe(true);
      } catch (error) {
        const webgl = await activeJourney.page.evaluate(() => {
          const snapshot = (
            window as unknown as {
              __webglStateSnapshot?: () => {
                instances?: Array<{
                  instanceId?: unknown;
                  visible?: unknown;
                  frameCount?: unknown;
                  msSinceLastFrame?: unknown;
                  frameCircuit?: unknown;
                  state?: { viewportRange?: unknown };
                  app?: { alive?: unknown };
                }>;
              };
            }
          ).__webglStateSnapshot?.();
          return (snapshot?.instances ?? []).map((instance) => ({
            instanceId: instance.instanceId ?? null,
            visible: instance.visible ?? null,
            frameCount: instance.frameCount ?? null,
            msSinceLastFrame: instance.msSinceLastFrame ?? null,
            frameCircuit: instance.frameCircuit ?? null,
            viewportRange: instance.state?.viewportRange ?? null,
            appAlive: instance.app?.alive ?? null,
          }));
        });
        const emptySummary = emptyTruth
          ? {
              driverVisiblePayloadRecordCount: emptyTruth.driverVisiblePayloadRecordCount,
              visibleReadSampleCount: emptyTruth.visibleReadSampleCount,
              coverageSignalMaxDepth: emptyTruth.coverageSignalMaxDepth,
              coverageSignalNonzeroBinCount: emptyTruth.coverageSignalNonzeroBinCount,
              rowsMeshRecordCount: emptyTruth.rowsMeshRecordCount,
              publishedFeed: emptyTruth.forensics.publishedFeed ?? null,
              lastFeed: emptyTruth.forensics.lastFeed ?? null,
            }
          : null;
        throw new Error(
          `${String(error)}\nEmpty-pileup truth: ${JSON.stringify(emptySummary)}\nWebGL: ${JSON.stringify(webgl)}`
        );
      }
      const finalLifecycleEvents = await activeJourney.page.evaluate(() => [
        ...((window as unknown as { __alignedReadLifecycleDebugEvents?: unknown[] })
          .__alignedReadLifecycleDebugEvents ?? []),
      ]);
      expect(
        finalLifecycleEvents,
        'a valid zero-read response must not create a recovery episode'
      ).toHaveLength(recoveryEventCount);

      await frameReadLocus(journey.page);
      await expect(journey.page.getByRole('textbox', { name: 'Track view name' })).toHaveCount(0);
      await journey.page.getByRole('button', { name: 'Save view', exact: true }).click();
      await journey.page.getByRole('textbox', { name: 'Track view name' }).fill('pUC19 reads');
      await journey.page.getByRole('button', { name: 'Save Track view', exact: true }).click();
      await expect(journey.page.locator('[role="tab"][aria-selected="true"]')).toContainText(
        'pUC19 reads'
      );
      await expect(journey.page.getByRole('textbox', { name: 'Track view name' })).toHaveCount(0);
      const savedViews = await journey.page.evaluate(() => window.electronAPI.trackViews.list());
      expect(savedViews.errors).toEqual([]);
      expect(savedViews.views).toHaveLength(1);
      const savedView = savedViews.views[0];
      expect(savedView.document.reference.assemblyId).toMatch(/^local-[a-f0-9]{24}$/u);
      expect(savedView.document.bamTracks).toHaveLength(1);
      expect(savedView.document.bamTracks[0].source.bamPath).toBe(relocatedBamPath);
      expect(savedView.document.bamTracks[0].trackId).toBe(lane.trackId);
      const closingTab = journey.page
        .locator('[role="tab"][aria-selected="true"]')
        .filter({ hasText: 'pUC19 reads' });
      await closingTab.getByRole('button', { name: /^Close /u }).click();
      const closeConfirmation = journey.page.getByRole('dialog', {
        name: 'Do you want to save changes?',
      });
      await expect
        .poll(
          async () => (await closeConfirmation.isVisible()) || !(await closingTab.isVisible()),
          { message: 'closing the source view must either ask for confirmation or remove the tab' }
        )
        .toBe(true);
      if (await closeConfirmation.isVisible()) {
        await closeConfirmation.getByRole('button', { name: "Don't Save", exact: true }).click();
      }
      await expect(closeConfirmation).toHaveCount(0);
      await expect(closingTab).toHaveCount(0);
      if (!(await referenceLibrary.isVisible())) {
        await journey.page.getByTestId('reference-picker-open').click();
      }
      await expect(referenceLibrary).toBeVisible();
      const importedReferenceRow = referenceLibrary
        .locator('[data-testid^="reference-local-"]')
        .filter({ hasText: 'pUC19' })
        .first();
      await expect(importedReferenceRow).toBeVisible();
      await expect(importedReferenceRow.getByRole('button', { name: /^Open /u })).toBeEnabled();
      await referenceLibrary.getByTestId(`saved-track-view-${savedView.document.id}`).click();
      await expect(journey.page.locator('[role="tab"][aria-selected="true"]')).toContainText(
        'pUC19 reads'
      );
      await expect(journey.page.getByRole('textbox', { name: 'Track view name' })).toHaveCount(0);
      await expect
        .poll(
          async () =>
            isPositiveCoverageAndExactReads(
              await readPileupTruth(activeJourney.page, lane.trackId),
              READ_COUNT
            ),
          {
            timeout: 30_000,
            message: 'saved custom-reference view must restore the exact BAM read mesh',
          }
        )
        .toBe(true);

      expect(snapshotDirectory(rawReference.directory)).toEqual(
        rawReference.initialDirectorySnapshot
      );
      expect(snapshotDirectory(rawBam.directory)).toEqual(rawBam.initialDirectorySnapshot);
      expect(snapshotDirectory(relocatedBamDirectory)).toEqual(relocatedBamSnapshot);
      expect(pageErrors, 'uncaught renderer errors').toEqual([]);
      expect(failedRequests, 'failed indexed-view requests').toEqual([]);
      expect(
        errorResponses,
        'indexed-view HTTP errors outside the intercepted deterministic fault'
      ).toEqual([]);
      expect(
        consoleErrors.filter((line) =>
          /reference|assembly|annotation|genome|index|tile|bam|pileup|coverage|couldn.t open|required compiled/i.test(
            line
          )
        ),
        'relevant renderer console errors'
      ).toEqual([]);
    } finally {
      if (journey) {
        await restoreOpenDialog(journey.app).catch(() => undefined);
        await cleanupWebGLElectron(journey.app, journey.userData);
      }
      workspace.cleanup();
    }
  });

  // eslint-disable-next-line no-empty-pattern
  test('tests, browses, restores, repairs, and hands off external authentication through the SSH process boundary', async ({}) => {
    test.setTimeout(4 * 60_000);
    requireRuntimePrerequisites();
    const unintendedSidecarIndex = join(API_DIR, 'alignment.bam.bai');
    expect(existsSync(unintendedSidecarIndex)).toBe(false);
    const workspace = createTestWorkspace({ name: 'remote-ssh-pileup' });
    const rawReference = createRawReferenceFixture(workspace.dir);
    const remoteBam = createUnindexedBamFixture({
      workspaceRoot: workspace.dir,
      directoryName: 'remote-cluster-data',
      fileStem: 'pUC19-remote',
      contigs: [{ sourceSeqId: PUC19_CONTIG, lengthBp: PUC19_LENGTH_BP }],
      readContig: PUC19_CONTIG,
      readStartBp: READ_START_BP,
      readCount: READ_COUNT,
      readLengthBp: READ_LENGTH_BP,
    });
    const remoteIndexPath = `${remoteBam.bamPath}.bai`;
    execFileSync('samtools', ['index', '-b', remoteBam.bamPath, remoteIndexPath], {
      stdio: 'pipe',
    });
    expect(existsSync(remoteIndexPath)).toBe(true);
    const fakeSsh = createFakeSshBoundary(workspace.dir);
    let journey: JourneyApp | null = null;

    try {
      journey = await launchJourneyApp(workspace, {
        envOverrides: {
          DNAFORGE_SSH_PATH: fakeSsh.executablePath,
          DNAFORGE_FAKE_SSH_BRIDGE: fakeSsh.bridgePath,
          DNAFORGE_FAKE_SSH_LOG: fakeSsh.logPath,
          DNAFORGE_FAKE_SSH_FAIL_MARKER: fakeSsh.failureMarkerPath,
        },
      });
      const activeJourney = journey;
      const pageErrors: string[] = [];
      journey.page.on('pageerror', (error) => pageErrors.push(error.message));
      await installOpenDialogQueue(journey.app, [[rawReference.directory]]);

      await journey.page.getByTestId('reference-picker-open').click();
      const referenceLibrary = journey.page.getByRole('region', {
        name: 'Reference genome library',
      });
      await expect(referenceLibrary).toBeVisible();
      await referenceLibrary.getByTestId('reference-import-custom').click();
      const addReferenceModal = journey.page.getByRole('dialog', { name: 'Add reference' });
      await expect(addReferenceModal).toBeVisible();
      await addReferenceModal.getByTestId('reference-import-browse').click();
      const indexedTab = journey.page.getByTestId('indexed-genome-tab');
      const importError = journey.page.getByTestId('reference-import-error');
      await expect
        .poll(
          async () => {
            if (await indexedTab.isVisible().catch(() => false)) return 'ready';
            if (await importError.isVisible().catch(() => false)) {
              return `error:${(await importError.textContent())?.trim() ?? 'unknown'}`;
            }
            return 'preparing';
          },
          {
            timeout: 120_000,
            intervals: [100, 250, 500],
            message: 'waiting for the pUC19 reference needed by the remote BAM journey',
          }
        )
        .toBe('ready');
      await expect(journey.page.getByTestId('indexed-genome-identity')).toContainText('pUC19', {
        timeout: 60_000,
      });
      expect(await waitForViewerAlive(journey.page, 60_000)).toBe(true);
      await journey.page.evaluate(() => {
        (window as unknown as { __e2e119ExposePileupRows?: boolean }).__e2e119ExposePileupRows =
          true;
      });

      await journey.page.getByTestId('track-gutter-add').first().click();
      let dataDialog = journey.page.getByRole('dialog', { name: 'Add data' });
      await expect(dataDialog).toBeVisible();
      await dataDialog.getByRole('tab', { name: 'Remote cluster' }).click();
      await dataDialog.getByRole('textbox', { name: 'SSH target' }).fill('python-unavailable-hpc');
      const copiedCommand = 'ssh "python-unavailable-hpc"';
      const clipboardBefore = await journey.app.evaluate(({ clipboard }) => clipboard.readText());
      try {
        await dataDialog.getByText('Ordinary SSH command', { exact: true }).click();
        await dataDialog.getByRole('button', { name: 'Copy SSH command' }).click();
        await expect(dataDialog.getByRole('status')).toContainText('SSH command copied');
        await expect
          .poll(() =>
            activeJourney.app.evaluate(
              async ({ clipboard }, expected) => (await clipboard.readText()) === expected,
              copiedCommand
            )
          )
          .toBe(true);
        expect(existsSync(fakeSsh.logPath), 'copying must not launch an SSH process').toBe(false);
      } finally {
        await journey.app.evaluate(
          async ({ clipboard }, { previous, expected }) => {
            if ((await clipboard.readText()) === expected) await clipboard.writeText(previous);
          },
          { previous: clipboardBefore, expected: copiedCommand }
        );
      }
      await dataDialog.getByRole('button', { name: 'Connect file browser', exact: true }).click();
      await expect(dataDialog.getByRole('alert')).toContainText('does not provide Python 3');
      await expect(dataDialog.getByRole('button', { name: 'Copy SSH command' })).toBeEnabled();
      await expect(dataDialog.getByTestId('remote-directory-browser')).toHaveCount(0);
      await expect(
        dataDialog.getByRole('status').filter({ hasText: 'File access verified' })
      ).toHaveCount(0);
      await dataDialog.getByRole('textbox', { name: 'SSH target' }).fill('forward-denied-hpc');
      await dataDialog.getByRole('button', { name: 'Connect file browser', exact: true }).click();
      await expect(dataDialog.getByRole('alert')).toContainText('forward');
      await expect(dataDialog.getByRole('button', { name: 'Copy SSH command' })).toBeEnabled();
      const deniedForwardProcess = readFakeSshProcesses(fakeSsh.logPath, 'forward-denied-hpc')[0];
      await expect.poll(() => fakeSshProcessHasExited(deniedForwardProcess.pid)).toBe(true);
      await expect(dataDialog.getByTestId('remote-directory-browser')).toHaveCount(0);
      await dataDialog.getByRole('textbox', { name: 'SSH target' }).fill('silent-hpc');
      await dataDialog
        .getByRole('textbox', { name: 'Remote alignment path' })
        .fill(remoteBam.bamPath);
      await dataDialog.getByRole('button', { name: 'Connect file browser', exact: true }).click();
      await expect
        .poll(() =>
          existsSync(fakeSsh.logPath)
            ? readFakeSshProcesses(fakeSsh.logPath, 'silent-hpc').length
            : 0
        )
        .toBe(1);
      const silentTest = readFakeSshProcesses(fakeSsh.logPath, 'silent-hpc')[0];
      const silentControl = / -S ([^ ]+) -o ControlMaster=yes/u.exec(silentTest.args)?.[1];
      expect(silentControl).toBeDefined();
      expect(existsSync(dirname(silentControl!))).toBe(true);
      await expect(dataDialog.getByRole('button', { name: 'Connect and attach' })).toBeDisabled();
      await dataDialog.getByRole('button', { name: 'Cancel file browser connection' }).click();
      await expect(dataDialog.getByRole('status')).toContainText(
        'File browser connection cancelled.'
      );
      await expect.poll(() => fakeSshProcessHasExited(silentTest.pid)).toBe(true);
      await expect.poll(() => existsSync(dirname(silentControl!))).toBe(false);
      await expect(dataDialog.getByTestId('remote-directory-browser')).toHaveCount(0);
      await expect(dataDialog.getByRole('textbox', { name: 'Remote alignment path' })).toHaveValue(
        remoteBam.bamPath
      );

      await dataDialog.getByRole('button', { name: 'Connect and attach' }).click();
      await expect.poll(() => readFakeSshProcesses(fakeSsh.logPath, 'silent-hpc').length).toBe(2);
      const silentAttach = readFakeSshProcesses(fakeSsh.logPath, 'silent-hpc')[1];
      await expect(dataDialog.getByRole('textbox', { name: 'SSH target' })).toBeDisabled();
      await dataDialog.getByRole('button', { name: 'Cancel connection', exact: true }).click();
      await expect(dataDialog.getByTestId('add-bam-track-notice')).toContainText('cancelled');
      await expect.poll(() => fakeSshProcessHasExited(silentAttach.pid)).toBe(true);
      expect(await countRemotePileupLanes(journey.page)).toBe(0);
      await expect(
        dataDialog.getByRole('button', { name: 'Connect file browser', exact: true })
      ).toBeEnabled();
      await expect(dataDialog.getByRole('textbox', { name: 'Remote alignment path' })).toHaveValue(
        remoteBam.bamPath
      );

      await dataDialog.getByRole('textbox', { name: 'SSH target' }).fill('fake-hpc');
      await dataDialog.getByRole('button', { name: 'Connect file browser', exact: true }).click();
      await expect(dataDialog.getByRole('status')).toContainText(
        'SSH forwarding and Python 3 were verified'
      );
      await expect(
        dataDialog.getByRole('button', { name: 'Connect file browser', exact: true })
      ).toBeEnabled();
      const namedEndpoint = (
        await journey.page.evaluate(() => window.electronAPI.remoteGenomics.listEndpoints())
      ).find((endpoint) => endpoint.target === 'fake-hpc');
      if (!namedEndpoint) throw new Error('The tested fake-hpc endpoint was not recorded.');
      await dataDialog.getByRole('button', { name: 'Rename fake-hpc', exact: true }).click();
      await dataDialog.getByRole('textbox', { name: 'Connection name' }).fill('Lab cluster µ');
      await dataDialog.getByRole('button', { name: 'Save connection name', exact: true }).click();
      await expect(
        dataDialog.getByRole('button', { name: 'Lab cluster µ fake-hpc', exact: true })
      ).toBeVisible();
      await dataDialog
        .getByRole('textbox', { name: 'Remote directory' })
        .fill(dirname(remoteBam.bamPath));
      await dataDialog.getByRole('button', { name: 'Open folder', exact: true }).click();
      await dataDialog.getByRole('button', { name: 'Use alignment pUC19-remote.bam' }).click();
      await dataDialog.getByRole('button', { name: 'Use index pUC19-remote.bam.bai' }).click();
      await expect(dataDialog.getByRole('textbox', { name: 'Remote alignment path' })).toHaveValue(
        remoteBam.bamPath
      );
      await expect(dataDialog.getByRole('textbox', { name: 'Remote index path' })).toHaveValue(
        remoteIndexPath
      );
      await dataDialog.getByRole('button', { name: 'Connect and attach' }).click();
      await expect(dataDialog.getByTestId('add-bam-track-notice')).toContainText(
        'Streaming pUC19-remote.bam from Lab cluster µ',
        { timeout: 60_000 }
      );
      await expect
        .poll(
          async () =>
            (await readRemotePileupLane(activeJourney.page, remoteBam.bamPath))?.sessionId ?? null,
          {
            timeout: 30_000,
            message: 'waiting for an admitted SSH lease on the BAM lane',
          }
        )
        .not.toBeNull();
      const firstLane = await readRemotePileupLane(activeJourney.page, remoteBam.bamPath);
      if (!firstLane?.sessionId) {
        throw new Error(`Remote BAM lane has no live SSH session: ${JSON.stringify(firstLane)}`);
      }
      expect(firstLane.bamUrl).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/v1\//u);
      expect(isAbsolute(firstLane.indexPath)).toBe(true);
      expect(firstLane.indexPath).not.toMatch(/^https?:/u);
      expect(existsSync(firstLane.indexPath)).toBe(true);
      const firstSshInvocation = readFakeSshProcesses(fakeSsh.logPath, 'fake-hpc')[0].args;
      expect(firstSshInvocation).toMatch(
        /^-T -o BatchMode=yes -o ExitOnForwardFailure=yes -o ServerAliveInterval=15 -o ServerAliveCountMax=2 -o ClearAllForwardings=yes -S \/tmp\/dfs-ctrl-[^ /]+\/control -o ControlMaster=yes -o ControlPersist=no fake-hpc python3 -u -$/u
      );
      expect(readFakeSshForwards(fakeSsh.logPath, 'fake-hpc')).toHaveLength(2);
      expect(firstLane.locator).toMatchObject({
        contract: 'remote-alignment-locator.v1',
        target: 'fake-hpc',
        alignmentPath: remoteBam.bamPath,
        indexPath: remoteIndexPath,
      });
      await dataDialog.getByRole('button', { name: 'Disconnect file browser' }).click();
      await expect(dataDialog.getByTestId('remote-directory-browser')).toHaveCount(0);
      expect(await readRemotePileupLane(journey.page, remoteBam.bamPath)).toEqual(firstLane);
      expect(
        fakeSshProcessHasExited(readFakeSshProcesses(fakeSsh.logPath, 'fake-hpc')[0].pid),
        'the attached track still owns the shared master'
      ).toBe(false);
      await dataDialog.getByRole('button', { name: 'Close data picker' }).click();
      await frameReadLocus(journey.page);
      await expect
        .poll(
          async () =>
            isPositiveCoverageAndExactReads(
              await readPileupTruth(activeJourney.page, firstLane.trackId),
              READ_COUNT
            ),
          {
            timeout: 90_000,
            intervals: [250, 500, 1_000],
            message: 'waiting for the SSH-streamed BAM to paint its exact read pileup',
          }
        )
        .toBe(true);

      await journey.page.getByTestId('track-gutter-add').first().click();
      dataDialog = journey.page.getByRole('dialog', { name: 'Add data' });
      await dataDialog.getByRole('tab', { name: 'Remote cluster' }).click();
      await dataDialog.getByRole('button', { name: 'Rename Lab cluster µ', exact: true }).click();
      await dataDialog.getByRole('textbox', { name: 'Connection name' }).fill('Reads archive µ');
      await dataDialog.getByRole('button', { name: 'Save connection name', exact: true }).click();
      await dataDialog
        .getByRole('button', { name: 'Reads archive µ fake-hpc', exact: true })
        .click();
      await dataDialog.getByRole('button', { name: 'Connect file browser', exact: true }).click();
      await expect(
        dataDialog.getByRole('button', { name: 'Connect file browser', exact: true })
      ).toBeEnabled();
      await dataDialog
        .getByRole('textbox', { name: 'Remote alignment path' })
        .fill(remoteBam.bamPath);
      await dataDialog.getByRole('textbox', { name: 'Remote index path' }).fill(remoteIndexPath);
      await dataDialog.getByRole('button', { name: 'Connect and attach' }).click();
      await expect(dataDialog.getByTestId('add-bam-track-notice')).toContainText(
        'already attached'
      );
      const retainedProfile = (
        await journey.page.evaluate(() => window.electronAPI.remoteGenomics.listEndpoints())
      ).find((endpoint) => endpoint.target === 'fake-hpc');
      expect(retainedProfile).toMatchObject({
        endpointId: namedEndpoint.endpointId,
        target: 'fake-hpc',
        displayName: 'Reads archive µ',
      });
      expect(await readRemotePileupLane(journey.page, remoteBam.bamPath)).toEqual(firstLane);
      expect(await countRemotePileupLanes(journey.page)).toBe(1);
      await dataDialog.getByRole('button', { name: 'Forget Reads archive µ', exact: true }).click();
      await dataDialog.getByRole('button', { name: 'Keep recent connection', exact: true }).click();
      await expect(
        dataDialog.getByRole('button', { name: 'Reads archive µ fake-hpc', exact: true })
      ).toBeVisible();
      await dataDialog.getByRole('button', { name: 'Forget Reads archive µ', exact: true }).click();
      await dataDialog
        .getByRole('button', { name: 'Forget recent connection', exact: true })
        .click();
      await expect(
        dataDialog.getByRole('button', { name: 'Reads archive µ fake-hpc', exact: true })
      ).toHaveCount(0);
      expect(
        (await journey.page.evaluate(() => window.electronAPI.remoteGenomics.listEndpoints())).some(
          (endpoint) => endpoint.target === 'fake-hpc'
        )
      ).toBe(false);
      expect(await readRemotePileupLane(journey.page, remoteBam.bamPath)).toEqual(firstLane);
      expect(existsSync(firstLane.indexPath)).toBe(true);
      const browserProcess = readFakeSshProcesses(fakeSsh.logPath, 'fake-hpc').at(-1);
      if (!browserProcess) throw new Error('The file browser did not start an owned SSH process.');
      const browserControl = / -S ([^ ]+) -o ControlMaster=yes/u.exec(browserProcess.args)?.[1];
      if (!browserControl) throw new Error('The file browser did not own an OpenSSH control path.');
      await dataDialog.getByRole('button', { name: 'Disconnect file browser' }).click();
      await expect(
        dataDialog.getByRole('status').filter({ hasText: 'File browser disconnected' })
      ).toBeVisible();
      await expect(dataDialog.getByTestId('remote-directory-browser')).toHaveCount(0);
      await expect.poll(() => fakeSshProcessHasExited(browserProcess.pid)).toBe(true);
      await expect.poll(() => existsSync(dirname(browserControl))).toBe(false);
      await expect(dataDialog.getByRole('textbox', { name: 'Remote alignment path' })).toHaveValue(
        remoteBam.bamPath
      );
      await expect(dataDialog.getByRole('textbox', { name: 'Remote index path' })).toHaveValue(
        remoteIndexPath
      );
      expect(await readRemotePileupLane(journey.page, remoteBam.bamPath)).toEqual(firstLane);
      expect(existsSync(firstLane.indexPath)).toBe(true);
      await dataDialog.getByRole('button', { name: 'Close data picker' }).click();
      await frameReadLocus(journey.page);
      await expect
        .poll(async () =>
          isPositiveCoverageAndExactReads(
            await readPileupTruth(activeJourney.page, firstLane.trackId),
            READ_COUNT
          )
        )
        .toBe(true);

      await journey.page.getByRole('button', { name: 'Save view', exact: true }).click();
      await journey.page
        .getByRole('textbox', { name: 'Track view name' })
        .fill('Remote pUC19 reads');
      await journey.page.getByRole('button', { name: 'Save Track view', exact: true }).click();
      await expect(journey.page.getByRole('textbox', { name: 'Track view name' })).toHaveCount(0);
      const savedViews = await journey.page.evaluate(() => window.electronAPI.trackViews.list());
      expect(savedViews.errors).toEqual([]);
      expect(savedViews.views).toHaveLength(1);
      const savedView = savedViews.views[0];
      const savedBam = savedView.document.bamTracks[0];
      expect(savedBam.source).toMatchObject({
        bamPath: remoteBam.bamPath,
        indexPath: remoteIndexPath,
        remote: {
          contract: 'remote-alignment-locator.v1',
          target: 'fake-hpc',
          alignmentPath: remoteBam.bamPath,
          indexPath: remoteIndexPath,
        },
      });
      const serializedView = JSON.stringify(savedView.document);
      expect(serializedView).not.toContain('127.0.0.1');
      expect(serializedView).not.toContain('sessionId');
      expect(serializedView).not.toContain('dnaforge-remote-range.v1');

      const closingTab = journey.page
        .locator('[role="tab"][aria-selected="true"]')
        .filter({ hasText: 'Remote pUC19 reads' });
      await closingTab.getByRole('button', { name: /^Close /u }).click();
      const closeConfirmation = journey.page.getByRole('dialog', {
        name: 'Do you want to save changes?',
      });
      await expect
        .poll(
          async () => (await closeConfirmation.isVisible()) || !(await closingTab.isVisible()),
          { message: 'closing the saved remote view must remove its tab' }
        )
        .toBe(true);
      if (await closeConfirmation.isVisible()) {
        await closeConfirmation.getByRole('button', { name: "Don't Save", exact: true }).click();
      }
      await expect
        .poll(() => existsSync(firstLane.indexPath), {
          timeout: 10_000,
          message: 'closing the remote track must remove its session-scoped index cache',
        })
        .toBe(false);
      if (!(await referenceLibrary.isVisible())) {
        await journey.page.getByTestId('reference-picker-open').click();
      }
      await expect(referenceLibrary).toBeVisible();
      await referenceLibrary.getByTestId(`saved-track-view-${savedView.document.id}`).click();
      await expect(journey.page.locator('[role="tab"][aria-selected="true"]')).toContainText(
        'Remote pUC19 reads'
      );
      await expect
        .poll(
          async () =>
            (await readRemotePileupLane(activeJourney.page, remoteBam.bamPath))?.sessionId ?? null,
          { timeout: 60_000, message: 'waiting for the saved remote locator to reconnect' }
        )
        .not.toBeNull();
      const restoredLane = await readRemotePileupLane(activeJourney.page, remoteBam.bamPath);
      if (!restoredLane?.sessionId) {
        throw new Error(
          `Restored remote BAM lane has no live SSH session: ${JSON.stringify(restoredLane)}`
        );
      }
      expect(restoredLane.trackId).toBe(firstLane.trackId);
      expect(restoredLane.locator).toEqual(firstLane.locator);
      expect(restoredLane.sessionId).not.toBe(firstLane.sessionId);
      expect(restoredLane.indexPath).not.toBe(firstLane.indexPath);
      expect(existsSync(restoredLane.indexPath)).toBe(true);
      await expect
        .poll(
          () =>
            readFileSync(fakeSsh.logPath, 'utf8')
              .split(/\r?\n/u)
              .filter((line) => /(?:^|\s)fake-hpc(?:\s|$)/u.test(line)).length,
          { timeout: 30_000, message: 'waiting for a second SSH launch during saved-view restore' }
        )
        .toBeGreaterThanOrEqual(2);
      await frameReadLocus(journey.page);
      await expect
        .poll(
          async () =>
            isPositiveCoverageAndExactReads(
              await readPileupTruth(activeJourney.page, restoredLane.trackId),
              READ_COUNT
            ),
          { timeout: 60_000, message: 'waiting for the reconnected remote pileup to repaint' }
        )
        .toBe(true);

      await journey.page
        .getByRole('button', { name: /^Connection details for /u })
        .first()
        .click();
      const details = journey.page.getByRole('dialog', { name: /^Connection details for /u });
      await expect(details).toContainText(remoteBam.bamPath);

      const invocationsBeforeInterruption = readFileSync(fakeSsh.logPath, 'utf8').split(/\r?\n/u);
      const ownedSshPid = invocationsBeforeInterruption
        .flatMap((line, index) => {
          if (!/^-T .* fake-hpc python3 -u -$/u.test(line)) return [];
          const pidLine = invocationsBeforeInterruption[index + 1];
          const pid = /^DNAFORGE_FAKE_SSH_PID (\d+)$/u.exec(pidLine ?? '')?.[1];
          return pid ? [Number(pid)] : [];
        })
        .at(-1);
      expect(ownedSshPid).toBeGreaterThan(1);
      writeFileSync(fakeSsh.failureMarkerPath, 'deny replacement authentication', 'utf8');
      process.kill(ownedSshPid!, 'SIGTERM');
      await expect(details.getByRole('status').first()).toContainText('Authentication needed');
      const blockedInvocations = readFileSync(fakeSsh.logPath, 'utf8');
      const blockedStatuses = await journey.page.evaluate(() =>
        window.electronAPI.remoteGenomics.listStatuses()
      );
      expect(blockedStatuses).toHaveLength(1);
      expect(blockedStatuses[0]).toMatchObject({
        state: 'needs-authentication',
        transportGeneration: 1,
        lastFailure: { code: 'authentication-required' },
      });
      const blockedRanges = await Promise.all(
        [0, 32, 64].map(async (start) => {
          const response = await journey.page.request.get(restoredLane.bamUrl, {
            headers: { Range: `bytes=${start}-${start + 15}` },
          });
          await response.body();
          return response.status();
        })
      );
      expect(blockedRanges).toEqual([503, 503, 503]);
      await details.getByRole('button', { name: 'Close connection details' }).click();
      await frameReadLocus(journey.page);
      await journey.page
        .getByRole('button', { name: /^Connection details for /u })
        .first()
        .click();
      await expect(details.getByRole('status').first()).toContainText('Authentication needed');
      expect(readFileSync(fakeSsh.logPath, 'utf8')).toBe(blockedInvocations);
      expect(await readRemotePileupLane(journey.page, remoteBam.bamPath)).toEqual(restoredLane);
      expect(existsSync(restoredLane.indexPath)).toBe(true);

      rmSync(fakeSsh.failureMarkerPath);
      await details.getByRole('button', { name: 'Reconnect', exact: true }).click();
      await expect(details.getByRole('status').first()).toContainText('Connected');
      const resumedLane = await readRemotePileupLane(journey.page, remoteBam.bamPath);
      expect(resumedLane?.trackId).toBe(restoredLane.trackId);
      expect(resumedLane?.bamUrl).toBe(restoredLane.bamUrl);
      expect(resumedLane?.indexPath).toBe(restoredLane.indexPath);
      expect(await countRemotePileupLanes(journey.page)).toBe(1);
      await expect
        .poll(
          async () =>
            (
              await activeJourney.page.evaluate(() =>
                window.electronAPI.remoteGenomics.listStatuses()
              )
            )[0]?.transportGeneration
        )
        .toBe(2);
      await expect(details).toContainText('Opened pUC19-remote.bam again from fake-hpc.');
      await details.getByRole('button', { name: 'Close connection details' }).click();
      await frameReadLocus(journey.page);
      await expect
        .poll(async () =>
          isPositiveCoverageAndExactReads(
            await readPileupTruth(activeJourney.page, firstLane.trackId),
            READ_COUNT
          )
        )
        .toBe(true);
      await journey.page
        .getByRole('button', { name: /^Connection details for /u })
        .first()
        .click();

      await details.getByRole('button', { name: 'Edit source…' }).click();
      const laneBeforeCancelledEdit = await readRemotePileupLane(journey.page, remoteBam.bamPath);
      await details.getByRole('button', { name: 'Rename fake-hpc', exact: true }).click();
      await details.getByRole('textbox', { name: 'Connection name' }).fill('Repaired cluster µ');
      await details.getByRole('button', { name: 'Save connection name', exact: true }).click();
      await expect(
        details.getByRole('button', { name: 'Repaired cluster µ fake-hpc', exact: true })
      ).toBeVisible();
      await details.getByRole('button', { name: 'Close connection details' }).click();
      await journey.page
        .getByRole('button', { name: /^Connection details for /u })
        .first()
        .click();
      await details.getByRole('button', { name: 'Edit source…' }).click();
      await expect(
        details.getByRole('button', { name: 'Repaired cluster µ fake-hpc', exact: true })
      ).toBeVisible();
      expect(await readRemotePileupLane(journey.page, remoteBam.bamPath)).toEqual(
        laneBeforeCancelledEdit
      );
      await details.getByRole('textbox', { name: 'SSH target' }).fill('silent-hpc');
      await details.getByRole('button', { name: 'Save and reconnect' }).click();
      await expect.poll(() => readFakeSshProcesses(fakeSsh.logPath, 'silent-hpc').length).toBe(3);
      const silentEdit = readFakeSshProcesses(fakeSsh.logPath, 'silent-hpc')[2];
      await details.getByRole('button', { name: 'Cancel connection', exact: true }).click();
      await expect(
        details
          .getByRole('alert')
          .filter({ hasText: 'Remote aligned-read connection was cancelled.' })
      ).toBeVisible();
      await expect.poll(() => fakeSshProcessHasExited(silentEdit.pid)).toBe(true);
      expect(await readRemotePileupLane(journey.page, remoteBam.bamPath)).toEqual(
        laneBeforeCancelledEdit
      );
      expect(existsSync(restoredLane.indexPath)).toBe(true);
      expect(await countRemotePileupLanes(journey.page)).toBe(1);
      await details.getByRole('textbox', { name: 'SSH target' }).fill('fake-hpc');
      await details
        .getByRole('textbox', { name: 'Remote alignment path' })
        .fill('/missing/no-such-alignment.bam');
      await details.getByRole('button', { name: 'Save and reconnect' }).click();
      await expect(details.getByRole('alert')).toContainText('not found or is not readable');
      expect((await readRemotePileupLane(journey.page, remoteBam.bamPath))?.trackId).toBe(
        firstLane.trackId
      );
      expect(existsSync(restoredLane.indexPath)).toBe(true);

      const movedDirectory = join(workspace.dir, 'moved reads µ');
      mkdirSync(movedDirectory);
      const movedBamPath = join(movedDirectory, 'pUC19-remote.bam');
      const movedIndexPath = `${movedBamPath}.bai`;
      renameSync(remoteBam.bamPath, movedBamPath);
      renameSync(remoteIndexPath, movedIndexPath);
      await details.getByRole('textbox', { name: 'Remote alignment path' }).fill(movedBamPath);
      await details.getByRole('textbox', { name: 'Remote index path' }).fill(movedIndexPath);
      await details.getByRole('button', { name: 'Save and reconnect' }).click();
      await expect(details.getByRole('button', { name: 'Edit source…' })).toBeVisible();
      const repairedLane = await readRemotePileupLane(journey.page, movedBamPath, 'fake-hpc');
      expect(repairedLane?.trackId).toBe(firstLane.trackId);
      expect(repairedLane?.sessionId).not.toBe(restoredLane.sessionId);
      expect(await countRemotePileupLanes(journey.page)).toBe(1);
      await details.getByRole('button', { name: 'Close connection details' }).click();
      await frameReadLocus(journey.page);
      await expect
        .poll(
          async () =>
            isPositiveCoverageAndExactReads(
              await readPileupTruth(activeJourney.page, firstLane.trackId),
              READ_COUNT
            ),
          { timeout: 60_000 }
        )
        .toBe(true);

      await journey.page.getByTestId('track-gutter-add').first().click();
      dataDialog = journey.page.getByRole('dialog', { name: 'Add data' });
      await dataDialog.getByRole('tab', { name: 'Remote cluster' }).click();
      await dataDialog.getByRole('textbox', { name: 'SSH target' }).fill('denied-hpc');
      await dataDialog.getByRole('textbox', { name: 'Remote alignment path' }).fill(movedBamPath);
      await dataDialog.getByRole('textbox', { name: 'Remote index path' }).fill(movedIndexPath);
      const laneCountBeforeFailure = await countRemotePileupLanes(journey.page);
      await dataDialog.getByRole('button', { name: 'Connect and attach' }).click();
      await expect(dataDialog.getByTestId('add-bam-track-notice')).toContainText(
        'institution’s supported login procedure',
        { timeout: 30_000 }
      );
      expect(await countRemotePileupLanes(journey.page)).toBe(laneCountBeforeFailure);

      await dataDialog.getByRole('textbox', { name: 'SSH target' }).fill('institutional-hpc');
      await dataDialog.getByRole('button', { name: 'Connect file browser', exact: true }).click();
      await expect(dataDialog.getByRole('alert').last()).toContainText(
        'institution’s supported login procedure'
      );
      await expect(
        journey.page.getByRole('dialog', { name: 'OpenSSH authentication' })
      ).not.toBeVisible();
      await expect(dataDialog.getByTestId('ssh-terminal-login')).toContainText(
        'Sign in and check SSH access in Remote hosts'
      );
      await expect(
        dataDialog.getByRole('button', { name: 'Connect file browser', exact: true })
      ).toBeEnabled();
      expect(await countRemotePileupLanes(journey.page)).toBe(laneCountBeforeFailure);

      writeFileSync(
        `${fakeSsh.failureMarkerPath}.institutional-authenticated`,
        'external fixture login complete\n'
      );
      await dataDialog.getByRole('button', { name: 'Connect file browser', exact: true }).click();
      await expect(
        dataDialog.getByRole('status').filter({ hasText: 'File access verified' })
      ).toContainText('institutional-hpc');
      await expect(
        dataDialog.getByRole('button', { name: 'Connect file browser', exact: true })
      ).toBeEnabled();
      const authenticatedMaster = readFileSync(fakeSsh.logPath, 'utf8')
        .split(/\r?\n/u)
        .reverse()
        .find((line) => line.includes('ControlMaster=yes') && line.includes(' institutional-hpc '));
      const authenticatedControl = authenticatedMaster?.match(/ -S (\S+) /u)?.[1];
      expect(authenticatedControl).toMatch(/^\/tmp\/dfs-ctrl-[^/]+\/control$/u);
      expect(existsSync(`${authenticatedControl}.authenticated`)).toBe(true);
      const beforePromptedAttach = await processLoopbackListenerUrls(journey.app.process().pid!);
      await dataDialog.getByRole('button', { name: 'Connect and attach' }).click();
      await expect(dataDialog.getByTestId('add-bam-track-notice')).toContainText(
        'Streaming pUC19-remote.bam from institutional-hpc'
      );
      await expect(
        journey.page.getByRole('dialog', { name: 'OpenSSH authentication' })
      ).not.toBeVisible();
      const authenticatedClient = readFileSync(fakeSsh.logPath, 'utf8')
        .split(/\r?\n/u)
        .find((line) => line.includes('ControlMaster=no') && line.includes(' institutional-hpc '));
      expect(authenticatedClient).toContain(` -S ${authenticatedControl} `);
      expect(await countRemotePileupLanes(journey.page)).toBe(2);
      const promptedLane = await readRemotePileupLane(
        journey.page,
        movedBamPath,
        'institutional-hpc'
      );
      expect(promptedLane?.trackId).not.toBe(firstLane.trackId);
      const afterPromptedAttach = await processLoopbackListenerUrls(journey.app.process().pid!);
      const promptedRelayUrls = afterPromptedAttach.filter(
        (url) => !beforePromptedAttach.includes(url)
      );
      expect(promptedRelayUrls).toHaveLength(1);
      const secondAlignmentPath = join(dirname(movedBamPath), 'pUC19-second-remote.bam');
      copyFileSync(movedBamPath, secondAlignmentPath);
      await dataDialog
        .getByRole('textbox', { name: 'Remote alignment path' })
        .fill(secondAlignmentPath);
      await dataDialog.getByRole('button', { name: 'Connect and attach' }).click();
      await expect(dataDialog.getByTestId('add-bam-track-notice')).toContainText(
        'Streaming pUC19-second-remote.bam from institutional-hpc'
      );
      await expect(
        journey.page.getByRole('dialog', { name: 'OpenSSH authentication' })
      ).not.toBeVisible();
      const secondPromptedLane = await readRemotePileupLane(
        journey.page,
        secondAlignmentPath,
        'institutional-hpc'
      );
      expect(secondPromptedLane?.sessionId).not.toBe(promptedLane?.sessionId);
      expect(secondPromptedLane?.trackId).not.toBe(promptedLane?.trackId);
      expect(await countRemotePileupLanes(journey.page)).toBe(3);
      const secondRelayUrls = (
        await processLoopbackListenerUrls(journey.app.process().pid!)
      ).filter((url) => !afterPromptedAttach.includes(url));
      expect(secondRelayUrls).toHaveLength(1);
      const sharedClients = readFileSync(fakeSsh.logPath, 'utf8')
        .split(/\r?\n/u)
        .filter(
          (line) =>
            line.includes('ControlMaster=no') && line.endsWith(' institutional-hpc python3 -u -')
        );
      expect(sharedClients).toHaveLength(2);
      for (const client of sharedClients) expect(client).toContain(` -S ${authenticatedControl} `);
      const sharedForwards = readFakeSshForwards(fakeSsh.logPath, 'institutional-hpc');

      expect(sharedForwards).toHaveLength(3);
      for (const forward of sharedForwards)
        expect(forward).toContain(` -S ${authenticatedControl} `);
      await dataDialog.getByRole('button', { name: 'Close data picker' }).click();
      expect(existsSync(`${authenticatedControl}.authenticated`)).toBe(true);
      await frameReadLocus(journey.page);
      await expect
        .poll(
          async () =>
            isPositiveCoverageAndExactReads(
              await readPileupTruth(activeJourney.page, promptedLane!.trackId),
              READ_COUNT
            ),
          { timeout: 60_000 }
        )
        .toBe(true);

      await journey.page
        .getByRole('button', { name: /^Connection details for /u })
        .nth(1)
        .click();
      await expect(details).toContainText('institutional-hpc');
      await details.getByRole('button', { name: 'Remove track…' }).click();
      const removalConfirmation = journey.page.getByRole('alertdialog', {
        name: 'Remove track?',
        exact: true,
      });
      await removalConfirmation.getByRole('button', { name: 'Keep track', exact: true }).click();
      await expect(details).toBeVisible();
      expect(await countRemotePileupLanes(journey.page)).toBe(3);
      await details.getByRole('button', { name: 'Remove track…' }).click();
      await removalConfirmation.getByRole('button', { name: 'Remove track', exact: true }).click();
      await expect.poll(() => countRemotePileupLanes(activeJourney.page)).toBe(2);
      await expect.poll(() => existsSync(promptedLane!.indexPath)).toBe(false);
      await expect.poll(() => loopbackPortIsReleased(promptedRelayUrls[0])).toBe(true);
      expect(existsSync(`${authenticatedControl}.authenticated`)).toBe(true);
      await frameReadLocus(journey.page);
      await expect
        .poll(
          async () =>
            isPositiveCoverageAndExactReads(
              await readPileupTruth(activeJourney.page, secondPromptedLane!.trackId),
              READ_COUNT
            ),
          { timeout: 60_000 }
        )
        .toBe(true);
      await journey.page
        .getByRole('button', { name: /^Connection details for /u })
        .last()
        .click();
      await details.getByRole('button', { name: 'Remove track…' }).click();
      await removalConfirmation.getByRole('button', { name: 'Remove track', exact: true }).click();
      await expect.poll(() => countRemotePileupLanes(activeJourney.page)).toBe(1);
      await expect.poll(() => existsSync(secondPromptedLane!.indexPath)).toBe(false);
      await expect.poll(() => loopbackPortIsReleased(secondRelayUrls[0])).toBe(true);
      await expect.poll(() => existsSync(`${authenticatedControl}.authenticated`)).toBe(false);
      expect(existsSync(repairedLane!.indexPath)).toBe(true);
      expect((await readRemotePileupLane(journey.page, movedBamPath, 'fake-hpc'))?.trackId).toBe(
        firstLane.trackId
      );
      expect(readFileSync(fakeSsh.logPath, 'utf8')).not.toContain('BatchMode=no');
      expect(readFileSync(fakeSsh.logPath, 'utf8')).not.toContain('fixture-password');
      expect(readFileSync(fakeSsh.logPath, 'utf8')).not.toContain('123456');
      expect(existsSync(unintendedSidecarIndex)).toBe(false);
      expect(pageErrors, 'uncaught renderer errors').toEqual([]);
    } finally {
      if (journey) {
        await restoreOpenDialog(journey.app).catch(() => undefined);
        await cleanupWebGLElectron(journey.app, journey.userData);
      }
      workspace.cleanup();
    }
  });
});
