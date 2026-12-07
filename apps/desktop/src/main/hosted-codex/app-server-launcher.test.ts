import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

import {
  AppServerLaunchError,
  EXPECTED_PROTOCOL_GENERATION,
  launchAppServer,
} from './app-server-launcher';
import { BINARY, fakeAppServer, initializeResult, runtimeDirs } from './app-server.test-support';

let roots: string[] = [];
function root(): string {
  const dir = mkdtempSync(path.join(tmpdir(), 'launcher-'));
  roots.push(dir);
  return dir;
}
afterEach(() => {
  for (const dir of roots) rmSync(dir, { recursive: true, force: true });
  roots = [];
});

describe('App Server launcher', () => {
  it('spawns the pinned binary into the isolated environment', async () => {
    const dir = root();
    const { spawn, state } = fakeAppServer();
    const launched = await launchAppServer({ binary: BINARY, rootDir: dir, spawn, runId: 'r1' });

    expect(state.spawnedWith?.command).toBe('/pinned/codex-app-server');
    expect(state.spawnedWith?.cwd).toBe(launched.isolation.cwd);
    const env = state.spawnedWith?.env as NodeJS.ProcessEnv;
    expect(env.CODEX_HOME).toBe(launched.isolation.codexHome);
    expect(env).not.toHaveProperty('PATH');
    launched.dispose();
  });

  it('validates the real fail-closed model catalog before spawning a Hosted provider', async () => {
    const dir = root();
    const { spawn, state } = fakeAppServer();
    const launched = await launchAppServer({
      binary: BINARY,
      rootDir: dir,
      spawn,
      runId: 'hosted-catalog',
      hostedProviderBaseUrl: 'http://127.0.0.1:49152/v1',
      injectedEnv: { OPENAI_API_KEY: 'ephemeral-loopback-bearer' },
    });

    const env = state.spawnedWith?.env as NodeJS.ProcessEnv;
    const home = env.CODEX_HOME;
    expect(home).toBe(launched.isolation.codexHome);
    expect(readdirSync(home ?? '').sort()).toEqual(['config.toml', 'model-catalog.json']);
    const catalog = JSON.parse(
      readFileSync(path.join(home ?? '', 'model-catalog.json'), 'utf8')
    ) as {
      models: Array<Record<string, unknown>>;
    };
    expect(catalog.models).toHaveLength(1);
    expect(catalog.models[0]).toMatchObject({
      slug: 'gpt-5-codex',
      shell_type: 'disabled',
      apply_patch_tool_type: null,
      supports_search_tool: false,
      experimental_supported_tools: [],
    });
    expect(readFileSync(path.join(home ?? '', 'config.toml'), 'utf8')).not.toContain(
      'ephemeral-loopback-bearer'
    );
    launched.dispose();
  });

  it('sends only the fields the protocol actually has', async () => {
    const dir = root();
    const { spawn, state } = fakeAppServer();
    const launched = await launchAppServer({ binary: BINARY, rootDir: dir, spawn, runId: 'r2' });
    const params = state.requests[0]?.params as Record<string, unknown>;
    expect(params).toEqual({
      clientInfo: { name: 'dnaforge', version: BINARY.packageVersion },
      capabilities: {
        experimentalApi: true,
        requestAttestation: false,
        mcpServerOpenaiFormElicitation: false,
        optOutNotificationMethods: [],
        extensions: {},
      },
    });
    expect(Object.keys(params).sort()).toEqual(['capabilities', 'clientInfo']);
    launched.dispose();
  });

  it('leaves no process and no directory when the spawn itself fails', async () => {
    const dir = root();
    const { spawn } = fakeAppServer({ throwOnSpawn: new Error('ENOENT') });
    await expect(launchAppServer({ binary: BINARY, rootDir: dir, spawn })).rejects.toMatchObject({
      code: 'spawn_failed',
    });
    expect(runtimeDirs(dir)).toEqual([]);
  });

  it('refuses a child running against a Codex home this launch did not create', async () => {
    const dir = root();
    const elsewhere = mkdtempSync(path.join(tmpdir(), 'not-our-home-'));
    roots.push(elsewhere);
    const { spawn, state } = fakeAppServer({
      reply: (request) => ({
        jsonrpc: '2.0',
        id: request.id,
        result: {
          userAgent: 'dnaforge/0.148.0',
          codexHome: elsewhere,
          platformFamily: 'unix',
          platformOs: 'macos',
        },
      }),
    });
    await expect(
      launchAppServer({ binary: BINARY, rootDir: dir, spawn, runId: 'r3' })
    ).rejects.toMatchObject({ code: 'protocol_mismatch' });
    expect(state.killed).toContain('SIGTERM');
    expect(runtimeDirs(dir)).toEqual([]);
  });

  it('takes its version guarantee from the artifact, not the handshake', () => {
    expect(BINARY.version).toBe('0.148.0');
    expect(BINARY.sha256).toMatch(/^[0-9a-f]{64}$/u);
  });

  it('refuses a handshake that answers with no result', async () => {
    const dir = root();
    const { spawn } = fakeAppServer({
      reply: (request) => ({ jsonrpc: '2.0', id: request.id, result: null }),
    });
    await expect(
      launchAppServer({ binary: BINARY, rootDir: dir, spawn, runId: 'r5' })
    ).rejects.toBeInstanceOf(AppServerLaunchError);
    expect(runtimeDirs(dir)).toEqual([]);
  });

  it('reports a child that dies during the handshake as an early exit', async () => {
    const dir = root();
    const { spawn } = fakeAppServer({ silent: true, exitImmediately: true });
    await expect(
      launchAppServer({ binary: BINARY, rootDir: dir, spawn, runId: 'r6' })
    ).rejects.toMatchObject({ code: 'child_exited_early' });
    expect(runtimeDirs(dir)).toEqual([]);
  });

  it('separates a handshake the live child refused from a child that died', async () => {
    const dir = root();
    const { spawn } = fakeAppServer({
      reply: (request) => ({
        jsonrpc: '2.0',
        id: request.id,
        error: { code: -32603, message: 'initialize is not available' },
      }),
    });
    await expect(
      launchAppServer({ binary: BINARY, rootDir: dir, spawn, runId: 'r-refused' })
    ).rejects.toMatchObject({ code: 'handshake_failed' });
    expect(runtimeDirs(dir)).toEqual([]);
  });

  it('cleans up when the handshake times out rather than leaking the child', async () => {
    const dir = root();
    const { spawn, state } = fakeAppServer({ silent: true });
    await expect(
      launchAppServer({
        binary: BINARY,
        rootDir: dir,
        spawn,
        runId: 'r7',
        handshakeTimeoutMs: 20,
      })
    ).rejects.toBeInstanceOf(AppServerLaunchError);
    expect(state.killed).toContain('SIGTERM');
    expect(runtimeDirs(dir)).toEqual([]);
  });

  it('does not let the handshake bound become the bound on every later request', async () => {
    const dir = root();
    const { spawn } = fakeAppServer({
      reply: (request, env) =>
        request.method === 'initialize'
          ? { jsonrpc: '2.0', id: request.id, result: initializeResult(env.CODEX_HOME) }
          : undefined,
    });
    const launched = await launchAppServer({
      binary: BINARY,
      rootDir: dir,
      spawn,
      runId: 'r-timeouts',
      handshakeTimeoutMs: 20,
      requestTimeoutMs: 5_000,
    });

    let settled = false;
    void launched.supervisor.request('thread/start').then(
      () => void (settled = true),
      () => void (settled = true)
    );
    await new Promise((resolve) => setTimeout(resolve, 120));
    expect(settled).toBe(false);
    launched.dispose();
  });

  it('removes the private directory when the child exits on its own', async () => {
    const dir = root();
    const { spawn, state } = fakeAppServer();
    await launchAppServer({ binary: BINARY, rootDir: dir, spawn, runId: 'r-exit' });
    expect(runtimeDirs(dir)).toHaveLength(1);

    state.exitChild(0);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(runtimeDirs(dir)).toEqual([]);
  });

  it('disposes idempotently, so a second stop is not an error', async () => {
    const dir = root();
    const { spawn, state } = fakeAppServer();
    const launched = await launchAppServer({ binary: BINARY, rootDir: dir, spawn, runId: 'r8' });
    launched.dispose();
    launched.dispose();
    expect(state.killed.length).toBeGreaterThanOrEqual(1);
    expect(runtimeDirs(dir)).toEqual([]);
  });

  it('gives each run its own private directories', async () => {
    const dir = root();
    const a = await launchAppServer({
      binary: BINARY,
      rootDir: dir,
      spawn: fakeAppServer().spawn,
      runId: 'run-a',
    });
    const b = await launchAppServer({
      binary: BINARY,
      rootDir: dir,
      spawn: fakeAppServer().spawn,
      runId: 'run-b',
    });
    expect(a.isolation.codexHome).not.toBe(b.isolation.codexHome);
    a.dispose();
    b.dispose();
  });
});
