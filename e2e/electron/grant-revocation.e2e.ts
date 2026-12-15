// @electron-lane linux
import { ELECTRON_MAIN, BUILD_ENV_LOCAL } from './helpers/electron-application-paths';
import { test, expect, _electron, type ElectronApplication } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, unlinkSync, writeFileSync, existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

const TEST_USERDATA_ROOT = join(homedir(), '.waypoint-test');

const TEST_API_PORT = '8088';
const TEST_SESSION_TOKEN = 'e2e262-grant-revoke-test-token';
const TEST_AGENT_IDENTITY = 'e2e262-grant-revoke-test-id';
const TEST_GRANT_CAPABILITIES = 'debug.echo';

type LaunchedAppCtx = {
  app: ElectronApplication;
  userData: string;
  dbPath: string;
};

async function launchWithIsolatedGrant(): Promise<LaunchedAppCtx> {
  mkdirSync(TEST_USERDATA_ROOT, { recursive: true });
  const userData = mkdtempSync(join(TEST_USERDATA_ROOT, `e2e262-grant-${process.pid}-`));
  writeFileSync(join(userData, '.welcome-seen'), new Date().toISOString());
  writeFileSync(BUILD_ENV_LOCAL, `API_PORT=${TEST_API_PORT}\n`);

  const dbPath = join(userData, 'control-plane.sqlite3');

  const { DESKTOP_DEV_PORT: _unused, ...rest } = process.env;
  const env: NodeJS.ProcessEnv = {
    ...rest,
    NODE_ENV: 'test',
    WAYPOINT_TEST: '1',
    DNAFORGE_MCP_SESSION_TOKEN: TEST_SESSION_TOKEN,
    DNAFORGE_MCP_AGENT_IDENTITY: TEST_AGENT_IDENTITY,
    DNAFORGE_MCP_GRANT_CAPABILITIES: TEST_GRANT_CAPABILITIES,
    DNAFORGE_SIDECAR_DB_PATH: dbPath,
    ...(process.env.CI ? { ELECTRON_DISABLE_GPU: '1' } : {}),
  };

  const app = await _electron.launch({
    args: [
      ELECTRON_MAIN,
      '--e2e',
      `--user-data-dir=${userData}`,
      ...(process.env.CI ? ['--no-sandbox'] : []),
    ],
    env,
    timeout: 30_000,
  });

  return { app, userData, dbPath };
}

async function cleanup(ctx: LaunchedAppCtx | null): Promise<void> {
  if (ctx?.app) {
    await Promise.race([
      ctx.app.close().catch(() => undefined),
      new Promise<void>((resolve) => setTimeout(resolve, 5000)),
    ]);
  }
  if (existsSync(BUILD_ENV_LOCAL)) unlinkSync(BUILD_ENV_LOCAL);
  if (ctx?.userData) rmSync(ctx.userData, { recursive: true, force: true });
}

async function waitForSidecar(apiUrl: string): Promise<void> {
  const deadline = Date.now() + 60_000;
  let lastError: string | null = null;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`${apiUrl}/health`, {
        signal: AbortSignal.timeout(2000),
      });
      if (res.ok) return;
      lastError = `HTTP ${res.status}`;
    } catch (err) {
      lastError = (err as Error).message;
    }
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  throw new Error(`Sidecar at ${apiUrl} never became healthy: ${lastError ?? 'unknown'}`);
}

type McpCallBody = {
  ok: boolean;
  status?: string;
  result?: unknown;
  error?: {
    code?: string;
    message?: string;
    retriable?: boolean;
    details?: Record<string, unknown>;
  };
};

async function callEcho(apiUrl: string): Promise<{ status: number; body: McpCallBody }> {
  const res = await fetch(`${apiUrl}/mcp/call`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-DNAForge-Session': TEST_SESSION_TOKEN,
      'X-DNAForge-Agent-Identity': TEST_AGENT_IDENTITY,
      'X-DNAForge-Agent-Capabilities': TEST_GRANT_CAPABILITIES,
    },
    body: JSON.stringify({
      name: 'echo',
      arguments: { message: 'grant-revocation-l3' },
    }),
  });
  return { status: res.status, body: (await res.json()) as McpCallBody };
}

function revokeGrantInPlace(dbPath: string): void {
  execFileSync('sqlite3', [
    dbPath,
    `UPDATE agent_identity SET revoked=1 WHERE id='${TEST_AGENT_IDENTITY}';`,
  ]);
}

test.describe('grant revocation L3', () => {
  test('flipping revoked=1 in the SQLite blocks the very next /mcp/call', async () => {
    test.setTimeout(120_000);

    let ctx: LaunchedAppCtx | null = null;
    try {
      ctx = await launchWithIsolatedGrant();
      const apiUrl = `http://127.0.0.1:${TEST_API_PORT}`;
      await waitForSidecar(apiUrl);

      const active = await callEcho(apiUrl);
      expect(active.status, JSON.stringify(active.body)).toBe(200);
      expect(active.body.ok).toBe(true);

      revokeGrantInPlace(ctx.dbPath);

      const revoked = await callEcho(apiUrl);
      expect(revoked.status).toBe(401);
      expect(revoked.body.ok).toBe(false);
      expect(revoked.body.error?.code).toBe('GRANT_REVOKED');
      expect(revoked.body.error?.retriable).toBe(false);
      expect(revoked.body.error?.details?.agent_identity_id).toBe(TEST_AGENT_IDENTITY);
    } finally {
      await cleanup(ctx);
    }
  });
});
