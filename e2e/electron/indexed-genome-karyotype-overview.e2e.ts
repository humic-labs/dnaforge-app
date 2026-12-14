// @electron-lane linux
import { existsSync } from 'node:fs';
import { join, resolve } from 'node:path';

import { _electron, expect, test, type ElectronApplication, type Page } from '@playwright/test';

import { assertCanvasHasContentEventually } from '../helpers/canvas-pixel-assertions';
import { createNcbiDatasetsReferenceFixture } from './custom-reference-import/fixtures';
import {
  installOpenDialogQueue,
  restoreOpenDialog,
} from './custom-reference-import/native-open-dialog';
import { createTestWorkspace } from './fixtures/git-workspace';
import {
  cleanupWebGLElectron,
  createWebGLElectronEnv,
  createWebGLUserData,
  ELECTRON_MAIN,
  prepareWebGLPage,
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
const bundledIndexer = helperSuffix
  ? join(repoRoot, 'apps', 'desktop', 'resources', 'helpers', `dna-indexer-${helperSuffix}`)
  : '';
const targetIndexer = join(
  repoRoot,
  'target',
  'release',
  process.platform === 'win32' ? 'dna-indexer.exe' : 'dna-indexer'
);
const realIndexer =
  (process.env.DNA_INDEXER_PATH && existsSync(process.env.DNA_INDEXER_PATH)
    ? process.env.DNA_INDEXER_PATH
    : null) ??
  (existsSync(targetIndexer) ? targetIndexer : existsSync(bundledIndexer) ? bundledIndexer : null);

type CytobandOverviewState = {
  readonly ready: boolean;
  readonly trackId: string | null;
  readonly bounds: {
    readonly topPx: number;
    readonly heightPx: number;
    readonly bottomPx: number;
    readonly scrollsVertically: boolean;
  } | null;
  readonly diagnostics: {
    readonly chromosomeCount: number;
    readonly allocatedHeightPx: number;
    readonly overflowPx: number;
    readonly labelsFit: boolean;
    readonly silhouetteChromosomeCount: number;
    readonly genericContigCount: number;
    readonly legacyCytobandFillCount: number;
    readonly bodyFillCount: number;
    readonly stripOutlineWidthPx: number;
    readonly dividerLineCount: number;
    readonly visibleLabelCount: number;
    readonly hiddenLabelCount: number;
    readonly labelLayouts: ReadonlyArray<{
      readonly text: string;
      readonly visible: boolean;
      readonly memberLeftPx: number;
      readonly memberRightPx: number;
      readonly labelLeftPx: number | null;
      readonly labelRightPx: number | null;
    }>;
  } | null;
};

interface JourneyApp {
  readonly app: ElectronApplication;
  readonly page: Page;
  readonly userData: string;
}

async function launchJourneyApp(workspaceRoot: string, userData: string): Promise<JourneyApp> {
  if (!realIndexer) {
    throw new Error('A built dna-indexer helper is required for the karyotype overview proof.');
  }
  let app: ElectronApplication | null = null;
  try {
    app = await _electron.launch({
      args: [
        ELECTRON_MAIN,
        `--workspace=${workspaceRoot}`,
        `--user-data-dir=${userData}`,
        '--e2e',
        ...(process.env.CI ? ['--no-sandbox'] : []),
      ],
      env: {
        ...createWebGLElectronEnv(),
        DNAFORGE_HUMAN_OPERATION_TOKEN: 'e2e-human-e2e2824-karyotype',
        DNA_INDEXER_PATH: realIndexer,
        DNA_INDEXER_USE_RUST: '1',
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
    await page.evaluate(async (root) => {
      await (
        window as unknown as {
          __test: { mountFolderInPlace: (path: string) => Promise<void> };
        }
      ).__test.mountFolderInPlace(root);
    }, workspaceRoot);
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
  const addReference = page.getByRole('dialog', { name: 'Add reference' });
  await expect(addReference).toBeVisible();
  await addReference.getByTestId('reference-import-browse').click();
  const indexedTab = page.getByTestId('indexed-genome-tab');
  const importError = page.getByTestId('reference-import-error');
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
        intervals: [100, 250, 500, 1_000],
        message: 'waiting for the NCBI package to open or fail visibly',
      }
    )
    .toBe('ready');
  expect(await waitForViewerAlive(page, 60_000)).toBe(true);
}

async function readCytobandOverviewState(page: Page): Promise<CytobandOverviewState> {
  return page.evaluate(() => {
    type Snapshot = {
      laneContract?: {
        trackInstanceIds?: string[];
        trackScreenBounds?: Record<
          string,
          { topPx?: number; heightPx?: number; bottomPx?: number; scrollsVertically?: boolean }
        >;
        trackDiagnostics?: Record<string, Record<string, unknown>>;
      };
    };
    const renderer = (
      window as unknown as {
        __webglRenderer?: { getRendererDebugSnapshot?: () => Snapshot };
      }
    ).__webglRenderer;
    const snapshot = renderer?.getRendererDebugSnapshot?.();
    const lane = snapshot?.laneContract;
    const trackId = lane?.trackInstanceIds?.find((id) => id.startsWith('cytoband-')) ?? null;
    const rawBounds = trackId ? lane?.trackScreenBounds?.[trackId] : undefined;
    const rawDiagnostics = trackId ? lane?.trackDiagnostics?.[trackId] : undefined;
    const labelLayouts = Array.isArray(rawDiagnostics?.labelLayouts)
      ? (rawDiagnostics.labelLayouts as NonNullable<
          CytobandOverviewState['diagnostics']
        >['labelLayouts'])
      : [];
    const diagnostics = rawDiagnostics
      ? {
          chromosomeCount: Number(rawDiagnostics.chromosomeCount),
          allocatedHeightPx: Number(rawDiagnostics.allocatedHeightPx),
          overflowPx: Number(rawDiagnostics.overflowPx),
          labelsFit: rawDiagnostics.labelsFit === true,
          silhouetteChromosomeCount: Number(rawDiagnostics.silhouetteChromosomeCount),
          genericContigCount: Number(rawDiagnostics.genericContigCount),
          legacyCytobandFillCount: Number(rawDiagnostics.legacyCytobandFillCount),
          bodyFillCount: Number(rawDiagnostics.bodyFillCount),
          stripOutlineWidthPx: Number(rawDiagnostics.stripOutlineWidthPx),
          dividerLineCount: Number(rawDiagnostics.dividerLineCount),
          visibleLabelCount: Number(rawDiagnostics.visibleLabelCount),
          hiddenLabelCount: Number(rawDiagnostics.hiddenLabelCount),
          labelLayouts,
        }
      : null;
    const bounds = rawBounds
      ? {
          topPx: Number(rawBounds.topPx),
          heightPx: Number(rawBounds.heightPx),
          bottomPx: Number(rawBounds.bottomPx),
          scrollsVertically: rawBounds.scrollsVertically === true,
        }
      : null;
    const numericState = [
      bounds?.topPx,
      bounds?.heightPx,
      bounds?.bottomPx,
      diagnostics?.allocatedHeightPx,
      diagnostics?.chromosomeCount,
    ];
    return {
      ready:
        trackId !== null &&
        bounds !== null &&
        diagnostics !== null &&
        numericState.every((value) => typeof value === 'number' && Number.isFinite(value)),
      trackId,
      bounds,
      diagnostics,
    };
  });
}

test.describe('compact karyotype overview', () => {
  test.describe.configure({ retries: 0 });
  test.skip(process.platform === 'win32', 'Local NCBI package preparation is POSIX-only.');
  test.setTimeout(180_000);

  // eslint-disable-next-line no-empty-pattern
  test('a two-chromosome NCBI package presents the compact karyotype overview', async ({}, testInfo) => {
    const workspace = createTestWorkspace({ name: 'karyotype-overview' });
    const reference = createNcbiDatasetsReferenceFixture(workspace.dir);
    const userData = createWebGLUserData('karyotype-overview', { sidecarMode: 'isolated' });
    let journey: JourneyApp | null = null;

    try {
      journey = await launchJourneyApp(workspace.dir, userData);
      const { app, page } = journey;
      const pageErrors: string[] = [];
      const consoleErrors: string[] = [];
      page.on('pageerror', (error) => pageErrors.push(error.message));
      page.on('console', (message) => {
        if (message.type() === 'error') consoleErrors.push(message.text());
      });
      await installOpenDialogQueue(app, [[reference.zipPath]]);
      await openFixtureReference(page);
      const indexedTab = page.getByTestId('indexed-genome-tab');

      await expect(indexedTab).toHaveAttribute('data-assembly-search-readiness', 'ready', {
        timeout: 120_000,
      });
      await expect(indexedTab).toHaveAttribute('data-session-assembly-search-readiness', 'ready', {
        timeout: 10_000,
      });

      const toolbar = page.getByTestId('indexed-genome-toolbar');
      await expect(toolbar).toBeVisible();
      await expect(page.getByTestId('indexed-genome-identity')).toHaveClass(/sr-only/);

      await expect(toolbar.getByRole('button', { name: 'Open mutation navigator' })).toHaveCount(0);
      await expect(toolbar.getByTestId('open-mutation-navigator')).toHaveCount(0);

      await expect
        .poll(() => readCytobandOverviewState(page), {
          timeout: 60_000,
          intervals: [50, 100, 250, 500],
          message: 'waiting for the fixed-height two-chromosome karyotype overview',
        })
        .toMatchObject({ ready: true });

      const overview = await readCytobandOverviewState(page);
      expect(overview.trackId).toMatch(/^cytoband-/);
      expect(overview.bounds).toEqual({
        topPx: 8,
        heightPx: 32,
        bottomPx: 40,
        scrollsVertically: false,
      });
      expect(overview.diagnostics).toMatchObject({
        chromosomeCount: 2,
        allocatedHeightPx: 32,
        overflowPx: 0,
        labelsFit: true,
        legacyCytobandFillCount: 0,
        stripOutlineWidthPx: 0,
        visibleLabelCount: 2,
        hiddenLabelCount: 0,
      });
      const diagnostics = overview.diagnostics!;
      expect(diagnostics.bodyFillCount).toBeGreaterThanOrEqual(2);
      if (diagnostics.genericContigCount > 0) {
        expect(diagnostics.dividerLineCount).toBeGreaterThan(0);
      } else {
        expect(diagnostics.silhouetteChromosomeCount).toBe(2);
        expect(diagnostics.dividerLineCount).toBe(0);
      }
      const visibleLabels = diagnostics.labelLayouts.filter((label) => label.visible);
      expect(visibleLabels).toHaveLength(2);
      for (let index = 0; index < visibleLabels.length; index += 1) {
        const label = visibleLabels[index];
        expect(label.labelLeftPx).not.toBeNull();
        expect(label.labelRightPx).not.toBeNull();
        expect(label.labelRightPx!).toBeGreaterThan(label.labelLeftPx!);
        if (index > 0) {
          expect(label.labelLeftPx!).toBeGreaterThan(visibleLabels[index - 1].labelRightPx!);
        }
      }

      await assertCanvasHasContentEventually(
        page,
        'indexed-genome-canvas-host',
        { bandTopY: 0, bandHeight: 14, minNonBackground: 20 },
        { timeout: 30_000 }
      );
      expect(
        pageErrors,
        'uncaught renderer errors while opening the two-chromosome NCBI package'
      ).toEqual([]);
      expect(
        consoleErrors.filter((line) =>
          /assembly|annotation|genome|index|tile|couldn.t open|required compiled/i.test(line)
        ),
        'indexed-genome console errors while opening the two-chromosome NCBI package'
      ).toEqual([]);
      await page.screenshot({ path: testInfo.outputPath('karyotype-overview.png') });
    } finally {
      if (journey?.app) await restoreOpenDialog(journey.app);
      await cleanupWebGLElectron(journey?.app ?? null, userData);
      workspace.cleanup();
    }
  });
});
