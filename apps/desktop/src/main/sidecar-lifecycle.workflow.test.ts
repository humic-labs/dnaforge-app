import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createServer } from 'node:net';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

const fixture = vi.hoisted(() => ({
  port: 0,
  directory: '',
  healthy: false,
  mismatch: false,
  unhealthySpawns: 0,
  spawnCount: 0,
  reclaimHook: null as (() => Promise<void>) | null,
  statuses: [] as string[],
}));

vi.mock('electron', () => ({
  app: {
    isPackaged: false,
    getPath: () => fixture.directory,
    getAppPath: () => fixture.directory,
    getVersion: () => '1.0.0',
  },
  BrowserWindow: class {},
}));
vi.mock('./config', () => ({
  ensureApiPort: async () => undefined,
  getApiPort: () => String(fixture.port),
  getApiUrl: () => `http://127.0.0.1:${fixture.port}`,
}));
vi.mock('./sidecar-binary', () => ({
  resolveApiDir: () => fixture.directory,
  resolveDevPython: () => process.execPath,
}));
vi.mock('./sidecar-process-launch', () => ({
  resolveDevelopmentSidecarLaunch: () => {
    const spawnNumber = ++fixture.spawnCount;
    const alwaysUnhealthy = spawnNumber <= fixture.unhealthySpawns;
    const body = fixture.mismatch
      ? JSON.stringify({
          app_version: '1.0.0',
          mcp_grant_capabilities: ['*'],
          runtime_capabilities: ['genome.pysam-htslib.v1'],
          route_features: [],
          mcp_http_internal_port: null,
        })
      : JSON.stringify({
          app_version: '1.0.0',
          mcp_grant_capabilities: ['*'],
          runtime_capabilities: ['genome.pysam-htslib.v1'],
          route_features: [
            'tiles.coverage-readiness.v1',
            'tiles.coverage-assembly.v1',
            'tiles.coverage-tile.v1',
            'tiles.alignment.v1',
            'tiles.annotation.v1',
            'auth.default-deny.v1',
          ],
          mcp_http_internal_port: null,
        });
    return {
      executable: process.execPath,
      args: [
        '-e',
        fixture.healthy || fixture.mismatch
          ? `
      const fs = require('node:fs');
      const http = require('node:http');
      const path = require('node:path');
      const unhealthyMarker = path.join(${JSON.stringify(fixture.directory)}, 'unhealthy-' + process.pid);
      http.createServer((request, response) => {
        if (request.headers['x-dnaforge-session'] !== process.env.DNAFORGE_MCP_SESSION_TOKEN) {
          response.writeHead(403).end();
          return;
        }
        if (${alwaysUnhealthy} || fs.existsSync(unhealthyMarker)) {
          response.writeHead(503).end();
          return;
        }
        response.setHeader('Content-Type', 'application/json');
        response.end(${JSON.stringify(body)});
      }).listen(${fixture.port}, '127.0.0.1');
    `
          : 'process.exit(1)',
      ],
      ownerEnv: {},
    };
  },
}));
vi.mock('./crash-loop-runtime', () => ({
  crashLoopBreaker: { isSafeMode: () => false, record: vi.fn() },
  onCrashLoop: vi.fn(), processExitSnapshot: () => ({}), watchProcessMemory: vi.fn(),
}));
vi.mock('./analytics', () => ({ trackSidecarLifecycleEvent: vi.fn() }));
vi.mock('./sentry', () => ({ captureSidecarLifecycleEvent: vi.fn() }));
vi.mock('./diagnostics-upload', () => ({ reportBootOrCrashFailure: vi.fn() }));
vi.mock('./boot-log', () => ({ appendBootLog: vi.fn() }));
vi.mock('./sidecar-owner-reclaim', () => ({
  reclaimAbandonedLockHolders: async () => {
    await fixture.reclaimHook?.();
  },
}));
vi.mock('./operation-connection-receipt', () => ({ retireOperationConnectionReceipt: vi.fn() }));
vi.mock('./compute/credentials', () => ({ deleteComputeCredential: vi.fn() }));
vi.mock('./compute/manifest-paths', () => ({
  computeManifestEnvironment: () => ({}),
  finalizeInterruptedComputeManifestRemovals: async () => ({ finalized: [], failures: [] }),
}));
vi.mock('./mcp-http-listener', () => ({
  mcpHttpAllowedHostsFile: () => join(fixture.directory, 'hosts'), setMcpHttpInternalPort: vi.fn(),
}));
vi.mock('./track-store', () => ({ trackStoreEnv: () => ({}) }));
vi.mock('./renderer-allowed-origins', () => ({ rendererAllowedOriginsEnv: () => ({}) }));
vi.mock('../shared/ipc-contract', () => ({
  sendRendererIpc: (_contents: unknown, _channel: string, status: string) => fixture.statuses.push(status),
}));

let supervisor: typeof import('./sidecar');

async function driveUntil(complete: () => boolean): Promise<void> {
  for (let attempt = 0; attempt < 400 && !complete(); attempt++) {
    await delay(5);
    await vi.advanceTimersByTimeAsync(500);
  }
  expect(complete()).toBe(true);
}

beforeEach(async () => {
  vi.resetModules();
  fixture.directory = mkdtempSync(join(tmpdir(), 'dnaforge-sidecar-lifecycle-'));
  fixture.healthy = false;
  fixture.mismatch = false;
  fixture.unhealthySpawns = 0;
  fixture.spawnCount = 0;
  fixture.reclaimHook = null;
  fixture.statuses = [];
  const reservation = createServer();
  await new Promise<void>((resolve) => reservation.listen(0, '127.0.0.1', resolve));
  const address = reservation.address();
  if (!address || typeof address === 'string') throw new Error('Missing fixture port');
  fixture.port = address.port;
  await new Promise<void>((resolve, reject) => reservation.close((error) => error ? reject(error) : resolve()));
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  supervisor = await import('./sidecar');
});

afterEach(async () => {
  let stopped = false;
  const shutdown = supervisor?.killSidecar().finally(() => { stopped = true; });
  if (shutdown) {
    await driveUntil(() => stopped);
    await shutdown;
  }
  vi.useRealTimers();
  rmSync(fixture.directory, { recursive: true, force: true });
});

it('settles exhausted restarts, recovers manually, restarts a crashed child and shuts down', async () => {
  const { sidecarSessionAuthority: authority } = await import('./sidecar-session-runtime');
  const outcomes: unknown[] = [];
  const waiting = authority.waitForReadySnapshot(300_000).then(
    (value) => outcomes.push(value), (error: unknown) => outcomes.push(error)
  );
  const window = { isDestroyed: () => false, webContents: {} };
  const starting = supervisor.startSidecar(window as never);
  await driveUntil(() => supervisor.getLastSidecarStatus() === 'error');
  await starting;
  expect(authority.snapshot().state).toBe('error');
  expect(outcomes).toEqual([expect.objectContaining({ code: 'SIDECAR_SESSION_UNAVAILABLE' })]);
  await waiting;
  await expect(authority.waitForReadySnapshot()).rejects.toMatchObject({ code: 'SIDECAR_SESSION_UNAVAILABLE' });
  expect(supervisor.getSidecarProcessPid()).toBeNull();
  const exhaustedGeneration = authority.snapshot().generation;
  await vi.advanceTimersByTimeAsync(60_000);
  expect(authority.snapshot().generation).toBe(exhaustedGeneration);
  expect(fixture.statuses.at(-1)).toBe(authority.snapshot().state);

  fixture.healthy = true;
  const restarting = supervisor.restartSidecar();
  await driveUntil(() => supervisor.getLastSidecarStatus() === 'ready');
  await restarting;
  const firstReady = await authority.waitForReadySnapshot();
  const childPid = supervisor.getSidecarProcessPid();
  expect(childPid).not.toBeNull();
  expect(firstReady.generation).toBeGreaterThan(exhaustedGeneration);
  expect(authority.markReady(exhaustedGeneration)).toBe(false);
  const response = await fetch(`http://127.0.0.1:${fixture.port}/health`, {
    headers: { 'X-DNAForge-Session': authority.currentToken() },
  });
  expect(response.ok).toBe(true);

  process.kill(childPid!, 'SIGTERM');
  await driveUntil(() => authority.snapshot().generation > firstReady.generation && supervisor.getLastSidecarStatus() === 'ready');
  expect(supervisor.getSidecarProcessPid()).not.toBe(childPid);
  expect(authority.isCurrent(firstReady)).toBe(false);
  expect(fixture.statuses.at(-1)).toBe(authority.snapshot().state);

  let stopped = false;
  const shutdown = supervisor.killSidecar().then(() => { stopped = true; });
  expect(supervisor.getLastSidecarStatus()).toBe('stopped');
  await expect(authority.waitForReadySnapshot()).rejects.toMatchObject({ code: 'SIDECAR_SESSION_UNAVAILABLE' });
  await driveUntil(() => stopped);
  await shutdown;
  expect(supervisor.getSidecarProcessPid()).toBeNull();
  expect(fixture.statuses.at(-1)).toBe('stopped');
  await expect(fetch(`http://127.0.0.1:${fixture.port}/health`)).rejects.toThrow();
}, 15_000);

it('serializes overlapping restartSidecar while initial launch awaits profile lock reclaim', async () => {
  fixture.healthy = true;
  let releaseFirstReclaim!: () => void;
  let reclaimEntered = false;
  let reclaimCalls = 0;
  fixture.reclaimHook = () => {
    reclaimCalls += 1;
    if (reclaimCalls === 1) {
      reclaimEntered = true;
      return new Promise<void>((resolve) => {
        releaseFirstReclaim = resolve;
      });
    }
    return Promise.resolve();
  };

  const window = { isDestroyed: () => false, webContents: {} };
  const initialStart = supervisor.startSidecar(window as never);
  await driveUntil(() => reclaimEntered);

  const manualRestart = supervisor.restartSidecar();
  releaseFirstReclaim();

  await driveUntil(() => supervisor.getLastSidecarStatus() === 'ready');
  await Promise.all([initialStart, manualRestart]);

  expect(fixture.spawnCount).toBe(1);
  expect(supervisor.getSidecarProcessPid()).not.toBeNull();
  expect(supervisor.getSidecarActorState()).toBe('ready');
}, 15_000);

it('terminates launched child on health mismatch without entering an auto-restart storm', async () => {
  fixture.mismatch = true;
  const window = { isDestroyed: () => false, webContents: {} };
  const starting = supervisor.startSidecar(window as never);
  await driveUntil(() => supervisor.getLastSidecarStatus() === 'error');
  await starting;

  await vi.advanceTimersByTimeAsync(60_000);
  expect(fixture.spawnCount).toBe(1);
  expect(supervisor.getSidecarProcessPid()).toBeNull();
  expect(supervisor.getSidecarActorState()).toBe('stopped');
  await expect(fetch(`http://127.0.0.1:${fixture.port}/health`)).rejects.toThrow();
}, 15_000);

it('verifies post-ready liveness and replaces an unresponsive ready child', async () => {
  fixture.healthy = true;
  const { sidecarSessionAuthority: authority } = await import('./sidecar-session-runtime');
  const window = { isDestroyed: () => false, webContents: {} };
  const starting = supervisor.startSidecar(window as never);
  await driveUntil(() => supervisor.getLastSidecarStatus() === 'ready');
  await starting;

  const initialReady = authority.snapshot();
  const initialPid = supervisor.getSidecarProcessPid();
  expect(initialPid).not.toBeNull();
  expect(fixture.spawnCount).toBe(1);

  expect(await supervisor.verifySidecarLiveness()).toBe('ready');
  expect(supervisor.getSidecarProcessPid()).toBe(initialPid);
  expect(authority.snapshot().generation).toBe(initialReady.generation);
  expect(fixture.spawnCount).toBe(1);

  writeFileSync(join(fixture.directory, `unhealthy-${initialPid}`), '1');

  let livenessResult: string | null = null;
  const firstCheck = supervisor.verifySidecarLiveness();
  const coalescedCheck = supervisor.verifySidecarLiveness();
  expect(coalescedCheck).toBe(firstCheck);
  const settled = firstCheck.then((status) => {
    livenessResult = status;
  });

  await driveUntil(() => livenessResult !== null);
  await settled;

  expect(livenessResult).toBe('ready');
  expect(fixture.spawnCount).toBe(2);
  const replacementPid = supervisor.getSidecarProcessPid();
  expect(replacementPid).not.toBeNull();
  expect(replacementPid).not.toBe(initialPid);
  expect(authority.snapshot().generation).toBeGreaterThan(initialReady.generation);
  expect(authority.isCurrent(initialReady)).toBe(false);

  const response = await fetch(`http://127.0.0.1:${fixture.port}/health`, {
    headers: { 'X-DNAForge-Session': authority.currentToken() },
  });
  expect(response.ok).toBe(true);
}, 15_000);

it('transitions a startup health timeout to restarting instead of timeout while auto-retries remain', async () => {
  fixture.healthy = true;
  fixture.unhealthySpawns = 1;
  const { sidecarSessionAuthority: authority } = await import('./sidecar-session-runtime');
  const waiting = authority.waitForReadySnapshot(300_000);
  const window = { isDestroyed: () => false, webContents: {} };
  const starting = supervisor.startSidecar(window as never);

  await driveUntil(() => supervisor.getLastSidecarStatus() === 'ready');
  await starting;

  const ready = await waiting;
  expect(ready.state).toBe('ready');
  expect(fixture.spawnCount).toBe(2);
  expect(fixture.statuses).toContain('restarting');
  expect(fixture.statuses).not.toContain('timeout');
  expect(fixture.statuses).not.toContain('error');
  expect(fixture.statuses.at(-1)).toBe('ready');
}, 15_000);
