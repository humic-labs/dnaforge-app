import { _electron, type ElectronApplication, type Page, type CDPSession } from '@playwright/test';
import { realpathSync, rmSync } from 'fs';
import { join, resolve } from 'path';
import { computeRuntimeSourceFingerprint } from '../../../apps/desktop/src/main/build-source-fingerprint';
import { ASSEMBLY_OVERVIEW_CACHE_CONTRACT_TOKEN } from '../../../apps/desktop/src/main/ipc/assembly-overview-texture-cache';
import { DNAFORGE_REFERENCE_ASSET_ROOT_ENV } from '../../../apps/desktop/src/main/reference-assets/reference-asset-cache-root';
import {
  ELECTRON_MAIN,
  cleanupWebGLElectron,
  createWebGLElectronEnv,
  createWebGLUserData,
  prepareWebGLPage,
} from '../fixtures/webgl-electron';
import { createTestWorkspace } from '../fixtures/git-workspace';
import { ensurePlaywrightFfmpegInstalled } from '../playwright-ffmpeg';
import { ELECTRON_APPLICATION_ROOT } from '../helpers/electron-application-paths';
import { waitForPaintFlush } from '../../helpers/wait-for-settled';

export const REPO_ROOT = join(__dirname, '../../..');
const APPLICATION_ROOT = ELECTRON_APPLICATION_ROOT;

export interface IndexedApp {
  app: ElectronApplication;
  page: Page;
  userData: string;
  workspace: string;
  cdp: CDPSession;
  provenance: RuntimeProvenance;
}

interface RuntimeProvenance {
  kind: string;
  appName: string;
  appVersion: string;
  isPackaged: boolean;
  appPath: string | null;
  execPath: string | null;
  cwd: string | null;
  userDataPath: string | null;
  projectRoot: string | null;
  apiUrl: string | null;
  pid: number | null;
  startedAtMs: number | null;
  desktopDevPort: string | null;
  desktopHmrPort: string | null;
  nodeEnv: string | null;
  waypointTest: string | null;
  cacheContractToken: string | null;
  buildSourceFingerprint: string | null;
}

interface RendererBuildIdentity {
  appVersion: string;
  mode: string;
  sourceFingerprint: string;
}

function comparablePath(path: string | null): string | null {
  if (!path) return null;
  try {
    return realpathSync(path);
  } catch {
    return resolve(path);
  }
}

export function currentRuntimeSourceFingerprint(): string {
  return computeRuntimeSourceFingerprint({ repoRoot: APPLICATION_ROOT, mode: 'test' });
}

async function assertIndexedRuntimeProvenance(
  page: Page,
  expectedUserData: string
): Promise<RuntimeProvenance> {
  const expectedSourceFingerprint = currentRuntimeSourceFingerprint();
  const provenance = await page.evaluate(async () => {
    const api = (
      window as unknown as {
        electronAPI?: {
          runtime?: { getProvenance?: () => Promise<RuntimeProvenance> };
        };
      }
    ).electronAPI;
    return api?.runtime?.getProvenance ? api.runtime.getProvenance() : null;
  });
  const rendererBuild = await page.evaluate(() => {
    return (
      window as unknown as {
        __WAYPOINT_RENDERER_BUILD__?: RendererBuildIdentity;
      }
    ).__WAYPOINT_RENDERER_BUILD__;
  });
  if (!provenance) {
    throw new Error('Indexed-view harness runtime provenance missing from window.electronAPI.');
  }

  const failures: string[] = [];
  const expectedRepoRoot = comparablePath(APPLICATION_ROOT);
  const actualRepoRoot = comparablePath(provenance.projectRoot);
  const expectedUserDataPath = comparablePath(expectedUserData);
  const actualUserDataPath = comparablePath(provenance.userDataPath);

  if (provenance.kind !== 'electron-main') failures.push(`kind=${provenance.kind}`);
  if (provenance.isPackaged) failures.push('isPackaged=true');
  if (actualRepoRoot !== expectedRepoRoot) {
    failures.push(`projectRoot=${provenance.projectRoot} expected=${APPLICATION_ROOT}`);
  }
  if (actualUserDataPath !== expectedUserDataPath) {
    failures.push(`userDataPath=${provenance.userDataPath} expected=${expectedUserData}`);
  }
  if (!provenance.apiUrl || !/^https?:\/\/[^/]+:\d+$/.test(provenance.apiUrl)) {
    failures.push(`apiUrl=${provenance.apiUrl ?? '(missing)'}`);
  }
  if (provenance.waypointTest !== '1') {
    failures.push(`waypointTest=${provenance.waypointTest ?? '(missing)'}`);
  }
  if (provenance.cacheContractToken !== ASSEMBLY_OVERVIEW_CACHE_CONTRACT_TOKEN) {
    failures.push(
      `cacheContractToken=${provenance.cacheContractToken ?? '(missing)'} expected=${ASSEMBLY_OVERVIEW_CACHE_CONTRACT_TOKEN}`
    );
  }
  if (provenance.buildSourceFingerprint !== expectedSourceFingerprint) {
    failures.push(
      `main buildSourceFingerprint=${provenance.buildSourceFingerprint ?? '(missing)'} expected=${expectedSourceFingerprint}`
    );
  }
  if (!rendererBuild) {
    failures.push('renderer build identity missing (__WAYPOINT_RENDERER_BUILD__)');
  } else if (rendererBuild.sourceFingerprint !== expectedSourceFingerprint) {
    failures.push(
      `renderer sourceFingerprint=${rendererBuild.sourceFingerprint} expected=${expectedSourceFingerprint}`
    );
  }

  if (failures.length > 0) {
    throw new Error(
      [
        'Indexed-view harness attached to an invalid runtime target:',
        ...failures.map((failure) => `  - ${failure}`),
        `provenance=${JSON.stringify(provenance)}`,
      ].join('\n')
    );
  }

  console.log(
    `[indexed runtime] ${JSON.stringify({
      appName: provenance.appName,
      appVersion: provenance.appVersion,
      pid: provenance.pid,
      projectRoot: provenance.projectRoot,
      userDataPath: provenance.userDataPath,
      apiUrl: provenance.apiUrl,
      cacheContractToken: provenance.cacheContractToken,
      mainSource: provenance.buildSourceFingerprint,
      rendererSource: rendererBuild?.sourceFingerprint ?? null,
    })}`
  );
  return provenance;
}

interface LaunchIndexedAppOptions {
  sidecarMode?: 'shared' | 'isolated';
  isolatedReferenceAssetCache?: boolean;
  coveragePyramidCacheRoot?: string;
  recordVideoDir?: string;
}

export async function launchIndexedApp(
  label: string,
  options: LaunchIndexedAppOptions = {}
): Promise<IndexedApp> {
  const userData = createWebGLUserData(label, { sidecarMode: options.sidecarMode });
  const env = createWebGLElectronEnv();
  if (options.isolatedReferenceAssetCache) {
    env[DNAFORGE_REFERENCE_ASSET_ROOT_ENV] = join(userData, 'reference-assets');
  }
  if (options.coveragePyramidCacheRoot) {
    env.WAYPOINT_COVERAGE_PYRAMID_CACHE_DIR = options.coveragePyramidCacheRoot;
  }
  let app: ElectronApplication | null = null;
  let workspace: string | undefined;
  try {
    const project = createTestWorkspace({
      name: label,
      empty: true,
      onAllocated: (dir) => {
        workspace = dir;
      },
    });
    workspace = realpathSync(project.dir);
    if (options.recordVideoDir) ensurePlaywrightFfmpegInstalled();
    app = await _electron.launch({
      cwd: APPLICATION_ROOT,
      ...(options.recordVideoDir ? { recordVideo: { dir: options.recordVideoDir } } : {}),
      args: [
        ELECTRON_MAIN,
        `--workspace=${workspace}`,
        `--user-data-dir=${userData}`,
        '--e2e',
        ...(process.env.CI ? ['--no-sandbox'] : []),
      ],
      env,
      timeout: 30_000,
    });
    forwardIndexedMainProcessDiagnostics(app);
    const page = await app.firstWindow();
    page.on('console', (m) => {
      if (m.type() === 'error') console.log(`[page:error] ${m.text()}`);
    });
    if (process.env.WAYPOINT_ANNOTATION_TILE_PYRAMID === '1') {
      await page.addInitScript(() => {
        (
          window as unknown as { __WAYPOINT_ANNOTATION_TILE_PYRAMID?: boolean }
        ).__WAYPOINT_ANNOTATION_TILE_PYRAMID = true;
      });
    }
    await prepareWebGLPage(page);
    const provenance = await assertIndexedRuntimeProvenance(page, userData);
    await page.evaluate(() => {
      (window as unknown as { __webglExposeForTests?: boolean }).__webglExposeForTests = true;
    });
    await app.evaluate(({ BrowserWindow }) => {
      const win = BrowserWindow.getAllWindows()[0];
      win?.setContentSize?.(1680, 1500);
    });
    await page.waitForFunction(
      (path) =>
        (window as unknown as { __test?: { getWorkspaceRootPaths?: () => string[] } }).__test
          ?.getWorkspaceRootPaths?.()
          .includes(path) ?? false,
      workspace,
      { timeout: 30_000 }
    );
    const cdp = await page.context().newCDPSession(page);
    await cdp.send('Page.enable');
    return { app, page, userData, workspace, cdp, provenance };
  } catch (error) {
    await cleanupWebGLElectron(app, userData);
    if (workspace) rmSync(workspace, { recursive: true, force: true });
    throw error;
  }
}

function forwardIndexedMainProcessDiagnostics(app: ElectronApplication): void {
  const proc = app.process();
  const forward = (stream: 'stdout' | 'stderr', chunk: Buffer): void => {
    const text = chunk.toString();
    if (!/[Ss]idecar|Traceback|uvicorn|ERROR|panic|killed|terminated|Address already/i.test(text))
      return;
    for (const line of text.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (trimmed.length > 0) console.log(`[indexed main ${stream}] ${trimmed.slice(0, 1000)}`);
    }
  };
  proc.stdout?.on('data', (chunk: Buffer) => forward('stdout', chunk));
  proc.stderr?.on('data', (chunk: Buffer) => forward('stderr', chunk));
}

export async function closeIndexedApp(ia: IndexedApp | null): Promise<void> {
  if (!ia) return;
  await cleanupWebGLElectron(ia.app, ia.userData);
  rmSync(ia.workspace, { recursive: true, force: true });
}

export async function waitForViewerAlive(page: Page, timeoutMs: number): Promise<boolean> {
  return page
    .waitForFunction(
      () => {
        document
          .querySelector('[data-testid="indexed-genome-visible-viewer"]')
          ?.scrollIntoView({ block: 'center' });
        const snap = (
          window as unknown as { __webglStateSnapshot?: () => { instances?: unknown[] } }
        ).__webglStateSnapshot?.();
        const insts = (snap?.instances ?? []) as Array<{
          app?: { alive?: boolean };
          visible?: boolean;
          container?: { connected?: boolean };
          frameCount?: number;
        }>;
        return insts.some(
          (i) => i?.app?.alive === true && i?.visible === true && (i?.frameCount ?? 0) >= 2
        );
      },
      null,
      { timeout: timeoutMs, polling: 500 }
    )
    .then(() => true)
    .catch(() => false);
}

export async function driveViewport(page: Page, start: number, end: number): Promise<boolean> {
  return page.evaluate(
    ({ start, end }) => {
      const wv = (
        window as unknown as {
          __test?: {
            workspaceViewer?: { setViewport?: (r: { start: number; end: number }) => void };
          };
        }
      ).__test?.workspaceViewer;
      if (!wv?.setViewport) return false;
      wv.setViewport({ start, end });
      return true;
    },
    { start, end }
  );
}

export interface ViewportRange {
  start: number;
  end: number;
}

export async function readViewportRange(page: Page): Promise<ViewportRange | null> {
  return page.evaluate(() => {
    const range = (
      window as unknown as {
        __test?: {
          workspaceViewer?: { getLastViewportRange?: () => ViewportRange | null };
        };
      }
    ).__test?.workspaceViewer?.getLastViewportRange?.();
    return range && Number.isFinite(range.start) && Number.isFinite(range.end)
      ? { start: range.start, end: range.end }
      : null;
  });
}

export async function readVisibleSpanBp(page: Page): Promise<number | null> {
  return page.evaluate(() => {
    const snap = (
      window as unknown as { __webglStateSnapshot?: () => { instances?: unknown[] } }
    ).__webglStateSnapshot?.();
    const insts = (snap?.instances ?? []) as Array<{
      app?: { alive?: boolean };
      visible?: boolean;
      frameCount?: number;
      state?: { zoom?: number };
      genome?: { length?: number } | null;
    }>;
    const inst =
      insts
        .filter((i) => i?.app?.alive === true && i?.visible === true)
        .sort((a, b) => (b?.frameCount ?? 0) - (a?.frameCount ?? 0))[0] ??
      [...insts].sort((a, b) => (b?.frameCount ?? 0) - (a?.frameCount ?? 0))[0];
    const zoom = inst?.state?.zoom;
    const genomeLength = inst?.genome?.length;
    return zoom != null && zoom > 0 && genomeLength != null ? genomeLength / zoom : null;
  });
}

export interface ViewportSpanResult {
  visBp: number | null;
  reached: boolean;
}

export async function frameSpanAroundCenter(
  page: Page,
  targetVisBp: number,
  opts: { timeoutMs?: number; tolerance?: number } = {}
): Promise<ViewportSpanResult> {
  const { timeoutMs = 15_000, tolerance = 0.02 } = opts;
  const range = await readViewportRange(page);
  if (!range) throw new Error('indexed viewer viewport range is unavailable');
  const center = (range.start + range.end) / 2;
  const half = targetVisBp / 2;
  if (!(await driveViewport(page, Math.round(center - half), Math.round(center + half)))) {
    throw new Error('indexed viewer viewport bridge is unavailable');
  }
  const deadline = Date.now() + timeoutMs;
  let visBp = await readVisibleSpanBp(page);
  while (!spanWithin(visBp, targetVisBp, tolerance) && Date.now() < deadline) {
    await waitForPaintFlush(page, 1);
    visBp = await readVisibleSpanBp(page);
  }
  await waitForPaintFlush(page, 2);
  return { visBp, reached: spanWithin(visBp, targetVisBp, tolerance) };
}

function spanWithin(visBp: number | null, targetVisBp: number, tolerance: number): boolean {
  return visBp != null && Math.abs(visBp - targetVisBp) <= targetVisBp * tolerance;
}
