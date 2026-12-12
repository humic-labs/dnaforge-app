// @electron-lane linux
import { isolatedSidecarTest } from './fixtures/isolated-sidecar-session';
import { expect, type ElectronApplication, type Page } from '@playwright/test';
import { createNativeWorkflowProject } from './helpers/native-workflow-telemetry';

const TEST_API_PORT = '8089';
const TEST_BRIDGE_PORT = '19280';
const TEST_SESSION_TOKEN = 'e2e280-audit-v2-test-token';
const TEST_BRIDGE_TOKEN = 'e2e280-renderer-callback-test-token';
const TEST_AGENT_IDENTITY = 'e2e280-audit-v2-test-id';
const TEST_GRANT_CAPABILITIES = 'create-entity,modify-tabs,read-workspace';

const test = isolatedSidecarTest(TEST_API_PORT, {
  DNAFORGE_MCP_SESSION_TOKEN: TEST_SESSION_TOKEN,
  DNAFORGE_MCP_AGENT_IDENTITY: TEST_AGENT_IDENTITY,
  DNAFORGE_MCP_GRANT_CAPABILITIES: TEST_GRANT_CAPABILITIES,
  DNAFORGE_RENDERER_BRIDGE_PORT: TEST_BRIDGE_PORT,
  DNAFORGE_RENDERER_BRIDGE_TOKEN: TEST_BRIDGE_TOKEN,
});

async function waitForRendererReady(app: ElectronApplication): Promise<Page> {
  const page = await app.firstWindow();
  page.on('pageerror', (err) => console.error('[renderer page error]', err.message));
  page.on('console', (msg) => {
    if (msg.type() === 'error') console.error('[renderer console error]', msg.text());
  });
  await page.waitForSelector('[data-testid="files-button"]', { timeout: 60_000 });
  return page;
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
  test('create_design produces accepted + completed renderer audits with v2 snapshots', async ({
    sidecarSession: { app, apiUrl },
  }) => {
    test.setTimeout(120_000);

    const page = await waitForRendererReady(app);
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

    expect(completed!.beforeState!.store_revisions).toEqual(accepted!.beforeState!.store_revisions);
    expect(completed!.beforeState!.workspace_path).toEqual(accepted!.beforeState!.workspace_path);
    expect(completed!.beforeState!.captured_at).toEqual(accepted!.beforeState!.captured_at);

    expect(completed!.afterState!.store_revisions.design).toBeGreaterThan(
      completed!.beforeState!.store_revisions.design
    );
  });
});
