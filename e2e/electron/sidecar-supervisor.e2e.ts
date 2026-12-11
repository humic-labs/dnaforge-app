// @electron-lane linux
import {
  ELECTRON_MAIN,
  ELECTRON_APPLICATION_ROOT,
  BUILD_ENV_LOCAL,
  API_DIR,
} from './helpers/electron-application-paths';
import { execFileSync, spawn, type ChildProcess } from 'child_process';
import { test, expect, _electron, type ElectronApplication, type Page } from '@playwright/test';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  unlinkSync,
  writeFileSync,
} from 'fs';
import { tmpdir } from 'os';
import { dirname, join } from 'path';
import { randomBytes } from 'crypto';
import { createServer } from 'net';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { createElectronMcpStdioTransport } from './helpers/mcp-stdio-launch';
import { createDisposableScenarioTestProfile } from '../helpers/disposable-scenario-profile';
import { sidecarProfileLockPath } from '../../apps/desktop/src/main/sidecar-control-plane-env';
import { resolveApiDir, resolveDevPython } from '../../apps/desktop/src/main/sidecar-binary';
import { listAllTools } from './helpers/mcp-tool-list';

const TEST_USERDATA_ROOT = join(tmpdir(), 'dnaforge-sidecar-supervisor-profiles');

const EXTERNAL_REPLAY_DIR = join(__dirname, '../../apps/api/tests/fixtures/external/replay');
// The build reads DNAFORGE_DISTRIBUTION first and falls back to apps/desktop/distribution.json.
const OFFICIAL_APPLICATION =
  (process.env.DNAFORGE_DISTRIBUTION ??
    JSON.parse(readFileSync(join(__dirname, '../../apps/desktop/distribution.json'), 'utf8'))
      .distribution) === 'official';
const SUPERVISOR_RUNTIME = join(__dirname, 'fixtures/sidecar-supervisor-runtime.cjs');

type SupervisorApp = {
  app: ElectronApplication;
  page: Page;
  userData: string;
  apiPort: number;
  previousEnvLocal: string | null | undefined;
  ownedRuntime: boolean;
};

type RestartWindow = Window & {
  __sidecarRestartStatuses?: string[];
  __staleSidecarRefresh?: Promise<string>;
  __staleSidecarRefreshSettled?: boolean;
  __sidecarRestartRequest?: Promise<string>;
};

type SupervisorRuntime = {
  holdHealth(): void;
  releaseHealth(): void;
  rejectHealth(): void;
  rejectLaunch(): void;
  read(): {
    startupReplies: number;
    refreshReplies: number;
    rejectedHealth: number;
    rejectedLaunch: number;
  };
};

async function closeAndVerifyExited(
  app: ElectronApplication,
  gracefulTimeoutMs = 5000
): Promise<void> {
  let pid: number | undefined;
  try {
    pid = app.process().pid;
  } catch {
    pid = undefined;
  }

  const closePromise = app.close();
  if (await resolvesWithin(closePromise, gracefulTimeoutMs)) return;

  if (pid) terminateProcessTree(pid, 'SIGTERM');
  if (await resolvesWithin(closePromise, 2000)) return;

  if (pid) terminateProcessTree(pid, 'SIGKILL');
  if (await resolvesWithin(closePromise, 2000)) return;

  throw new Error(
    `Playwright still owns Electron launch ${pid ?? 'with unknown PID'} after process-tree SIGKILL`
  );
}

async function resolvesWithin(promise: Promise<void>, timeoutMs: number): Promise<boolean> {
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([
      promise.then(() => true),
      new Promise<boolean>((resolve) => {
        timer = setTimeout(() => resolve(false), timeoutMs);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

function terminateProcessTree(pid: number, signal: 'SIGTERM' | 'SIGKILL'): void {
  try {
    if (process.platform === 'win32') {
      execFileSync(
        'taskkill',
        ['/pid', String(pid), '/T', ...(signal === 'SIGKILL' ? ['/F'] : [])],
        { stdio: 'ignore' }
      );
    } else {
      process.kill(-pid, signal);
    }
  } catch {}
}

async function launchSupervisorApp(
  options: {
    sessionToken?: string;
    agentIdentity?: string;
    agentCapabilities?: string;
    mcpContractProbe?: boolean;
    preSpawnDelayMs?: number;
    healthProbeLatch?: boolean;
    refreshResultLatch?: boolean;
    manualRestartDelayMs?: number;
    manualRestartFailure?: boolean;
    ownedRuntime?: 'observe' | 'hold-startup';
    apiPort?: number;
    userData?: string;
    windowTimeoutMs?: number;
  } = {}
): Promise<SupervisorApp> {
  const fixturePort = options.ownedRuntime ? await unusedLoopbackPort() : undefined;
  mkdirSync(TEST_USERDATA_ROOT, { recursive: true });
  const ownsUserData = options.userData === undefined;
  const userData =
    options.userData ??
    createDisposableScenarioTestProfile(TEST_USERDATA_ROOT, 'sidecar-supervisor-');
  let previousEnvLocal: SupervisorApp['previousEnvLocal'];
  writeFileSync(join(userData, '.welcome-seen'), new Date().toISOString());
  if (!fixturePort) {
    previousEnvLocal = existsSync(BUILD_ENV_LOCAL) ? readFileSync(BUILD_ENV_LOCAL, 'utf8') : null;
    if (options.apiPort) {
      writeFileSync(BUILD_ENV_LOCAL, `API_PORT=${options.apiPort}\n`);
    } else if (existsSync(BUILD_ENV_LOCAL)) {
      unlinkSync(BUILD_ENV_LOCAL);
    }
  }

  const {
    DESKTOP_DEV_PORT: _unused,
    DNAFORGE_MCP_SESSION_TOKEN: _inheritedSidecarSession,
    DNAFORGE_MCP_AGENT_IDENTITY: _inheritedAgentIdentity,
    DNAFORGE_MCP_GRANT_CAPABILITIES: _inheritedGrantCapabilities,
    DNAFORGE_MCP_CONTRACT_PROBE: _inheritedContractProbe,
    ...rest
  } = process.env;
  let app: ElectronApplication | null = null;
  try {
    app = await _electron.launch({
      ...(fixturePort ? { cwd: ELECTRON_APPLICATION_ROOT } : {}),
      args: [
        ...(fixturePort ? ['-r', SUPERVISOR_RUNTIME] : []),
        ELECTRON_MAIN,
        `--user-data-dir=${userData}`,
        '--e2e',
        ...(fixturePort ? [`--e2e-owned-sidecar-port=${fixturePort}`] : []),
        ...(options.ownedRuntime === 'hold-startup' ? ['--supervisor-hold-startup-health'] : []),
        ...(process.env.CI ? ['--no-sandbox'] : []),
      ],
      env: {
        ...rest,
        NODE_ENV: 'test',
        WAYPOINT_TEST: '1',
        WAYPOINT_ENVIRONMENT: 'test',
        EXTERNAL_REPLAY_DIR,
        ...(fixturePort
          ? {
              DNAFORGE_BACKGROUND_WINDOW: '1',
              DNAFORGE_SIDECAR_DB_PATH: join(userData, 'sidecar.sqlite'),
            }
          : {}),
        ...(options.preSpawnDelayMs
          ? { DNAFORGE_TEST_SIDECAR_PRE_SPAWN_DELAY_MS: String(options.preSpawnDelayMs) }
          : {}),
        ...(options.healthProbeLatch ? { DNAFORGE_TEST_SIDECAR_HEALTH_PROBE_LATCH: '1' } : {}),
        ...(options.refreshResultLatch
          ? {
              DNAFORGE_TEST_SIDECAR_REFRESH_RESULT_LATCH: '1',
              DNAFORGE_TEST_SIDECAR_REFRESH_RESULT_LATCH_STATUS: 'error',
            }
          : {}),
        ...(options.manualRestartDelayMs
          ? {
              DNAFORGE_TEST_SIDECAR_MANUAL_RESTART_DELAY_MS: String(options.manualRestartDelayMs),
            }
          : {}),
        ...(options.manualRestartFailure
          ? { DNAFORGE_TEST_SIDECAR_MANUAL_RESTART_FAILURE: '1' }
          : {}),
        ...(options.sessionToken ? { DNAFORGE_MCP_SESSION_TOKEN: options.sessionToken } : {}),
        ...(options.agentIdentity ? { DNAFORGE_MCP_AGENT_IDENTITY: options.agentIdentity } : {}),
        ...(options.agentCapabilities
          ? { DNAFORGE_MCP_GRANT_CAPABILITIES: options.agentCapabilities }
          : {}),
        ...(options.mcpContractProbe ? { DNAFORGE_MCP_CONTRACT_PROBE: '1' } : {}),
        ...(process.env.CI ? { ELECTRON_DISABLE_GPU: '1' } : {}),
      },
      timeout: 30_000,
    });

    const page = await app.firstWindow({ timeout: options.windowTimeoutMs ?? 30_000 });
    await page.waitForLoadState('domcontentloaded');
    await page.waitForSelector('[data-testid="files-button"]', { timeout: 20_000 });
    const apiPort = sidecarPort(await acceptedSidecarApiUrl(page));
    if (fixturePort) expect(apiPort).toBe(fixturePort);
    return { app, page, userData, apiPort, previousEnvLocal, ownedRuntime: !!fixturePort };
  } catch (error) {
    try {
      if (app) await closeAndVerifyExited(app);
    } finally {
      restoreBuildEnvLocal(previousEnvLocal);
      if (ownsUserData) rmSync(userData, { recursive: true, force: true });
    }
    throw error;
  }
}

async function unusedLoopbackPort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const address = server.address();
  const port = address && typeof address === 'object' ? address.port : 0;
  await new Promise<void>((resolve, reject) => {
    server.close((error) => (error ? reject(error) : resolve()));
  });
  if (!port) throw new Error('failed to reserve an unconfigured-sidecar test port');
  return port;
}

async function launchUnconfiguredSidecar(port: number, stateDir: string): Promise<ChildProcess> {
  const {
    DNAFORGE_MCP_SESSION_TOKEN: _session,
    DNAFORGE_ALLOWED_RENDERER_ORIGIN: _origin,
    ...env
  } = process.env;
  const child = spawn(resolveDevPython(API_DIR), ['run_server.py', '--port', String(port)], {
    cwd: API_DIR,
    env: {
      ...env,
      DNAFORGE_SIDECAR_DB_PATH: join(stateDir, 'sidecar.sqlite'),
      DNAFORGE_OPERATION_SCOPE: `foreign-sidecar-${port}`,
    },
    detached: process.platform !== 'win32',
    stdio: ['ignore', 'ignore', 'pipe'],
  });
  let startupError: Error | undefined;
  let stderr = '';
  child.once('error', (error) => {
    startupError = error;
  });
  child.stderr?.on('data', (chunk) => {
    stderr = (stderr + String(chunk)).slice(-8000);
  });
  child.unref();

  try {
    await expect
      .poll(
        async () => {
          if (startupError) throw startupError;
          if (child.exitCode !== null || child.signalCode !== null) {
            throw new Error(`Unconfigured sidecar exited before readiness: ${stderr}`);
          }
          try {
            return (await fetch(`http://127.0.0.1:${port}/health`)).status;
          } catch {
            return 0;
          }
        },
        { timeout: 15_000 }
      )
      .toBe(200);
    return child;
  } catch (error) {
    await stopUnconfiguredSidecar(child);
    throw error;
  }
}

async function stopUnconfiguredSidecar(child: ChildProcess | null): Promise<void> {
  if (!child?.pid || child.exitCode !== null || child.signalCode !== null) return;
  const exited = new Promise<void>((resolve) => child.once('exit', () => resolve()));
  terminateProcessTree(child.pid, 'SIGTERM');
  if (await resolvesWithin(exited, 5000)) return;
  terminateProcessTree(child.pid, 'SIGKILL');
  if (await resolvesWithin(exited, 2000)) return;
  throw new Error(`Unconfigured sidecar ${child.pid} did not exit after SIGKILL`);
}

async function cleanupSupervisorApp(ctx: SupervisorApp | null): Promise<void> {
  const apiPort = ctx?.apiPort;
  try {
    if (ctx?.app) {
      await closeAndVerifyExited(ctx.app);
    }
  } finally {
    try {
      if (ctx?.ownedRuntime) {
        await expect.poll(() => sidecarListenerPids(ctx.apiPort), { timeout: 10_000 }).toEqual([]);
      } else {
        for (const pid of apiPort ? sidecarListenerPids(apiPort) : []) {
          try {
            process.kill(pid, 'SIGKILL');
          } catch {}
        }
      }
    } finally {
      restoreBuildEnvLocal(ctx?.previousEnvLocal);
      if (ctx?.userData) rmSync(ctx.userData, { recursive: true, force: true });
    }
  }
}

function restoreBuildEnvLocal(previousEnvLocal: SupervisorApp['previousEnvLocal']): void {
  if (previousEnvLocal === undefined) return;
  if (previousEnvLocal === null) {
    if (existsSync(BUILD_ENV_LOCAL)) unlinkSync(BUILD_ENV_LOCAL);
    return;
  }
  writeFileSync(BUILD_ENV_LOCAL, previousEnvLocal);
}

async function acceptedSidecarApiUrl(page: Page): Promise<string> {
  return page.evaluate(() => window.electronAPI.config.getApiUrl());
}

function sidecarPort(apiUrl: string): number {
  return Number(new URL(apiUrl).port);
}

async function withDeadline<T>(promise: Promise<T>, label: string, timeoutMs = 10_000): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(
          () => reject(new Error(`${label} timed out after ${timeoutMs}ms`)),
          timeoutMs
        );
        timer.unref();
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

async function acceptedSidecarStatus(page: Page): Promise<string> {
  return page.evaluate(() => window.electronAPI.config.getSidecarStatus());
}

async function recordRestartStatuses(page: Page): Promise<void> {
  await page.evaluate(() => {
    const state = window as RestartWindow;
    state.__sidecarRestartStatuses = [];
    window.electronAPI.on('sidecar:status', (status) => {
      state.__sidecarRestartStatuses?.push(String(status));
    });
  });
}

function restartStatuses(page: Page): Promise<string[]> {
  return page.evaluate(() => (window as RestartWindow).__sidecarRestartStatuses ?? []);
}

function supervisorRuntime<K extends keyof SupervisorRuntime>(
  app: ElectronApplication,
  action: K
): Promise<ReturnType<SupervisorRuntime[K]>> {
  return app.evaluate(
    (_electron, { action, preload }) => {
      const { createRequire } = process.getBuiltinModule('module');
      const load = createRequire(process.execPath);
      const runtime = load.cache[load.resolve(preload)]?.exports as SupervisorRuntime | undefined;
      if (!runtime) throw new Error('The owned supervisor fixture did not preload');
      return runtime[action]() as ReturnType<SupervisorRuntime[K]>;
    },
    { action, preload: SUPERVISOR_RUNTIME }
  );
}

function supervisorLifecycle(app: ElectronApplication) {
  return app.evaluate(() => {
    const bridge = (
      globalThis as typeof globalThis & {
        __waypointTest?: {
          getSidecarSessionState(): { owner: string; generation: number; state: string };
        };
      }
    ).__waypointTest;
    if (!bridge) throw new Error('main-process test bridge unavailable');
    const { owner, generation, state } = bridge.getSidecarSessionState();
    return { owner, generation, state };
  });
}

function processIdentity(pid: number): string | null {
  try {
    return execFileSync('ps', ['-o', 'ppid=,lstart=', '-p', String(pid)], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
  } catch {
    return null;
  }
}

async function pauseOwnedSidecar(app: ElectronApplication): Promise<() => void> {
  const pid = await app.evaluate(() => {
    const bridge = (
      globalThis as typeof globalThis & {
        __waypointTest?: { getOwnedSidecarScheduling(): { pid: number | null } };
      }
    ).__waypointTest;
    if (!bridge) throw new Error('main-process test bridge unavailable');
    return bridge.getOwnedSidecarScheduling().pid;
  });
  if (!pid) throw new Error('The disposable Electron instance has no owned sidecar');
  const identity = processIdentity(pid);
  if (!identity || Number(identity.split(/\s+/, 1)[0]) !== app.process().pid) {
    throw new Error('Could not verify the owned sidecar process identity');
  }
  process.kill(pid, 'SIGSTOP');
  return () => {
    if (processIdentity(pid) !== identity) return;
    try {
      process.kill(pid, 'SIGCONT');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ESRCH') throw error;
    }
  };
}

async function mainProcessSidecarToken(app: ElectronApplication): Promise<string> {
  return (await sidecarSessionState(app)).token;
}

async function mainProcessSidecarGeneration(app: ElectronApplication): Promise<number> {
  return (await sidecarSessionState(app)).generation;
}

async function rendererAuthProbe(page: Page): Promise<{
  healthStatus: number;
  servicesStatus: number;
  tokenExposed: boolean;
}> {
  return page.evaluate(async () => {
    const apiUrl = await window.electronAPI.config.getApiUrl();
    const [health, services] = await Promise.all([
      fetch(`${apiUrl}/health`),
      fetch(`${apiUrl}/services/`),
    ]);
    const healthBody = (await health.json()) as { route_features?: unknown };
    if (
      health.status !== 200 ||
      !Array.isArray(healthBody.route_features) ||
      !healthBody.route_features.includes('auth.default-deny.v1')
    ) {
      throw new Error(`authenticated health handshake missing: ${JSON.stringify(healthBody)}`);
    }
    return {
      healthStatus: health.status,
      servicesStatus: services.status,
      tokenExposed: Object.prototype.hasOwnProperty.call(window.electronAPI, 'sidecarSession'),
    };
  });
}

async function rendererWorkerRangeProbe(page: Page): Promise<{
  admissionStatus: number;
  rangeStatus: number;
  byteLength: number;
}> {
  return page.evaluate(async () => {
    const apiUrl = await window.electronAPI.config.getApiUrl();
    const admission = await fetch(`${apiUrl}/external/ucsc/tracks/admit`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        genome: 'hg38',
        track: 'gc5BaseBw',
        format_id: 'bigwig',
        probe_chrom: 'chr1',
        granted_capabilities: ['external-fetch:annotation'],
      }),
    });
    const admissionBody = (await admission.json()) as { source_token?: unknown };
    if (typeof admissionBody.source_token !== 'string') {
      throw new Error(
        `worker source admission failed (${admission.status}): ${JSON.stringify(admissionBody)}`
      );
    }

    const workerSource = `
      self.onmessage = async (event) => {
        try {
          const response = await fetch(event.data.url, {
            headers: {
              Range: 'bytes=0-15',
              'X-DNAForge-Source-Token': event.data.sourceToken
            }
          });
          const bytes = await response.arrayBuffer();
          self.postMessage({ status: response.status, byteLength: bytes.byteLength });
        } catch (error) {
          self.postMessage({ error: error instanceof Error ? error.message : String(error) });
        }
      };
    `;
    const host = window as typeof window & { __e2e2160SidecarWorker?: Worker };
    if (!host.__e2e2160SidecarWorker) {
      const workerUrl = URL.createObjectURL(new Blob([workerSource], { type: 'text/javascript' }));
      host.__e2e2160SidecarWorker = new Worker(workerUrl);
      URL.revokeObjectURL(workerUrl);
    }
    const worker = host.__e2e2160SidecarWorker;
    const result = await new Promise<{ status?: number; byteLength?: number; error?: string }>(
      (resolve, reject) => {
        const timer = setTimeout(() => {
          reject(new Error('dedicated worker range request timed out'));
        }, 10_000);
        worker.onmessage = (event) => {
          clearTimeout(timer);
          resolve(event.data as { status?: number; byteLength?: number; error?: string });
        };
        worker.onerror = (event) => {
          clearTimeout(timer);
          reject(new Error(event.message));
        };
        worker.postMessage({
          url: `${apiUrl}/external/range`,
          sourceToken: admissionBody.source_token,
        });
      }
    );
    if (result.error) throw new Error(result.error);
    return {
      admissionStatus: admission.status,
      rangeStatus: result.status ?? 0,
      byteLength: result.byteLength ?? 0,
    };
  });
}

async function connectCurrentCliCompanion(
  page: Page,
  options?: Parameters<typeof createElectronMcpStdioTransport>[1]
): Promise<Client> {
  const transport = await createElectronMcpStdioTransport(page, options);
  const client = new Client({ name: 'e2e2160-sidecar-auth-e2e', version: '0.0.0' });
  await withDeadline(client.connect(transport), 'CLI companion connection');
  return client;
}

async function discoverTools(client: Client): Promise<{
  ok: boolean;
  serialized: string;
}> {
  try {
    const result = await withDeadline(listAllTools(client), 'CLI sidecar discovery');
    return {
      ok: result.tools.some((tool) => tool.name === 'get_workspace'),
      serialized: JSON.stringify(result),
    };
  } catch (error) {
    return {
      ok: false,
      serialized: error instanceof Error ? error.message : String(error),
    };
  }
}

async function createDesignThroughRenderer(
  client: Client,
  name: string
): Promise<{
  ok: boolean;
  serialized: string;
}> {
  try {
    const result = await withDeadline(
      client.callTool({ name: 'create_design', arguments: { name, open: false } }),
      'CLI renderer-backed tool call'
    );
    return {
      ok: result.isError !== true && result.structuredContent?.ok === true,
      serialized: JSON.stringify(result),
    };
  } catch (error) {
    return {
      ok: false,
      serialized: error instanceof Error ? error.message : String(error),
    };
  }
}

async function mainProcessAuthProbe(app: ElectronApplication): Promise<{
  status: number;
  body: string;
}> {
  return app.evaluate(async () => {
    const bridge = (
      globalThis as typeof globalThis & {
        __waypointTest?: {
          sidecarRequest(path: string): Promise<{ status: number; body: string }>;
        };
      }
    ).__waypointTest;
    if (!bridge) throw new Error('main-process test bridge unavailable');
    return bridge.sidecarRequest('/services/');
  });
}

async function sidecarSessionState(app: ElectronApplication): Promise<{
  owner: string;
  generation: number;
  state: string;
  token: string;
}> {
  return app.evaluate(() => {
    const bridge = (
      globalThis as typeof globalThis & {
        __waypointTest?: {
          getSidecarSessionState(): {
            owner: string;
            generation: number;
            state: string;
            token: string;
          };
        };
      }
    ).__waypointTest;
    if (!bridge) throw new Error('main-process test bridge unavailable');
    return bridge.getSidecarSessionState();
  });
}

async function sidecarHealthProbeLatchState(
  app: ElectronApplication
): Promise<{ blocked: boolean; consumed: boolean }> {
  return app.evaluate(() => {
    const bridge = (
      globalThis as typeof globalThis & {
        __waypointTest?: {
          getSidecarHealthProbeLatchState(): { blocked: boolean; consumed: boolean };
        };
      }
    ).__waypointTest;
    if (!bridge) throw new Error('main-process test bridge unavailable');
    return bridge.getSidecarHealthProbeLatchState();
  });
}

async function releaseSidecarHealthProbe(app: ElectronApplication): Promise<void> {
  await app.evaluate(() => {
    const bridge = (
      globalThis as typeof globalThis & {
        __waypointTest?: { releaseSidecarHealthProbe(): void };
      }
    ).__waypointTest;
    if (!bridge) throw new Error('main-process test bridge unavailable');
    bridge.releaseSidecarHealthProbe();
  });
}

async function sidecarRefreshResultLatchState(
  app: ElectronApplication
): Promise<{ blocked: boolean; consumed: boolean }> {
  return app.evaluate(() => {
    const bridge = (
      globalThis as typeof globalThis & {
        __waypointTest?: {
          getSidecarRefreshResultLatchState(): { blocked: boolean; consumed: boolean };
        };
      }
    ).__waypointTest;
    if (!bridge) throw new Error('main-process test bridge unavailable');
    return bridge.getSidecarRefreshResultLatchState();
  });
}

async function releaseSidecarRefreshResult(app: ElectronApplication): Promise<void> {
  await app.evaluate(() => {
    const bridge = (
      globalThis as typeof globalThis & {
        __waypointTest?: { releaseSidecarRefreshResult(): void };
      }
    ).__waypointTest;
    if (!bridge) throw new Error('main-process test bridge unavailable');
    bridge.releaseSidecarRefreshResult();
  });
}

async function setSidecarStatusForTest(
  app: ElectronApplication,
  status: 'starting' | 'ready' | 'stopped' | 'error' | 'timeout' | 'restarting'
): Promise<void> {
  await app.evaluate((_electron, nextStatus) => {
    const bridge = (
      globalThis as typeof globalThis & {
        __waypointTest?: { setSidecarStatus(status: typeof nextStatus): void };
      }
    ).__waypointTest;
    if (!bridge) throw new Error('main-process test bridge unavailable');
    bridge.setSidecarStatus(nextStatus);
  }, status);
}

async function waitForListenerPidsToExit(port: number, pids: number[]): Promise<void> {
  await expect
    .poll(
      () => {
        const live = sidecarListenerPids(port);
        return pids.every((pid) => !live.includes(pid));
      },
      { timeout: 10_000 }
    )
    .toBe(true);
}

function sidecarListenerPids(port: number): number[] {
  try {
    const out = execFileSync('lsof', ['-nP', `-iTCP:${port}`, '-sTCP:LISTEN', '-t'], {
      encoding: 'utf8',
    });
    return [
      ...new Set(
        out
          .split(/\s+/)
          .filter(Boolean)
          .map((pid) => Number(pid))
      ),
    ].filter(Number.isInteger);
  } catch {
    return [];
  }
}

async function forceAppOwnedSidecar(page: Page, port: number): Promise<void> {
  const externalPids = sidecarListenerPids(port);
  for (const pid of externalPids) {
    try {
      process.kill(pid, 'SIGKILL');
    } catch {}
  }
  if (externalPids.length > 0) {
    await waitForListenerPidsToExit(port, externalPids);
  }

  const status = await page.evaluate(() => window.electronAPI.config.restartSidecar());
  expect(['starting', 'restarting', 'ready', 'error', 'timeout', 'stopped']).toContain(status);
  await expect.poll(() => acceptedSidecarStatus(page), { timeout: 60_000 }).toBe('ready');
  await expect.poll(() => sidecarListenerPids(port).length, { timeout: 10_000 }).toBeGreaterThan(0);
}

test('default-deny auth stays automatic and rotates across a managed restart', async () => {
  let ctx: SupervisorApp | null = null;
  const cliClients: Client[] = [];
  try {
    ctx = await launchSupervisorApp();
    const { app, page } = ctx;
    const projectRoots = await page.evaluate(async () => {
      const bridge = window.__test;
      if (!bridge) throw new Error('The renderer project fixture bridge is unavailable.');
      await bridge.createEmptyWorkspace();
      return bridge.getWorkspaceRootPaths();
    });
    expect(projectRoots).toHaveLength(1);

    await expect.poll(() => acceptedSidecarStatus(page), { timeout: 60_000 }).toBe('ready');

    const apiUrl = await acceptedSidecarApiUrl(page);
    const beforeToken = await mainProcessSidecarToken(app);
    const beforeGeneration = await mainProcessSidecarGeneration(app);
    const before = await rendererAuthProbe(page);
    expect(before.servicesStatus).toBe(200);
    expect(before.tokenExposed).toBe(false);
    expect((await fetch(`${apiUrl}/services/`)).status).toBe(401);
    await expect(rendererWorkerRangeProbe(page)).resolves.toEqual({
      admissionStatus: 200,
      rangeStatus: 206,
      byteLength: 16,
    });
    const managedCli = await connectCurrentCliCompanion(page);
    cliClients.push(managedCli);
    const beforeManagedCli = await discoverTools(managedCli);
    expect(beforeManagedCli.ok, beforeManagedCli.serialized).toBe(true);
    const staleCli = await connectCurrentCliCompanion(page, { sessionAuthority: 'snapshot' });
    cliClients.push(staleCli);
    const beforeCliResult = await discoverTools(staleCli);
    expect(beforeCliResult.ok, beforeCliResult.serialized).toBe(true);
    const beforeRendererTool = await createDesignThroughRenderer(
      staleCli,
      'E2E-2160 before sidecar rotation'
    );
    expect(beforeRendererTool.ok, beforeRendererTool.serialized).toBe(true);
    const beforeMainResult = await mainProcessAuthProbe(app);
    expect(beforeMainResult.status, beforeMainResult.body).toBe(200);

    const statuses = await page.evaluate(() =>
      Promise.all([
        window.electronAPI.config.restartSidecar(),
        window.electronAPI.config.restartSidecar(),
      ])
    );
    for (const status of statuses) expect(['starting', 'restarting', 'ready']).toContain(status);

    await expect.poll(() => acceptedSidecarStatus(page), { timeout: 60_000 }).toBe('ready');

    const afterToken = await mainProcessSidecarToken(app);
    const afterGeneration = await mainProcessSidecarGeneration(app);
    const after = await rendererAuthProbe(page);
    expect(after.servicesStatus).toBe(200);
    expect(after.tokenExposed).toBe(false);
    expect(afterToken).not.toBe(beforeToken);
    expect(afterGeneration).toBe(beforeGeneration + 1);
    expect(after.healthStatus).toBe(200);
    await expect(rendererWorkerRangeProbe(page)).resolves.toEqual({
      admissionStatus: 200,
      rangeStatus: 206,
      byteLength: 16,
    });
    const refreshedCliResult = await discoverTools(managedCli);
    expect(refreshedCliResult.ok, refreshedCliResult.serialized).toBe(true);
    const staleCliResult = await discoverTools(staleCli);
    expect(staleCliResult.ok).toBe(false);
    expect(staleCliResult.serialized).toMatch(/BAD_SESSION/);
    const currentCli = await connectCurrentCliCompanion(page);
    cliClients.push(currentCli);
    const currentCliResult = await discoverTools(currentCli);
    expect(currentCliResult.ok, currentCliResult.serialized).toBe(true);
    const afterRendererTool = await createDesignThroughRenderer(
      currentCli,
      'E2E-2160 after sidecar rotation'
    );
    expect(afterRendererTool.ok, afterRendererTool.serialized).toBe(true);
    const afterMainResult = await mainProcessAuthProbe(app);
    expect(afterMainResult.status, afterMainResult.body).toBe(200);
    expect(
      (
        await fetch(`${apiUrl}/services/`, {
          headers: { 'X-DNAForge-Session': beforeToken },
        })
      ).status
    ).toBe(401);
    expect(
      (
        await fetch(`${apiUrl}/services/`, {
          headers: { 'X-DNAForge-Session': afterToken },
        })
      ).status
    ).toBe(200);
  } finally {
    for (const client of cliClients) await client.close().catch(() => undefined);
    await cleanupSupervisorApp(ctx);
  }
});

test('a startup health poll cannot report from or terminate a manual-restart replacement', async () => {
  let ctx: SupervisorApp | null = null;
  try {
    ctx = await launchSupervisorApp(
      OFFICIAL_APPLICATION ? { ownedRuntime: 'hold-startup' } : { healthProbeLatch: true }
    );
    const { app, page, apiPort } = ctx;
    if (OFFICIAL_APPLICATION) {
      await expect
        .poll(async () => (await supervisorRuntime(app, 'read')).startupReplies, {
          timeout: 20_000,
        })
        .toBeGreaterThan(0);
      expect(await supervisorLifecycle(app)).toMatchObject({
        owner: 'electron',
        state: 'starting',
      });
    } else {
      await expect
        .poll(() => sidecarHealthProbeLatchState(app), { timeout: 20_000 })
        .toEqual({ blocked: true, consumed: true });
    }
    await recordRestartStatuses(page);

    const readGeneration = OFFICIAL_APPLICATION
      ? async () => (await supervisorLifecycle(app)).generation
      : () => mainProcessSidecarGeneration(app);
    const beforeGeneration = await readGeneration();
    const restartStatus = await page.evaluate(() => window.electronAPI.config.restartSidecar());
    expect(['starting', 'restarting']).toContain(restartStatus);
    await expect.poll(readGeneration, { timeout: 20_000 }).toBe(beforeGeneration + 1);
    if (OFFICIAL_APPLICATION) await supervisorRuntime(app, 'releaseHealth');
    else await releaseSidecarHealthProbe(app);

    await expect.poll(() => acceptedSidecarStatus(page), { timeout: 60_000 }).toBe('ready');
    await expect
      .poll(() => sidecarListenerPids(apiPort).length, { timeout: 10_000 })
      .toBeGreaterThan(0);
    if (OFFICIAL_APPLICATION) await expect.poll(() => restartStatuses(page)).toContain('ready');
    const observedStatuses = await restartStatuses(page);

    expect(observedStatuses).toContain('restarting');
    expect(observedStatuses).toContain('ready');
    expect(observedStatuses).not.toContain('error');
    expect(observedStatuses).not.toContain('timeout');
    expect(await readGeneration()).toBe(beforeGeneration + 1);
    await expect(rendererAuthProbe(page)).resolves.toMatchObject({ servicesStatus: 200 });
  } finally {
    if (ctx) {
      const release = OFFICIAL_APPLICATION
        ? supervisorRuntime(ctx.app, 'releaseHealth')
        : releaseSidecarHealthProbe(ctx.app);
      await release.catch(() => undefined);
    }
    await cleanupSupervisorApp(ctx);
  }
});

test('an in-flight status refresh cannot revive a generation once restart begins', async () => {
  let ctx: SupervisorApp | null = null;
  let resumeSidecar: (() => void) | undefined;
  try {
    ctx = await launchSupervisorApp(
      OFFICIAL_APPLICATION
        ? { ownedRuntime: 'hold-startup' }
        : { refreshResultLatch: true, manualRestartDelayMs: 2000 }
    );
    const { app, page } = ctx;

    if (OFFICIAL_APPLICATION) {
      await expect
        .poll(async () => (await supervisorRuntime(app, 'read')).startupReplies, {
          timeout: 20_000,
        })
        .toBeGreaterThan(0);
      expect(await supervisorLifecycle(app)).toMatchObject({
        owner: 'electron',
        state: 'starting',
      });
      await recordRestartStatuses(page);
    } else {
      await expect.poll(() => acceptedSidecarStatus(page), { timeout: 60_000 }).toBe('ready');
      await setSidecarStatusForTest(app, 'error');
    }
    await page.evaluate(async (official) => {
      const state = window as RestartWindow;
      state.__sidecarRestartStatuses = [];
      if (!official) {
        window.electronAPI.on('sidecar:status', (status) => {
          state.__sidecarRestartStatuses?.push(String(status));
        });
      }
      state.__staleSidecarRefreshSettled = false;
      const pending = window.electronAPI.config.getSidecarStatus();
      state.__staleSidecarRefresh = pending;
      if (official) {
        const settled = () => {
          state.__staleSidecarRefreshSettled = true;
        };
        void pending.then(settled, settled);
        await window.electronAPI.config.getApiUrl();
      }
    }, OFFICIAL_APPLICATION);
    let beforeGeneration: number | undefined;
    if (OFFICIAL_APPLICATION) {
      await expect
        .poll(async () => (await supervisorRuntime(app, 'read')).refreshReplies, {
          timeout: 20_000,
        })
        .toBeGreaterThan(0);
      expect(
        await page.evaluate(() => (window as RestartWindow).__staleSidecarRefreshSettled)
      ).toBe(false);
      const beforeRestart = await supervisorLifecycle(app);
      expect(beforeRestart.state).toBe('starting');
      beforeGeneration = beforeRestart.generation;
      resumeSidecar = await pauseOwnedSidecar(app);
    } else {
      await expect
        .poll(() => sidecarRefreshResultLatchState(app), { timeout: 20_000 })
        .toEqual({ blocked: true, consumed: true });
    }

    const immediateRestartStatus = await page.evaluate((official) => {
      const state = window as RestartWindow;
      const restart = window.electronAPI.config.restartSidecar();
      state.__sidecarRestartRequest = restart;
      return official ? restart : undefined;
    }, OFFICIAL_APPLICATION);
    if (OFFICIAL_APPLICATION) {
      expect(immediateRestartStatus).toBe('restarting');
      expect(await supervisorLifecycle(app)).toMatchObject({
        generation: beforeGeneration,
        state: 'restarting',
      });
    } else {
      await expect
        .poll(async () => (await sidecarSessionState(app)).state, { timeout: 10_000 })
        .toBe('restarting');
    }
    await expect.poll(() => acceptedSidecarStatus(page), { timeout: 10_000 }).toBe('restarting');

    if (OFFICIAL_APPLICATION) await supervisorRuntime(app, 'releaseHealth');
    else await releaseSidecarRefreshResult(app);
    const staleRefreshStatus = await page.evaluate(async () => {
      const state = window as RestartWindow;
      if (!state.__staleSidecarRefresh) throw new Error('status refresh was not started');
      return state.__staleSidecarRefresh;
    });
    expect(staleRefreshStatus).toBe('restarting');
    expect(await restartStatuses(page)).not.toContain('ready');
    if (beforeGeneration !== undefined) {
      expect(await supervisorLifecycle(app)).toMatchObject({
        generation: beforeGeneration,
        state: 'restarting',
      });
      resumeSidecar?.();
      resumeSidecar = undefined;
    }

    const restartStatus = await page.evaluate(async () => {
      const state = window as RestartWindow;
      if (!state.__sidecarRestartRequest) throw new Error('restart request was not started');
      return state.__sidecarRestartRequest;
    });
    expect(['restarting', 'ready']).toContain(restartStatus);
    await expect.poll(() => acceptedSidecarStatus(page), { timeout: 60_000 }).toBe('ready');
    if (beforeGeneration !== undefined) {
      expect(await supervisorLifecycle(app)).toMatchObject({
        generation: beforeGeneration + 1,
        state: 'ready',
      });
    }
    await expect(rendererAuthProbe(page)).resolves.toMatchObject({ servicesStatus: 200 });
  } finally {
    try {
      resumeSidecar?.();
      if (ctx) {
        const release = OFFICIAL_APPLICATION
          ? supervisorRuntime(ctx.app, 'releaseHealth')
          : releaseSidecarRefreshResult(ctx.app);
        await release.catch(() => undefined);
      }
    } finally {
      await cleanupSupervisorApp(ctx);
    }
  }
});

test('a manual restart failure moves from restarting to a terminal error', async () => {
  let ctx: SupervisorApp | null = null;
  try {
    ctx = await launchSupervisorApp(
      OFFICIAL_APPLICATION ? { ownedRuntime: 'observe' } : { manualRestartFailure: true }
    );
    const { app, page, apiPort } = ctx;
    await expect.poll(() => acceptedSidecarStatus(page), { timeout: 60_000 }).toBe('ready');
    const oldPids = sidecarListenerPids(apiPort);
    expect(oldPids.length).toBeGreaterThan(0);

    await recordRestartStatuses(page);
    if (OFFICIAL_APPLICATION) await supervisorRuntime(app, 'rejectLaunch');
    const restartStatus = await page.evaluate(() => window.electronAPI.config.restartSidecar());
    expect(restartStatus).toBe('restarting');

    await expect.poll(() => acceptedSidecarStatus(page), { timeout: 20_000 }).toBe('error');
    await waitForListenerPidsToExit(apiPort, oldPids);
    if (OFFICIAL_APPLICATION) {
      expect((await supervisorRuntime(app, 'read')).rejectedLaunch).toBe(1);
      expect(await supervisorLifecycle(app)).toMatchObject({ owner: 'electron', state: 'error' });
    }
    expect(await restartStatuses(page)).toEqual(expect.arrayContaining(['restarting', 'error']));
  } finally {
    await cleanupSupervisorApp(ctx);
  }
});

test('unexpected sidecar listener exit is supervised back to ready', async () => {
  let ctx: SupervisorApp | null = null;
  const cliClients: Client[] = [];
  try {
    ctx = await launchSupervisorApp();
    const { app, page } = ctx;

    await expect.poll(() => acceptedSidecarStatus(page), { timeout: 60_000 }).toBe('ready');

    const port = sidecarPort(await acceptedSidecarApiUrl(page));
    expect(port).toBe(ctx.apiPort);
    await forceAppOwnedSidecar(page, port);
    const beforeToken = await mainProcessSidecarToken(app);
    await rendererAuthProbe(page);
    await expect(rendererWorkerRangeProbe(page)).resolves.toMatchObject({
      admissionStatus: 200,
      rangeStatus: 206,
    });
    expect((await mainProcessAuthProbe(app)).status).toBe(200);
    const managedCli = await connectCurrentCliCompanion(page);
    cliClients.push(managedCli);
    const beforeManagedCli = await discoverTools(managedCli);
    expect(beforeManagedCli.ok, beforeManagedCli.serialized).toBe(true);
    const staleCli = await connectCurrentCliCompanion(page, { sessionAuthority: 'snapshot' });
    cliClients.push(staleCli);
    const beforeCliResult = await discoverTools(staleCli);
    expect(beforeCliResult.ok, beforeCliResult.serialized).toBe(true);
    const before = sidecarListenerPids(port);
    expect(before.length).toBeGreaterThan(0);
    for (const pid of before) {
      try {
        process.kill(pid, 'SIGKILL');
      } catch {}
    }

    await waitForListenerPidsToExit(port, before);

    await expect
      .poll(async () => (await sidecarSessionState(app)).state, { timeout: 10_000 })
      .toBe('restarting');

    await expect.poll(() => acceptedSidecarStatus(page), { timeout: 90_000 }).toBe('ready');
    const after = sidecarListenerPids(port);
    expect(after.length).toBeGreaterThan(0);
    expect(after.some((pid) => !before.includes(pid))).toBe(true);
    const afterToken = await mainProcessSidecarToken(app);
    const afterAuth = await rendererAuthProbe(page);
    expect(afterToken).not.toBe(beforeToken);
    expect(afterAuth.healthStatus).toBe(200);
    expect(
      (
        await fetch(`http://127.0.0.1:${port}/services/`, {
          headers: { 'X-DNAForge-Session': beforeToken },
        })
      ).status
    ).toBe(401);
    await expect(rendererWorkerRangeProbe(page)).resolves.toMatchObject({
      admissionStatus: 200,
      rangeStatus: 206,
    });
    expect((await mainProcessAuthProbe(app)).status).toBe(200);
    const refreshedCliResult = await discoverTools(managedCli);
    expect(refreshedCliResult.ok, refreshedCliResult.serialized).toBe(true);
    const staleCliResult = await discoverTools(staleCli);
    expect(staleCliResult.ok).toBe(false);
    expect(staleCliResult.serialized).toMatch(/BAD_SESSION/);
    const currentCli = await connectCurrentCliCompanion(page);
    cliClients.push(currentCli);
    const currentCliResult = await discoverTools(currentCli);
    expect(currentCliResult.ok, currentCliResult.serialized).toBe(true);
  } finally {
    for (const client of cliClients) await client.close().catch(() => undefined);
    await cleanupSupervisorApp(ctx);
  }
});

test('preserves an admitted action identity across a sidecar crash', async () => {
  test.setTimeout(150_000);
  let ctx: SupervisorApp | null = null;
  const agentIdentity = 'e2e2071-recovery-agent';
  const capabilities = 'debug.echo';
  const idempotencyKey = 'e2e2071-crash-window';
  const args = { message: 'preserve this admission', _contractProbeDelayMs: 30_000 };
  const pageErrors: string[] = [];

  try {
    ctx = await launchSupervisorApp({
      agentIdentity,
      agentCapabilities: capabilities,
      mcpContractProbe: true,
    });
    const { app, page, apiPort } = ctx;
    page.on('pageerror', (error) => pageErrors.push(error.message));
    await expect.poll(() => acceptedSidecarStatus(page), { timeout: 60_000 }).toBe('ready');

    const apiUrl = await acceptedSidecarApiUrl(page);
    const beforeGeneration = await mainProcessSidecarGeneration(app);
    const beforeToken = await mainProcessSidecarToken(app);
    const request = (token: string, requestArgs: Record<string, unknown> = args) =>
      fetch(`${apiUrl}/mcp/call`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-DNAForge-Session': token,
          'X-DNAForge-Agent-Identity': agentIdentity,
          'X-DNAForge-Agent-Capabilities': capabilities,
          'Idempotency-Key': idempotencyKey,
        },
        body: JSON.stringify({ name: 'echo', arguments: requestArgs }),
      });
    const jobHeaders = (token: string) => ({
      'X-DNAForge-Session': token,
      'X-DNAForge-Agent-Identity': agentIdentity,
      'X-DNAForge-Agent-Capabilities': capabilities,
    });

    const admittedResponse = await request(beforeToken);
    expect(admittedResponse.status).toBe(202);
    const admitted = (await admittedResponse.json()) as { jobId: string; status: string };
    expect(admitted.status).toMatch(/queued|running/);
    await expect
      .poll(async () => {
        const response = await fetch(`${apiUrl}/jobs/${admitted.jobId}`, {
          headers: jobHeaders(beforeToken),
        });
        return response.ok ? ((await response.json()) as { status: string }).status : null;
      })
      .toBe('running');

    const crashedPids = sidecarListenerPids(apiPort);
    expect(crashedPids.length).toBeGreaterThan(0);
    for (const pid of crashedPids) process.kill(pid, 'SIGKILL');
    await waitForListenerPidsToExit(apiPort, crashedPids);
    await expect
      .poll(async () => (await sidecarSessionState(app)).state, { timeout: 10_000 })
      .toBe('restarting');
    await expect.poll(() => acceptedSidecarStatus(page), { timeout: 90_000 }).toBe('ready');
    await expect.poll(() => mainProcessSidecarGeneration(app)).toBe(beforeGeneration + 1);

    const afterToken = await mainProcessSidecarToken(app);
    expect(afterToken).not.toBe(beforeToken);
    const recoveredResponse = await fetch(`${apiUrl}/jobs/${admitted.jobId}`, {
      headers: jobHeaders(afterToken),
    });
    expect(recoveredResponse.status).toBe(200);
    expect(await recoveredResponse.json()).toMatchObject({
      jobId: admitted.jobId,
      status: 'failed',
      error: {
        code: 'OUTCOME_UNRESOLVED',
        retriable: false,
        details: { actionId: admitted.jobId, stateMayHaveChanged: true },
      },
    });

    const retryResponse = await request(afterToken);
    expect(retryResponse.status).toBe(200);
    expect(await retryResponse.json()).toMatchObject({
      ok: false,
      jobId: admitted.jobId,
      status: 'failed',
      error: { code: 'OUTCOME_UNRESOLVED', retriable: false },
    });

    const conflictingResponse = await request(afterToken, {
      ...args,
      message: 'different request body',
    });
    expect(conflictingResponse.status).toBe(409);
    expect(await conflictingResponse.json()).toMatchObject({
      ok: false,
      error: { code: 'IDEMPOTENCY_CONFLICT', retriable: false },
    });
    expect(pageErrors).toEqual([]);
  } finally {
    await cleanupSupervisorApp(ctx);
  }
});

test('an unconfigured listener fails fast as a foreign sidecar instead of timing out', async () => {
  let ctx: SupervisorApp | null = null;
  let foreignSidecar: ChildProcess | null = null;
  const port = await unusedLoopbackPort();
  const stateDir = mkdtempSync(join(tmpdir(), 'dnaforge-foreign-sidecar-'));
  try {
    foreignSidecar = await launchUnconfiguredSidecar(port, stateDir);
    ctx = await launchSupervisorApp({ apiPort: port });

    await expect.poll(() => acceptedSidecarStatus(ctx!.page), { timeout: 15_000 }).toBe('error');

    const health = await fetch(`http://127.0.0.1:${port}/health`, {
      headers: { 'X-DNAForge-Session': 'candidate-session' },
    });
    expect(health.status).toBe(500);
    expect(await health.text()).toContain('MCP_SESSION_NOT_CONFIGURED');
  } finally {
    try {
      await cleanupSupervisorApp(ctx);
    } finally {
      await stopUnconfiguredSidecar(foreignSidecar);
      rmSync(stateDir, { recursive: true, force: true });
    }
  }
});

test('externally supplied session ownership stays stable across restart', async () => {
  let ctx: SupervisorApp | null = null;
  const cliClients: Client[] = [];
  const externalToken = randomBytes(32).toString('base64url');
  try {
    ctx = await launchSupervisorApp({ sessionToken: externalToken });
    const { app, page } = ctx;
    await expect.poll(() => acceptedSidecarStatus(page), { timeout: 60_000 }).toBe('ready');

    expect(await mainProcessSidecarToken(app)).toBe(externalToken);
    expect(await sidecarSessionState(app)).toMatchObject({ owner: 'external', state: 'ready' });
    expect((await rendererAuthProbe(page)).servicesStatus).toBe(200);
    expect((await mainProcessAuthProbe(app)).status).toBe(200);
    const beforeCli = await connectCurrentCliCompanion(page);
    cliClients.push(beforeCli);
    const beforeCliResult = await discoverTools(beforeCli);
    expect(beforeCliResult.ok, beforeCliResult.serialized).toBe(true);

    await page.evaluate(() => window.electronAPI.config.restartSidecar());
    await expect.poll(() => acceptedSidecarStatus(page), { timeout: 60_000 }).toBe('ready');

    expect(await mainProcessSidecarToken(app)).toBe(externalToken);
    expect(await sidecarSessionState(app)).toMatchObject({ owner: 'external', state: 'ready' });
    expect((await rendererAuthProbe(page)).servicesStatus).toBe(200);
    expect((await mainProcessAuthProbe(app)).status).toBe(200);
    const afterCli = await connectCurrentCliCompanion(page);
    cliClients.push(afterCli);
    const afterCliResult = await discoverTools(afterCli);
    expect(afterCliResult.ok, afterCliResult.serialized).toBe(true);
  } finally {
    for (const client of cliClients) await client.close().catch(() => undefined);
    await cleanupSupervisorApp(ctx);
  }
});

test('normal app close waits for the owned sidecar listeners to exit', async () => {
  let ctx: SupervisorApp | null = null;
  try {
    ctx = await launchSupervisorApp();
    const { app, page } = ctx;
    await expect.poll(() => acceptedSidecarStatus(page), { timeout: 60_000 }).toBe('ready');

    const port = sidecarPort(await acceptedSidecarApiUrl(page));
    const ownedPids = sidecarListenerPids(port);
    expect(ownedPids.length).toBeGreaterThan(0);

    await app.close();
    await waitForListenerPidsToExit(port, ownedPids);
  } finally {
    await cleanupSupervisorApp(ctx);
  }
});

test('closing during pre-spawn startup prevents a late sidecar listener', async () => {
  let ctx: SupervisorApp | null = null;
  try {
    ctx = await launchSupervisorApp({ preSpawnDelayMs: 10_000 });
    const { app, apiPort } = ctx;
    expect(sidecarListenerPids(apiPort)).toEqual([]);

    await closeAndVerifyExited(app, 15_000);
    await expect.poll(() => sidecarListenerPids(apiPort), { timeout: 12_000 }).toEqual([]);
  } finally {
    await cleanupSupervisorApp(ctx);
  }
});

test('untrusted WebContents and loopback popups never receive sidecar authentication', async () => {
  let ctx: SupervisorApp | null = null;
  try {
    ctx = await launchSupervisorApp();
    const { app, page } = ctx;
    await expect.poll(() => acceptedSidecarStatus(page), { timeout: 60_000 }).toBe('ready');
    const apiUrl = await acceptedSidecarApiUrl(page);

    const popupWasBlocked = await page.evaluate(() => {
      const popup = window.open('http://127.0.0.1:65534/attacker');
      return popup === null || popup.closed;
    });
    expect(popupWasBlocked).toBe(true);

    const attackerStatuses = await app.evaluate(
      async ({ BrowserWindow }, { baseUrl, rendererUrl }) => {
        const attacker = new BrowserWindow({
          show: false,
          webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false },
        });
        try {
          await attacker.loadURL(rendererUrl);
          return (await attacker.webContents.executeJavaScript(`(async () => {
            const direct = await fetch(${JSON.stringify(`${baseUrl}/services/`)});
            const workerSource = \`
              self.onmessage = async (url) => {
                const response = await fetch(url.data);
                self.postMessage(response.status);
              };
            \`;
            const workerUrl = URL.createObjectURL(new Blob([workerSource], { type: 'text/javascript' }));
            const worker = new Worker(workerUrl);
            const workerStatus = await new Promise((resolve, reject) => {
              const timer = setTimeout(() => reject(new Error('attacker worker timed out')), 5000);
              worker.onmessage = (event) => { clearTimeout(timer); resolve(event.data); };
              worker.onerror = (event) => { clearTimeout(timer); reject(new Error(event.message)); };
              worker.postMessage(${JSON.stringify(`${baseUrl}/services/`)});
            });
            worker.terminate();
            URL.revokeObjectURL(workerUrl);
            return { direct: direct.status, worker: workerStatus };
          })()`)) as { direct: number; worker: number };
        } finally {
          attacker.destroy();
        }
      },
      { baseUrl: apiUrl, rendererUrl: page.url() }
    );
    expect(attackerStatuses).toEqual({ direct: 401, worker: 401 });
  } finally {
    await cleanupSupervisorApp(ctx);
  }
});

test('an unrelated process holding the profile lock cannot block the next launch', async () => {
  test.setTimeout(120_000);
  mkdirSync(TEST_USERDATA_ROOT, { recursive: true });
  const userData = createDisposableScenarioTestProfile(TEST_USERDATA_ROOT, 'sidecar-supervisor-');
  const lockPath = sidecarProfileLockPath({
    isPackaged: false,
    userDataPath: userData,
    apiDir: resolveApiDir(join(ELECTRON_MAIN, '..')),
    env: {
      DNAFORGE_SIDECAR_DB_PATH: process.env.DNAFORGE_SIDECAR_DB_PATH,
      DNAFORGE_SIDECAR_ENVIRONMENT_ID: process.env.DNAFORGE_SIDECAR_ENVIRONMENT_ID,
      DNAFORGE_GRANT_ENVIRONMENT_ID: process.env.DNAFORGE_GRANT_ENVIRONMENT_ID,
      DNAFORGE_GRANT_CREATED_BY: process.env.DNAFORGE_GRANT_CREATED_BY,
    },
  });
  mkdirSync(dirname(lockPath), { recursive: true });
  let holderPid = 0;
  let ctx: SupervisorApp | null = null;
  try {
    holderPid = await orphanLockHolder(lockPath);
    await expect.poll(() => parentPid(holderPid), { timeout: 3_000 }).toBe(1);
    const launched = await launchSupervisorApp({ userData, windowTimeoutMs: 60_000 });
    ctx = launched;
    await expect
      .poll(
        async () => {
          const status = await acceptedSidecarStatus(launched.page);
          if (status === 'error' || status === 'timeout') {
            throw new Error(
              `analysis engine reached ${status} while ${holderPid} held ${lockPath}`
            );
          }
          return status;
        },
        { timeout: 45_000 }
      )
      .toBe('ready');
    expect(pidAlive(holderPid)).toBe(false);
    await expect(launched.page.getByText('Analysis engine offline')).toHaveCount(0);
  } finally {
    if (holderPid > 0 && pidAlive(holderPid)) {
      try {
        process.kill(holderPid, 'SIGKILL');
      } catch {}
    }
    await cleanupSupervisorApp(ctx);
    if (!ctx) rmSync(userData, { recursive: true, force: true });
  }
});

const ORPHAN_LOCK_HOLDER = `
import fcntl, os, sys, time
pid = os.fork()
if pid > 0:
    print(pid, flush=True)
    os._exit(0)
os.setsid()
fd = os.open(sys.argv[1], os.O_RDWR | os.O_CREAT, 0o600)
fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
time.sleep(60)
`;

function orphanLockHolder(lockPath: string): Promise<number> {
  const child = spawn('python3', ['-c', ORPHAN_LOCK_HOLDER, lockPath], {
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  return new Promise((resolve, reject) => {
    let output = '';
    const timer = setTimeout(
      () => reject(new Error(`lock holder did not start\n${output}`)),
      5_000
    );
    child.stdout?.on('data', (chunk: Buffer) => {
      output += chunk.toString();
      const pid = Number(output.trim().split('\n')[0]);
      if (!Number.isInteger(pid) || pid <= 0) return;
      clearTimeout(timer);
      resolve(pid);
    });
    child.on('error', reject);
  });
}

function parentPid(pid: number): number | null {
  try {
    const output = execFileSync('ps', ['-o', 'ppid=', '-p', String(pid)], { encoding: 'utf8' });
    const parent = Number(output.trim());
    return Number.isInteger(parent) ? parent : null;
  } catch {
    return null;
  }
}

function pidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}
