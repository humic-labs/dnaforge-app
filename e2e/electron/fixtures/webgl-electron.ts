import { type ElectronApplication, type Page } from '@playwright/test';
import type { ToolboxStatusResponse } from '@waypoint/api-client/models';
import { existsSync, mkdirSync, rmSync, unlinkSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { dirname, join } from 'path';
import { ELECTRON_E2E_API_PORT } from '../helpers/e2e-api-port';
import {
  closeObservedChildProcess,
  assertE2eElectronGenerationReleased,
  holdE2eElectronGeneration,
  observeChildProcessClose,
  readChildProcessCloseFailure,
  retainE2eElectronGeneration,
  sampleE2eElectronGeneration,
  waitForE2eElectronGenerationRelease,
  type ChildProcessCloseObservation,
  type E2eElectronGeneration,
} from '../helpers/e2e-owned-processes';
import { e2eSessionHeaders, e2eSessionToken } from './session-token';
import { createDisposableScenarioTestProfile } from '../../helpers/disposable-scenario-profile';

export const ELECTRON_MAIN =
  process.env.DNAFORGE_E2E_ISOLATED_MAIN ??
  join(__dirname, '../../../apps/desktop/out/main/index.js');

const TEST_USERDATA_ROOT =
  process.env.DNAFORGE_E2E_USERDATA_ROOT || join(tmpdir(), 'dnaforge-electron-test-profiles');
const BUILD_ENV_LOCAL = join(dirname(ELECTRON_MAIN), '.env.local');
const webglElectronDiagnostics = new WeakMap<
  ElectronApplication,
  {
    userData: string;
    output: string[];
    nativeProcess: ReturnType<ElectronApplication['process']>;
    retainedStdio: ReadonlyArray<ReturnType<ElectronApplication['process']>['stdio'][number]>;
    closeObservation: ChildProcessCloseObservation;
    exitObserved: boolean | null;
    closeObserved: boolean | null;
    generation?: E2eElectronGeneration;
    preparation?: Promise<void>;
  }
>();
let latestWebGLGeneration: E2eElectronGeneration | undefined;

type WebGLUserDataOptions = {
  sidecarMode?: 'shared' | 'isolated';
};

type AnnotationToolboxReadiness = Readonly<{
  status: 'ready' | 'provisioning' | 'invalid';
  failures: string[];
  annotationComponentCount: number;
  activeDownloadCount: number;
}>;

type AnnotationToolboxReadinessOptions = Readonly<{
  allowAbsent?: boolean;
  fetchImpl?: typeof fetch;
  nowMs?: () => number;
  sidecarBaseUrl?: string;
  timeoutMs?: number;
  waitForNextPoll?: (pollIntervalMs: number) => Promise<void>;
}>;

const ANNOTATION_TOOLBOX_READINESS_TIMEOUT_MS = 135_000;
const ANNOTATION_TOOLBOX_POLL_INTERVAL_MS = 1_000;

export function ciPrestartedAnnotationSidecarBaseUrl(
  env: NodeJS.ProcessEnv = process.env
): string | null {
  return env.GITHUB_ACTIONS === 'true' && env.GITHUB_JOB === 'e2e-electron-molstar-live'
    ? `http://127.0.0.1:${ELECTRON_E2E_API_PORT}`
    : null;
}

export function classifyAnnotationToolboxReadiness(payload: unknown): AnnotationToolboxReadiness {
  const toolbox = payload as Partial<ToolboxStatusResponse> | null;
  const capabilities =
    toolbox && typeof toolbox === 'object' && Array.isArray(toolbox.capabilities)
      ? toolbox.capabilities
      : null;
  const annotationCapabilities =
    capabilities?.filter(
      (capability) =>
        capability &&
        typeof capability === 'object' &&
        (capability as { id?: unknown }).id === 'annotation'
    ) ?? [];
  if (annotationCapabilities.length !== 1) {
    return {
      status: 'invalid',
      failures: [`annotation-capability-count-invalid:${annotationCapabilities.length}`],
      annotationComponentCount: 0,
      activeDownloadCount: 0,
    };
  }

  const annotation = annotationCapabilities[0];
  if (!Array.isArray(annotation.components)) {
    return {
      status: 'invalid',
      failures: ['annotation-components-invalid'],
      annotationComponentCount: 0,
      activeDownloadCount: 0,
    };
  }
  const components = annotation.components;
  const failures: string[] = [];
  let invalid = false;
  let provisioning = false;
  if (annotation?.status !== 'ready') {
    failures.push(`annotation-capability-not-ready:${String(annotation.status)}`);
    if (annotation.status === 'downloading') provisioning = true;
    else invalid = true;
  }
  const componentIds = new Set(
    components
      .filter((component) => component && typeof component === 'object')
      .map((component) => String((component as { id?: unknown }).id))
  );
  for (const component of components) {
    const id =
      component && typeof component === 'object' ? (component as { id?: unknown }).id : undefined;
    const componentStatus =
      component && typeof component === 'object'
        ? (component as { status?: unknown }).status
        : undefined;
    if (typeof id !== 'string' || id.length === 0) {
      failures.push(`annotation-component-id-invalid:${String(id)}`);
      invalid = true;
    }
    if (componentStatus === 'ready') continue;
    failures.push(`annotation-component-not-ready:${String(id)}:${String(componentStatus)}`);
    if (componentStatus === 'downloading') provisioning = true;
    else invalid = true;
  }
  if (!componentIds.has('databases')) {
    failures.push('annotation-databases-component-missing');
    invalid = true;
  }
  if (components.length < 2) {
    failures.push('annotation-tool-component-missing');
    invalid = true;
  }

  const downloads = toolbox && typeof toolbox === 'object' ? toolbox.downloads : undefined;
  let activeDownloadCount = 0;
  if (downloads !== undefined && downloads !== null) {
    if (typeof downloads !== 'object' || Array.isArray(downloads)) {
      failures.push('annotation-downloads-invalid');
      invalid = true;
    } else {
      for (const [id, download] of Object.entries(downloads)) {
        const phase =
          download && typeof download === 'object'
            ? (download as { phase?: unknown }).phase
            : undefined;
        if (phase === 'done') continue;
        activeDownloadCount += 1;
        failures.push(`annotation-download-active:${id}:${String(phase)}`);
        if (phase === 'pending' || phase === 'downloading' || phase === 'extracting') {
          provisioning = true;
        } else {
          invalid = true;
        }
      }
    }
  }

  return {
    status: invalid ? 'invalid' : provisioning ? 'provisioning' : 'ready',
    failures,
    annotationComponentCount: components.length,
    activeDownloadCount,
  };
}

export async function waitForAnnotationToolboxReadiness(
  options: AnnotationToolboxReadinessOptions = {}
): Promise<
  Omit<AnnotationToolboxReadiness, 'status'> & {
    status: AnnotationToolboxReadiness['status'] | 'absent';
    attempts: number;
    elapsedMs: number;
  }
> {
  const fetchImpl = options.fetchImpl ?? fetch;
  const nowMs = options.nowMs ?? Date.now;
  const sidecarBaseUrl = options.sidecarBaseUrl ?? `http://127.0.0.1:${ELECTRON_E2E_API_PORT}`;
  const timeoutMs = options.timeoutMs ?? ANNOTATION_TOOLBOX_READINESS_TIMEOUT_MS;
  const waitForNextPoll =
    options.waitForNextPoll ??
    ((pollIntervalMs: number) =>
      new Promise<void>((resolve) => setTimeout(resolve, pollIntervalMs)));
  const startedAt = nowMs();
  let attempts = 0;
  let lastReadiness: AnnotationToolboxReadiness | null = null;

  while (nowMs() - startedAt < timeoutMs) {
    attempts += 1;
    const remainingMs = Math.max(1, timeoutMs - (nowMs() - startedAt));
    let response: Response;
    try {
      response = await fetchImpl(`${sidecarBaseUrl.replace(/\/$/u, '')}/toolbox/status`, {
        headers: e2eSessionHeaders(),
        signal: AbortSignal.timeout(Math.min(15_000, remainingMs)),
      });
    } catch (cause) {
      const socketError = cause instanceof Error ? cause.cause : undefined;
      if (
        options.allowAbsent &&
        new URL(sidecarBaseUrl).hostname === '127.0.0.1' &&
        attempts === 1 &&
        socketError &&
        typeof socketError === 'object' &&
        'code' in socketError &&
        socketError.code === 'ECONNREFUSED'
      ) {
        return {
          status: 'absent',
          failures: [],
          annotationComponentCount: 0,
          activeDownloadCount: 0,
          attempts,
          elapsedMs: nowMs() - startedAt,
        };
      }
      throw new Error(
        `annotation toolbox readiness request failed: ${cause instanceof Error ? cause.message : String(cause)} (${sidecarBaseUrl})`,
        { cause }
      );
    }
    if (!response.ok) {
      throw new Error(`annotation toolbox readiness returned HTTP ${response.status}`);
    }
    lastReadiness = classifyAnnotationToolboxReadiness(await response.json());
    if (lastReadiness.status === 'ready') {
      return {
        ...lastReadiness,
        attempts,
        elapsedMs: nowMs() - startedAt,
      };
    }
    if (lastReadiness.status === 'invalid') {
      throw new Error(`annotation toolbox readiness invalid: ${lastReadiness.failures.join(', ')}`);
    }
    await waitForNextPoll(ANNOTATION_TOOLBOX_POLL_INTERVAL_MS);
  }

  throw new Error(
    `annotation toolbox provisioning timed out after ${timeoutMs}ms: ` +
      `${lastReadiness?.failures.join(', ') ?? 'no status response'}`
  );
}

export function createWebGLUserData(prefix: string, options: WebGLUserDataOptions = {}): string {
  if (latestWebGLGeneration) assertE2eElectronGenerationReleased(latestWebGLGeneration);
  mkdirSync(TEST_USERDATA_ROOT, { recursive: true });

  const userData = createDisposableScenarioTestProfile(TEST_USERDATA_ROOT, `${prefix}-`);
  writeFileSync(join(userData, '.welcome-seen'), new Date().toISOString());
  if (options.sidecarMode === 'isolated') {
    if (existsSync(BUILD_ENV_LOCAL)) unlinkSync(BUILD_ENV_LOCAL);
  } else {
    writeFileSync(BUILD_ENV_LOCAL, `API_PORT=${ELECTRON_E2E_API_PORT}\n`);
  }
  return userData;
}

export function createWebGLElectronEnv(): NodeJS.ProcessEnv {
  const { DESKTOP_DEV_PORT: _unused, ...rest } = process.env;
  const env: NodeJS.ProcessEnv = {
    ...rest,
    NODE_ENV: 'test',
    WAYPOINT_TEST: '1',

    DNAFORGE_MCP_SESSION_TOKEN: e2eSessionToken(),

    DNAFORGE_HUMAN_OPERATION_TOKEN:
      rest.DNAFORGE_HUMAN_OPERATION_TOKEN?.trim() || `e2e-human-${e2eSessionToken()}`,
  };

  if (process.env.PLAYWRIGHT_GPU_AVAILABLE === '1') {
    delete env.ELECTRON_DISABLE_GPU;
    delete env.WAYPOINT_E2E_FORCE_SWIFTSHADER;
  } else if (process.env.CI) {
    env.ELECTRON_DISABLE_GPU ??= '1';
    if (env.ELECTRON_DISABLE_GPU === '1') env.WAYPOINT_E2E_FORCE_SWIFTSHADER ??= '1';
  } else {
    delete env.ELECTRON_DISABLE_GPU;
  }

  return env;
}

export function registerWebGLElectronDiagnostics(
  electronApp: ElectronApplication,
  userData: string
): void {
  const output: string[] = [];
  const liveConfirmation = process.env.DNAFORGE_REMOTE_CONFIRMATION_DIAGNOSTICS_LIVE === '1';
  const partialLines = { stdout: '', stderr: '' };
  const confirmationPrefix = '[remote-genomics] confirmation failed:';
  const append = (stream: 'stdout' | 'stderr', chunk: Buffer | string): void => {
    output.push(`[${stream}] ${String(chunk)}`);
    while (output.join('').length > 64 * 1024) output.shift();
    if (!liveConfirmation) return;
    const lines = (partialLines[stream] + String(chunk)).split('\n');
    partialLines[stream] = lines.pop() ?? '';
    if (partialLines[stream].length > 4096) partialLines[stream] = '';
    for (const line of lines) {
      if (!line.startsWith(confirmationPrefix) || line.length > 4096) continue;
      try {
        const parsed: unknown = JSON.parse(line.slice(confirmationPrefix.length));
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) continue;
        const fields = parsed as Record<string, unknown>;
        const safe: Record<string, number | boolean | string | null> = {};
        for (const key of [
          'elapsedMs',
          'timeoutMs',
          'status',
          'capturedGeneration',
          'currentGeneration',
        ]) {
          if (typeof fields[key] === 'number' && Number.isFinite(fields[key]))
            safe[key] = fields[key];
        }
        for (const key of [
          'deadlineFired',
          'clientAborted',
          'responseReceived',
          'rangeContractValid',
          'capturedTransportStillCurrent',
          'sourceStopped',
        ]) {
          if (typeof fields[key] === 'boolean' || fields[key] === null) safe[key] = fields[key];
        }
        const vocabulary: Record<string, string[]> = {
          bodyPhase: ['not-started', 'waiting-for-byte-or-eof'],
          category: [
            'source-changed',
            'client-cancelled',
            'deadline',
            'network',
            'range-contract',
            'body',
          ],
          networkCode: [
            'ECONNREFUSED',
            'ECONNRESET',
            'ETIMEDOUT',
            'EPIPE',
            'UND_ERR_SOCKET',
            'UND_ERR_CONNECT_TIMEOUT',
            'UND_ERR_HEADERS_TIMEOUT',
            'UND_ERR_BODY_TIMEOUT',
          ],
        };
        for (const [key, allowed] of Object.entries(vocabulary)) {
          if (typeof fields[key] === 'string' && allowed.includes(fields[key]))
            safe[key] = fields[key];
          else if (fields[key] === null) safe[key] = null;
        }
        console.warn(confirmationPrefix, JSON.stringify(safe));
      } catch {}
    }
  };
  const nativeProcess = electronApp.process();

  const retainedStdio = Array.isArray(nativeProcess.stdio)
    ? [...nativeProcess.stdio]
    : [nativeProcess.stdin, nativeProcess.stdout, nativeProcess.stderr];
  const closeObservation = observeChildProcessClose(nativeProcess, retainedStdio);
  nativeProcess.stdout?.on('data', (chunk: Buffer | string) => append('stdout', chunk));
  nativeProcess.stderr?.on('data', (chunk: Buffer | string) => append('stderr', chunk));
  const diagnostics = {
    userData,
    output,
    nativeProcess,
    retainedStdio,
    closeObservation,
    exitObserved: null as boolean | null,
    closeObserved: null as boolean | null,
  };
  webglElectronDiagnostics.set(electronApp, diagnostics);
  if (typeof nativeProcess.once === 'function') {
    diagnostics.exitObserved = false;
    diagnostics.closeObserved = false;
    nativeProcess.once('exit', () => {
      diagnostics.exitObserved = true;
    });
    nativeProcess.once('close', () => {
      diagnostics.closeObserved = true;
    });
  }
}

export function prepareWebGLElectron(
  electronApp: ElectronApplication,
  userData: string
): Promise<void> {
  if (!webglElectronDiagnostics.has(electronApp))
    registerWebGLElectronDiagnostics(electronApp, userData);
  const diagnostics = webglElectronDiagnostics.get(electronApp)!;
  if (diagnostics.preparation) return diagnostics.preparation;
  const generation = retainE2eElectronGeneration(
    diagnostics.nativeProcess,
    diagnostics.retainedStdio,
    userData
  );
  diagnostics.generation = generation;
  latestWebGLGeneration = generation;
  diagnostics.preparation = sampleE2eElectronGeneration(generation);
  return diagnostics.preparation;
}

export function printWebGLElectronDiagnostics(
  electronApp: ElectronApplication,
  reason = 'test failed'
): void {
  const diagnostics = webglElectronDiagnostics.get(electronApp);
  if (!diagnostics) return;
  const process = diagnostics.nativeProcess;
  const currentStdio = Array.isArray(process.stdio)
    ? process.stdio
    : [process.stdin, process.stdout, process.stderr];
  const streamFacts = (streams: typeof diagnostics.retainedStdio) =>
    streams.map((stream) =>
      stream === null
        ? null
        : stream === undefined
          ? { unknown: true }
          : {
              closed: stream.closed ?? null,
              destroyed: stream.destroyed ?? null,
              readableEnded: 'readableEnded' in stream ? stream.readableEnded : null,
              writableFinished: 'writableFinished' in stream ? stream.writableFinished : null,
            }
    );
  const failure = readChildProcessCloseFailure(process);
  const closeFacts = {
    pid: process.pid ?? null,
    exitCode: process.exitCode ?? null,
    signalCode: process.signalCode ?? null,
    exitObserved: diagnostics.exitObserved,
    closeObserved: diagnostics.closeObserved,
    retainedStdio: streamFacts(diagnostics.retainedStdio),
    currentStdio: streamFacts(currentStdio),
    sameStdioReferences: diagnostics.retainedStdio.map(
      (stream, index) => stream === currentStdio[index]
    ),
    failure: failure
      ? {
          primaryStage: failure.primaryStage,
          secondaryStages: failure.secondary.map(({ stage }) => stage),
          releaseObserved: failure.releaseObserved,
        }
      : null,
  };
  console.error(
    [
      `[webgl-electron-runtime-diagnostics] ${reason}`,
      `childClose=${JSON.stringify(closeFacts)}`,
      `pid=${process.pid ?? 'unknown'} exitCode=${process.exitCode ?? 'running'}`,
      `mainBootLog=${join(diagnostics.userData, 'logs', 'main-boot.log')}`,
      '--- main process output ---',
      diagnostics.output.join('').trimEnd() || '(no captured stdout/stderr)',
    ].join('\n')
  );
}

export async function prepareWebGLPage(page: Page): Promise<void> {
  page.on('pageerror', (err) => console.error('[page error]', err.message));
  page.on('console', (msg) => {
    const type = msg.type();
    if (type === 'error') {
      const location = msg.location();
      const source = location.url ? ` ${location.url}:${location.lineNumber}` : '';
      console.error(`[renderer error]${source}`, msg.text());
    }
  });
  page.on('requestfailed', (request) => {
    const failure = request.failure();
    if (failure?.errorText.includes('ERR_CONNECTION_REFUSED')) {
      console.error(
        '[renderer request failed]',
        request.method(),
        request.url(),
        failure.errorText
      );
    }
  });

  await page.waitForFunction(
    () => document.querySelector('[data-testid="files-button"]') !== null,
    null,
    { timeout: 30_000 }
  );
  await page.evaluate(async () => {
    const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
    const w = window as unknown as {
      __skipWelcome?: boolean;
      __webglExposeForTests?: boolean;
      __test?: {
        closeAllTabs?: () => void;
      };
      __waypoint_clearToasts?: () => void;
    };
    w.__skipWelcome = true;
    w.__webglExposeForTests = true;
    w.__test?.closeAllTabs?.();
    for (let attempt = 0; attempt < 20; attempt += 1) {
      w.__waypoint_clearToasts?.();
      await sleep(100);
    }
  });
}

export async function cleanupWebGLElectron(
  app: ElectronApplication | null,
  userData: string | null
): Promise<void> {
  if (app) await closeAndVerifyExited(app);
  if (existsSync(BUILD_ENV_LOCAL)) unlinkSync(BUILD_ENV_LOCAL);
  if (userData) rmSync(userData, { recursive: true, force: true });
}

export async function closeAndVerifyExited(app: ElectronApplication): Promise<void> {
  const diagnostics = webglElectronDiagnostics.get(app);
  let primaryPresent = false;
  let primary: unknown;
  const remember = (value: unknown): void => {
    if (primaryPresent) {
      if (diagnostics?.generation)
        holdE2eElectronGeneration(diagnostics.generation, 'WebGL close secondary', value);
    } else {
      primaryPresent = true;
      primary = value;
    }
  };
  try {
    if (diagnostics?.preparation) await diagnostics.preparation;
    if (diagnostics?.generation) await sampleE2eElectronGeneration(diagnostics.generation);
  } catch (value) {
    remember(value);
  }
  let proc: ReturnType<ElectronApplication['process']> | null = null;
  try {
    proc = diagnostics?.nativeProcess ?? app.process();
  } catch {
    proc = null;
  }
  if (!proc) {
    await Promise.race([
      app.close().catch(() => undefined),
      new Promise<void>((resolve) => setTimeout(resolve, 5_000)),
    ]);
    return;
  }
  try {
    await closeObservedChildProcess({
      process: proc,
      retainedStdio: diagnostics?.retainedStdio,
      closeObservation: diagnostics?.closeObservation,
      ownedGeneration: diagnostics?.generation,
      requestGracefulClose: () => app.close(),
    });
  } catch (value) {
    remember(value);
  }
  if (diagnostics?.generation) {
    try {
      await waitForE2eElectronGenerationRelease(diagnostics.generation);
    } catch (value) {
      remember(value);
    }
  }
  if (primaryPresent) {
    try {
      printWebGLElectronDiagnostics(app, 'child close failed');
    } catch {
      throw primary;
    }
    throw primary;
  }
  if (process.env.DNAFORGE_E2E_CLOSE_DIAGNOSTICS === '1') {
    try {
      printWebGLElectronDiagnostics(app, 'child close returned');
    } catch {
      return;
    }
  }
}
