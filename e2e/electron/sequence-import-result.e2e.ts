// @electron-lane linux
import { API_DIR } from './helpers/electron-application-paths';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Page } from '@playwright/test';
import { resolveDevPython } from '../../apps/desktop/src/main/sidecar-binary';
import { ELECTRON_E2E_API_PORT, test, expect } from './electron-fixtures';
import { e2eSessionHeaders } from './fixtures/session-token';

const apiUrl = `http://127.0.0.1:${ELECTRON_E2E_API_PORT}`;
const identity = 'e2e2701-import-result';
const capabilities =
  'create-entity,modify-tabs,read-workspace,read-sequences,external-fetch:annotation';
const originalIdentity = process.env.DNAFORGE_MCP_AGENT_IDENTITY;
const originalCapabilities = process.env.DNAFORGE_MCP_GRANT_CAPABILITIES;

test.beforeAll(() => {
  process.env.DNAFORGE_MCP_AGENT_IDENTITY = identity;
  process.env.DNAFORGE_MCP_GRANT_CAPABILITIES = capabilities;
});
test.afterAll(() => {
  if (originalIdentity === undefined) delete process.env.DNAFORGE_MCP_AGENT_IDENTITY;
  else process.env.DNAFORGE_MCP_AGENT_IDENTITY = originalIdentity;
  if (originalCapabilities === undefined) delete process.env.DNAFORGE_MCP_GRANT_CAPABILITIES;
  else process.env.DNAFORGE_MCP_GRANT_CAPABILITIES = originalCapabilities;
});

function headers() {
  return {
    ...e2eSessionHeaders(),
    'Content-Type': 'application/json',
    'X-DNAForge-Agent-Identity': identity,
    'X-DNAForge-Agent-Capabilities': capabilities,
  };
}

type ToolAudit = { actorKind: string; afterState: { status: string; error?: { code: string } } };

async function visibleState(page: Page) {
  return page.evaluate(() => {
    const bridge = (
      window as unknown as {
        __test: {
          getCanvasStore(): {
            panels: Record<string, { tabs: Array<{ id: string; entityId: string }> }>;
          };
          getSequenceStore(): { sequences: Record<string, unknown> };
        };
      }
    ).__test;
    return {
      tabs: Object.values(bridge.getCanvasStore().panels).flatMap((panel) =>
        panel.tabs.map((tab) => ({ id: tab.id, entityId: tab.entityId }))
      ),
      documents: Object.keys(bridge.getSequenceStore().sequences).sort(),
    };
  });
}

async function callImport(args: Record<string, unknown>) {
  const response = await fetch(`${apiUrl}/mcp/call`, {
    method: 'POST',
    headers: headers(),
    body: JSON.stringify({ name: 'import_sequence', arguments: args }),
  });
  const body = await response.json();
  expect(response.status, JSON.stringify(body)).toBe(200);
  return body;
}

test('import refusal preserves the package and records a failed action through MCP', async ({
  electronApp,
  page,
  workspace,
}) => {
  const pageErrors: string[] = [];
  const consoleErrors: string[] = [];
  page.on('console', (message) => {
    if (message.type() === 'error') consoleErrors.push(message.text());
  });
  page.on('pageerror', (error) => pageErrors.push(error.message));
  await expect
    .poll(
      async () => {
        try {
          return (await fetch(`${apiUrl}/health`)).ok;
        } catch {
          return false;
        }
      },
      { timeout: 60_000 }
    )
    .toBe(true);

  const sourcePath = test.info().outputPath('result-source.gb');
  writeFileSync(
    sourcePath,
    readFileSync(join(__dirname, '../../test-fixtures/sequences/circular/pUC19.gb'))
  );
  const args = { sourcePath, name: 'result-package', overwrite: false };
  const first = await callImport(args);
  expect(first, JSON.stringify(first)).toMatchObject({
    ok: true,
    status: 'completed',
    result: { ok: true, result: { imported: true, opened: true } },
  });
  const documentId = first.result.result.documentId;
  expect(documentId).toMatch(/^[0-9a-f-]{36}$/);
  const packageRoot = join(workspace.dir, 'imports', 'result-package');
  const markerPath = join(packageRoot, '.forge', 'plasmid.json');
  const markerBytes = readFileSync(markerPath);
  const marker = JSON.parse(markerBytes.toString());
  expect(marker.id).toBe(documentId);
  const productPath = join(packageRoot, marker.product.file);
  const productBytes = readFileSync(productPath);
  await expect.poll(async () => (await visibleState(page)).documents).toContain(documentId);
  await expect
    .poll(async () => (await visibleState(page)).tabs.map((tab) => tab.entityId))
    .toContain(documentId);
  const stateBefore = await visibleState(page);

  const refused = await callImport(args);
  expect(refused, JSON.stringify(refused)).toMatchObject({
    ok: false,
    status: 'failed',
    error: {
      code: 'IMPORT_TARGET_EXISTS',
      retriable: false,
      details: { stateChanged: false },
    },
  });
  expect(refused.error.message).toContain('already exists');
  const actionResponse = await fetch(`${apiUrl}/mcp/actions/${refused.jobId}`, {
    headers: headers(),
  });
  expect(actionResponse.ok).toBe(true);
  const action = await actionResponse.json();
  const rendererAudits = action.resource.auditRecords.filter(
    (record: ToolAudit) => record.actorKind === 'renderer'
  );
  expect(rendererAudits.map((record: ToolAudit) => record.afterState.status)).toEqual([
    'accepted',
    'failed',
  ]);
  expect(rendererAudits[1].afterState.error?.code).toBe('IMPORT_TARGET_EXISTS');
  expect(readFileSync(markerPath)).toEqual(markerBytes);
  expect(readFileSync(productPath)).toEqual(productBytes);
  expect(readdirSync(join(workspace.dir, 'imports'))).toEqual(['result-package']);
  expect(await visibleState(page)).toEqual(stateBefore);
  expect(pageErrors).toEqual([]);
  expect(consoleErrors).toEqual([]);

  const lateName = 'late-race';
  const lateLoosePath = join(workspace.dir, 'imports', `${lateName}.gb`);
  const latePackageRoot = join(workspace.dir, 'imports', lateName);
  const outsideBytes = Buffer.from('outside writer owns this exact destination\n');
  await electronApp.evaluate(
    (_electron, race) => {
      const runtime = process as typeof process & { getBuiltinModule(name: string): unknown };
      const promises = runtime.getBuiltinModule('node:fs/promises') as {
        writeFile: typeof import('node:fs/promises').writeFile;
      };
      const fs = runtime.getBuiltinModule('node:fs') as typeof import('node:fs');
      const module = runtime.getBuiltinModule('node:module') as typeof import('node:module');
      const scope = globalThis as typeof globalThis & {
        __lateClaimRace?: { hit: boolean; restore(): void };
      };
      const original = promises.writeFile;
      const restore = () => {
        if (promises.writeFile === original) return;
        promises.writeFile = original;
        module.syncBuiltinESMExports();
      };
      scope.__lateClaimRace = { hit: false, restore };
      promises.writeFile = (async (...args: Parameters<typeof original>) => {
        const written = await original(...args);
        if (
          typeof args[0] === 'string' &&
          /[\\/]\.dnaforge-sequence-import-[^\\/]+[\\/]source$/u.test(args[0])
        ) {
          restore();
          fs.writeFileSync(race.outsidePath, Buffer.from(race.outsideBytes, 'base64'), {
            flag: 'wx',
          });
          scope.__lateClaimRace!.hit = true;
        }
        return written;
      }) as typeof original;
      module.syncBuiltinESMExports();
    },
    { outsidePath: lateLoosePath, outsideBytes: outsideBytes.toString('base64') }
  );
  try {
    const lateRefusal = await callImport({
      sourcePath,
      name: lateName,
      overwrite: false,
      open: false,
    });
    expect(
      await electronApp.evaluate(
        () =>
          (globalThis as typeof globalThis & { __lateClaimRace?: { hit: boolean } }).__lateClaimRace
            ?.hit
      )
    ).toBe(true);
    expect(lateRefusal, JSON.stringify(lateRefusal)).toMatchObject({
      ok: false,
      status: 'failed',
      error: {
        code: 'IMPORT_TARGET_EXISTS',
        retriable: false,
        details: { stateChanged: false },
      },
    });
    expect(readFileSync(lateLoosePath)).toEqual(outsideBytes);
    expect(existsSync(latePackageRoot)).toBe(false);
    expect(await visibleState(page)).toEqual(stateBefore);
  } finally {
    await electronApp.evaluate(() =>
      (
        globalThis as typeof globalThis & { __lateClaimRace?: { restore(): void } }
      ).__lateClaimRace?.restore()
    );
  }

  const apiRoot = API_DIR;
  mkdirSync(join(workspace.dir, 'empty-result'));
  const emptyResponse = await fetch(`${apiUrl}/mcp/call`, {
    method: 'POST',
    headers: headers(),
    body: JSON.stringify({ name: 'list_files', arguments: { path: 'empty-result' } }),
  });
  expect(emptyResponse.ok).toBe(true);
  const empty = await emptyResponse.json();
  expect(empty).toMatchObject({
    ok: true,
    status: 'completed',
    result: { ok: true, result: { entries: [], count: 0 } },
  });
  const projected = execFileSync(
    resolveDevPython(apiRoot),
    [
      '-c',
      'import json,sys; from src.mcp_companion.projection import project_call_result; print(json.dumps([project_call_result(200,body).model_dump(by_alias=True) for body in json.load(sys.stdin)]))',
    ],
    { cwd: apiRoot, input: JSON.stringify([refused, first, empty]), encoding: 'utf8' }
  );
  expect(JSON.parse(projected).map((result: { isError: boolean }) => result.isError)).toEqual([
    true,
    false,
    false,
  ]);
});
