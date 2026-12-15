import {
  test as base,
  expect,
  _electron,
  type Page,
  type ElectronApplication,
} from '@playwright/test';
import {
  createTestWorkspace,
  materializeFixtureFile,
  type TestWorkspace,
} from '../electron/fixtures/git-workspace';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync, unlinkSync } from 'fs';
import { dirname, join } from 'path';
import { tmpdir } from 'os';
import { PerfTrace, getGpuRendererFromElectronMain, getWebglRenderer } from './cdp';
import { launchPackagedElectronOverCdp } from '../electron/helpers/packaged-electron-cdp';
import type { DesktopTestWindow } from '../helpers/desktop-test-window';

const PROJECT_ROOT = join(__dirname, '../..');
const ELECTRON_MAIN = join(PROJECT_ROOT, 'apps/desktop/out/main/index.js');
const BUILD_ENV_LOCAL = join(PROJECT_ROOT, 'apps/desktop/out/main/.env.local');

const USERDATA_ROOT = join(tmpdir(), 'dnaforge-electron-perf-userdata');
mkdirSync(USERDATA_ROOT, { recursive: true });

const TEST_API_PORT = '8299';

export const GENOMES = {
  ecoli: {
    scope: 'complete-genome',
    fixture: 'mg1655Complete',
    dest: 'ecoli.gb',
    expectedBp: 4_641_652,
    circular: true,
  },
} as const;

export type GenomeName = keyof typeof GENOMES;

export interface CanvasTabSnapshot {
  id: string;
  type: string;
  entityId: string | null;
  label: string;
  isDirty: boolean;
}

export interface CanvasPanelSnapshot {
  id: string;
  activeTabId: string | null;
  tabs: CanvasTabSnapshot[];
}

export interface CanvasStateSnapshot {
  focusedPanelId: string | null;
  panels: CanvasPanelSnapshot[];
}

export interface LoadedSequenceSnapshot {
  documentId: string;
  name: string | null;
  length: number;
  circular: boolean;
  annotationCount: number;
  version: number;
  dirty: boolean;
  scrollPosition: number | null;
}

export interface LoadedSequencesSnapshot {
  activeDocumentId: string | null;
  loadingDocumentIds: string[];
  sequences: LoadedSequenceSnapshot[];
}

export interface ScrollContainerSnapshot {
  exists: boolean;
  scrollTop: number | null;
  scrollHeight: number | null;
  clientHeight: number | null;
  clientWidth: number | null;
}

export interface CanvasElementSnapshot {
  exists: boolean;
  width: number;
  height: number;
  clientWidth: number;
  clientHeight: number;
}

export interface CanvasWorkerDebugSnapshot {
  startedAt: number | null;
  workerConstructedAt: number | null;
  pingSentAt: number | null;
  pongAt: number | null;
  initPostedAt: number | null;
  readyAt: number | null;
  timeoutAt: number | null;
  errorAt: number | null;
  errorMessage: string | null;
  messageErrorAt: number | null;
  workerUrl: string | null;
}

export interface SequenceViewerDebugSnapshot {
  capturedAt: string;
  locationHref: string;
  harnessMode: boolean;
  renderMode: string | null;
  renderModeReason: string | null;
  workerDebug: CanvasWorkerDebugSnapshot | null;
  offscreenCanvasAvailable: boolean;
  transferControlToOffscreenAvailable: boolean;
  viewport: {
    innerWidth: number;
    innerHeight: number;
    devicePixelRatio: number;
  };
  scrollContainer: ScrollContainerSnapshot;
  canvases: {
    count: number;
    main: CanvasElementSnapshot;
    overlay: CanvasElementSnapshot;
  };
  lastCanvasRenderTime: number | null;
  canvasContentReport: Record<string, unknown> | null;
  canvasState: CanvasStateSnapshot | null;
  loadedSequences: LoadedSequencesSnapshot | null;
}

export interface SequenceViewerVerificationOptions {
  expectedFilePath: string;
  expectedDocumentId: string;
  expectedSequenceLength: number;
  expectedCircular?: boolean;
  expectedTotalTabs?: number;
  expectedActiveTabId?: string;
  requireActiveInFocusedPanel?: boolean;
  minAnnotationCount?: number;
  sinceRenderTime?: number | null;
  settleIdleMs?: number;
  timeoutMs?: number;
}

export interface VerifiedSequenceOpenResult {
  genome: GenomeName;
  filePath: string;
  expectedBp: number;
  openResult: { tabId: string; documentId: string };
  snapshot: SequenceViewerDebugSnapshot;
}

export interface VerifiedSequenceFileOpenResult {
  filePath: string;
  expectedBp: number;
  openResult: { tabId: string; documentId: string };
  snapshot: SequenceViewerDebugSnapshot;
}

function countOpenTabs(state: CanvasStateSnapshot | null): number {
  if (!state) return 0;
  return state.panels.reduce((total, panel) => total + panel.tabs.length, 0);
}

function getFocusedPanel(state: CanvasStateSnapshot | null): CanvasPanelSnapshot | null {
  if (!state?.focusedPanelId) return null;
  return state.panels.find((panel) => panel.id === state.focusedPanelId) ?? null;
}

function getActiveTab(panel: CanvasPanelSnapshot | null): CanvasTabSnapshot | null {
  if (!panel?.activeTabId) return null;
  return panel.tabs.find((tab) => tab.id === panel.activeTabId) ?? null;
}

function findActiveSequenceTab(
  state: CanvasStateSnapshot | null,
  documentId: string
): { panel: CanvasPanelSnapshot; tab: CanvasTabSnapshot } | null {
  if (!state) return null;
  for (const panel of state.panels) {
    const tab = getActiveTab(panel);
    if (tab?.type === 'sequence' && tab.entityId === documentId) {
      return { panel, tab };
    }
  }
  return null;
}

function normalizeSinceRenderTime(...values: Array<number | null | undefined>): number | null {
  const numbers = values.filter((value): value is number => typeof value === 'number');
  if (numbers.length === 0) return null;
  return Math.max(...numbers);
}

function collectSequenceViewerVerificationFailures(
  snapshot: SequenceViewerDebugSnapshot,
  opts: SequenceViewerVerificationOptions
): string[] {
  const failures: string[] = [];

  if (snapshot.harnessMode) {
    failures.push('running on the harness route instead of the real Electron app path');
  }
  if (!snapshot.scrollContainer.exists) {
    failures.push('sequence-scroll-container is missing');
  }
  if (!snapshot.canvases.main.exists) {
    failures.push('main sequence canvas is missing');
  } else {
    if (snapshot.canvases.main.width <= 0) failures.push('main sequence canvas bitmap width is 0');
    if (snapshot.canvases.main.height <= 0)
      failures.push('main sequence canvas bitmap height is 0');
  }

  if (!snapshot.canvasState) {
    failures.push('window.__test.getCanvasState() returned null');
  }
  if (!snapshot.loadedSequences) {
    failures.push('window.__test.getLoadedSequences() returned null');
  }

  const loadedSequences = snapshot.loadedSequences;
  const canvasState = snapshot.canvasState;
  if (!loadedSequences || !canvasState) return failures;

  if (loadedSequences.loadingDocumentIds.includes(opts.expectedDocumentId)) {
    failures.push(`sequence is still listed as loading: ${opts.expectedDocumentId}`);
  }

  const loaded = loadedSequences.sequences.find(
    (sequence) => sequence.documentId === opts.expectedDocumentId
  );
  if (!loaded) {
    failures.push(`loaded sequence missing for ${opts.expectedDocumentId}`);
  } else {
    if (loaded.length !== opts.expectedSequenceLength) {
      failures.push(
        `sequence length mismatch: expected ${opts.expectedSequenceLength}, observed ${loaded.length}`
      );
    }
    if (typeof opts.expectedCircular === 'boolean' && loaded.circular !== opts.expectedCircular) {
      failures.push(
        `sequence topology mismatch: expected circular=${opts.expectedCircular}, observed circular=${loaded.circular}`
      );
    }
    if (
      typeof opts.minAnnotationCount === 'number' &&
      loaded.annotationCount < opts.minAnnotationCount
    ) {
      failures.push(
        `annotation count below floor: expected >= ${opts.minAnnotationCount}, observed ${loaded.annotationCount}`
      );
    }
  }

  if (typeof opts.expectedTotalTabs === 'number') {
    const actualTotalTabs = countOpenTabs(canvasState);
    if (actualTotalTabs !== opts.expectedTotalTabs) {
      failures.push(
        `open tab count mismatch: expected ${opts.expectedTotalTabs}, observed ${actualTotalTabs}`
      );
    }
  }

  const activeSequence = findActiveSequenceTab(canvasState, opts.expectedDocumentId);
  if (!activeSequence) {
    failures.push(`active sequence tab missing for ${opts.expectedDocumentId}`);
  } else if (
    typeof opts.expectedActiveTabId === 'string' &&
    activeSequence.tab.id !== opts.expectedActiveTabId
  ) {
    failures.push(
      `active tab id mismatch: expected ${opts.expectedActiveTabId}, observed ${activeSequence.tab.id}`
    );
  }

  if (opts.requireActiveInFocusedPanel) {
    const focusedPanel = getFocusedPanel(canvasState);
    const focusedActiveTab = getActiveTab(focusedPanel);
    if (!focusedPanel) {
      failures.push('focused panel is missing');
    } else if (!focusedActiveTab) {
      failures.push('focused panel active tab is missing');
    } else {
      if (focusedActiveTab.type !== 'sequence') {
        failures.push(`focused panel active tab is ${focusedActiveTab.type}, expected sequence`);
      }
      if (focusedActiveTab.entityId !== opts.expectedDocumentId) {
        failures.push(
          `focused panel active entity mismatch: expected ${opts.expectedDocumentId}, observed ${focusedActiveTab.entityId}`
        );
      }
    }
  }

  if (snapshot.lastCanvasRenderTime === null) {
    failures.push('__lastCanvasRenderTime is null');
  } else if (
    typeof opts.sinceRenderTime === 'number' &&
    snapshot.lastCanvasRenderTime <= opts.sinceRenderTime
  ) {
    failures.push(
      `fresh render missing: expected > ${opts.sinceRenderTime}, observed ${snapshot.lastCanvasRenderTime}`
    );
  }

  return failures;
}

function assertSequenceViewerSnapshot(
  snapshot: SequenceViewerDebugSnapshot,
  opts: SequenceViewerVerificationOptions
): void {
  const failures = collectSequenceViewerVerificationFailures(snapshot, opts);
  expect(
    failures,
    failures.length > 0
      ? `Sequence viewer verification failures:\n- ${failures.join('\n- ')}`
      : 'Sequence viewer verification should pass'
  ).toEqual([]);
}

export class Tier2Harness {
  constructor(
    public page: Page,
    public app: ElectronApplication,
    public workspace: TestWorkspace
  ) {}

  private async enableSequenceDiagnostics(): Promise<void> {
    await this.page.evaluate(() => {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      (window as unknown as DesktopTestWindow).__enableDiag = true;
    });
  }

  private async requestOpenSequenceFile(filePath: string): Promise<{
    filePath: string;
    beforeOpenRenderTime: number | null;
    openResult: { tabId: string; documentId: string };
  }> {
    if (!existsSync(filePath)) {
      throw new Error(`Genome file missing at ${filePath}`);
    }

    await this.enableSequenceDiagnostics();
    const beforeOpenRenderTime = await this.page.evaluate(() => {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const last = (window as unknown as DesktopTestWindow).__lastCanvasRenderTime;
      return typeof last === 'number' ? last : null;
    });

    const openResult = await this.page.evaluate(async (p) => {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const t = (window as unknown as DesktopTestWindow).__test;
      if (!t?.openFileAndGetDocument) {
        throw new Error('window.__test.openFileAndGetDocument not available — check main.tsx gate');
      }
      const opened = await t.openFileAndGetDocument(p);
      if (!opened) throw new Error(`Opening sequence source failed: ${p}`);
      return opened;
    }, filePath);
    // eslint-disable-next-line no-console
    console.log(`[tier2.openGenome] openFile returned:`, openResult);

    return { filePath, beforeOpenRenderTime, openResult };
  }

  private async requestOpenGenome(name: GenomeName): Promise<{
    filePath: string;
    beforeOpenRenderTime: number | null;
    openResult: { tabId: string; documentId: string };
  }> {
    const g = GENOMES[name];
    return this.requestOpenSequenceFile(join(this.workspace.dir, g.dest));
  }

  async openGenome(name: GenomeName): Promise<void> {
    await this.openGenomeVerified(name);
  }

  async snapshotSequenceViewerState(): Promise<SequenceViewerDebugSnapshot> {
    return this.page.evaluate(() => {
      const emptyCanvas = {
        exists: false,
        width: 0,
        height: 0,
        clientWidth: 0,
        clientHeight: 0,
      };
      const summarizeCanvas = (
        canvas: HTMLCanvasElement | undefined | null
      ): CanvasElementSnapshot => {
        if (!canvas) return emptyCanvas;
        const rect = canvas.getBoundingClientRect();
        return {
          exists: true,
          width: canvas.width,
          height: canvas.height,
          clientWidth: rect.width,
          clientHeight: rect.height,
        };
      };

      const scrollContainer = document.querySelector<HTMLElement>(
        '[data-testid="sequence-scroll-container"]'
      );
      const canvases = scrollContainer
        ? Array.from(scrollContainer.querySelectorAll('canvas'))
        : [];
      const mainCanvas = canvases[0] as HTMLCanvasElement | undefined;
      const overlayCanvas = canvases[1] as HTMLCanvasElement | undefined;

      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const w = window as unknown as DesktopTestWindow;

      return {
        capturedAt: new Date().toISOString(),
        locationHref: window.location.href,
        harnessMode: new URLSearchParams(window.location.search).has('harness'),
        renderMode: typeof w.__canvasRenderMode === 'string' ? w.__canvasRenderMode : null,
        renderModeReason:
          typeof w.__canvasRenderModeReason === 'string' ? w.__canvasRenderModeReason : null,
        workerDebug:
          w.__canvasWorkerDebug && typeof w.__canvasWorkerDebug === 'object'
            ? w.__canvasWorkerDebug
            : null,
        offscreenCanvasAvailable: typeof OffscreenCanvas !== 'undefined',
        transferControlToOffscreenAvailable:
          !!HTMLCanvasElement.prototype &&
          typeof HTMLCanvasElement.prototype.transferControlToOffscreen === 'function',
        viewport: {
          innerWidth: window.innerWidth,
          innerHeight: window.innerHeight,
          devicePixelRatio: window.devicePixelRatio || 1,
        },
        scrollContainer: scrollContainer
          ? {
              exists: true,
              scrollTop: scrollContainer.scrollTop,
              scrollHeight: scrollContainer.scrollHeight,
              clientHeight: scrollContainer.clientHeight,
              clientWidth: scrollContainer.clientWidth,
            }
          : {
              exists: false,
              scrollTop: null,
              scrollHeight: null,
              clientHeight: null,
              clientWidth: null,
            },
        canvases: {
          count: canvases.length,
          main: summarizeCanvas(mainCanvas),
          overlay: summarizeCanvas(overlayCanvas),
        },
        lastCanvasRenderTime:
          typeof w.__lastCanvasRenderTime === 'number' ? w.__lastCanvasRenderTime : null,
        canvasContentReport:
          w.__canvasContentReport && typeof w.__canvasContentReport === 'object'
            ? w.__canvasContentReport
            : null,
        canvasState: w.__test?.getCanvasState?.() ?? null,
        loadedSequences: w.__test?.getLoadedSequences?.() ?? null,
      };
    });
  }

  async waitForSequenceViewerSettled(
    opts: SequenceViewerVerificationOptions
  ): Promise<SequenceViewerDebugSnapshot> {
    const timeoutMs = opts.timeoutMs ?? 45_000;
    const settleIdleMs = opts.settleIdleMs ?? 100;

    await this.enableSequenceDiagnostics();
    await this.page.evaluate(() => document.fonts?.ready ?? Promise.resolve());

    try {
      await this.page.waitForFunction(
        (rawOpts) => {
          const opts = rawOpts as SequenceViewerVerificationOptions & { settleIdleMs: number };
          // eslint-disable-next-line @typescript-eslint/no-explicit-any
          const w = window as unknown as DesktopTestWindow;
          const bridge = w.__test;
          if (
            !bridge ||
            typeof bridge.getCanvasState !== 'function' ||
            typeof bridge.getLoadedSequences !== 'function'
          ) {
            return false;
          }

          if (new URLSearchParams(window.location.search).has('harness')) return false;

          const scrollContainer = document.querySelector<HTMLElement>(
            '[data-testid="sequence-scroll-container"]'
          );
          if (!scrollContainer) return false;

          const mainCanvas = scrollContainer.querySelector('canvas') as HTMLCanvasElement | null;
          if (!mainCanvas || mainCanvas.width <= 0 || mainCanvas.height <= 0) return false;

          bridge.getCanvasState();
          const loadedSequences = bridge.getLoadedSequences() as LoadedSequencesSnapshot;
          if (loadedSequences.loadingDocumentIds.includes(opts.expectedDocumentId)) return false;

          const loaded = loadedSequences.sequences.find(
            (sequence) => sequence.documentId === opts.expectedDocumentId
          );
          if (!loaded) return false;

          const lastRender = w.__lastCanvasRenderTime;
          if (typeof lastRender !== 'number') return false;
          if (typeof opts.sinceRenderTime === 'number' && lastRender <= opts.sinceRenderTime) {
            return false;
          }
          return true;
        },
        { ...opts, settleIdleMs },
        { timeout: timeoutMs }
      );
    } catch (error) {
      const snapshot = await this.snapshotSequenceViewerState().catch(() => null);
      const failures = snapshot ? collectSequenceViewerVerificationFailures(snapshot, opts) : [];
      const evidencePath = await this.writeJsonEvidence('sequence-viewer-ready-failure', {
        stage: 'ready',
        expected: opts,
        failures,
        snapshot,
      });
      throw new Error(
        [
          `Sequence viewer did not reach the verification-ready state within ${timeoutMs}ms for ${opts.expectedFilePath}.`,
          `Expected length: ${opts.expectedSequenceLength}`,
          failures.length > 0
            ? `Unmet conditions:\n- ${failures.join('\n- ')}`
            : 'Unmet conditions could not be derived from the snapshot.',
          `Evidence: ${evidencePath}`,
          snapshot
            ? `Last snapshot:\n${JSON.stringify(snapshot, null, 2)}`
            : 'No snapshot available.',
          error instanceof Error ? `Underlying error: ${error.message}` : String(error),
        ].join('\n\n')
      );
    }

    let snapshot = await this.snapshotSequenceViewerState();
    try {
      assertSequenceViewerSnapshot(snapshot, opts);
    } catch (error) {
      const failures = collectSequenceViewerVerificationFailures(snapshot, opts);
      const evidencePath = await this.writeJsonEvidence('sequence-viewer-verify-failure', {
        stage: 'verify-before-idle',
        expected: opts,
        failures,
        snapshot,
      });
      throw new Error(
        [
          error instanceof Error ? error.message : String(error),
          `Evidence: ${evidencePath}`,
          `Snapshot:\n${JSON.stringify(snapshot, null, 2)}`,
        ].join('\n\n')
      );
    }

    try {
      await this.page.waitForFunction(
        (idleMs) => {
          // eslint-disable-next-line @typescript-eslint/no-explicit-any
          const lastRender = (window as unknown as DesktopTestWindow).__lastCanvasRenderTime;
          return typeof lastRender === 'number' && performance.now() - lastRender > idleMs;
        },
        settleIdleMs,
        { timeout: timeoutMs }
      );
    } catch (error) {
      snapshot = await this.snapshotSequenceViewerState().catch(() => snapshot);
      const failures = collectSequenceViewerVerificationFailures(snapshot, opts);
      const evidencePath = await this.writeJsonEvidence('sequence-viewer-idle-failure', {
        stage: 'idle',
        expected: opts,
        failures,
        snapshot,
      });
      throw new Error(
        [
          `Sequence viewer became ready but did not go idle within ${timeoutMs}ms for ${opts.expectedFilePath}.`,
          failures.length > 0
            ? `Verification failures:\n- ${failures.join('\n- ')}`
            : 'Verification state looked correct; only idle settling failed.',
          `Evidence: ${evidencePath}`,
          `Last snapshot:\n${JSON.stringify(snapshot, null, 2)}`,
          error instanceof Error ? `Underlying error: ${error.message}` : String(error),
        ].join('\n\n')
      );
    }

    await this.page.evaluate(
      () => new Promise<void>((resolve) => requestAnimationFrame(() => resolve()))
    );
    snapshot = await this.snapshotSequenceViewerState();
    try {
      assertSequenceViewerSnapshot(snapshot, opts);
    } catch (error) {
      const failures = collectSequenceViewerVerificationFailures(snapshot, opts);
      const evidencePath = await this.writeJsonEvidence('sequence-viewer-verify-failure', {
        stage: 'verify-after-idle',
        expected: opts,
        failures,
        snapshot,
      });
      throw new Error(
        [
          error instanceof Error ? error.message : String(error),
          `Evidence: ${evidencePath}`,
          `Snapshot:\n${JSON.stringify(snapshot, null, 2)}`,
        ].join('\n\n')
      );
    }
    return snapshot;
  }

  async openGenomeVerified(
    name: GenomeName,
    opts: Partial<SequenceViewerVerificationOptions> = {}
  ): Promise<VerifiedSequenceOpenResult> {
    const genome = GENOMES[name];
    if (genome.scope !== 'complete-genome') {
      throw new Error(
        `electron-perf fixture "${name}" is not a complete genome; chromosome slices and plasmids are forbidden`
      );
    }
    const { filePath, beforeOpenRenderTime, openResult } = await this.requestOpenGenome(name);
    const snapshot = await this.waitForSequenceViewerSettled({
      expectedFilePath: filePath,
      expectedSequenceLength: genome.expectedBp,
      expectedCircular: genome.circular,
      ...opts,
      expectedDocumentId: openResult.documentId,
      expectedActiveTabId: opts.expectedActiveTabId ?? openResult.tabId,
      sinceRenderTime: normalizeSinceRenderTime(beforeOpenRenderTime, opts.sinceRenderTime),
    });
    return {
      genome: name,
      filePath,
      expectedBp: genome.expectedBp,
      openResult,
      snapshot,
    };
  }

  async openSequenceFileVerified(
    params: {
      filePath: string;
      expectedBp: number;
      expectedCircular: boolean;
    },
    opts: Partial<SequenceViewerVerificationOptions> = {}
  ): Promise<VerifiedSequenceFileOpenResult> {
    const { filePath, beforeOpenRenderTime, openResult } = await this.requestOpenSequenceFile(
      params.filePath
    );
    const snapshot = await this.waitForSequenceViewerSettled({
      expectedFilePath: filePath,
      expectedSequenceLength: params.expectedBp,
      expectedCircular: params.expectedCircular,
      ...opts,
      expectedDocumentId: openResult.documentId,
      expectedActiveTabId: opts.expectedActiveTabId ?? openResult.tabId,
      sinceRenderTime: normalizeSinceRenderTime(beforeOpenRenderTime, opts.sinceRenderTime),
    });
    return {
      filePath,
      expectedBp: params.expectedBp,
      openResult,
      snapshot,
    };
  }

  async setScrollTopAndWaitForSequenceViewer(
    scrollTop: number,
    opts: SequenceViewerVerificationOptions
  ): Promise<SequenceViewerDebugSnapshot> {
    const beforeScrollRenderTime = await this.page.evaluate(() => {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const last = (window as unknown as DesktopTestWindow).__lastCanvasRenderTime;
      return typeof last === 'number' ? last : null;
    });
    await this.page.evaluate((nextScrollTop) => {
      const el = document.querySelector<HTMLElement>('[data-testid="sequence-scroll-container"]');
      if (!el) {
        throw new Error('sequence-scroll-container not found');
      }
      el.scrollTop = nextScrollTop;
    }, scrollTop);

    return this.waitForSequenceViewerSettled({
      ...opts,
      sinceRenderTime: normalizeSinceRenderTime(beforeScrollRenderTime, opts.sinceRenderTime),
    });
  }

  async writeJsonEvidence(label: string, data: unknown): Promise<string> {
    const filePath = base.info().outputPath(`${label}-${Date.now()}.json`);
    mkdirSync(dirname(filePath), { recursive: true });
    writeFileSync(filePath, JSON.stringify(data, null, 2));
    return filePath;
  }

  async wait(ms: number): Promise<void> {
    await this.page.waitForTimeout(ms);
  }

  async assertHardwareGpu(): Promise<{ cdpRenderer: string; webglRenderer: string }> {
    const cdpRenderer = await getGpuRendererFromElectronMain(this.app);
    const webglRenderer = await getWebglRenderer(this.page);
    expect(cdpRenderer, `CDP renderer should be hardware GPU`).not.toMatch(/SwiftShader|llvmpipe/i);
    return { cdpRenderer, webglRenderer };
  }

  newTrace(): PerfTrace {
    return new PerfTrace(this.page);
  }
}

export type PerfFixtures = {
  electronApp: ElectronApplication;
  page: Page;
  workspace: TestWorkspace;
  tier2: Tier2Harness;
};

export const test = base.extend<PerfFixtures>({
  // eslint-disable-next-line no-empty-pattern
  workspace: async ({}, use) => {
    const ws = createTestWorkspace({ name: 'tier2' });
    for (const g of Object.values(GENOMES)) {
      materializeFixtureFile(g.fixture, join(ws.dir, g.dest));
    }
    ws.git('add .');
    ws.git('commit -m "tier2: add genome fixtures"');
    await use(ws);
    ws.cleanup();
  },

  electronApp: async ({ workspace }, use) => {
    writeFileSync(BUILD_ENV_LOCAL, `API_PORT=${TEST_API_PORT}\n`);

    const userDataDir = mkdtempSync(join(USERDATA_ROOT, 'ud-'));
    writeFileSync(join(userDataDir, '.welcome-seen'), new Date().toISOString());

    const packagedPath = process.env.SMOKE_PACKAGED_PATH;
    const commonArgs = [
      `--workspace=${workspace.dir}`,
      `--user-data-dir=${userDataDir}`,
      '--e2e',
      ...(process.env.CI ? ['--no-sandbox'] : []),
    ];
    const DEV_SHELL_LEAKS = [
      'API_PORT',
      'VITE_API_URL',
      'SENTRY_DSN',
      'VITE_SENTRY_DSN',
      'APPLE_ID',
      'APPLE_APP_SPECIFIC_PASSWORD',
      'APPLE_TEAM_ID',
      'ENV',
      'DESKTOP_DEBUG_PORT',
    ];
    const launchEnv: NodeJS.ProcessEnv = { ...process.env };
    if (packagedPath) {
      for (const k of DEV_SHELL_LEAKS) delete launchEnv[k];
    }
    let app: ElectronApplication | null = null;
    try {
      const env = {
        ...launchEnv,
        NODE_ENV: 'test',
        DESKTOP_DEV_PORT: '',
      };
      if (packagedPath) {
        ({ app } = await launchPackagedElectronOverCdp({
          executablePath: packagedPath,
          args: commonArgs,
          env,
          timeoutMs: 60_000,
        }));
      } else {
        app = await _electron.launch({
          args: [ELECTRON_MAIN, ...commonArgs],
          env,
          timeout: 60_000,
        });
      }
      await use(app);
    } finally {
      await app?.close().catch(() => undefined);
      if (existsSync(BUILD_ENV_LOCAL)) unlinkSync(BUILD_ENV_LOCAL);
      rmSync(userDataDir, { recursive: true, force: true });
    }
  },

  page: async ({ electronApp, workspace }, use) => {
    const page = await electronApp.firstWindow();
    await page.waitForLoadState('domcontentloaded');

    if (!process.env.SMOKE_PACKAGED_PATH) {
      await electronApp.evaluate(async ({ BrowserWindow }, wsPath) => {
        const win = BrowserWindow.getAllWindows()[0];
        if (win) win.webContents.send('workspace:set-path', wsPath);
      }, workspace.dir);
    }

    await page.waitForSelector('[data-testid="file-tree-item"]', { timeout: 20_000 });

    await use(page);
  },

  tier2: async ({ page, electronApp, workspace }, use) => {
    await use(new Tier2Harness(page, electronApp, workspace));
  },
});

export { expect };
