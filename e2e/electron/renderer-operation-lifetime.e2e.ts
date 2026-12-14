// @electron-lane linux
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test, expect } from './electron-fixtures';

let previousDeadline: string | undefined;
test.beforeAll(() => {
  previousDeadline = process.env.DNAFORGE_TEST_RENDERER_DEADLINE_MS;
  process.env.DNAFORGE_TEST_RENDERER_DEADLINE_MS = '100';
});
test.afterAll(() => {
  if (previousDeadline === undefined) delete process.env.DNAFORGE_TEST_RENDERER_DEADLINE_MS;
  else process.env.DNAFORGE_TEST_RENDERER_DEADLINE_MS = previousDeadline;
});
test.beforeEach(async ({ electronApp }) => {
  await expect
    .poll(
      async () => {
        try {
          return (
            (await electronApp.evaluate(
              () =>
                (
                  globalThis as unknown as {
                    __waypointTest?: { getSidecarSessionState(): { state: string } };
                  }
                ).__waypointTest?.getSidecarSessionState().state
            )) ?? 'starting'
          );
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          if (
            message.includes('Execution context was destroyed') ||
            message.includes('Target closed')
          ) {
            return 'starting';
          }
          throw error;
        }
      },
      { timeout: 45_000 }
    )
    .toBe('ready');
  await electronApp.evaluate(() => {
    const runtime = globalThis as typeof globalThis & { rendererDeadlineFirings: number };
    runtime.rendererDeadlineFirings = 0;
    const original = globalThis.setTimeout;
    globalThis.setTimeout = ((callback, delay, ...args) => {
      if (delay !== 100 || callback.name !== 'cancel') return original(callback, delay, ...args);
      return original(() => {
        callback(...args);
        runtime.rendererDeadlineFirings += 1;
      }, delay);
    }) as typeof setTimeout;
  });
});

test('retains noncancelable sidecar work and reconciles a committed document after the caller leaves', async ({
  page,
  electronApp,
  workspace,
}) => {
  test.setTimeout(120_000);
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.evaluate(() => window.__test!.rebindRendererAgentBridgeForTest());
  const apiUrl = await page.evaluate(() => window.electronAPI!.config.getApiUrl());
  const token = await electronApp.evaluate(
    () =>
      (
        globalThis as unknown as {
          __waypointTest: { getSidecarSessionState(): { token: string } };
        }
      ).__waypointTest.getSidecarSessionState().token
  );
  const headers = {
    'Content-Type': 'application/json',
    'X-DNAForge-Session': token,
    'X-DNAForge-Agent-Capabilities': 'create-entity,modify-tabs,read-workspace',
    'X-DNAForge-Turn-Id': 'native-sidecar-turn',
    'Idempotency-Key': 'e2e2703-create-once',
  };
  const requestBody = JSON.stringify({
    name: 'create_design',
    arguments: { name: 'E2E-2703 retained design', open: true },
  });
  const before = readdirSync(workspace.dir, { recursive: true }).map(String);
  await page.evaluate(() => window.__test!.armRendererOperationBarrier('after-handler'));
  const abandoned = new AbortController();
  const caller = fetch(`${apiUrl}/mcp/call`, {
    method: 'POST',
    headers,
    body: requestBody,
    signal: abandoned.signal,
  })
    .then((response) => response.json())
    .catch(() => null);
  try {
    await expect
      .poll(() => page.evaluate(() => window.__test!.rendererOperationBarrierState()))
      .toMatchObject({ hit: true });
    const gate = await page.evaluate(() => window.__test!.rendererOperationBarrierState());
    const actionId = gate!.actionId!;
    const created = readdirSync(workspace.dir, { recursive: true })
      .map(String)
      .filter((file) => !before.includes(file) && file.endsWith('.json'));
    expect(created.length).toBeGreaterThan(0);
    const artifact = created.find((file) =>
      readFileSync(join(workspace.dir, file), 'utf8').includes('E2E-2703 retained design')
    );
    expect(artifact).toBeDefined();
    const designId = JSON.parse(readFileSync(join(workspace.dir, artifact!), 'utf8')).id;
    await expect
      .poll(() =>
        page.evaluate((id) => window.__test!.hasPendingDesignArtifactMirror(id), designId)
      )
      .toBe(false);
    const bytes = readFileSync(join(workspace.dir, artifact!), 'utf8');
    const document = JSON.parse(bytes);
    await expect(
      page.locator('[role="tab"][data-tab-label="E2E-2703 retained design"]')
    ).toHaveCount(1);
    await expect
      .poll(() =>
        electronApp.evaluate(
          () =>
            (globalThis as typeof globalThis & { rendererDeadlineFirings: number })
              .rendererDeadlineFirings
        )
      )
      .toBeGreaterThan(0);
    const status = await fetch(`${apiUrl}/jobs/${actionId}`, { headers }).then((response) =>
      response.json()
    );
    expect(status.status).toBe('running');
    const stop = await fetch(`${apiUrl}/jobs/${actionId}`, { method: 'DELETE', headers });
    expect(stop.status).toBe(409);
    expect((await stop.json()).error.code).toBe('JOB_NOT_CANCELABLE');
    abandoned.abort();
    await caller;
    const retry = await fetch(`${apiUrl}/mcp/call`, {
      method: 'POST',
      headers,
      body: requestBody,
    }).then((response) => response.json());
    expect(retry.jobId).toBe(actionId);
    expect(retry.status).toBe('running');
    await page.evaluate(() => window.__test!.releaseRendererOperationBarrier());
    await expect
      .poll(async () =>
        fetch(`${apiUrl}/jobs/${actionId}`, { headers }).then((response) => response.json())
      )
      .toMatchObject({
        status: 'completed',
        result: { ok: true, result: { name: 'E2E-2703 retained design', opened: true } },
      });
    const action = await fetch(`${apiUrl}/mcp/actions/${actionId}`, { headers }).then((response) =>
      response.json()
    );
    const rendererAudits = action.resource.auditRecords.filter(
      (record: { actorKind: string }) => record.actorKind === 'renderer'
    );
    expect(
      rendererAudits.map((record: { afterState: { status: string } }) => record.afterState.status)
    ).toEqual(['accepted', 'completed']);
    expect(rendererAudits[1].afterState.outcome).toEqual({ ok: true, action_id: actionId });
    const recovered = await fetch(`${apiUrl}/mcp/call`, {
      method: 'POST',
      headers,
      body: requestBody,
    }).then((response) => response.json());
    expect(recovered.jobId).toBe(actionId);
    expect(recovered.status).toBe('completed');
    expect(recovered.result.result.designId).toBe(document.id);
    expect(document.storage.id).toBe(document.id);
    expect(document.design.id).toBe(document.id);
    expect(readFileSync(join(workspace.dir, artifact!), 'utf8')).toBe(bytes);
    expect(
      readdirSync(workspace.dir, { recursive: true })
        .map(String)
        .filter((file) => file.endsWith('.json') && !before.includes(file))
    ).toEqual(created);
    await expect(
      page.locator('[role="tab"][data-tab-label="E2E-2703 retained design"]')
    ).toHaveCount(1);
    const listenerCount = await electronApp.evaluate(
      ({ ipcMain }) =>
        ipcMain.eventNames().filter((name) => String(name).startsWith('agent-tools:response:'))
          .length
    );
    expect(listenerCount).toBe(0);
    expect(errors).toEqual([]);
  } finally {
    await page.evaluate(() => window.__test!.releaseRendererOperationBarrier());
  }
});

test('main-owned Stop before execution leaves no document and returns confirmed cancellation', async ({
  page,
  electronApp,
  workspace,
}) => {
  test.setTimeout(120_000);
  await page.evaluate(() => window.__test!.rebindRendererAgentBridgeForTest());
  const before = readdirSync(workspace.dir, { recursive: true }).map(String);
  await page.evaluate(() => window.__test!.armRendererOperationBarrier('before-handler'));
  const caller = electronApp.evaluate(async () =>
    (
      globalThis as unknown as {
        __waypointTest: { callRendererToolForTest(request: object): Promise<unknown> };
      }
    ).__waypointTest.callRendererToolForTest({
      actionId: 'native-canceled-action',
      turnId: 'native-main-turn',
      toolName: 'create_design',
      args: { name: 'Must not exist', open: true },
    })
  );
  try {
    await expect
      .poll(() => page.evaluate(() => window.__test!.rendererOperationBarrierState()))
      .toMatchObject({ hit: true });
    await expect
      .poll(() =>
        electronApp.evaluate(
          () =>
            (globalThis as typeof globalThis & { rendererDeadlineFirings: number })
              .rendererDeadlineFirings
        )
      )
      .toBeGreaterThan(0);
    const stopped = await electronApp.evaluate(() =>
      (
        globalThis as unknown as {
          __waypointTest: { cancelRendererToolCallsForTurn(turnId: string): number };
        }
      ).__waypointTest.cancelRendererToolCallsForTurn('native-main-turn')
    );
    expect(stopped).toBe(1);
    await page.evaluate(() => window.__test!.releaseRendererOperationBarrier());
    expect(await caller).toMatchObject({
      ok: false,
      error: { code: 'CANCELED', details: { stateMayHaveChanged: false } },
    });
    expect(readdirSync(workspace.dir, { recursive: true }).map(String)).toEqual(before);
    await expect(page.locator('[role="tab"][data-tab-label="Must not exist"]')).toHaveCount(0);
    const listeners = await electronApp.evaluate(
      ({ ipcMain }) =>
        ipcMain.eventNames().filter((name) => String(name).startsWith('agent-tools:response:'))
          .length
    );
    expect(listeners).toBe(0);
  } finally {
    await page.evaluate(() => window.__test!.releaseRendererOperationBarrier());
  }
});
