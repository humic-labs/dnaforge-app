// @electron-lane linux
import { createHash, randomUUID } from 'node:crypto';
import { copyFileSync, existsSync, readdirSync, realpathSync } from 'fs';
import { join } from 'path';
import type { ConsoleMessage, ElectronApplication, Page, Route } from '@playwright/test';
import ncbiReplay from '../../apps/api/tests/fixtures/external/replay/ncbi-nuccore-nc000000.json';
import { ELECTRON_E2E_API_PORT, test, expect } from './electron-fixtures';
import type { DesktopTestWindow } from '../helpers/desktop-test-window';

const TEST_API_PORT = ELECTRON_E2E_API_PORT;
const REPLAY_ACCESSION = 'NC_000000.1';
const SEQUENCE_BYTES_PATH = '/external/sequence/bytes';

interface RendererAuditRecord {
  tool_name?: string;
  status?: string;
  error?: { code?: string; message?: string };
}

interface BridgeResponse {
  ok: boolean;
  result?: unknown;
  error?: { code?: string; message?: string };
}

function callImportTool(
  electronApp: ElectronApplication,
  turnId: string,
  args: { source: { kind: 'ncbi'; accession: string } } | { sourcePath: string; name: string }
): Promise<BridgeResponse> {
  return electronApp.evaluate(
    (_electron, request) => {
      const bridge = (
        globalThis as unknown as {
          __waypointTest: {
            callRendererToolForTest(input: typeof request): Promise<BridgeResponse>;
          };
        }
      ).__waypointTest;
      return bridge.callRendererToolForTest(request);
    },
    {
      turnId,
      toolName: 'import_sequence',
      args,
      actionId: randomUUID(),
      auditMode: 'local' as const,
    }
  );
}

function fulfillSequenceReplay(route: Route): Promise<void> {
  const content = ncbiReplay.response.body;
  return route.fulfill({
    json: {
      provider: 'ncbi-nuccore',
      external_id: REPLAY_ACCESSION,
      format: 'genbank',
      content,
      content_sha256: createHash('sha256').update(content).digest('hex'),
    },
  });
}

type ReservationState = {
  observed: string | null;
  expired: boolean;
  restore(): void;
};

type ReservationGlobal = typeof globalThis & {
  __sequenceImportReservation?: ReservationState;
};

async function armSequenceImportReservation(
  electronApp: ElectronApplication,
  target: string
): Promise<{ observedPath(): Promise<string | null>; release(): Promise<void> }> {
  await electronApp.evaluate((_electron, path) => {
    const runtime = globalThis as ReservationGlobal;
    if (runtime.__sequenceImportReservation) throw new Error('Sequence reservation already armed');

    const { createRequire, syncBuiltinESMExports } = process.getBuiltinModule('module');
    const files: typeof import('node:fs/promises') = createRequire(process.execPath)(
      'node:fs/promises'
    );
    const original = files.mkdir;
    let resume!: () => void;
    const pending = new Promise<void>((resolve) => {
      resume = resolve;
    });
    const state: ReservationState = {
      observed: null,
      expired: false,
      restore() {
        clearTimeout(timeout);
        if (files.mkdir === intercept) {
          files.mkdir = original;
          syncBuiltinESMExports();
        }
        resume();
      },
    };
    const intercept = ((...args: Parameters<typeof original>) => {
      if (args[0] !== path || state.observed !== null) return original(...args);
      state.observed = path;
      return pending.then(() => original(...args));
    }) as typeof original;
    const timeout = setTimeout(() => {
      state.expired = true;
      state.restore();
    }, 45_000);
    runtime.__sequenceImportReservation = state;
    files.mkdir = intercept;
    syncBuiltinESMExports();
  }, target);

  return {
    observedPath: () =>
      electronApp.evaluate(() => {
        const state = (globalThis as ReservationGlobal).__sequenceImportReservation;
        if (!state || state.expired) throw new Error('Sequence reservation is no longer armed');
        return state.observed;
      }),
    release: () =>
      electronApp.evaluate(() => {
        const runtime = globalThis as ReservationGlobal;
        const state = runtime.__sequenceImportReservation;
        if (!state) return;
        state.restore();
        delete runtime.__sequenceImportReservation;
        if (state.expired) throw new Error('Timed out waiting to release sequence reservation');
      }),
  };
}

interface CanvasSnapshot {
  tabCount: number;
  sequenceTabIds: string[];
  activeTabIds: Array<string | null>;
}

async function snapshotCanvas(page: Page): Promise<CanvasSnapshot> {
  return page.evaluate((): CanvasSnapshot => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const canvas = (window as unknown as DesktopTestWindow).__test.getCanvasStore();
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const panels = Object.values(canvas.panels) as any[];
    return {
      tabCount: panels.reduce((sum, panel) => sum + panel.tabs.length, 0),
      sequenceTabIds: panels.flatMap((panel) =>
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        panel.tabs.filter((tab: any) => tab.type === 'sequence').map((tab: any) => tab.id)
      ),
      activeTabIds: panels.map((panel) => panel.activeTabId ?? null),
    };
  });
}

async function waitForSidecar(electronApp: ElectronApplication): Promise<void> {
  const deadline = Date.now() + 60_000;
  let lastError = 'unknown';
  while (Date.now() < deadline) {
    try {
      const state = await electronApp.evaluate(() => {
        const bridge = (
          globalThis as unknown as {
            __waypointTest: { getSidecarSessionState(): { state: string } };
          }
        ).__waypointTest;
        return bridge.getSidecarSessionState().state;
      });
      if (state !== 'ready') {
        lastError = `main session ${state}`;
        await new Promise((r) => setTimeout(r, 500));
        continue;
      }
      const res = await fetch(`http://127.0.0.1:${TEST_API_PORT}/health`, {
        signal: AbortSignal.timeout(2000),
      });
      if (res.ok) return;
      lastError = `HTTP ${res.status}`;
    } catch (err) {
      lastError = (err as Error).message;
    }
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error(`Sidecar never became healthy: ${lastError}`);
}

function importLeftovers(workspaceDir: string): string[] {
  const importsDir = join(workspaceDir, 'imports');
  if (!existsSync(importsDir)) return [];
  return readdirSync(importsDir).filter((name) => name.startsWith(REPLAY_ACCESSION));
}

test.describe('Stop before a sequence import writes or opens', () => {
  test('a native Stop during the NCBI download imports nothing and opens no tab', async ({
    electronApp,
    page,
    workspace,
  }) => {
    await waitForSidecar(electronApp);

    const pageErrors: string[] = [];
    page.on('pageerror', (error) => pageErrors.push(error.message));

    const auditRecords: RendererAuditRecord[] = [];
    const captureAudit = async (msg: ConsoleMessage): Promise<void> => {
      if (!msg.text().startsWith('[agent-bridge] renderer audit')) return;
      const arg = msg.args()[1];
      if (!arg) return;
      try {
        auditRecords.push((await arg.jsonValue()) as RendererAuditRecord);
      } catch {}
    };
    page.on('console', (msg) => {
      void captureAudit(msg);
    });

    const bytesUrl = `http://127.0.0.1:${TEST_API_PORT}${SEQUENCE_BYTES_PATH}`;
    const failedProviderRequests: string[] = [];
    let heldRoute: Route | null = null;
    let replayReleased = false;
    let followUpRequests = 0;
    page.on('requestfailed', (request) => {
      if (request === heldRoute?.request()) {
        failedProviderRequests.push(request.failure()?.errorText ?? 'unknown');
      }
    });

    await page.route(
      (url) => url.pathname === SEQUENCE_BYTES_PATH,
      async (route) => {
        if (
          route.request().url() !== bytesUrl ||
          route.request().method() !== 'POST' ||
          route.request().postDataJSON()?.external_id !== REPLAY_ACCESSION
        ) {
          await route.abort('blockedbyclient');
          return;
        }
        if (!replayReleased) {
          heldRoute = route;
          return;
        }
        followUpRequests += 1;
        await fulfillSequenceReplay(route);
      }
    );

    const before = await snapshotCanvas(page);
    expect(importLeftovers(workspace.dir)).toEqual([]);

    const turnId = `e2e2699-turn-${Date.now()}`;
    const bridgeCall = callImportTool(electronApp, turnId, {
      source: { kind: 'ncbi', accession: REPLAY_ACCESSION },
    });

    await expect.poll(() => heldRoute !== null, { timeout: 30_000 }).toBe(true);
    expect(importLeftovers(workspace.dir)).toEqual([]);
    expect(await snapshotCanvas(page)).toEqual(before);

    const stop = await page.evaluate(
      (id) =>
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        (window as unknown as DesktopTestWindow).electronAPI!.agentSession.cancel(id) as Promise<{
          ok: boolean;
          cancelled: boolean;
          state: string;
        }>,
      turnId
    );
    expect(stop).toMatchObject({ ok: true, cancelled: true, state: 'stop_requested' });

    const bridgeResponse = await bridgeCall;
    expect(bridgeResponse.ok).toBe(false);
    expect(bridgeResponse.error?.code).toBe('CANCELED');

    await expect.poll(() => failedProviderRequests.length, { timeout: 15_000 }).toBeGreaterThan(0);
    expect(failedProviderRequests[0]).toMatch(/ERR_ABORTED|aborted/i);

    let releaseNote = 'fulfilled from replay';
    try {
      await fulfillSequenceReplay(heldRoute!);
    } catch (error) {
      releaseNote = `not deliverable: ${(error as Error).message}`;
    }
    console.info(`[e2e2699] held provider request release: ${releaseNote}`);

    const terminal = await expect
      .poll(
        () =>
          auditRecords.find(
            (record) =>
              record.tool_name === 'import_sequence' &&
              (record.status === 'completed' || record.status === 'failed')
          ) ?? null,
        { timeout: 20_000 }
      )
      .not.toBeNull()
      .then(() =>
        auditRecords.find(
          (record) =>
            record.tool_name === 'import_sequence' &&
            (record.status === 'completed' || record.status === 'failed')
        )
      );
    expect(terminal?.status).toBe('failed');
    expect(terminal?.error?.code).toBe('CANCELED');
    expect(terminal?.error?.message).toMatch(/stopped/i);

    expect(importLeftovers(workspace.dir)).toEqual([]);
    expect(existsSync(join(workspace.dir, 'imports', `${REPLAY_ACCESSION}.gb`))).toBe(false);
    expect(existsSync(join(workspace.dir, 'imports', REPLAY_ACCESSION, '.forge'))).toBe(false);
    expect(await snapshotCanvas(page)).toEqual(before);
    expect(pageErrors).toEqual([]);

    replayReleased = true;
    const after = (await page.evaluate(async (accession) => {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      return (window as unknown as DesktopTestWindow).__test.importSequence({
        source: { kind: 'ncbi', accession },
        open: false,
      });
    }, REPLAY_ACCESSION)) as { imported: boolean; error?: string; stopRequested?: boolean };
    expect(after.imported, `follow-up import failed: ${after.error ?? ''}`).toBe(true);
    expect(followUpRequests).toBe(1);
    expect(after.stopRequested).toBeUndefined();
    expect(
      existsSync(join(workspace.dir, 'imports', REPLAY_ACCESSION, `${REPLAY_ACCESSION}.gb`))
    ).toBe(true);
    expect(pageErrors).toEqual([]);
  });

  test('a Stop while the native command waits for the workspace lease settles the package without a late tab', async ({
    electronApp,
    page,
    workspace,
  }) => {
    await waitForSidecar(electronApp);
    const sourcePath = test.info().outputPath('queued-import-source.gb');
    const packageName = 'queued-stop-result';
    copyFileSync(join(__dirname, '../../test-fixtures/sequences/circular/pUC19.gb'), sourcePath);
    const before = await snapshotCanvas(page);
    const packageRoot = join(workspace.dir, 'imports', packageName);
    const turnId = `e2e2727-queued-${Date.now()}`;
    let leaseReleased = false;

    await electronApp.evaluate(async (_electron, workspaceRoot) => {
      const bridge = (
        globalThis as unknown as {
          __waypointTest: { holdWorkspaceMutationLeaseForTest(root: string): Promise<void> };
        }
      ).__waypointTest;
      await bridge.holdWorkspaceMutationLeaseForTest(workspaceRoot);
    }, workspace.dir);
    const baselineWaiters = await electronApp.evaluate(async (_electron, workspaceRoot) => {
      const bridge = (
        globalThis as unknown as {
          __waypointTest: { workspaceMutationWaiterCountForTest(root: string): number };
        }
      ).__waypointTest;
      return bridge.workspaceMutationWaiterCountForTest(workspaceRoot);
    }, workspace.dir);

    try {
      const bridgeCall = callImportTool(electronApp, turnId, { sourcePath, name: packageName });

      await expect
        .poll(
          () =>
            electronApp.evaluate(async (_electron, workspaceRoot) => {
              const bridge = (
                globalThis as unknown as {
                  __waypointTest: { workspaceMutationWaiterCountForTest(root: string): number };
                }
              ).__waypointTest;
              return bridge.workspaceMutationWaiterCountForTest(workspaceRoot);
            }, workspace.dir),
          { timeout: 20_000 }
        )
        .toBeGreaterThan(baselineWaiters);
      expect(existsSync(packageRoot)).toBe(false);

      const stop = await page.evaluate(
        (id) =>
          // eslint-disable-next-line @typescript-eslint/no-explicit-any
          (window as unknown as DesktopTestWindow).electronAPI!.agentSession.cancel(id) as Promise<{
            ok: boolean;
            cancelled: boolean;
            state: string;
          }>,
        turnId
      );
      expect(stop).toMatchObject({ ok: true, cancelled: true, state: 'stop_requested' });

      await electronApp.evaluate(() => {
        const bridge = (
          globalThis as unknown as {
            __waypointTest: { releaseWorkspaceMutationLeaseForTest(): void };
          }
        ).__waypointTest;
        bridge.releaseWorkspaceMutationLeaseForTest();
      });
      leaseReleased = true;

      const bridgeResponse = await bridgeCall;
      expect(bridgeResponse).toMatchObject({
        ok: true,
        result: {
          ok: true,
          imported: true,
          stopRequested: true,
          opened: false,
          tabId: null,
        },
      });
      await expect
        .poll(() => existsSync(join(packageRoot, '.forge', 'plasmid.json')), { timeout: 20_000 })
        .toBe(true);
      expect(await snapshotCanvas(page)).toEqual(before);
    } finally {
      if (!leaseReleased) {
        await electronApp.evaluate(() => {
          const bridge = (
            globalThis as unknown as {
              __waypointTest: { releaseWorkspaceMutationLeaseForTest(): void };
            }
          ).__waypointTest;
          bridge.releaseWorkspaceMutationLeaseForTest();
        });
      }
    }
  });

  test('retains the committed result when Stop lands during native packaging', async ({
    electronApp,
    page,
    workspace,
  }) => {
    await waitForSidecar(electronApp);
    const sourcePath = test.info().outputPath('commit-import-source.gb');
    const packageName = 'commit-stop-result';
    copyFileSync(join(__dirname, '../../test-fixtures/sequences/circular/pUC19.gb'), sourcePath);
    const before = await snapshotCanvas(page);
    const loosePath = join(realpathSync(workspace.dir), 'imports', `${packageName}.gb`);
    const packageRoot = join(workspace.dir, 'imports', packageName);
    const turnId = `e2e2727-commit-${Date.now()}`;
    let barrierReleased = false;

    const reservation = await armSequenceImportReservation(electronApp, loosePath);

    try {
      const bridgeCall = callImportTool(electronApp, turnId, { sourcePath, name: packageName });

      await expect.poll(reservation.observedPath, { timeout: 20_000 }).toBe(loosePath);
      expect(existsSync(loosePath)).toBe(false);
      expect(existsSync(packageRoot)).toBe(false);

      const stop = await page.evaluate(
        (id) =>
          // eslint-disable-next-line @typescript-eslint/no-explicit-any
          (window as unknown as DesktopTestWindow).electronAPI!.agentSession.cancel(id) as Promise<{
            ok: boolean;
            cancelled: boolean;
            state: string;
          }>,
        turnId
      );
      expect(stop).toMatchObject({ ok: true, cancelled: true, state: 'stop_requested' });

      const retainedResponseListeners = await electronApp.evaluate(
        ({ ipcMain }) =>
          ipcMain.eventNames().filter((name) => String(name).startsWith('agent-tools:response:'))
            .length
      );
      expect(retainedResponseListeners).toBeGreaterThan(0);

      await reservation.release();
      barrierReleased = true;

      const bridgeResponse = await bridgeCall;
      expect(bridgeResponse).toMatchObject({
        ok: true,
        result: {
          ok: true,
          imported: true,
          stopRequested: true,
          opened: false,
          tabId: null,
        },
      });
      await expect
        .poll(() => existsSync(join(packageRoot, '.forge', 'plasmid.json')), { timeout: 20_000 })
        .toBe(true);
      expect(existsSync(loosePath)).toBe(false);
      expect(await snapshotCanvas(page)).toEqual(before);
      const remainingResponseListeners = await electronApp.evaluate(
        ({ ipcMain }) =>
          ipcMain.eventNames().filter((name) => String(name).startsWith('agent-tools:response:'))
            .length
      );
      expect(remainingResponseListeners).toBe(0);
    } finally {
      if (!barrierReleased) await reservation.release();
    }
  });
});
