// @electron-lane linux
import { pngAttachment } from '../helpers/test-attachments';
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { ELECTRON_E2E_API_PORT, expect } from './electron-fixtures';
import { standaloneGenBankTest as test } from './fixtures/standalone-genbank';
import { e2eSessionHeaders } from './fixtures/session-token';
import {
  catalogStateForPath,
  injectFileBackedAssembly,
  tabCount,
  type AcceptedAssemblyScenarioWindow,
} from './helpers/accepted-assembly-mcp';

const recordingDir = join(homedir(), '.waypoint-test', 'e2e-4830-video');
const identity = 'e2e4830-preview-draft-e2e';
const capabilities =
  'read-workspace,read-sequences,edit-assembly,create-entity,write-workspace,finalize-assembly,modify-tabs';
const previousIdentity = process.env.DNAFORGE_MCP_AGENT_IDENTITY;
const previousCapabilities = process.env.DNAFORGE_MCP_GRANT_CAPABILITIES;

test.beforeAll(() => {
  mkdirSync(recordingDir, { recursive: true });
  for (const name of readdirSync(recordingDir)) {
    rmSync(join(recordingDir, name), { recursive: true, force: true });
  }
  process.env.DNAFORGE_E2E_RECORD_VIDEO_DIR = recordingDir;
  process.env.DNAFORGE_MCP_AGENT_IDENTITY = identity;
  process.env.DNAFORGE_MCP_GRANT_CAPABILITIES = capabilities;
});

test.afterAll(() => {
  delete process.env.DNAFORGE_E2E_RECORD_VIDEO_DIR;
  if (previousIdentity === undefined) delete process.env.DNAFORGE_MCP_AGENT_IDENTITY;
  else process.env.DNAFORGE_MCP_AGENT_IDENTITY = previousIdentity;
  if (previousCapabilities === undefined) delete process.env.DNAFORGE_MCP_GRANT_CAPABILITIES;
  else process.env.DNAFORGE_MCP_GRANT_CAPABILITIES = previousCapabilities;
});

async function callTool(name: string, args: Record<string, unknown>, granted = capabilities) {
  const api = `http://127.0.0.1:${ELECTRON_E2E_API_PORT}`;
  await expect
    .poll(async () => {
      try {
        return (await fetch(`${api}/health`)).ok;
      } catch {
        return false;
      }
    })
    .toBe(true);
  const response = await fetch(`${api}/mcp/call`, {
    method: 'POST',
    headers: {
      ...e2eSessionHeaders(),
      'Content-Type': 'application/json',
      'X-DNAForge-Agent-Identity': identity,
      'X-DNAForge-Agent-Capabilities': granted,
    },
    body: JSON.stringify({ name, arguments: args }),
  });
  return { status: response.status, body: (await response.json()) as Record<string, unknown> };
}

test('preview leaves the committed assembly draft unmodified', async ({ page, workspace }) => {
  test.setTimeout(180_000);
  await expect
    .poll(() => catalogStateForPath(page, workspace.gbFile), { timeout: 15_000 })
    .toMatchObject({ fileEntityId: expect.any(String), entityId: expect.any(String) });
  const sourceDocument = await catalogStateForPath(page, workspace.gbFile);
  if (!sourceDocument.entityId) throw new Error('pUC19 catalog document identity is unavailable');
  const draft = await injectFileBackedAssembly(
    page,
    workspace.dir,
    workspace.gbFile,
    sourceDocument.entityId,
    { fileName: 'e2e1984-assembly.wpdesign.json', settledMarker: 'E2E-1984 mirror settled' }
  );

  await expect
    .poll(() => readFileSync(draft.draftPath, 'utf8'), { timeout: 5_000 })
    .toContain('E2E-1984 mirror settled');
  await expect
    .poll(() => workspace.git('status --porcelain'), { timeout: 5_000 })
    .toContain('.wpdesign.json');
  workspace.git('add .');
  workspace.git('commit -m "Add E2E-4830 assembly draft"');
  const baselineHead = workspace.git('rev-parse HEAD');
  expect(workspace.git('status --porcelain')).toBe('');
  const tabsBefore = await tabCount(page);

  const denied = await callTool(
    'finalize_design_assembly',
    {
      designId: draft.designId,
      expectedDesignVersion: draft.designVersion,
      previewFingerprint: `sha256:${'0'.repeat(64)}`,
      idempotencyKey: 'must-not-reach-renderer',
    },
    'read-workspace,read-sequences'
  );
  expect(JSON.stringify(denied.body)).toMatch(/INSUFFICIENT_SCOPE/);

  const previewCall = await callTool('preview_finalize_design_assembly', {
    designId: draft.designId,
    expectedDesignVersion: draft.designVersion,
  });
  expect(previewCall.status, JSON.stringify(previewCall.body)).toBe(200);
  const preview = (previewCall.body as { result?: { result?: Record<string, unknown> } }).result
    ?.result;
  expect(preview, JSON.stringify(previewCall.body)).toMatchObject({
    canFinalize: true,
    blockers: [],
  });
  expect(preview?.constructId).toEqual(expect.any(String));
  expect(preview?.constructId).not.toBe(draft.designId);
  expect(String(preview?.previewFingerprint)).toMatch(/^sha256:[a-f0-9]{64}$/);
  expect(existsSync(draft.draftPath)).toBe(true);
  expect(workspace.git('rev-parse HEAD')).toBe(baselineHead);
  await test.info().attach('draft-after-preview', pngAttachment(await page.screenshot()));
  const mirrorPending = await page.evaluate(
    (id) =>
      (window as unknown as AcceptedAssemblyScenarioWindow).__test?.hasPendingDesignArtifactMirror(
        id
      ) ?? null,
    draft.designId
  );
  const status = workspace.git('status --porcelain');
  await test.info().attach('draft-git-after-preview', {
    body: Buffer.from(
      JSON.stringify({
        status,
        diff: workspace.git('diff -- e2e1984-assembly.wpdesign.json'),
        mirrorPending,
      })
    ),
    contentType: 'application/json',
  });
  expect(status).toBe('');
  expect(await tabCount(page)).toBe(tabsBefore);
});
