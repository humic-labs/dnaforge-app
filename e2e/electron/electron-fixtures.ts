import {
  test as base,
  expect,
  _electron,
  type Page,
  type ElectronApplication,
  type TestInfo,
} from '@playwright/test';
import { e2eSessionToken } from './fixtures/session-token';
import { ELECTRON_APPLICATION_ROOT } from './helpers/electron-application-paths';
import { checkToolFailures } from '../helpers/tool-failure-gate';
import { createDisposableScenarioTestProfile } from '../helpers/disposable-scenario-profile';
import { readToolFailureRecords, resetToolFailureRecords } from '../helpers/tool-failure-records';
import {
  createTestWorkspace,
  createStagedWorkspace,
  type TestWorkspace,
} from './fixtures/git-workspace';
import { dirname, join, sep, win32 } from 'path';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import { findContainingPathBoundary } from '../../apps/desktop/src/shared/path-boundary';
import { isSupportedSequencePath } from '../../apps/desktop/src/shared/scientific-file-types';
import { sequenceDisplayName } from '../../apps/desktop/src/shared/sequence-presentation';
import {
  readFileSync,
  existsSync,
  mkdirSync,
  rmSync,
  statSync,
  realpathSync,
  openSync,
  fstatSync,
  readSync,
  closeSync,
  constants,
} from 'fs';
import { tmpdir } from 'os';
import { randomUUID } from 'node:crypto';
import {
  createProfileBoundNativeDocumentOwnerId,
  nativeDocumentProfileKey,
} from '../../apps/desktop/src/main/native-document-owner-identity';
import {
  assertE2eStartupAvailable,
  closeObservedChildProcess,
  e2eUvicornSidecarPids,
  readE2eProcessList,
  readE2eTcpListenerPids,
  readE2eWindowsSidecarPids,
  readChildProcessCloseFailure,
  stopE2eOwnedElectronProcesses,
  retainE2eElectronGeneration,
  sampleE2eElectronGeneration,
  assertE2eElectronGenerationReleased,
  waitForE2eElectronGenerationRelease,
  holdE2eElectronGeneration,
  type ChildProcessCloseFailure,
  type E2eElectronGeneration,
} from './helpers/e2e-owned-processes';
import { ELECTRON_E2E_API_PORT } from './helpers/e2e-api-port';
import { FixtureBuildEnv } from './helpers/fixture-build-env';
import { fixtureStartupSelection, type FixtureStartupMode } from './helpers/fixture-startup-mode';
import {
  resolveElectronE2eSidecarRuntime,
  type ElectronE2eSidecarOwnership,
  type ElectronE2eSidecarRuntime,
} from './helpers/e2e-sidecar-runtime';
import {
  coordinateFixtureDigest,
  workspaceFileTreeReadinessEntry,
  resolveMigratedFixtureSequence,
  sequenceFixtureCatalogPath,
} from './helpers/workspace-file-tree-readiness';
import { mountRendererWorkspace } from './helpers/renderer-workspace-mount';
import { applyExternalReplayPolicy } from './helpers/external-replay-policy';
import {
  describeElectronWindowTargets,
  selectMainElectronWindow,
} from './helpers/main-electron-window';
import { observeProtocolFailures } from './helpers/protocol-failure-observer';
import { ensurePlaywrightFfmpegInstalled } from './playwright-ffmpeg';
import type { useWorkspaceStore } from '../../apps/desktop/src/stores/workspaceStore';
import { redactTelemetryText } from '../../apps/desktop/src/shared/redact-telemetry';

import type {} from '../desktop/types/window';

declare global {
  interface Window {
    __workspaceStore: typeof useWorkspaceStore;
  }
}

export { ELECTRON_E2E_API_PORT } from './helpers/e2e-api-port';

function electronScaleArgs(deviceScaleFactor: number | undefined): string[] {
  return deviceScaleFactor === undefined
    ? []
    : [`--force-device-scale-factor=${deviceScaleFactor}`];
}

export interface OpenedSequenceDocument {
  tabId: string;
  documentId: string;
}

export async function openSequenceDocument(
  page: Page,
  sourcePath: string
): Promise<OpenedSequenceDocument> {
  const opened = await page.evaluate(async (path) => {
    const open = window.__test?.openFileAndGetDocument;
    if (!open) throw new Error('Native sequence document opener is unavailable');
    return open(path);
  }, sourcePath);
  expect(opened, `openFileAndGetDocument should open ${sourcePath}`).not.toBeNull();
  if (!opened) throw new Error(`Could not open sequence document: ${sourcePath}`);
  return opened;
}

export async function resolveSequenceDocumentId(
  page: Page,
  sourcePath: string,
  lookup: 'source' | 'registered' = 'source'
): Promise<string> {
  let documentId: string | null = null;
  await expect
    .poll(
      async () => {
        let lookupPath = sourcePath;
        if (lookup === 'registered') {
          const roots = await page.evaluate(() => window.__test?.getWorkspaceRootPaths?.() ?? []);
          const owner = findContainingPathBoundary(
            roots.map((path) => ({ path })),
            sourcePath
          );
          if (owner) lookupPath = sequenceFixtureCatalogPath(owner.path, sourcePath);
        }
        documentId = await page.evaluate(async (path) => {
          const resolve = window.__test?.resolveSequenceDocumentIdForSource;
          if (!resolve) throw new Error('Native sequence document resolver is unavailable');
          return resolve(path);
        }, lookupPath);
        return documentId;
      },
      { timeout: 15_000, message: `sequence source never resolved: ${sourcePath}` }
    )
    .not.toBeNull();
  if (!documentId) throw new Error(`Sequence source never resolved: ${sourcePath}`);
  return documentId;
}

const ELECTRON_MAIN =
  process.env.DNAFORGE_E2E_ISOLATED_MAIN ?? join(__dirname, '../../apps/desktop/out/main/index.js');
const ELECTRON_RENDERER_URL = pathToFileURL(
  join(dirname(ELECTRON_MAIN), '../renderer/index.html')
).href;

const defaultSidecarRuntime = resolveElectronE2eSidecarRuntime({
  env: process.env,
  defaultPort: ELECTRON_E2E_API_PORT,
  ownership: 'default',
});

export async function stopFixtureOwnedSidecar(
  runtime: ElectronE2eSidecarRuntime = defaultSidecarRuntime
): Promise<void> {
  if (runtime.externallyOwned) return;
  const conflicts = await sidecarPids(runtime.apiPort);
  if (conflicts.length > 0) {
    throw new Error(
      `Electron E2E refused unretained sidecar cleanup on :${runtime.apiPort}: ` +
        `${conflicts.slice(0, 10).join(', ')}. No processes were signalled.`
    );
  }
}

const TEST_USERDATA_ROOT =
  process.env.DNAFORGE_E2E_USERDATA_ROOT || join(tmpdir(), 'dnaforge-electron-test-profiles');

const BUILD_ENV_LOCAL = join(dirname(ELECTRON_MAIN), '.env.local');
const DEFAULT_EXTERNAL_REPLAY_DIR = join(
  __dirname,
  '../../apps/api/tests/fixtures/external/replay'
);
interface ElectronBootDiagnostics {
  userData?: string;
  output: string[];
  process?: ReturnType<ElectronApplication['process']>;
  stdio?: readonly [
    ReturnType<ElectronApplication['process']>['stdin'],
    ReturnType<ElectronApplication['process']>['stdout'],
    ReturnType<ElectronApplication['process']>['stderr'],
  ];
  diagnosticFailures?: Array<{ stage: string; value: unknown }>;
  teardownFailure?: ChildProcessCloseFailure;
  buildEnv?: FixtureBuildEnv;
  generation?: E2eElectronGeneration;
  generationObservation?: { stopped: boolean; timer?: NodeJS.Timeout; pending?: Promise<void> };
  generationAttentionReported?: boolean;
  finalizeTrace?: (failed: boolean) => Promise<void>;
}
const electronBootDiagnostics = new WeakMap<ElectronApplication, ElectronBootDiagnostics>();
let fixtureBuildEnv: FixtureBuildEnv | undefined;
let fixtureGeneration: E2eElectronGeneration | undefined;
const buildEnvGenerations = new WeakMap<FixtureBuildEnv, Set<E2eElectronGeneration>>();
let fixtureLaunchPending = false;
interface FixtureProfileAllocationFailure {
  path?: string;
  primaryPresent: boolean;
  primary: unknown;
  secondary: Array<{ stage: string; value: unknown }>;
}
let unresolvedFixtureProfileAllocation: FixtureProfileAllocationFailure | undefined;
let unresolvedFixtureLaunch:
  | {
      userData: string;
      app: ElectronApplication | null;
      primaryPresent: true;
      primary: unknown;
      secondary: Array<{ stage: string; value: unknown }>;
    }
  | undefined;

export function assertFixtureLaunchCustody(primaryFailure?: { value: unknown }): void {
  if (
    !fixtureLaunchPending &&
    !unresolvedFixtureLaunch &&
    !unresolvedFixtureProfileAllocation &&
    (!fixtureGeneration || fixtureGeneration.state === 'released') &&
    (!fixtureBuildEnv ||
      fixtureBuildEnv.state === 'installed' ||
      fixtureBuildEnv.state === 'restored')
  )
    return;
  if (primaryFailure) throw primaryFailure.value;
  throw new Error(
    'Electron E2E startup custody is unresolved; retain profile/env and request ROOT attention.'
  );
}

function retainFixtureProfileFailure(
  allocation: FixtureProfileAllocationFailure,
  primary: unknown
): void {
  allocation.primaryPresent = true;
  allocation.primary = primary;
  unresolvedFixtureProfileAllocation = allocation;
  try {
    console.error(
      'ROOT_ATTENTION: Electron fixture profile allocation custody unresolved; allocated path retained when known; next launch refused.'
    );
  } catch (value) {
    if (allocation.secondary.length < 8)
      allocation.secondary.push({ stage: 'profile attention diagnostic', value });
  }
}

function allocateFixtureProfile(prefix: string): string {
  assertFixtureLaunchCustody();
  const allocation: FixtureProfileAllocationFailure = {
    primaryPresent: false,
    primary: undefined,
    secondary: [],
  };
  unresolvedFixtureProfileAllocation = allocation;
  try {
    const path = createDisposableScenarioTestProfile(TEST_USERDATA_ROOT, prefix, (allocated) => {
      allocation.path = allocated;
    });
    if (allocation.path !== path)
      throw new Error('Electron fixture profile allocation callback binding is missing.');
    unresolvedFixtureProfileAllocation = undefined;
    return path;
  } catch (primary) {
    retainFixtureProfileFailure(allocation, primary);
    throw primary;
  }
}

export function readFixtureProfileAllocationFailure():
  | Readonly<FixtureProfileAllocationFailure>
  | undefined {
  return unresolvedFixtureProfileAllocation;
}

function installFixtureBuildEnv(apiPort: string): FixtureBuildEnv {
  if (fixtureBuildEnv && fixtureBuildEnv.state !== 'restored') {
    throw new Error('Electron fixture build env custody is unresolved; next fixture refused.');
  }

  fixtureBuildEnv = new FixtureBuildEnv(BUILD_ENV_LOCAL, apiPort);
  buildEnvGenerations.set(fixtureBuildEnv, new Set());
  fixtureBuildEnv.install();
  return fixtureBuildEnv;
}

async function restoreFixtureBuildEnv(
  buildEnv: FixtureBuildEnv,
  app: ElectronApplication | null,
  runtime: ElectronE2eSidecarRuntime,
  primaryFailure?: { value: unknown },
  inspectElectron = false
): Promise<void> {
  try {
    assertFixtureLaunchCustody(primaryFailure);
    if (inspectElectron) await stopE2eOwnedElectronProcesses(ELECTRON_MAIN, runtime.apiPort);
    await stopFixtureOwnedSidecar(runtime);
    const generations = buildEnvGenerations.get(buildEnv);
    if (!generations?.size) throw new Error('Electron fixture has no retained generation binding.');
    for (const generation of generations) {
      if (generation.state !== 'released') await sampleE2eElectronGeneration(generation);
      assertE2eElectronGenerationReleased(generation);
    }
    buildEnv.restore(() => {
      for (const generation of generations) assertE2eElectronGenerationReleased(generation);
    }, primaryFailure);
  } catch (value) {
    buildEnv.retainUnresolved('fixture environment release', value, primaryFailure);
    if (app) {
      const failure = electronBootDiagnostics.get(app)?.teardownFailure;
      if (failure) {
        if (!failure.primaryPresent) {
          failure.primaryPresent = true;
          failure.primary = value;
          failure.primaryStage = 'fixture environment release';
        }

        for (const fact of buildEnv.failure.secondary) {
          if (failure.secondary.length < 8) failure.secondary.push(fact);
        }
        if (!primaryFailure && failure.secondary.length < 8) {
          failure.secondary.push({ stage: 'fixture environment release', value });
        }
      }
    }
    throw primaryFailure ? primaryFailure.value : value;
  }
}

function assertFixtureBuildEnvReleased(buildEnv: FixtureBuildEnv): void {
  const generations = buildEnvGenerations.get(buildEnv);
  if (buildEnv.state !== 'restored' || !generations?.size) {
    throw new Error('Electron fixture env/profile custody is unresolved.');
  }
  for (const generation of generations) assertE2eElectronGenerationReleased(generation);
}

async function finishFixtureApp(
  app: ElectronApplication | null,
  buildEnv: FixtureBuildEnv,
  runtime: ElectronE2eSidecarRuntime,
  options: { diagnostics: boolean; primaryFailure?: { value: unknown }; inspectElectron?: boolean },
  disposeProfile: (assertReleased: () => void) => void
): Promise<void> {
  let primary = options.primaryFailure;
  const remember = (stage: string, value: unknown): void => {
    if (!primary) primary = { value };
    if (app) {
      const facts = electronBootDiagnostics.get(app)?.teardownFailure;

      if (
        facts &&
        facts.secondary.length < 8 &&
        (stage === 'fixture profile disposal' ||
          !facts.primaryPresent ||
          !Object.is(facts.primary, value))
      ) {
        facts.secondary.push({ stage, value });
      }
    }
  };
  if (app) {
    try {
      await closeAndVerifyExited(app, options);
    } catch (value) {
      remember('fixture close', value);
    }
  }
  try {
    await restoreFixtureBuildEnv(buildEnv, app, runtime, primary, options.inspectElectron);
  } catch (value) {
    remember('fixture env restoration', value);
  }
  if (buildEnv.state === 'restored') {
    try {
      disposeProfile(() => assertFixtureBuildEnvReleased(buildEnv));
    } catch (value) {
      buildEnv.retainUnresolved('fixture profile disposal', value, primary);
      remember('fixture profile disposal', value);
    }
  }
  if (primary) throw primary.value;
}

function reportGenerationAttention(diagnostics: ElectronBootDiagnostics): void {
  if (diagnostics.generationAttentionReported) return;
  diagnostics.generationAttentionReported = true;
  try {
    console.error(
      'ROOT_ATTENTION: Electron fixture generation observation failed; custody retained; next launch refused.'
    );
  } catch (value) {
    if (diagnostics.generation)
      holdE2eElectronGeneration(diagnostics.generation, 'generation attention diagnostic', value);
  }
}

function startGenerationObservation(diagnostics: ElectronBootDiagnostics): void {
  const generation = diagnostics.generation!;
  const observation = { stopped: false } as NonNullable<
    ElectronBootDiagnostics['generationObservation']
  >;
  diagnostics.generationObservation = observation;
  const schedule = (): void => {
    if (observation.stopped) return;
    observation.timer = setTimeout(() => {
      observation.timer = undefined;
      if (observation.stopped) return;
      const knownPids = new Set(generation.known.keys());
      observation.pending = sampleE2eElectronGeneration(generation, { identityOnly: true }).then(
        async () => {
          if (generation.current.some(({ pid }) => !knownPids.has(pid)))
            await sampleE2eElectronGeneration(generation);
        }
      );
      void observation.pending.then(
        () => {
          observation.pending = undefined;
          try {
            schedule();
          } catch (value) {
            holdE2eElectronGeneration(generation, 'generation observation timer', value);
            reportGenerationAttention(diagnostics);
          }
        },
        () => {
          observation.pending = undefined;
          reportGenerationAttention(diagnostics);
        }
      );
    }, 1_000);
  };
  schedule();
}

async function pauseGenerationObservation(diagnostics: ElectronBootDiagnostics): Promise<void> {
  const observation = diagnostics.generationObservation;
  if (!observation) return;
  observation.stopped = true;
  if (observation.timer) clearTimeout(observation.timer);
  if (observation.pending) await observation.pending;
}

function retainElectronChild(app: ElectronApplication): ReturnType<ElectronApplication['process']> {
  const diagnostics: ElectronBootDiagnostics = electronBootDiagnostics.get(app) ?? { output: [] };
  const child = diagnostics.process ?? app.process();
  diagnostics.process = child;
  electronBootDiagnostics.set(app, diagnostics);
  diagnostics.stdio ??= [child.stdin, child.stdout, child.stderr];
  return child;
}

function guardedWindowsFixtureOptions(
  options: NonNullable<Parameters<typeof _electron.launch>[0]>
) {
  const guardian = process.env.DNAFORGE_E2E_WINDOWS_GUARDIAN;
  if (!guardian || !win32.isAbsolute(guardian) || !statSync(guardian).isFile()) {
    throw new Error('Electron E2E Windows fixture requires the exact built process guardian.');
  }
  const require = createRequire(join(__dirname, '../../apps/desktop/package.json'));
  const electron: unknown = options.executablePath ?? require('electron');
  const loader = join(
    dirname(require.resolve('playwright-core/package.json')),
    'lib/server/electron/loader.js'
  );
  if (
    typeof electron !== 'string' ||
    !win32.isAbsolute(electron) ||
    !statSync(electron).isFile() ||
    !statSync(loader).isFile() ||
    !options.args?.includes(ELECTRON_MAIN)
  ) {
    throw new Error('Electron E2E Windows fixture requires the current Electron main and loader.');
  }
  if (
    [guardian, electron, loader, ...options.args].some((argument) => /["%\r\n!]/u.test(argument))
  ) {
    throw new Error('Electron E2E Windows fixture refuses ambiguous command-shell arguments.');
  }
  return {
    ...options,
    executablePath: guardian,
    args: ['--owner-pid', String(process.pid), '--', electron, '-r', loader, ...options.args],
  };
}

export async function launchFixtureElectron(
  userData: string,
  options: Parameters<typeof _electron.launch>[0]
): Promise<ElectronApplication> {
  assertFixtureLaunchCustody();
  const buildEnv = fixtureBuildEnv?.state === 'installed' ? fixtureBuildEnv : undefined;
  buildEnv?.assertLaunchAllowed();
  fixtureLaunchPending = true;
  let app: ElectronApplication | null = null;
  const recordVideoDir = process.env.DNAFORGE_E2E_RECORD_VIDEO_DIR;
  try {
    if (recordVideoDir) ensurePlaywrightFfmpegInstalled();
    const launchOptions = {
      ...options,
      cwd: options?.cwd ?? ELECTRON_APPLICATION_ROOT,
      ...(recordVideoDir
        ? { recordVideo: { dir: recordVideoDir, size: { width: 1280, height: 800 } } }
        : {}),
    };
    const windows = process.platform === 'win32';
    const guarded = windows ? guardedWindowsFixtureOptions(launchOptions ?? {}) : undefined;
    app = await _electron.launch(guarded ?? launchOptions);
    const diagnostics: ElectronBootDiagnostics = electronBootDiagnostics.get(app) ?? { output: [] };
    diagnostics.buildEnv = buildEnv;
    electronBootDiagnostics.set(app, diagnostics);
    const child = retainElectronChild(app);
    const windowsBinding = windows
      ? await app.evaluate(({ app }) => ({
          electronPid: process.pid,
          guardianPid: process.ppid,
          profile: app.getPath('userData'),
        }))
      : undefined;
    if (
      windowsBinding &&
      win32.resolve(windowsBinding.profile).toLowerCase() !== win32.resolve(userData).toLowerCase()
    ) {
      throw new Error('Electron E2E Windows app did not adopt its retained profile.');
    }
    const generation = retainE2eElectronGeneration(
      child,
      diagnostics.stdio!,
      userData,
      windowsBinding &&
        guarded && {
          electronPid: windowsBinding.electronPid,
          guardianPid: windowsBinding.guardianPid,
          guardianExecutable: guarded.executablePath,
          electronMain: ELECTRON_MAIN,
        }
    );
    diagnostics.generation = generation;
    fixtureGeneration = generation;
    if (buildEnv) buildEnvGenerations.get(buildEnv)!.add(generation);
    await sampleE2eElectronGeneration(generation);
    startGenerationObservation(diagnostics);
    return app;
  } catch (primary) {
    unresolvedFixtureLaunch = { userData, app, primaryPresent: true, primary, secondary: [] };
    const generation = app ? electronBootDiagnostics.get(app)?.generation : undefined;
    if (generation && !generation.failure.primaryPresent)
      holdE2eElectronGeneration(generation, 'fixture startup', primary);
    buildEnv?.retainUnresolved('supported Electron launch', primary);
    try {
      console.error(
        'ROOT_ATTENTION: Electron fixture startup custody unresolved; profile/env retained; next launch refused.'
      );
    } catch (value) {
      unresolvedFixtureLaunch.secondary.push({ stage: 'startup attention diagnostic', value });
    }
    throw primary;
  } finally {
    fixtureLaunchPending = false;
  }
}

function retainElectronDiagnosticFailure(
  app: ElectronApplication,
  stage: string,
  value: unknown
): void {
  const diagnostics: ElectronBootDiagnostics = electronBootDiagnostics.get(app) ?? { output: [] };
  diagnostics.diagnosticFailures ??= [];
  if (diagnostics.diagnosticFailures.length < 8)
    diagnostics.diagnosticFailures.push({ stage, value });
  electronBootDiagnostics.set(app, diagnostics);
}

export function readElectronTeardownFailure(
  app: ElectronApplication
): Readonly<ChildProcessCloseFailure> | undefined {
  return electronBootDiagnostics.get(app)?.teardownFailure;
}

export function readElectronGeneration(
  app: ElectronApplication
): Readonly<E2eElectronGeneration> | undefined {
  return electronBootDiagnostics.get(app)?.generation;
}

export function registerElectronBootDiagnostics(
  electronApp: ElectronApplication,
  userData: string
): void {
  const output: string[] = [];
  const append = (stream: 'stdout' | 'stderr', chunk: Buffer | string): void => {
    output.push(`[${stream}] ${String(chunk)}`);
    while (output.join('').length > 64 * 1024) output.shift();
  };
  const childProcess = retainElectronChild(electronApp);
  childProcess.stdout?.on('data', (chunk: Buffer | string) => append('stdout', chunk));
  childProcess.stderr?.on('data', (chunk: Buffer | string) => append('stderr', chunk));
  const diagnostics = electronBootDiagnostics.get(electronApp)!;
  diagnostics.userData = userData;
  diagnostics.output = output;
}

function diagnosticTail(value: string, maximumLength = 32 * 1024): string {
  if (value.length <= maximumLength) return value;
  return `[truncated ${value.length - maximumLength} earlier characters]\n${value.slice(-maximumLength)}`;
}

function captureRendererBreadcrumbs(userData: string): string {
  let descriptor: number | undefined;
  try {
    const profile = realpathSync(userData);
    const log = realpathSync(join(profile, 'logs', 'renderer-breadcrumbs.log'));
    if (!log.startsWith(profile + sep))
      return '(renderer-breadcrumbs.log resolved outside the retained profile)';
    descriptor = openSync(log, constants.O_RDONLY | constants.O_NOFOLLOW);
    const file = fstatSync(descriptor);
    if (!file.isFile() || file.nlink !== 1)
      return '(renderer-breadcrumbs.log was not a regular single-link file)';
    const tail = Buffer.alloc(Math.min(file.size, 64 * 1024));
    const bytes = readSync(descriptor, tail, 0, tail.length, Math.max(0, file.size - tail.length));
    return diagnosticTail(redactTelemetryText(tail.subarray(0, bytes).toString('utf8'))).trimEnd();
  } catch (error) {
    return typeof error === 'object' && error !== null && 'code' in error && error.code === 'ENOENT'
      ? '(renderer-breadcrumbs.log was not created)'
      : '(renderer-breadcrumbs.log could not be read)';
  } finally {
    if (descriptor !== undefined) closeSync(descriptor);
  }
}

export function captureElectronRuntimeDiagnostics(
  electronApp: ElectronApplication,
  windows = electronApp.windows()
): string {
  const diagnostics = electronBootDiagnostics.get(electronApp);
  let bootLog = '(main-boot.log was not created)';
  let nativeCrashMarker = '(native crash marker was not created)';
  if (diagnostics?.userData) {
    try {
      bootLog = readFileSync(join(diagnostics.userData, 'logs', 'main-boot.log'), 'utf8');
    } catch {}
    try {
      nativeCrashMarker = readFileSync(join(diagnostics.userData, '.native-crash-marker'), 'utf8');
    } catch {}
  }
  let childProcess: ReturnType<ElectronApplication['process']> | undefined;
  try {
    childProcess = diagnostics?.process ?? electronApp.process();
  } catch {}
  return [
    '[electron-runtime-diagnostics]',
    childProcess
      ? `pid=${childProcess.pid ?? 'unknown'} exitCode=${childProcess.exitCode ?? 'running'} signalCode=${childProcess.signalCode ?? 'none'} killed=${String(childProcess.killed)}`
      : 'original Electron handle closed during restart',
    `expectedRenderer=${ELECTRON_RENDERER_URL}`,
    `targets=${describeElectronWindowTargets(windows)}`,
    `secondaryDiagnosticStages=${diagnostics?.diagnosticFailures?.map(({ stage }) => stage).join(', ') ?? ''}`,
    '--- main-boot.log ---',
    diagnosticTail(bootLog).trimEnd(),
    '--- native crash marker ---',
    diagnosticTail(nativeCrashMarker, 1_024).trimEnd(),
    '--- renderer-breadcrumbs.log ---',
    diagnostics?.userData
      ? captureRendererBreadcrumbs(diagnostics.userData)
      : '(renderer-breadcrumbs.log has no retained profile)',
    '--- captured stdout/stderr ---',
    diagnosticTail(diagnostics?.output.join('') ?? '').trimEnd() || '(no captured stdout/stderr)',
  ].join('\n');
}

async function firstWindowWithBootDiagnostics(electronApp: ElectronApplication): Promise<Page> {
  try {
    let page: Page | null = null;
    await expect
      .poll(
        () => {
          page = selectMainElectronWindow(electronApp.windows(), ELECTRON_RENDERER_URL);
          return page !== null;
        },
        {
          timeout: 30_000,
          message: `Electron main renderer target did not appear: ${ELECTRON_RENDERER_URL}`,
        }
      )
      .toBe(true);
    return page!;
  } catch (error) {
    try {
      console.error(
        `[electron-boot-diagnostics] firstWindow failed\n${captureElectronRuntimeDiagnostics(electronApp)}`
      );
    } catch (value) {
      retainElectronDiagnosticFailure(electronApp, 'first-window diagnostics', value);
    }
    throw error;
  }
}

async function captureElectronRendererState(windows: Page[]): Promise<unknown> {
  const page = selectMainElectronWindow(windows, ELECTRON_RENDERER_URL);
  if (!page) return { target: 'unavailable' };
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([
      page.evaluate(() => {
        type DiagnosticTab = {
          id?: string;
          type?: string;
          entityId?: string;
          label?: string;
          loadStatus?: string;
        };
        const bridge = (
          window as unknown as {
            __test?: {
              getCanvasStore?: () => {
                panels?: Record<string, { tabs?: DiagnosticTab[]; activeTabId?: string | null }>;
              };
            };
          }
        ).__test;
        const state = bridge?.getCanvasStore?.();
        const text = (value: string | null) =>
          (value ?? '')
            .replace(/Bearer\s+\S+/gi, 'Bearer [redacted]')
            .replace(/(?:sk-|ghs_|github_pat_)[A-Za-z0-9_-]+/g, '[redacted]')
            .slice(0, 1000);
        return {
          readyState: document.readyState,
          testIds: [
            ...new Set(
              Array.from(document.querySelectorAll('[data-testid]'), (node) =>
                node.getAttribute('data-testid')
              )
            ),
          ].slice(0, 100),
          tree: Array.from(document.querySelectorAll('[data-testid="file-tree-item"]'))
            .slice(0, 64)
            .map((node) => ({
              name: node.getAttribute('data-entry-name'),
              kind: node.getAttribute('data-entry-kind'),
              path: node.getAttribute('data-entry-path'),
              expanded: node.getAttribute('aria-expanded'),
              busy: node.getAttribute('aria-busy'),
              disabled: node.getAttribute('aria-disabled'),
            })),
          panels: Object.entries(state?.panels ?? {}).map(([id, panel]) => ({
            id,
            activeTabId: panel.activeTabId,
            tabs: panel.tabs?.slice(0, 32).map((tab) => ({
              id: tab.id,
              type: tab.type,
              entityId: tab.entityId,
              label: tab.label,
              loadStatus: tab.loadStatus,
            })),
          })),
          errors: Array.from(
            document.querySelectorAll(
              '[role="alert"], [data-testid*="error"], [data-testid="toast-stack-item"]'
            )
          )
            .slice(0, 8)
            .map((node) => text(node.textContent)),
        };
      }),
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => reject(new Error('Renderer diagnostics timed out.')), 1500);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

function printElectronDiagnostics(electronApp: ElectronApplication, windows?: Page[]): void {
  console.error(
    `[electron-runtime-diagnostics] test failed\n${captureElectronRuntimeDiagnostics(electronApp, windows)}`
  );
}

export async function waitForMainTestBridge(electronApp: ElectronApplication): Promise<void> {
  try {
    await expect
      .poll(
        async () => {
          try {
            return await electronApp.evaluate(() =>
              Boolean(
                (globalThis as typeof globalThis & { __waypointTest?: unknown }).__waypointTest
              )
            );
          } catch (error) {
            if (
              error instanceof Error &&
              error.message.includes(
                'Execution context was destroyed, most likely because of a navigation'
              )
            ) {
              return false;
            }
            throw error;
          }
        },
        {
          timeout: 30_000,
          message: 'main-process test bridge was not installed before the fixture became ready',
        }
      )
      .toBe(true);
  } catch (error) {
    try {
      printElectronDiagnostics(electronApp);
    } catch (value) {
      retainElectronDiagnosticFailure(electronApp, 'bridge diagnostics', value);
    }
    throw error;
  }
}

export function launchEnv(
  userDataPath: string,
  sidecarRuntime: ElectronE2eSidecarRuntime,
  electronLaunchConfig: ElectronLaunchConfig = {}
): NodeJS.ProcessEnv {
  const { DESKTOP_DEV_PORT: _unused, ELECTRON_RUN_AS_NODE: _runAsNode, ...base } = process.env;
  const profileKey = nativeDocumentProfileKey(userDataPath);
  if (sidecarRuntime.isolatedFromExternal) {
    const runtimeId = randomUUID();
    base.DNAFORGE_MCP_SESSION_TOKEN = `e2e-owned-${runtimeId}`;
    base.DNAFORGE_HUMAN_OPERATION_TOKEN = `e2e-human-${randomUUID()}`;

    base.DNAFORGE_SIDECAR_ENVIRONMENT_ID = `e2e-owned-profile-${profileKey}`;
    base.DNAFORGE_GRANT_ENVIRONMENT_ID = base.DNAFORGE_SIDECAR_ENVIRONMENT_ID;
    delete base.DNAFORGE_E2E_EXTERNAL_SIDECAR;
    delete base.DNAFORGE_NATIVE_DOCUMENT_URL;
  }

  if (!base.DNAFORGE_MCP_SESSION_TOKEN) {
    base.DNAFORGE_MCP_SESSION_TOKEN = e2eSessionToken();
  }
  if (!sidecarRuntime.externallyOwned && !base.DNAFORGE_HUMAN_OPERATION_TOKEN) {
    base.DNAFORGE_HUMAN_OPERATION_TOKEN = `e2e-human-${randomUUID()}`;
  }
  if (!sidecarRuntime.externallyOwned) {
    base.DNAFORGE_NATIVE_DOCUMENT_TOKEN = `e2e-native-${randomUUID()}`;
    base.DNAFORGE_NATIVE_DOCUMENT_OWNER_ID = createProfileBoundNativeDocumentOwnerId(profileKey);
  }
  const rest = applyExternalReplayPolicy(
    base,
    DEFAULT_EXTERNAL_REPLAY_DIR,
    existsSync(DEFAULT_EXTERNAL_REPLAY_DIR)
  );

  if (process.platform === 'linux' && process.env.DNAFORGE_FOREGROUND_WINDOW === '1') {
    rest.WAYPOINT_PACKAGED_E2E_SHOW_WINDOW = '1';
  }
  if (process.env.GITHUB_ACTIONS === 'true') {
    rest.WAYPOINT_PACKAGED_E2E_SHOW_WINDOW = '1';
    if (process.platform === 'linux' && rest.PLAYWRIGHT_GPU_AVAILABLE !== '1') {
      rest.WAYPOINT_E2E_FORCE_SWIFTSHADER = '1';
    }
  }

  if (process.platform === 'linux' && rest.CI && rest.PLAYWRIGHT_GPU_AVAILABLE !== '1') {
    rest.WAYPOINT_E2E_FORCE_SWIFTSHADER = '1';
  }
  if (rest.EXTERNAL_REPLAY_DIR && !rest.EXTERNAL_REPLAY_TRACE_FILE) {
    rest.EXTERNAL_REPLAY_TRACE_FILE = join(userDataPath, 'external-replay-requests.jsonl');
  }
  if (electronLaunchConfig.feedbackUrl !== undefined) {
    rest.FEEDBACK_URL = electronLaunchConfig.feedbackUrl;
  }
  if (electronLaunchConfig.backgroundWindow) {
    rest.DNAFORGE_BACKGROUND_WINDOW = '1';
  }
  if (electronLaunchConfig.isolateOperationRuntime) {
    const runtime = join(userDataPath, 'operation-runtime');
    mkdirSync(runtime, { recursive: true });
    rest.DNAFORGE_OPERATION_RUNTIME_DIR = runtime;
  }
  return rest;
}

const MAIN_CONTEXT_GONE =
  /Execution context was destroyed|Target page, context or browser has been closed|Target closed/;

async function requestNativeQuit(app: ElectronApplication): Promise<void> {
  try {
    await app.evaluate(({ app }) => {
      app.once('will-quit', () => process.getBuiltinModule('node:inspector').close());
      setTimeout(() => app.quit(), 0);
    });
  } catch (error) {
    if (error instanceof Error && MAIN_CONTEXT_GONE.test(error.message)) return;
    throw error;
  }
}

export async function startElectronBrowserTrace(
  app: ElectronApplication,
  testInfo: TestInfo
): Promise<void> {
  const option = testInfo.project.use.trace;
  const mode = typeof option === 'string' ? option : option?.mode;
  const enabled =
    mode === 'on' ||
    mode === 'retain-on-failure' ||
    (mode === 'on-first-retry' && testInfo.retry === 1) ||
    (mode === 'on-all-retries' && testInfo.retry > 0) ||
    (mode === 'retain-on-first-failure' && testInfo.retry === 0);
  if (!enabled) return;
  const options = typeof option === 'object' ? option : undefined;
  const tracing = app.context().tracing;
  await tracing.start({
    screenshots: options?.screenshots ?? true,
    snapshots: options?.snapshots ?? true,
    sources: options?.sources ?? true,
  });
  const diagnostics = electronBootDiagnostics.get(app) ?? { output: [] };
  diagnostics.finalizeTrace = async (failed) => {
    const retain =
      failed ||
      testInfo.status !== testInfo.expectedStatus ||
      (mode !== 'retain-on-failure' && mode !== 'retain-on-first-failure');
    const path = retain
      ? testInfo.outputPath(`electron-browser-trace-${randomUUID()}.zip`)
      : undefined;
    await tracing.stop(path ? { path } : {});
    if (path) await testInfo.attach('trace', { path, contentType: 'application/zip' });
  };
  electronBootDiagnostics.set(app, diagnostics);
}

export async function finishElectronBrowserTrace(app: ElectronApplication, retain: boolean) {
  const diagnostics = electronBootDiagnostics.get(app);
  if (!diagnostics?.finalizeTrace) return;
  const finalize = diagnostics.finalizeTrace;
  delete diagnostics.finalizeTrace;
  await finalize(retain);
}

interface AssertedRendererCrash {
  readonly mainPid: number;
  readonly rendererPid: number;
  readonly mainVersion: string;
}

type RecordedFinalCaptureAssertionStatus =
  | 'skipped-primary'
  | 'generation-or-attachment-unavailable'
  | 'attachment-invalid'
  | 'attachment-json-invalid'
  | 'receipt-invalid'
  | 'event-invalid'
  | 'event-properties-invalid'
  | 'main-pid-mismatch'
  | 'child-pid-mismatch'
  | 'main-birth-missing'
  | 'known-main-birth-mismatch'
  | 'renderer-role-unverified'
  | 'renderer-birth-missing'
  | 'eligible';

interface RecordedFinalCaptureDecision {
  kind: 'recorded-final-capture-decision.v1';
  assertionStatus: RecordedFinalCaptureAssertionStatus;
  primaryPresent: boolean | null;
  pageWindowCount: number;
  singlePageClosed: boolean | null;
  branch: 'png' | 'native-guard-refused' | 'native-snapshot';
  nativeWindowCount: number | null;
}

function readAssertedRendererCrash(
  testInfo: TestInfo,
  generation: E2eElectronGeneration | undefined,
  decision?: RecordedFinalCaptureDecision
): AssertedRendererCrash | undefined {
  const refuse = (assertionStatus: RecordedFinalCaptureAssertionStatus): undefined => {
    if (decision) decision.assertionStatus = assertionStatus;
    return undefined;
  };
  const attachments = testInfo.attachments?.filter(
    (attachment) => attachment.name === 'native-renderer-crash-telemetry'
  );
  if (!generation?.main || attachments?.length !== 1)
    return refuse('generation-or-attachment-unavailable');
  const attachment = attachments[0];
  if (
    attachment.contentType !== 'application/json' ||
    !Buffer.isBuffer(attachment.body) ||
    attachment.body.length > 64 * 1024
  )
    return refuse('attachment-invalid');
  let value: unknown;
  try {
    value = JSON.parse(attachment.body.toString('utf8'));
  } catch {
    return refuse('attachment-json-invalid');
  }
  if (
    !value ||
    typeof value !== 'object' ||
    !('mainPid' in value) ||
    !('rendererPid' in value) ||
    !('mainVersion' in value) ||
    !('nativeEvent' in value) ||
    typeof value.mainPid !== 'number' ||
    !Number.isSafeInteger(value.mainPid) ||
    value.mainPid <= 0 ||
    typeof value.rendererPid !== 'number' ||
    !Number.isSafeInteger(value.rendererPid) ||
    value.rendererPid <= 0 ||
    value.rendererPid === value.mainPid ||
    typeof value.mainVersion !== 'string' ||
    !value.mainVersion.trim() ||
    value.mainVersion.length > 128
  )
    return refuse('receipt-invalid');
  const event = value.nativeEvent;
  if (
    !event ||
    typeof event !== 'object' ||
    !('event' in event) ||
    event.event !== 'desktop_main_error_captured' ||
    !('properties' in event) ||
    !event.properties ||
    typeof event.properties !== 'object'
  )
    return refuse('event-invalid');
  const properties = event.properties;
  if (
    !('feature_area' in properties) ||
    properties.feature_area !== 'reliability' ||
    !('fatal' in properties) ||
    properties.fatal !== true ||
    !('handled' in properties) ||
    properties.handled !== false ||
    !('error_class' in properties) ||
    (properties.error_class !== 'killed' && properties.error_class !== 'crashed')
  )
    return refuse('event-properties-invalid');
  const main = generation.main;
  const renderer = generation.known.get(value.rendererPid);
  if (value.mainPid !== main.pid) return refuse('main-pid-mismatch');
  if (value.mainPid !== generation.child.pid) return refuse('child-pid-mismatch');
  if (!main.startedAt.trim()) return refuse('main-birth-missing');
  if (generation.known.get(main.pid)?.startedAt !== main.startedAt)
    return refuse('known-main-birth-mismatch');
  if (renderer?.role !== 'renderer') return refuse('renderer-role-unverified');
  if (!renderer.startedAt.trim()) return refuse('renderer-birth-missing');
  if (decision) decision.assertionStatus = 'eligible';
  return Object.freeze({
    mainPid: value.mainPid,
    rendererPid: value.rendererPid,
    mainVersion: value.mainVersion,
  });
}

async function attachRecordedFeatureFinalState(
  app: ElectronApplication,
  windows: readonly Page[],
  testInfo: TestInfo,
  diagnostics: ElectronBootDiagnostics
): Promise<void> {
  const decision: RecordedFinalCaptureDecision = {
    kind: 'recorded-final-capture-decision.v1',
    assertionStatus: 'skipped-primary',
    primaryPresent: diagnostics.teardownFailure?.primaryPresent ?? null,
    pageWindowCount: windows.length,
    singlePageClosed: null,
    branch: 'png',
    nativeWindowCount: null,
  };
  let primary: { value: unknown } | undefined;
  try {
    const asserted =
      decision.primaryPresent === false
        ? readAssertedRendererCrash(testInfo, diagnostics.generation, decision)
        : undefined;
    if (asserted && windows.length === 1 && !(decision.singlePageClosed = windows[0].isClosed())) {
      decision.branch = 'native-guard-refused';
      const child = app.process();
      if (
        diagnostics.generation?.child !== child ||
        child.exitCode !== null ||
        child.signalCode !== null
      )
        throw new Error('Recorded terminal state has no current owned main process');
      decision.branch = 'native-snapshot';
      const observed = await app.evaluate(({ app: nativeApp, BrowserWindow }) => ({
        mainPid: process.pid,
        mainVersion: nativeApp.getVersion(),
        windows: BrowserWindow.getAllWindows().map((window) => {
          const destroyed = window.isDestroyed();
          const webContentsDestroyed = destroyed || window.webContents.isDestroyed();
          return {
            id: window.id,
            destroyed,
            webContentsDestroyed,
            crashed: !webContentsDestroyed && window.webContents.isCrashed(),
          };
        }),
      }));
      decision.nativeWindowCount = Array.isArray(observed?.windows)
        ? observed.windows.length
        : null;
      if (
        !observed ||
        observed.mainPid !== asserted.mainPid ||
        observed.mainVersion !== asserted.mainVersion ||
        !Array.isArray(observed.windows) ||
        observed.windows.length !== 1
      )
        throw new Error('Recorded terminal state does not match the owned native window');
      const snapshot = Object.freeze({
        mainPid: observed.mainPid,
        mainVersion: observed.mainVersion,
        window: Object.freeze({
          id: observed.windows[0].id,
          destroyed: observed.windows[0].destroyed,
          webContentsDestroyed: observed.windows[0].webContentsDestroyed,
          crashed: observed.windows[0].crashed,
        }),
      });
      if (
        !Number.isSafeInteger(snapshot.window.id) ||
        snapshot.window.id <= 0 ||
        snapshot.window.destroyed !== false ||
        snapshot.window.webContentsDestroyed !== false ||
        typeof snapshot.window.crashed !== 'boolean'
      )
        throw new Error('Recorded terminal state has an unavailable native window');
      if (snapshot.window.crashed) {
        await testInfo.attach('recorded-feature-terminal-state', {
          body: Buffer.from(
            JSON.stringify({
              kind: 'expected-renderer-crash',
              png: 'unavailable-renderer-crashed',
              mainPid: snapshot.mainPid,
              rendererPid: asserted.rendererPid,
              windowId: snapshot.window.id,
              sourceAttachment: 'native-renderer-crash-telemetry',
            })
          ),
          contentType: 'application/json',
        });
        return;
      }
    }
    await Promise.all(
      windows.map(async (page) => {
        if (page.isClosed()) return;
        let image: Buffer;
        try {
          await page.waitForFunction(
            () => document.readyState === 'complete' && document.fonts.status === 'loaded'
          );
          image = await page.screenshot({ type: 'png' });
        } catch (error) {
          if (
            decision.primaryPresent !== false ||
            testInfo.attachments.some(
              (attachment) => attachment.name === 'native-renderer-crash-telemetry'
            ) ||
            !/(?:^|: )Target crashed$/.test(String(error).trimEnd())
          ) {
            throw error;
          }
          const handle = await app.browserWindow(page);
          try {
            const pixels = await handle.evaluate(async (window) => {
              if (
                !window ||
                window.isDestroyed() ||
                window.webContents.isDestroyed() ||
                window.webContents.isCrashed() ||
                window.webContents.isLoadingMainFrame()
              ) {
                throw new Error('The recorded window has not recovered its renderer');
              }
              const ready = await window.webContents.executeJavaScript(
                "document.fonts.ready.then(() => document.readyState === 'complete')"
              );
              if (!ready) throw new Error('The recovered window is not ready for capture');
              const frame = await window.capturePage();
              if (frame.isEmpty()) throw new Error('The recovered window has no final image');
              return frame.toPNG().toString('base64');
            });
            image = Buffer.from(pixels, 'base64');
          } finally {
            await handle.dispose();
          }
        }
        await testInfo.attach('recorded-feature-final-state', {
          body: image,
          contentType: 'image/png',
        });
      })
    );
  } catch (value) {
    primary = { value };
    throw value;
  } finally {
    try {
      await testInfo.attach('recorded-feature-final-capture-decision', {
        body: Buffer.from(JSON.stringify(decision)),
        contentType: 'application/json',
      });
    } catch (value) {
      if (!primary) throw value;
    }
  }
}

export async function closeAndVerifyExited(
  app: ElectronApplication,
  options: { diagnostics?: boolean; primaryFailure?: { value: unknown } } = {}
): Promise<void> {
  const failure: ChildProcessCloseFailure = {
    primaryPresent: options.primaryFailure !== undefined,
    primary: options.primaryFailure?.value,
    primaryStage: options.primaryFailure ? 'fixture body' : '',
    secondary: [],
    releaseObserved: false,
  };
  const diagnostics: ElectronBootDiagnostics = electronBootDiagnostics.get(app) ?? { output: [] };
  const generationReleased = diagnostics.generation?.state === 'released';
  diagnostics.teardownFailure = failure;
  electronBootDiagnostics.set(app, diagnostics);
  let teardownFailed = false;
  const remember = (stage: string, value: unknown): void => {
    teardownFailed = true;
    if (!failure.primaryPresent) {
      failure.primaryPresent = true;
      failure.primary = value;
      failure.primaryStage = stage;
    } else if (failure.secondary.length < 8) {
      failure.secondary.push({ stage, value });
    }
  };
  let proc: ReturnType<ElectronApplication['process']> | null = diagnostics.process ?? null;
  try {
    await pauseGenerationObservation(diagnostics);
    if (diagnostics.generation && !generationReleased)
      await sampleE2eElectronGeneration(diagnostics.generation);
  } catch (value) {
    remember('owned generation before close', value);
  }

  const recordedVideos: Array<NonNullable<ReturnType<Page['video']>>> = [];
  if (process.env.DNAFORGE_E2E_RECORD_VIDEO_DIR && !generationReleased) {
    let videoTimeout: NodeJS.Timeout | undefined;
    try {
      await Promise.race([
        (async () => {
          const windows = app.windows();
          let videoHandleFailed = false;
          for (const page of windows) {
            try {
              const video = page.video();
              if (!video) throw new Error('Recorded feature window has no video recorder');
              recordedVideos.push(video);
            } catch (value) {
              videoHandleFailed = true;
              remember('video capture', value);
            }
          }
          if (videoHandleFailed) return;
          const testInfo = base.info();
          if (testInfo.status === 'passed')
            await attachRecordedFeatureFinalState(app, windows, testInfo, diagnostics);
        })(),
        new Promise<never>((_resolve, reject) => {
          videoTimeout = setTimeout(
            () => reject(new Error('Recorded feature final state did not capture')),
            10_000
          );
        }),
      ]);
    } catch (value) {
      remember('video capture', value);
    } finally {
      if (videoTimeout) clearTimeout(videoTimeout);
    }
  }

  try {
    await finishElectronBrowserTrace(app, failure.primaryPresent);
  } catch (value) {
    remember('browser trace finalization', value);
  }

  const retainedChildReleased =
    proc !== null &&
    (proc.exitCode != null || proc.signalCode != null) &&
    diagnostics.stdio !== undefined &&
    diagnostics.stdio.length >= 3 &&
    diagnostics.stdio.every((stream) => stream === null || stream?.closed === true);
  if (!retainedChildReleased) {
    try {
      const current = app.process();
      if (current) {
        if (proc && proc !== current)
          remember('child binding', new Error('Electron E2E retained child handle changed.'));
        else {
          proc = current;
          diagnostics.process = current;
        }
      }
    } catch (value) {
      remember('child handle', value);
    }
  }
  if (options.diagnostics) {
    let windows: Page[] = [];
    try {
      windows = app.windows();
    } catch (value) {
      remember('teardown diagnostics', value);
    }
    try {
      console.error(
        '[electron-renderer-state]',
        JSON.stringify(await captureElectronRendererState(windows))
      );
    } catch (value) {
      remember('renderer state', value);
    }
    try {
      printElectronDiagnostics(app, windows);
    } catch (value) {
      remember('teardown diagnostics', value);
    }
  }
  if (generationReleased) {
    try {
      assertE2eElectronGenerationReleased(diagnostics.generation!);
      failure.releaseObserved = true;
    } catch (value) {
      remember('owned generation release', value);
    }
  } else if (!proc) {
    remember(
      'missing child handle',
      new Error('Electron E2E close unresolved: child handle unavailable.')
    );
    let timeout: NodeJS.Timeout | undefined;
    try {
      await Promise.race([
        Promise.resolve()
          .then(() => (recordedVideos.length ? app.close() : requestNativeQuit(app)))
          .catch((value) => remember('graceful close', value)),
        new Promise<void>((resolve) => {
          timeout = setTimeout(resolve, 5_000);
        }),
      ]);
    } finally {
      try {
        if (timeout) clearTimeout(timeout);
      } catch (value) {
        remember('graceful timer cleanup', value);
      }
    }
  } else {
    try {
      await closeObservedChildProcess({
        process: proc,
        retainedStdio: diagnostics.stdio,
        ownedGeneration: diagnostics.generation,
        requestGracefulClose: () => (recordedVideos.length ? app.close() : requestNativeQuit(app)),
      });
      failure.releaseObserved = true;
    } catch (value) {
      remember('owned child close', value);

      if (!options.diagnostics) {
        try {
          printElectronDiagnostics(app);
          console.error('[electron-child-close-state]', {
            pid: proc.pid,
            exitCode: proc.exitCode,
            signalCode: proc.signalCode,
            stdioClosed: diagnostics.stdio
              ?.slice(0, 3)
              .map((stream) => stream === null || stream?.closed === true),
            generation: diagnostics.generation?.current.slice(0, 8),
            external: diagnostics.generation?.currentExternalProfileParticipants.slice(0, 8),
          });
        } catch (diagnosticError) {
          remember('child close diagnostic', diagnosticError);
        }
      }
      const childFailure = readChildProcessCloseFailure(proc);
      if (childFailure) {
        failure.releaseObserved = childFailure.releaseObserved;
        for (const secondary of childFailure.secondary) {
          remember(`owned child: ${secondary.stage}`, secondary.value);
        }
      }
    }
  }
  if (diagnostics.generation && !generationReleased) {
    try {
      await waitForE2eElectronGenerationRelease(diagnostics.generation, {
        releaseTimeoutMs: 15_000,
      });
      failure.releaseObserved = true;
    } catch (value) {
      remember('owned generation release', value);
      try {
        const generation = diagnostics.generation;
        console.error('[electron-generation-release]', {
          observations: 'last recorded sample; identity facts do not authorize termination',
          main: generation.main,
          current: generation.current.slice(0, 8),
          external: generation.currentExternalProfileParticipants.slice(0, 8),
          samples: generation.samples,
          sampleAgeMs: generation.lastSampleAt ? Date.now() - generation.lastSampleAt : null,
          exitCode: proc?.exitCode,
          signalCode: proc?.signalCode,
          stdioClosed: generation.stdio
            .slice(0, 3)
            .map((stream) => stream === null || stream?.closed === true),
        });
      } catch (diagnosticError) {
        remember('generation release diagnostic', diagnosticError);
      }
      reportGenerationAttention(diagnostics);
    }
  }
  if (recordedVideos.length) {
    let videoTimeout: NodeJS.Timeout | undefined;
    try {
      await Promise.race([
        Promise.all(
          recordedVideos.map(async (video) => {
            const testInfo = base.info();
            const finalizedVideo = testInfo.outputPath(`recorded-window-${randomUUID()}.webm`);
            await video.saveAs(finalizedVideo);
            await testInfo.attach('recorded-feature-window', {
              path: finalizedVideo,
              contentType: 'video/webm',
            });
          })
        ),
        new Promise<never>((_resolve, reject) => {
          videoTimeout = setTimeout(
            () => reject(new Error('Recorded feature video did not finalize')),
            10_000
          );
        }),
      ]);
    } catch (value) {
      remember('video finalization', value);
    } finally {
      if (videoTimeout) clearTimeout(videoTimeout);
    }
  }
  if (!failure.releaseObserved || diagnostics.generation?.state === 'held') {
    diagnostics.buildEnv?.retainUnresolved(
      'owned child close',
      failure.primary,
      options.primaryFailure
    );
  }
  if (teardownFailed) throw failure.primary;
}

async function sidecarPids(port: string): Promise<number[]> {
  if (process.platform === 'win32') return readE2eWindowsSidecarPids(port);
  const processList = await readE2eProcessList();
  const listeners = await readE2eTcpListenerPids(port);
  return [...new Set([...listeners, ...e2eUvicornSidecarPids({ processList, sidecarPort: port })])];
}

async function clearAmbientToasts(page: Page): Promise<void> {
  await page
    .waitForFunction(
      () =>
        typeof (window as unknown as { __waypoint_clearToasts?: () => void })
          .__waypoint_clearToasts === 'function',
      null,
      { timeout: 5000 }
    )
    .catch(() => undefined);

  await page.evaluate(async () => {
    const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
    const win = window as unknown as { __waypoint_clearToasts?: () => void };
    const STABLE_CHECKS = 3;
    const remaining = () => document.querySelectorAll('[data-testid="toast-stack-item"]').length;

    let consecutiveEmpty = 0;
    for (let attempt = 0; attempt < 20; attempt += 1) {
      win.__waypoint_clearToasts?.();
      consecutiveEmpty = remaining() === 0 ? consecutiveEmpty + 1 : 0;
      if (consecutiveEmpty >= STABLE_CHECKS) return;
      await sleep(100);
    }
  });
}

export function fileTreeItemByName(page: Page, fileName: string) {
  const rowName = isSupportedSequencePath(fileName) ? sequenceDisplayName(fileName) : fileName;
  const escaped = rowName.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
  return page.locator(`[data-testid="file-tree-item"][data-entry-name="${escaped}"]`);
}

type ElectronLaunchConfig = {
  feedbackUrl?: string;
  backgroundWindow?: true;
  isolateOperationRuntime?: boolean;
};

export type ElectronTestFixtures = {
  electronLaunchConfig: ElectronLaunchConfig;
  startupMode: FixtureStartupMode;

  sidecarOwnership: ElectronE2eSidecarOwnership;

  startupWindowCreationHold: boolean;

  sidecarRuntime: ElectronE2eSidecarRuntime;

  userDataProfile: { path: string; release: (assertExited: () => void) => void };

  toolFailureGate: void;

  electronApp: ElectronApplication;

  page: Page;

  relaunchElectron: {
    (workspacePath?: string): Promise<Page>;
    (workspacePath: string | undefined, mode: 'managed'): Promise<ElectronApplication>;
    (
      workspacePath: string | undefined,
      mode: 'app',
      protocolUrl?: string
    ): Promise<ElectronApplication>;
    (
      workspacePath: string | undefined,
      mode: 'window'
    ): Promise<{ app: ElectronApplication; page: Page }>;
  };

  workspace: TestWorkspace;

  stagedWorkspace: TestWorkspace;

  isolatedElectronApp: ElectronApplication;
  noWorkspaceElectronApp: ElectronApplication;

  coldFileOpenElectronApp: ElectronApplication;

  noWorkspacePage: Page;
};

export const test = base.extend<ElectronTestFixtures>({
  electronLaunchConfig: [{}, { option: true }],
  startupMode: ['workspace', { option: true }],
  sidecarOwnership: ['default', { option: true }],
  startupWindowCreationHold: [false, { option: true }],

  sidecarRuntime: async ({ sidecarOwnership }, use, testInfo) => {
    await use(
      resolveElectronE2eSidecarRuntime({
        env: process.env,
        defaultPort: ELECTRON_E2E_API_PORT,
        ownership: sidecarOwnership,
        spec: testInfo.file,
      })
    );
  },

  toolFailureGate: [
    // eslint-disable-next-line no-empty-pattern
    async ({}, use, testInfo) => {
      resetToolFailureRecords();
      await use();

      if (testInfo.status !== testInfo.expectedStatus) return;

      const { requestBodies, allowed } = readToolFailureRecords();
      if (requestBodies.length === 0) return;

      const message = checkToolFailures({ requestBodies, allowed, level: 'L3' });
      if (message) throw new Error(message);
    },
    { auto: true },
  ],

  // eslint-disable-next-line no-empty-pattern
  workspace: async ({}, use) => {
    const ws = createTestWorkspace({ name: 'e2e' });
    let primaryFailure: { value: unknown } | undefined;
    try {
      await use(ws);
    } catch (value) {
      primaryFailure = { value };
    }
    try {
      assertFixtureLaunchCustody(primaryFailure);
      if (fixtureBuildEnv) assertFixtureBuildEnvReleased(fixtureBuildEnv);
      ws.cleanup();
    } catch (value) {
      fixtureBuildEnv?.retainUnresolved('owned source workspace release', value, primaryFailure);
      throw primaryFailure ? primaryFailure.value : value;
    }
    if (primaryFailure) throw primaryFailure.value;
  },

  // eslint-disable-next-line no-empty-pattern
  stagedWorkspace: async ({}, use) => {
    const ws = createStagedWorkspace({ name: 'e2e-staged' });
    await use(ws);
    ws.cleanup();
  },

  userDataProfile: async ({ sidecarRuntime }, use) => {
    await assertE2eStartupAvailable(ELECTRON_MAIN, sidecarRuntime);
    assertFixtureLaunchCustody();
    mkdirSync(TEST_USERDATA_ROOT, { recursive: true });
    const path = allocateFixtureProfile('electron-userdata-');
    let released = false;
    try {
      await use({
        path,
        release: (assertExited) => {
          assertExited();
          rmSync(path, { recursive: true, force: true });
          released = true;
        },
      });
    } catch (primary) {
      if (!released && !unresolvedFixtureProfileAllocation) {
        retainFixtureProfileFailure(
          { path, primaryPresent: true, primary, secondary: [] },
          primary
        );
      }
      throw primary;
    }
  },

  electronApp: async (
    {
      workspace,
      userDataProfile,
      sidecarRuntime,
      startupWindowCreationHold,
      deviceScaleFactor,
      startupMode,
      electronLaunchConfig,
    },
    use,
    testInfo
  ) => {
    await assertE2eStartupAvailable(ELECTRON_MAIN, sidecarRuntime);
    assertFixtureLaunchCustody();
    workspace.primaryCoordinateDigest = coordinateFixtureDigest(workspace.gbFile);
    const startup = fixtureStartupSelection(startupMode, workspace.dir);

    const tmpUserData = userDataProfile.path;

    let buildEnv: FixtureBuildEnv | undefined;
    let protocolObserver: ReturnType<typeof observeProtocolFailures> | undefined;

    let app: ElectronApplication | null = null;
    let primaryFailure: { value: unknown } | undefined;
    try {
      buildEnv = installFixtureBuildEnv(sidecarRuntime.apiPort);
      if (process.env.DNAFORGE_E2E_PROTOCOL_ERRORS === '1') {
        protocolObserver = observeProtocolFailures();
      }
      app = await launchFixtureElectron(tmpUserData, {
        args: [
          ...electronScaleArgs(deviceScaleFactor),
          ELECTRON_MAIN,
          ...startup.workspaceArgs,
          `--user-data-dir=${tmpUserData}`,

          ...startup.testArgs,

          ...(startup.testArgs.includes('--e2e')
            ? [`--e2e-owned-sidecar-port=${sidecarRuntime.apiPort}`]
            : []),

          ...(process.env.CI ? ['--no-sandbox'] : []),
        ],
        env: {
          ...launchEnv(tmpUserData, sidecarRuntime, electronLaunchConfig),
          ...(process.env.PLAYWRIGHT_GPU_AVAILABLE === '1' ? {} : { ELECTRON_DISABLE_GPU: '1' }),
          NODE_ENV: 'test',

          ...(startup.waypointTest ? { WAYPOINT_TEST: '1' } : {}),
          ...(startupWindowCreationHold ? { DNAFORGE_E2E_HOLD_INITIAL_WINDOW: '1' } : {}),
        },

        timeout: startup.timeout,
      });
      registerElectronBootDiagnostics(app, tmpUserData);
      await startElectronBrowserTrace(app, testInfo);
      await use(app);
    } catch (value) {
      primaryFailure = { value };
      if (!app) {
        retainFixtureProfileFailure(
          { path: tmpUserData, primaryPresent: true, primary: value, secondary: [] },
          value
        );
      }
      throw value;
    } finally {
      if (protocolObserver) {
        try {
          const receipt = protocolObserver.finish();
          await testInfo.attach('electron-protocol-failures', {
            body: JSON.stringify(receipt),
            contentType: 'application/json',
          });
        } catch (value) {
          if (app) retainElectronDiagnosticFailure(app, 'protocol failure observation', value);
          else console.error('[electron-protocol-failures] Diagnostic retention failed', value);
        }
      }
      if (buildEnv) {
        await finishFixtureApp(
          app,
          buildEnv,
          sidecarRuntime,
          {
            diagnostics: testInfo.status !== testInfo.expectedStatus,
            primaryFailure,
            inspectElectron: true,
          },
          userDataProfile.release
        );
      }
    }
  },

  // eslint-disable-next-line no-empty-pattern
  noWorkspaceElectronApp: async (
    { workspace: _workspace, sidecarRuntime, deviceScaleFactor, electronLaunchConfig },
    use,
    testInfo
  ) => {
    await assertE2eStartupAvailable(ELECTRON_MAIN, sidecarRuntime);
    assertFixtureLaunchCustody();
    mkdirSync(TEST_USERDATA_ROOT, { recursive: true });
    const tmpUserData = allocateFixtureProfile('no-workspace-userdata-');
    let buildEnv: FixtureBuildEnv | undefined;

    let app: ElectronApplication | null = null;
    let primaryFailure: { value: unknown } | undefined;
    try {
      buildEnv = installFixtureBuildEnv(sidecarRuntime.apiPort);
      app = await launchFixtureElectron(tmpUserData, {
        args: [
          ...electronScaleArgs(deviceScaleFactor),
          ELECTRON_MAIN,

          `--user-data-dir=${tmpUserData}`,
          '--e2e',
          `--e2e-owned-sidecar-port=${sidecarRuntime.apiPort}`,
          ...(process.env.CI ? ['--no-sandbox'] : []),
        ],
        env: {
          ...launchEnv(tmpUserData, sidecarRuntime, electronLaunchConfig),
          ...(process.env.PLAYWRIGHT_GPU_AVAILABLE === '1' ? {} : { ELECTRON_DISABLE_GPU: '1' }),
          NODE_ENV: 'test',
          WAYPOINT_TEST: '1',
        },
        timeout: 30000,
      });
      registerElectronBootDiagnostics(app, tmpUserData);
      await use(app);
    } catch (value) {
      primaryFailure = { value };
      if (!app) {
        retainFixtureProfileFailure(
          { path: tmpUserData, primaryPresent: true, primary: value, secondary: [] },
          value
        );
      }
      throw value;
    } finally {
      if (buildEnv) {
        await finishFixtureApp(
          app,
          buildEnv,
          sidecarRuntime,
          {
            diagnostics: testInfo.status !== testInfo.expectedStatus,
            primaryFailure,
          },
          (assertReleased) => {
            assertReleased();
            rmSync(tmpUserData, { recursive: true, force: true });
          }
        );
      }
    }
  },

  coldFileOpenElectronApp: async (
    { workspace, sidecarRuntime, deviceScaleFactor, electronLaunchConfig },
    use,
    testInfo
  ) => {
    await assertE2eStartupAvailable(ELECTRON_MAIN, sidecarRuntime);
    assertFixtureLaunchCustody();
    mkdirSync(TEST_USERDATA_ROOT, { recursive: true });
    const tmpUserData = allocateFixtureProfile('cold-file-open-userdata-');
    let buildEnv: FixtureBuildEnv | undefined;

    let app: ElectronApplication | null = null;
    let primaryFailure: { value: unknown } | undefined;
    try {
      buildEnv = installFixtureBuildEnv(sidecarRuntime.apiPort);
      app = await launchFixtureElectron(tmpUserData, {
        args: [
          ...electronScaleArgs(deviceScaleFactor),
          ELECTRON_MAIN,
          workspace.gbFile,
          `--user-data-dir=${tmpUserData}`,
          '--e2e',
          `--e2e-owned-sidecar-port=${sidecarRuntime.apiPort}`,
          ...(process.env.CI ? ['--no-sandbox'] : []),
        ],
        env: {
          ...launchEnv(tmpUserData, sidecarRuntime, electronLaunchConfig),
          ...(process.env.PLAYWRIGHT_GPU_AVAILABLE === '1' ? {} : { ELECTRON_DISABLE_GPU: '1' }),
          NODE_ENV: 'test',
          WAYPOINT_TEST: '1',
        },
        timeout: 30000,
      });
      registerElectronBootDiagnostics(app, tmpUserData);
      await use(app);
    } catch (value) {
      primaryFailure = { value };
      if (!app) {
        retainFixtureProfileFailure(
          { path: tmpUserData, primaryPresent: true, primary: value, secondary: [] },
          value
        );
      }
      throw value;
    } finally {
      if (buildEnv) {
        await finishFixtureApp(
          app,
          buildEnv,
          sidecarRuntime,
          {
            diagnostics: testInfo.status !== testInfo.expectedStatus,
            primaryFailure,
          },
          (assertReleased) => {
            assertReleased();
            rmSync(tmpUserData, { recursive: true, force: true });
          }
        );
      }
    }
  },

  noWorkspacePage: async ({ noWorkspaceElectronApp }, use) => {
    const page = await firstWindowWithBootDiagnostics(noWorkspaceElectronApp);
    await page.waitForLoadState('domcontentloaded');
    await page.waitForSelector('[data-testid="files-button"]', { timeout: 20000 });
    await clearAmbientToasts(page);
    await use(page);
  },

  isolatedElectronApp: async (
    { workspace, sidecarRuntime, deviceScaleFactor, electronLaunchConfig },
    use,
    testInfo
  ) => {
    await assertE2eStartupAvailable(ELECTRON_MAIN, sidecarRuntime);
    assertFixtureLaunchCustody();
    mkdirSync(TEST_USERDATA_ROOT, { recursive: true });
    const tmpUserData = allocateFixtureProfile('isolated-electron-userdata-');
    let buildEnv: FixtureBuildEnv | undefined;

    let app: ElectronApplication | null = null;
    let primaryFailure: { value: unknown } | undefined;
    try {
      buildEnv = installFixtureBuildEnv(sidecarRuntime.apiPort);
      app = await launchFixtureElectron(tmpUserData, {
        args: [
          '--password-store=basic',
          ...electronScaleArgs(deviceScaleFactor),
          ...(process.env.CI ? ['--no-sandbox'] : []),
          ELECTRON_MAIN,
          `--workspace=${workspace.dir}`,
          `--user-data-dir=${tmpUserData}`,
          '--e2e',
          `--e2e-owned-sidecar-port=${sidecarRuntime.apiPort}`,
        ],
        env: {
          ...launchEnv(tmpUserData, sidecarRuntime, electronLaunchConfig),
          ...(process.env.PLAYWRIGHT_GPU_AVAILABLE === '1' ? {} : { ELECTRON_DISABLE_GPU: '1' }),
          NODE_ENV: 'test',

          WAYPOINT_TEST: '1',
        },
        timeout: 30000,
      });
      registerElectronBootDiagnostics(app, tmpUserData);
      await waitForMainTestBridge(app);
      await use(app);
    } catch (value) {
      primaryFailure = { value };
      if (!app) {
        retainFixtureProfileFailure(
          { path: tmpUserData, primaryPresent: true, primary: value, secondary: [] },
          value
        );
      }
      throw value;
    } finally {
      if (buildEnv) {
        await finishFixtureApp(
          app,
          buildEnv,
          sidecarRuntime,
          {
            diagnostics: testInfo.status !== testInfo.expectedStatus,
            primaryFailure,
          },
          (assertReleased) => {
            assertReleased();
            rmSync(tmpUserData, { recursive: true, force: true });
          }
        );
      }
    }
  },

  page: async ({ electronApp, workspace }, use) => {
    const page = await firstWindowWithBootDiagnostics(electronApp);
    await page.waitForLoadState('domcontentloaded');

    await page.waitForSelector('[data-testid="files-button"]', { timeout: 20000 });

    await mountRendererWorkspace(page, workspace.dir);
    await page.waitForFunction(
      (wsPath) => {
        const bridge = (
          window as unknown as {
            __test?: { getWorkspaceRootPaths?: () => string[] };
          }
        ).__test;
        return bridge?.getWorkspaceRootPaths?.().includes(wsPath) ?? false;
      },
      workspace.dir,
      { timeout: 30_000 }
    );

    await page.evaluate(async (root) => {
      const bridge = window.__test as unknown as {
        waitForWorkspaceReconcileIdle?(root: string): Promise<void>;
      };
      await bridge?.waitForWorkspaceReconcileIdle?.(root);
    }, workspace.dir);
    workspace.gbFile = resolveMigratedFixtureSequence(workspace.dir, workspace.gbFile);
    const readinessEntry = workspaceFileTreeReadinessEntry(
      workspace.dir,
      workspace.gbFile,
      workspace.primaryCoordinateDigest
    );
    const readinessPath = join(workspace.dir, readinessEntry)
      .replace(/\\/g, '\\\\')
      .replace(/"/g, '\\"');
    const fileTreeItem = page
      .locator(`[data-testid="file-tree-item"][data-entry-path="${readinessPath}"]`)
      .first();
    try {
      await fileTreeItem.waitFor({ state: 'visible', timeout: 15000 });
    } catch {
      if ((await page.getByTestId('files-sidebar').getAttribute('aria-hidden')) === 'true') {
        await page.locator('[data-testid="files-button"]').click();
      }
      await fileTreeItem.waitFor({ state: 'visible', timeout: 30000 });
    }

    await clearAmbientToasts(page);

    await use(page);
  },

  relaunchElectron: async (
    {
      electronApp,
      workspace,
      sidecarRuntime,
      userDataProfile,
      deviceScaleFactor,
      startupMode,
      electronLaunchConfig,
    },
    use,
    testInfo
  ) => {
    const userDataDir = userDataProfile.path;
    let activeApp: ElectronApplication = electronApp;
    let ownsActiveApp = false;
    let stopping = false;
    let pendingStartup: Promise<ElectronApplication> | undefined;
    const cancelled = new Error('Electron E2E relaunch cancelled before startup handoff.');
    const assertRelaunchAllowed = (): void => {
      if (stopping || testInfo.status === 'timedOut' || testInfo.status === 'interrupted')
        throw cancelled;
    };

    async function relaunch(workspacePath?: string): Promise<Page>;
    async function relaunch(
      workspacePath: string | undefined,
      mode: 'managed'
    ): Promise<ElectronApplication>;
    async function relaunch(
      workspacePath: string | undefined,
      mode: 'app',
      protocolUrl?: string
    ): Promise<ElectronApplication>;
    async function relaunch(
      workspacePath: string | undefined,
      mode: 'window'
    ): Promise<{ app: ElectronApplication; page: Page }>;
    async function relaunch(
      workspacePath?: string,
      mode?: 'managed' | 'window' | 'app',
      protocolUrl?: string
    ): Promise<Page | ElectronApplication | { app: ElectronApplication; page: Page }> {
      assertRelaunchAllowed();
      if (pendingStartup) throw new Error('Electron E2E relaunch is already in progress.');
      const selectedMode = startupMode ?? 'workspace';
      if (selectedMode !== 'workspace' && workspacePath !== undefined) {
        throw new Error('Empty-start relaunch cannot add a workspace argument');
      }
      const selectedWorkspace = workspacePath ?? workspace.dir;
      const startup = fixtureStartupSelection(selectedMode, selectedWorkspace);
      const acceptedStartup = (async () => {
        await closeAndVerifyExited(activeApp);
        assertRelaunchAllowed();
        await stopFixtureOwnedSidecar(sidecarRuntime);
        assertRelaunchAllowed();
        activeApp = await launchFixtureElectron(userDataDir, {
          args: [
            ...electronScaleArgs(deviceScaleFactor),
            ELECTRON_MAIN,
            ...startup.workspaceArgs,
            `--user-data-dir=${userDataDir}`,
            ...startup.testArgs,
            ...(startup.testArgs.includes('--e2e')
              ? [`--e2e-owned-sidecar-port=${sidecarRuntime.apiPort}`]
              : []),
            ...(mode === 'managed' ? ['--managed-runtime'] : []),
            ...(protocolUrl ? [protocolUrl] : []),
            ...(process.env.CI ? ['--no-sandbox'] : []),
          ],
          env: {
            ...launchEnv(userDataDir, sidecarRuntime, electronLaunchConfig),
            ...(process.env.PLAYWRIGHT_GPU_AVAILABLE === '1' ? {} : { ELECTRON_DISABLE_GPU: '1' }),
            NODE_ENV: 'test',
            ...(startup.waypointTest ? { WAYPOINT_TEST: '1' } : {}),
          },
          timeout: startup.timeout,
        });
        ownsActiveApp = true;
        registerElectronBootDiagnostics(activeApp, userDataDir);
        await startElectronBrowserTrace(activeApp, testInfo);
        return activeApp;
      })();
      pendingStartup = acceptedStartup;
      try {
        await acceptedStartup;
        assertRelaunchAllowed();
        if (mode === 'managed' || mode === 'app') return activeApp;
        const relaunchedPage = await firstWindowWithBootDiagnostics(activeApp);
        assertRelaunchAllowed();
        await relaunchedPage.waitForLoadState('domcontentloaded');
        assertRelaunchAllowed();
        await relaunchedPage.waitForSelector('[data-testid="files-button"]', { timeout: 20_000 });
        assertRelaunchAllowed();
        if (selectedMode !== 'workspace')
          return mode === 'window' ? { app: activeApp, page: relaunchedPage } : relaunchedPage;
        await mountRendererWorkspace(relaunchedPage, selectedWorkspace);
        assertRelaunchAllowed();
        await relaunchedPage.waitForFunction(
          (workspacePath) =>
            (
              window as unknown as {
                __test?: { getWorkspaceRootPaths?: () => string[] };
              }
            ).__test
              ?.getWorkspaceRootPaths?.()
              .includes(workspacePath) ?? false,
          selectedWorkspace,
          { timeout: 30_000 }
        );
        assertRelaunchAllowed();
        await clearAmbientToasts(relaunchedPage);
        assertRelaunchAllowed();
        return mode === 'window' ? { app: activeApp, page: relaunchedPage } : relaunchedPage;
      } finally {
        if (pendingStartup === acceptedStartup) pendingStartup = undefined;
      }
    }

    let primaryFailure: { value: unknown } | undefined;
    try {
      await use(relaunch);
    } catch (value) {
      primaryFailure = { value };
    }
    stopping = true;
    if (pendingStartup) {
      try {
        await pendingStartup;
      } catch (value) {
        if (value !== cancelled && !primaryFailure) primaryFailure = { value };
      }
    }
    if (ownsActiveApp) {
      try {
        await closeAndVerifyExited(activeApp, {
          diagnostics: testInfo.status !== testInfo.expectedStatus,
          primaryFailure,
        });
        await stopFixtureOwnedSidecar(sidecarRuntime);
        assertFixtureLaunchCustody(primaryFailure);
      } catch (value) {
        const facts = electronBootDiagnostics.get(activeApp)?.teardownFailure;
        if (facts) {
          if (!facts.primaryPresent) {
            facts.primaryPresent = true;
            facts.primary = value;
            facts.primaryStage = 'relaunch teardown';
          } else if (facts.secondary.length < 8)
            facts.secondary.push({ stage: 'relaunch teardown', value });
        }
        throw primaryFailure ? primaryFailure.value : value;
      }
    }
    if (primaryFailure) throw primaryFailure.value;
  },
});

export { expect };

export async function selectSettingsSection(page: Page, section: string): Promise<void> {
  if (!(await page.getByTestId('settings-panel').isVisible())) {
    await page.getByTestId('settings-button').click();
  }
  const sidebar = page.getByTestId(`settings-nav-${section}`);
  if (await sidebar.isVisible()) {
    await sidebar.click();
  } else {
    await page.getByTestId('settings-section-picker').click();
    await page
      .getByTestId('settings-section-picker-menu')
      .locator(`[role="option"][data-value="${section}"]`)
      .click();
  }
  await expect(page.getByTestId(`settings-section-${section}`)).toBeVisible();
}
