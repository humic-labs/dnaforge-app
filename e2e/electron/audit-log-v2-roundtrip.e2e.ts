// @electron-lane linux
import { ELECTRON_MAIN, BUILD_ENV_LOCAL } from './helpers/electron-application-paths';
import { test, expect, _electron, type ElectronApplication, type Page } from '@playwright/test';
import { mkdirSync, mkdtempSync, rmSync, unlinkSync, writeFileSync, existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { createNativeWorkflowProject } from './helpers/native-workflow-telemetry';

const TEST_USERDATA_ROOT = join(homedir(), '.waypoint-test');

const TEST_API_PORT = '8089';
const TEST_BRIDGE_PORT = '19280';
const TEST_SESSION_TOKEN = 'e2e280-audit-v2-test-token';
const TEST_BRIDGE_TOKEN = 'e2e280-renderer-callback-test-token';
const TEST_AGENT_IDENTITY = 'e2e280-audit-v2-test-id';
const TEST_GRANT_CAPABILITIES = 'create-entity,modify-tabs,read-workspace';

type LaunchedAppCtx = {
  app: ElectronApplication;
  userData: string;
  dbPath: string;
};

async function launchWithIsolatedAudit(): Promise<LaunchedAppCtx> {
  mkdirSync(TEST_USERDATA_ROOT, { recursive: true });
  const userData = mkdtempSync(join(TEST_USERDATA_ROOT, `e2e280-audit-${process.pid}-`));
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
    DNAFORGE_RENDERER_BRIDGE_PORT: TEST_BRIDGE_PORT,
    DNAFORGE_RENDERER_BRIDGE_TOKEN: TEST_BRIDGE_TOKEN,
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

async function waitForRendererReady(app: ElectronApplication): Promise<Page> {
  const page = await app.firstWindow();
  page.on('pageerror', (err) => console.error('[renderer page error]', err.message));
  page.on('console', (msg) => {
    if (msg.type() === 'error') console.error('[renderer console error]', msg.text());
  });
  await page.waitForSelector('[data-testid="files-button"]', { timeout: 60_000 });
  return page;
}

async function waitForSidecar(apiUrl: string): Promise<void> {
  const deadline = Date.now() + 60_000;
  let lastError: string | null = null;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`${apiUrl}/health`, { signal: AbortSignal.timeout(2000) });
      if (res.ok) return;
      lastError = `HTTP ${res.status}`;
    } catch (err) {
      lastError = (err as Error).message;
    }
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  throw new Error(`Sidecar at ${apiUrl} never became healthy: ${lastError ?? 'unknown'}`);
}

type McpCallSuccess = {
  ok: true;
  jobId: string;
  status: 'completed';
  result: { ok: true; result: unknown; audit_id: string };
};

type McpCallFailure = {
  ok: false;
  jobId?: string;
  status?: 'failed' | 'canceled';
  error?: { code?: string; message?: string };
};

type McpCallBody = McpCallSuccess | McpCallFailure;

async function callMcpTool(
  apiUrl: string,
  name: string,
  args: Record<string, unknown>
): Promise<{ status: number; body: McpCallBody | Record<string, unknown> }> {
  const res = await fetch(`${apiUrl}/mcp/call`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-DNAForge-Session': TEST_SESSION_TOKEN,
      'X-DNAForge-Agent-Identity': TEST_AGENT_IDENTITY,
      'X-DNAForge-Agent-Capabilities': TEST_GRANT_CAPABILITIES,
    },
    body: JSON.stringify({ name, arguments: args }),
  });
  return { status: res.status, body: (await res.json()) as McpCallBody | Record<string, unknown> };
}

type DomainStateSnapshotJson = {
  store_revisions: Record<string, number>;
  workspace_path: string | null;
  captured_at: string;
  status?: string;
  error?: { code?: string; message?: string };
};

type AuditRecordResource = {
  actorKind: string;
  actorIdentity?: string;
  actorScope?: string[] | null;
  sideEffects?: string[];
  capabilityCheck?: { reason?: string; satisfied?: boolean; required?: string[] };
  beforeState?: DomainStateSnapshotJson | null;
  afterState?: DomainStateSnapshotJson | null;
  recordedAt?: string;
};

type ActionResource = {
  ok: true;
  resource: {
    exists: true;
    resourceUri: string;
    auditRecords: AuditRecordResource[];
  };
};

async function readActionResource(apiUrl: string, actionId: string): Promise<ActionResource> {
  const res = await fetch(`${apiUrl}/mcp/actions/${actionId}`, {
    headers: {
      'X-DNAForge-Session': TEST_SESSION_TOKEN,
      'X-DNAForge-Agent-Identity': TEST_AGENT_IDENTITY,
      'X-DNAForge-Agent-Capabilities': 'read-workspace',
    },
  });
  if (!res.ok) {
    throw new Error(`Action resource ${actionId} returned HTTP ${res.status}`);
  }
  return (await res.json()) as ActionResource;
}

function expectV2Snapshot(snap: DomainStateSnapshotJson | null | undefined): void {
  expect(snap).toBeTruthy();
  const s = snap as DomainStateSnapshotJson;
  expect(s.store_revisions).toEqual(
    expect.objectContaining({
      sequence: expect.any(Number),
      design: expect.any(Number),
      page: expect.any(Number),
      structureDrawer: expect.any(Number),
    })
  );
  expect(['string', 'object']).toContain(typeof s.workspace_path);
  expect(typeof s.captured_at).toBe('string');
  expect(Number.isNaN(new Date(s.captured_at).getTime())).toBe(false);
}

test.describe('audit log v2 round-trip L3', () => {
  test('create_design produces accepted + completed renderer audits with v2 snapshots', async () => {
    test.setTimeout(120_000);

    let ctx: LaunchedAppCtx | null = null;
    try {
      ctx = await launchWithIsolatedAudit();
      const apiUrl = `http://127.0.0.1:${TEST_API_PORT}`;
      await waitForSidecar(apiUrl);
      const page = await waitForRendererReady(ctx.app);
      await createNativeWorkflowProject(page, 'Audit round-trip project');

      const callResp = await callMcpTool(apiUrl, 'create_design', {
        name: 'e2e280-l3-design',
        open: false,
      });
      expect(callResp.status, JSON.stringify(callResp.body)).toBe(200);
      const body = callResp.body as McpCallBody;
      if (!('ok' in body) || body.ok !== true) {
        throw new Error(`Expected MCP success, got ${JSON.stringify(callResp.body)}`);
      }
      expect(body.status).toBe('completed');
      const actionId = body.jobId;

      const action = await readActionResource(apiUrl, actionId);
      const rendererAudits = action.resource.auditRecords.filter((r) => r.actorKind === 'renderer');
      expect(
        rendererAudits.length,
        `expected 2 renderer audits, got ${rendererAudits.length}: ${JSON.stringify(rendererAudits, null, 2)}`
      ).toBe(2);

      const accepted = rendererAudits.find((r) => r.afterState?.status === 'accepted');
      const completed = rendererAudits.find((r) => r.afterState?.status === 'completed');
      expect(accepted, 'missing accepted audit row').toBeTruthy();
      expect(completed, 'missing completed audit row').toBeTruthy();

      expectV2Snapshot(accepted!.beforeState);
      expect(accepted!.afterState).toMatchObject({ status: 'accepted' });

      expectV2Snapshot(completed!.beforeState);
      expectV2Snapshot(completed!.afterState);

      expect(completed!.beforeState!.store_revisions).toEqual(
        accepted!.beforeState!.store_revisions
      );
      expect(completed!.beforeState!.workspace_path).toEqual(accepted!.beforeState!.workspace_path);
      expect(completed!.beforeState!.captured_at).toEqual(accepted!.beforeState!.captured_at);

      expect(completed!.afterState!.store_revisions.design).toBeGreaterThan(
        completed!.beforeState!.store_revisions.design
      );
    } finally {
      await cleanup(ctx);
    }
  });
});
