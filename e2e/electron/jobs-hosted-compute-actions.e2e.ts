// @electron-lane linux
import type { InstalledRendererTestWindow } from '../../apps/desktop/src/test/renderer-test-bridge';
import { writeFileSync, existsSync, readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { join } from 'node:path';
import type { ElectronApplication, Page } from '@playwright/test';
import type { AgentJobCollection, OperationList } from '@waypoint/api-client';

import { expect, test } from './electron-fixtures';
import { getApiUrl } from './helpers/accepted-assembly-mcp';
import { recordedAnnotationReceipt } from './helpers/annotation-recorded-receipt';

type J1Event = { event: string; properties?: Record<string, unknown> };
interface J1Collector {
  url: string;
  cursor(): number;
  trafficCursor(): number;
  eventsSince(after?: number): J1Event[];
  waitForAcceptedEvent(
    predicate: (row: J1Event) => boolean,
    options?: { after?: number; timeoutMs?: number }
  ): Promise<J1Event>;
  findLeaks(values: string[], options?: { after?: number; trafficAfter?: number }): unknown[];
  close(): Promise<void>;
}
let j1Collector: J1Collector;
let j1PreviousEnv: Record<string, string | undefined>;
// eslint-disable-next-line no-empty-pattern -- Playwright requires fixture destructuring.
test.beforeAll(async ({}, info) => {
  const ingestionLedger = info.outputPath('posthog-ingestion.jsonl');
  writeFileSync(ingestionLedger, '', { mode: 0o600 });
  const load = new Function('url', 'return import(url)') as (url: string) => Promise<{
    startPostHogTestCollector(options: {
      apiKey: string;
      allowedOrigin: string;
      ledgerPath: string;
    }): Promise<J1Collector>;
  }>;
  const module = await load(
    pathToFileURL(join(__dirname, '../../tools/devops/analytics/posthog-test-collector.mjs')).href
  );
  const apiKey = ['phc', 'e2e3377', 'jobs', 'management'].join('_');
  j1Collector = await module.startPostHogTestCollector({
    apiKey,
    allowedOrigin: 'file://',
    ledgerPath: ingestionLedger,
  });
  const env = {
    POSTHOG_API_KEY: apiKey,
    POSTHOG_HOST: j1Collector.url,
    DNAFORGE_TELEMETRY_CANARY_ID: '33770000-0000-4000-8000-000000000059',
  };
  j1PreviousEnv = Object.fromEntries(Object.keys(env).map((key) => [key, process.env[key]]));
  Object.assign(process.env, env);
});
test.afterAll(async () => {
  for (const [key, value] of Object.entries(j1PreviousEnv ?? {})) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  await j1Collector?.close();
});
async function j1Enable(page: Page) {
  expect(
    await page.evaluate(() =>
      (window as unknown as InstalledRendererTestWindow).__test.setAnalyticsConsent(true)
    )
  ).toBe(true);
}
async function j1Event(
  action: string,
  stage: string,
  result: string,
  after: number,
  operationId?: unknown
) {
  return j1Collector.waitForAcceptedEvent(
    (row) =>
      row.event === 'job_management_observed' &&
      row.properties?.jobs_action === action &&
      row.properties?.jobs_stage === stage &&
      row.properties?.jobs_result === result &&
      (operationId === undefined || row.properties?.operation_id === operationId),
    { after, timeoutMs: 15_000 }
  );
}
function j1Once(after: number, operationId: unknown) {
  const rows = j1Collector
    .eventsSince(after)
    .filter(
      (row) =>
        row.event === 'job_management_observed' && row.properties?.operation_id === operationId
    );
  for (const stage of ['intent', 'confirmation', 'request', 'record'])
    expect(rows.filter((row) => row.properties?.jobs_stage === stage).length).toBeLessThanOrEqual(
      1
    );
  for (const row of rows)
    expect(row.properties?.jobs_operation_relation).toBe('action_only_native_not_exported');
}

const PROVIDER = 'tamarind';
const TOOL_ID = 'esmfold';
const CANCEL_REMOTE_ID = 'provider-cancel-e2e-2925';
const IMPORT_REMOTE_ID = 'provider-import-e2e-2925';
const TEST_CREDENTIAL = 'tmr-e2e2925-acceptance-only';
const MODEL_PDB = [
  'HEADER    JOBS HOSTED COMPUTE ACCEPTANCE',
  'ATOM      1  N   ALA A   1      11.104  13.207   7.216  1.00 20.00           N',
  'ATOM      2  CA  ALA A   1      12.560  13.207   7.216  1.00 20.00           C',
  'ATOM      3  C   ALA A   1      13.000  14.620   7.216  1.00 20.00           C',
  'ATOM      4  O   ALA A   1      12.220  15.560   7.216  1.00 20.00           O',
  'TER',
  'END',
  '',
].join('\n');

interface SeededJobs {
  readonly cancelId: string;
  readonly importId: string;
}

interface ProviderRequest {
  readonly path: string;
  readonly body: Record<string, unknown>;
}

interface J2ComputeRead {
  state: () => {
    captured: boolean;
    pending: number;
    newerAcknowledged: boolean;
    capturedStates: string[];
  };
  release: () => void;
  restore: () => void;
  armAfterAck: () => void;
}

async function holdJ2ComputeRead(app: ElectronApplication, ids: SeededJobs) {
  await app.evaluate(({ ipcMain }, ids) => {
    type Handler = (event: Electron.IpcMainInvokeEvent, ...args: unknown[]) => unknown;
    const original = (
      ipcMain as unknown as { _invokeHandlers: Map<string, Handler> }
    )._invokeHandlers.get('compute:listJobsSnapshot');
    if (!original) throw new Error('Native compute list handler unavailable');
    let selected = false;
    let release!: () => void;
    let afterAck = false;
    const gate = new Promise<void>((yes) => {
      release = yes;
    });
    const state = {
      captured: false,
      pending: 0,
      newerAcknowledged: false,
      capturedStates: [] as string[],
    };
    ipcMain.removeHandler('compute:listJobsSnapshot');
    ipcMain.handle('compute:listJobsSnapshot', async (event, ...args: unknown[]) => {
      const capture = !selected;
      if (capture) selected = true;
      const startedAfterAck = afterAck;
      const result = await original(event, ...args);
      const rows = (result as { jobs?: Array<{ id: string; state: string }> }).jobs;
      if (!Array.isArray(rows)) throw new Error('Native compute snapshot returned no collection');
      if (capture) {
        state.capturedStates = rows
          .filter((row) => row.id === ids.cancelId || row.id === ids.importId)
          .map((row) => row.state);
        state.captured = true;
        state.pending += 1;
        try {
          await gate;
        } finally {
          state.pending -= 1;
        }
      } else if (
        startedAfterAck &&
        rows.some((row) => row.id === ids.cancelId && row.state === 'canceled') &&
        rows.some((row) => row.id === ids.importId && row.state === 'imported')
      ) {
        state.newerAcknowledged = true;
      }
      return result;
    });
    (globalThis as unknown as { __e2e3377ComputeRead?: J2ComputeRead }).__e2e3377ComputeRead = {
      state: () => ({ ...state }),
      release,
      armAfterAck: () => {
        afterAck = true;
        state.newerAcknowledged = false;
      },
      restore: () => {
        if (state.pending) throw new Error('Held compute read is still pending');
        ipcMain.removeHandler('compute:listJobsSnapshot');
        ipcMain.handle('compute:listJobsSnapshot', original);
        delete (globalThis as unknown as { __e2e3377ComputeRead?: J2ComputeRead })
          .__e2e3377ComputeRead;
      },
    };
  }, ids);
}

async function j2ComputeState(app: ElectronApplication) {
  return app.evaluate(() => {
    const held = (globalThis as unknown as { __e2e3377ComputeRead?: J2ComputeRead })
      .__e2e3377ComputeRead;
    if (!held) throw new Error('J2 compute read control missing');
    return held.state();
  });
}

async function releaseJ2ComputeRead(app: ElectronApplication) {
  await app.evaluate(() =>
    (
      globalThis as unknown as { __e2e3377ComputeRead?: J2ComputeRead }
    ).__e2e3377ComputeRead?.release()
  );
}

async function restoreJ2ComputeRead(app: ElectronApplication) {
  await releaseJ2ComputeRead(app);
  await expect.poll(async () => (await j2ComputeState(app)).pending).toBe(0);
  await app.evaluate(() =>
    (
      globalThis as unknown as { __e2e3377ComputeRead?: J2ComputeRead }
    ).__e2e3377ComputeRead?.restore()
  );
}

async function armJ2ComputeRegressionObserver(page: Page, ids: SeededJobs) {
  await page.evaluate((ids) => {
    const flags = { stopReturned: false, importReturned: false };
    const hasButton = (id: string, label: string) =>
      Array.from(document.querySelectorAll(`[data-testid="job-row-compute:${id}"] button`)).some(
        (button) => (button.getAttribute('aria-label') ?? button.textContent)?.trim() === label
      );
    const check = () => {
      flags.stopReturned ||= hasButton(ids.cancelId, 'Stop');
      flags.importReturned ||= hasButton(ids.importId, 'Import result');
    };
    const observer = new MutationObserver(check);
    observer.observe(document.body, {
      childList: true,
      characterData: true,
      subtree: true,
      attributes: true,
    });
    check();
    (
      window as unknown as {
        __e2e3377ComputeRegression?: { flags: typeof flags; stop: () => void };
      }
    ).__e2e3377ComputeRegression = { flags, stop: () => observer.disconnect() };
  }, ids);
}

async function completeFixtureJob(
  electronApp: ElectronApplication,
  jobId: string
): Promise<string> {
  return electronApp.evaluate(({ app }, id: string) => {
    const runtimeProcess = process as typeof process & {
      getBuiltinModule(moduleId: string): unknown;
    };
    const moduleBuiltin = runtimeProcess.getBuiltinModule('module') as typeof import('node:module');
    const pathBuiltin = runtimeProcess.getBuiltinModule('path') as typeof import('node:path');
    const requireFromApp = moduleBuiltin.createRequire(
      pathBuiltin.join(app.getAppPath(), 'package.json')
    );
    const Database = requireFromApp('better-sqlite3') as typeof import('better-sqlite3');
    const db = new Database(pathBuiltin.join(app.getPath('userData'), 'dnaforge.db'));
    try {
      db.pragma('busy_timeout = 5000');
      const updated = db
        .prepare(
          `UPDATE compute_jobs
                SET state = 'completed', provider_state = 'Complete', next_poll_at = NULL,
                    updated_at = ?
              WHERE id = ? AND state = 'submitted'`
        )
        .run(Date.now(), id);
      if (updated.changes !== 1) {
        throw new Error(`Expected one submitted compute job, updated ${updated.changes}.`);
      }
      const row = db.prepare('SELECT state FROM compute_jobs WHERE id = ?').get(id) as
        | { state: string }
        | undefined;
      return row?.state ?? 'missing';
    } finally {
      db.close();
    }
  }, jobId);
}

async function seedHostedJobs(page: Page, workspaceRoot: string): Promise<SeededJobs> {
  return page.evaluate(
    async ({ root, provider, toolId, cancelRemoteId, importRemoteId, credential }) => {
      const connected = await window.electronAPI.compute.connect(provider, credential);
      if (!connected.ok) throw new Error(`Compute credential was not connected: ${connected.kind}`);
      const record = async (label: string, remoteId: string) => {
        const intent = await window.electronAPI.compute.recordJobIntent({
          provider,
          toolId,
          label,
          settings: { fixture: 'e2e-2925-jobs-actions', protein_sequence: 'A', remoteId },
          costEstimate: 0.25,
          costEstimateUnit: 'weighted_hours',
          workspaceRoot: root,
          termsSnapshot: {
            providerDisplayName: 'Tamarind',
            termsUrl: 'https://www.tamarind.bio/terms',
            disclosure: 'Acceptance-test job; the provider boundary is deterministic.',
          },
        });
        const submitted = await window.electronAPI.compute.markJobSubmitted(intent.id, remoteId);
        if (!submitted) throw new Error(`Compute job ${intent.id} disappeared before submission.`);
        return submitted.id;
      };
      return {
        cancelId: await record('Cancelable hosted prediction', cancelRemoteId),
        importId: await record('Completed hosted prediction', importRemoteId),
      };
    },
    {
      root: workspaceRoot,
      provider: PROVIDER,
      toolId: TOOL_ID,
      cancelRemoteId: CANCEL_REMOTE_ID,
      importRemoteId: IMPORT_REMOTE_ID,
      credential: TEST_CREDENTIAL,
    }
  );
}

async function installProviderBoundary(page: Page): Promise<void> {
  await page.evaluate(
    ({ provider, toolId, cancelRemoteId, importRemoteId, modelPdb }) => {
      type BoundaryWindow = Window & {
        __e2e2925ProviderRequests: ProviderRequest[];
      };
      const boundaryWindow = window as unknown as BoundaryWindow;
      const nativeFetch = window.fetch.bind(window);
      boundaryWindow.__e2e2925ProviderRequests = [];
      window.fetch = async (...args: Parameters<typeof fetch>): Promise<Response> => {
        const [input, init] = args;
        const url =
          typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
        const path = new URL(url).pathname;
        if (path !== `/compute/${provider}/cancel` && path !== `/compute/${provider}/result`) {
          return nativeFetch(...args);
        }
        const body =
          typeof init?.body === 'string' ? (JSON.parse(init.body) as Record<string, unknown>) : {};
        boundaryWindow.__e2e2925ProviderRequests.push({ path, body });
        const payload = path.endsWith('/cancel')
          ? {
              ref: { provider, remote_id: cancelRemoteId, tool_id: toolId },
              state: 'canceled',
              provider_state: 'Canceled by provider',
              progress_note: '',
              cost_amount: null,
              cost_unit: null,
              terminal: true,
            }
          : {
              ref: { provider, remote_id: importRemoteId, tool_id: toolId },
              output_kind: 'structure',
              files: [
                {
                  name: 'model.pdb',
                  media_type: 'chemical/x-pdb',
                  size_bytes: new TextEncoder().encode(modelPdb).byteLength,
                  content: modelPdb,
                  url: null,
                },
              ],
              metrics: { plddt: 88.5 },
              provenance: { fixture: 'e2e-2925-provider-boundary' },
            };
        return new Response(JSON.stringify(payload), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      };
    },
    {
      provider: PROVIDER,
      toolId: TOOL_ID,
      cancelRemoteId: CANCEL_REMOTE_ID,
      importRemoteId: IMPORT_REMOTE_ID,
      modelPdb: MODEL_PDB,
    }
  );
}

async function installNativeResultBoundary(app: ElectronApplication, page: Page) {
  const apiUrl = await getApiUrl(page);
  await app.evaluate(
    ({ app }, input) => {
      const builtins = process as typeof process & { getBuiltinModule(id: string): unknown };
      const module = builtins.getBuiltinModule('module') as typeof import('node:module');
      const path = builtins.getBuiltinModule('path') as typeof import('node:path');
      const require = module.createRequire(path.join(app.getAppPath(), 'package.json'));
      const { MockAgent, getGlobalDispatcher, setGlobalDispatcher } =
        require('undici') as typeof import('undici');
      const original = getGlobalDispatcher();
      const mock = new MockAgent();
      mock.disableNetConnect();
      mock.enableNetConnect((host) => /^(?:127\.0\.0\.1|localhost|\[::1\]):[0-9]+$/.test(host));
      let calls = 0;
      mock
        .get(new URL(input.apiUrl).origin)
        .intercept({ method: 'POST', path: `/compute/${input.provider}/verify` })
        .reply(200, { tool_count: 1 }, { headers: { 'content-type': 'application/json' } });
      mock
        .get(new URL(input.apiUrl).origin)
        .intercept({
          method: 'POST',
          path: `/compute/${input.provider}/result`,
          body: (body) => {
            const request = JSON.parse(String(body)) as { remote_id?: string; tool_id?: string };
            return request.remote_id === input.remoteId && request.tool_id === input.toolId;
          },
        })
        .reply(
          200,
          () => {
            calls += 1;
            return {
              ref: { provider: input.provider, remote_id: input.remoteId, tool_id: input.toolId },
              output_kind: 'structure',
              files: [
                {
                  name: 'model.pdb',
                  media_type: 'chemical/x-pdb',
                  size_bytes: Buffer.byteLength(input.model),
                  content: input.model,
                  url: null,
                },
              ],
              metrics: { plddt: 88.5 },
              provenance: { fixture: 'e2e-2925-provider-boundary' },
            };
          },
          { headers: { 'content-type': 'application/json' } }
        );
      setGlobalDispatcher(mock);
      (
        globalThis as unknown as {
          __nativeResultBoundary: { calls(): number; restore(): Promise<void> };
        }
      ).__nativeResultBoundary = {
        calls: () => calls,
        restore: async () => {
          setGlobalDispatcher(original);
          await mock.close();
        },
      };
    },
    { apiUrl, provider: PROVIDER, remoteId: IMPORT_REMOTE_ID, toolId: TOOL_ID, model: MODEL_PDB }
  );
}

async function readProviderRequests(page: Page): Promise<ProviderRequest[]> {
  return page.evaluate(
    () =>
      (
        window as unknown as {
          __e2e2925ProviderRequests?: ProviderRequest[];
        }
      ).__e2e2925ProviderRequests ?? []
  );
}

async function expectNativeHistoryCoverage(
  page: Page,
  compute: { activeIds: string[]; terminalIds: string[]; terminalCount: number },
  retainedNativeIds: readonly string[] = []
): Promise<string[]> {
  const jobs = page.getByTestId('jobs-sidebar');
  let observedNativeIds: string[] = [];
  await expect
    .poll(async () => {
      const other = await page.evaluate(async () => {
        const apiUrl = await window.electronAPI.config.getApiUrl();
        const read = async <T>(path: string): Promise<T> => {
          const response = await fetch(`${apiUrl.replace(/\/+$/, '')}${path}`);
          if (response.status !== 200) throw new Error(`Native Jobs read failed: ${path}`);
          return response.json() as Promise<T>;
        };
        const [managed, agent] = await Promise.all([
          read<OperationList>('/operations?limit=100'),
          read<AgentJobCollection>('/operations/agent-jobs?limit=200&offset=0'),
        ]);

        if (managed.next_offset != null || managed.total !== managed.operations.length) {
          throw new Error('Native managed-operation fixture history is incomplete');
        }
        if (!agent.history_complete || agent.job_count !== agent.jobs.length) {
          throw new Error('Native agent fixture history is incomplete');
        }
        const active = new Set(['queued', 'running', 'stopping']);
        const terminal = new Set(['succeeded', 'failed', 'canceled', 'interrupted']);
        if (
          agent.active_count !== agent.jobs.filter((row) => active.has(row.state)).length ||
          agent.terminal_count !== agent.jobs.filter((row) => terminal.has(row.state)).length
        ) {
          throw new Error('Native agent fixture coverage disagrees with its complete rows');
        }
        const rows = [
          ...managed.operations.map((row) => ({ id: row.id, state: row.state })),
          ...agent.jobs.map((row) => ({ id: `agent-action:${row.id}`, state: row.state })),
        ];
        const activeCount = rows.filter((row) => active.has(row.state)).length;
        const terminalCount = rows.filter((row) => terminal.has(row.state)).length;
        if (activeCount + terminalCount !== rows.length) {
          throw new Error('Native fixture contains an unrecognized job state');
        }
        return { ids: rows.map((row) => `job-row-${row.id}`), activeCount, terminalCount };
      });
      observedNativeIds = other.ids;
      const rendered = await jobs
        .locator('[data-testid^="job-row-"]')
        .evaluateAll((rows) => rows.map((row) => row.getAttribute('data-testid')!));
      const computePrefix = 'job-row-compute:';
      const renderedOther = rendered.filter((id) => !id.startsWith(computePrefix));
      const activeCount = compute.activeIds.length + other.activeCount;
      const activeText = activeCount
        ? `All ${activeCount} active ${activeCount === 1 ? 'job is' : 'jobs are'} shown. `
        : '';
      const expected = `${activeText}Showing ${compute.terminalIds.length + other.terminalCount} of ${compute.terminalCount + other.terminalCount} finished jobs.`;
      const paragraphs = (await jobs.locator('p').allTextContents()).map((text) =>
        text.replace(/\s+/g, ' ').trim()
      );
      return {
        computeIds: rendered
          .filter((id) => id.startsWith(computePrefix))
          .map((id) => id.slice(computePrefix.length))
          .sort(),
        nativeOwnerMismatch:
          JSON.stringify([...renderedOther].sort()) === JSON.stringify([...other.ids].sort())
            ? []
            : [{ expected: other.ids, actual: renderedOther }],
        missingRetainedNativeIds: retainedNativeIds.filter((id) => !other.ids.includes(id)),
        historyMismatch: paragraphs.includes(expected)
          ? []
          : [{ expected, actual: paragraphs.filter((text) => text.includes('finished jobs.')) }],
      };
    })
    .toEqual({
      computeIds: [...compute.activeIds, ...compute.terminalIds].sort(),
      nativeOwnerMismatch: [],
      missingRetainedNativeIds: [],
      historyMismatch: [],
    });
  return observedNativeIds;
}

test.describe('Jobs hosted-compute actions', () => {
  test('@tripwire retains old active work beyond 205 terminals, Settings and restart with native coverage', async ({
    electronApp,
    page,
    relaunchElectron,
  }, testInfo) => {
    test.setTimeout(2 * 60_000);
    const errors: string[] = [];
    page.on('pageerror', (error) => errors.push(error.message));
    const ids = await page.evaluate(async () => {
      const rows: string[] = [];
      for (let i = 0; i < 206; i++) {
        const row = await window.electronAPI.compute.recordJobIntent({
          provider: 'e2e3377-unregistered',
          toolId: 'synthetic-coverage',
          label: i === 0 ? 'Old active J3' : `Terminal J3 ${i}`,
          settings: { fixture: 'e2e-3377-coverage', index: i },
          costEstimate: null,
          costEstimateUnit: null,
          workspaceRoot: null,
          termsSnapshot: null,
        });
        rows.push(row.id);
      }
      return rows;
    });

    const independent = await electronApp.evaluate(({ app }, ids) => {
      const builtin = process as typeof process & { getBuiltinModule(id: string): unknown };
      const module = builtin.getBuiltinModule('module') as typeof import('node:module');
      const path = builtin.getBuiltinModule('path') as typeof import('node:path');
      const requireFromApp = module.createRequire(path.join(app.getAppPath(), 'package.json'));
      const Database = requireFromApp('better-sqlite3') as typeof import('better-sqlite3');
      const db = new Database(path.join(app.getPath('userData'), 'dnaforge.db'));
      try {
        db.pragma('busy_timeout = 5000');
        const update = db.prepare(
          'UPDATE compute_jobs SET state = ?, created_at = ?, updated_at = ?, next_poll_at = NULL WHERE id = ?'
        );
        const start = Date.now() - 1_000_000;
        db.transaction(() =>
          ids.forEach((id, index) => {
            const changes = update.run(
              index === 0 ? 'running' : 'completed',
              start + index,
              start + index,
              id
            ).changes;
            if (changes !== 1) throw new Error('Synthetic coverage row missing');
          })
        )();
        return {
          total: (db.prepare('SELECT COUNT(*) AS n FROM compute_jobs').get() as { n: number }).n,
          active: (
            db
              .prepare(
                "SELECT COUNT(*) AS n FROM compute_jobs WHERE state IN ('intent','submitted','queued','running')"
              )
              .get() as { n: number }
          ).n,
          terminal: (
            db
              .prepare(
                "SELECT COUNT(*) AS n FROM compute_jobs WHERE state IN ('completed','failed','canceled','imported')"
              )
              .get() as { n: number }
          ).n,
          terminalIds: (
            db
              .prepare(
                "SELECT id FROM compute_jobs WHERE state = 'completed' ORDER BY created_at DESC, id DESC LIMIT 200"
              )
              .all() as Array<{ id: string }>
          ).map((row) => row.id),
        };
      } finally {
        db.close();
      }
    }, ids);
    expect(independent).toMatchObject({ total: 206, active: 1, terminal: 205 });
    expect(independent.terminalIds).toHaveLength(200);
    const receipt = await page.evaluate(() =>
      window.electronAPI.compute.listJobsSnapshot({ historyLimit: 200 })
    );
    expect(receipt).toMatchObject({
      jobCount: independent.total,
      activeCount: independent.active,
      terminalCount: independent.terminal,
      activeComplete: true,
      historyComplete: false,
    });
    expect(receipt.jobs.filter((row) => row.state === 'completed').map((row) => row.id)).toEqual(
      independent.terminalIds
    );
    expect(receipt.jobs.find((row) => row.id === ids[0])?.state).toBe('running');
    const small = await page.evaluate(() =>
      window.electronAPI.compute.listJobsSnapshot({ historyLimit: 1 })
    );
    expect(small.jobs.map((row) => row.id)).toEqual([ids[205], ids[0]]);
    expect(small).toMatchObject({ activeCount: 1, terminalCount: 205, historyComplete: false });

    await page.getByTestId('jobs-button').click();
    let jobs = page.getByTestId('jobs-sidebar');
    await expect(jobs.getByTestId(`job-row-compute:${ids[0]}`)).toBeVisible({ timeout: 15_000 });
    await expect(jobs.getByText('Recent history is limited.', { exact: true })).toBeVisible();
    const receiptPath = testInfo.outputPath('native-coverage-recorded-run.json');
    writeFileSync(receiptPath, JSON.stringify(await recordedAnnotationReceipt()));
    await electronApp.evaluate(({ dialog }, selected) => {
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [selected] });
    }, receiptPath);
    const imported = page.waitForResponse(
      (response) =>
        response.request().method() === 'POST' &&
        new URL(response.url()).pathname === '/operations/annotation/import-recorded'
    );
    await jobs.getByRole('button', { name: /Record completed run/ }).click();
    const response = await imported;
    expect(response.status()).toBe(200);
    const managedOperation = await response.json();
    expect(managedOperation).toMatchObject({
      id: expect.any(String),
      origin: 'recorded',
      state: 'succeeded',
      channel: 'desktop_ui',
      started_at: null,
    });
    await expect(jobs.getByTestId(`job-row-${managedOperation.id}`)).toBeVisible();
    const retainedCompute = {
      activeIds: [ids[0]],
      terminalIds: independent.terminalIds,
      terminalCount: independent.terminal,
    };
    const retainedNativeIds = await expectNativeHistoryCoverage(page, retainedCompute);

    await expect(
      jobs
        .getByTestId(`job-row-compute:${ids[0]}`)
        .getByRole('button', { name: 'Stop', exact: true })
    ).toHaveCount(0);
    await expect(jobs.getByTestId(`job-row-compute:${ids[1]}`)).toHaveCount(0);
    await page.getByTestId('settings-button').click();
    await page.getByTestId('settings-nav-integrations').click();
    const settings = page.getByTestId('compute-jobs-panel');
    await expect(settings).toBeVisible();
    await expect(settings.locator('li[data-testid^="compute-job-"]')).toHaveCount(50);
    await page.getByTestId('files-button').click();
    if (!(await jobs.isVisible())) await page.getByTestId('jobs-button').click();
    await expect(jobs.getByTestId(`job-row-compute:${ids[0]}`)).toBeVisible();
    await expectNativeHistoryCoverage(page, retainedCompute, retainedNativeIds);

    page = await relaunchElectron();
    page.on('pageerror', (error) => errors.push(error.message));
    jobs = page.getByTestId('jobs-sidebar');
    if (!(await jobs.isVisible())) await page.getByTestId('jobs-button').click();
    await expect(jobs.getByTestId(`job-row-compute:${ids[0]}`)).toBeVisible({ timeout: 15_000 });
    const afterRestart = await page.evaluate(() => window.electronAPI.compute.listJobsSnapshot());
    expect(afterRestart).toMatchObject({
      jobCount: 206,
      activeCount: 1,
      terminalCount: 205,
      historyComplete: false,
    });
    expect(
      afterRestart.jobs.filter((row) => row.state === 'completed').map((row) => row.id)
    ).toEqual(independent.terminalIds);
    await expectNativeHistoryCoverage(page, retainedCompute, retainedNativeIds);

    await page.evaluate(
      (id) => window.electronAPI.compute.markJobCanceled(id, 'Synthetic terminal transition'),
      ids[0]
    );
    await expect(jobs.getByTestId(`job-row-compute:${ids[0]}`)).toHaveCount(0, { timeout: 15_000 });
    const afterWrite = await page.evaluate(() => window.electronAPI.compute.listJobsSnapshot());
    expect(afterWrite).toMatchObject({
      jobCount: 206,
      activeCount: 0,
      terminalCount: 206,
      historyComplete: false,
    });
    expect(afterWrite.jobs.map((row) => row.id)).toEqual(independent.terminalIds);
    await expectNativeHistoryCoverage(
      page,
      { ...retainedCompute, activeIds: [], terminalCount: 206 },
      retainedNativeIds
    );
    expect(errors).toEqual([]);
  });

  test('@tripwire stops, imports, and reopens hosted work from Jobs', async ({
    electronApp,
    page,
    workspace,
  }) => {
    test.setTimeout(2 * 60_000);
    const pageErrors: string[] = [];
    const consoleErrors: string[] = [];
    const failedComputeResponses: string[] = [];
    page.on('pageerror', (error) => pageErrors.push(error.message));
    page.on('console', (message) => {
      if (message.type() === 'error') consoleErrors.push(message.text());
    });
    page.on('response', (response) => {
      const path = new URL(response.url()).pathname;
      if (path.includes('/compute/') && response.status() >= 400) {
        failedComputeResponses.push(`${response.status()} ${path}`);
      }
    });
    await j1Enable(page);
    const j1After = j1Collector.cursor();
    const j1TrafficAfter = j1Collector.trafficCursor();
    await installProviderBoundary(page);
    await installNativeResultBoundary(electronApp, page);

    const seeded = await seedHostedJobs(page, workspace.dir);
    expect(await completeFixtureJob(electronApp, seeded.importId)).toBe('completed');

    await page.getByTestId('jobs-button').click();
    const jobs = page.getByTestId('jobs-sidebar');
    await expect(jobs).toBeVisible();
    const cancelRow = jobs
      .locator('[data-testid^="job-row-"]')
      .filter({ hasText: 'Cancelable hosted prediction' });
    const importRow = jobs
      .locator('[data-testid^="job-row-"]')
      .filter({ hasText: 'Completed hosted prediction' });
    await expect(cancelRow).toHaveCount(1);
    await expect(importRow).toHaveCount(1);

    await holdJ2ComputeRead(electronApp, seeded);
    try {
      await expect
        .poll(async () => (await j2ComputeState(electronApp)).captured, { timeout: 15_000 })
        .toBe(true);
      const capturedStates = (await j2ComputeState(electronApp)).capturedStates;
      expect(capturedStates).toContain('completed');
      expect(
        capturedStates.some((state) => ['submitted', 'queued', 'running'].includes(state))
      ).toBe(true);

      await cancelRow.getByRole('button', { name: 'Stop', exact: true }).click();
      const stopDialog = page.getByRole('alertdialog', { name: 'Stop hosted compute job?' });
      await expect(stopDialog).toContainText('may still be billed');

      await stopDialog.getByRole('button', { name: 'Keep running', exact: true }).click();
      const declined = await j1Event('stop', 'request', 'confirmation_cancelled', j1After);
      expect(await readProviderRequests(page)).toEqual([]);
      const stillRunning = await page.evaluate(
        (id) =>
          window.electronAPI.compute
            .listJobs({ limit: 200 })
            .then((rows) => rows.find((row) => row.id === id)),
        seeded.cancelId
      );
      expect(['submitted', 'queued', 'running']).toContain(stillRunning?.state);
      j1Once(j1After, declined.properties?.operation_id);
      await cancelRow.getByRole('button', { name: 'Stop', exact: true }).click();
      await expect(stopDialog).toBeVisible();
      await stopDialog.getByRole('button', { name: 'Stop job', exact: true }).click();
      const stopOutcome = page.locator(
        '[data-testid="toast-success"], [data-testid="toast-error"]'
      );
      await expect(stopOutcome).toBeVisible();
      await expect(stopOutcome).toContainText('Hosted compute job stopped.');
      await expect(cancelRow).toContainText('Cancelled');
      await expect(cancelRow.getByRole('button', { name: 'Stop', exact: true })).toHaveCount(0);

      await importRow.getByRole('button', { name: 'Import result', exact: true }).click();
      await expect(importRow.getByRole('button', { name: 'Open result', exact: true })).toBeVisible(
        {
          timeout: 30_000,
        }
      );
      await expect(
        importRow.getByRole('button', { name: 'Import result', exact: true })
      ).toHaveCount(0);
      const structure = page
        .getByTestId(/^tab-content-container-(?:structure-view|molecular-document):/)
        .first();
      await expect(structure).toBeVisible({ timeout: 60_000 });
      await expect(page.locator('.molstar-viewer-container canvas:visible').first()).toBeVisible({
        timeout: 60_000,
      });
      await expect(page.getByTestId('structure-file-error')).toHaveCount(0);

      const modelPath = join(workspace.dir, 'Completed hosted prediction.dnaforge-molecular.json');
      expect(existsSync(join(workspace.dir, 'compute'))).toBe(false);
      const view = JSON.parse(readFileSync(modelPath, 'utf8')) as {
        currentReferenceId: string;
        coordinateAssets: Record<string, string>;
        history: Array<{ referenceId: string; snapshot: { coordinates: { sha256: string } } }>;
      };
      const current = view.history.find((entry) => entry.referenceId === view.currentReferenceId);
      expect(view.coordinateAssets[current?.snapshot.coordinates.sha256 ?? '']).toBe(MODEL_PDB);

      await electronApp.evaluate(() =>
        (
          globalThis as unknown as { __e2e3377ComputeRead?: J2ComputeRead }
        ).__e2e3377ComputeRead?.armAfterAck()
      );
      await expect
        .poll(async () => (await j2ComputeState(electronApp)).newerAcknowledged, {
          timeout: 15_000,
        })
        .toBe(true);
      await armJ2ComputeRegressionObserver(page, seeded);
      await releaseJ2ComputeRead(electronApp);
      await expect.poll(async () => (await j2ComputeState(electronApp)).pending).toBe(0);

      await page.evaluate(async () => {
        await window.electronAPI.compute.listJobsSnapshot({ historyLimit: 200 });
        await new Promise<void>((yes) => requestAnimationFrame(() => yes()));
      });

      const structureTab = page.locator('[role="tab"][data-tab-type="structure"]').first();
      const structureTabId = (await structureTab.getAttribute('data-tab-id')) ?? '';
      expect(structureTabId).not.toBe('');
      await page.getByTestId(`tab-close-${structureTabId}`).click();
      await expect(page.getByTestId(`tab-${structureTabId}`)).toHaveCount(0);
      await importRow.getByRole('button', { name: 'Open result', exact: true }).click();
      await expect(
        page.getByTestId(/^tab-content-container-(?:structure-view|molecular-document):/).first()
      ).toBeVisible({
        timeout: 60_000,
      });
      await expect(page.getByTestId('structure-file-error')).toHaveCount(0);

      const persisted = await page.evaluate(async ({ cancelId, importId }) => {
        const rows = await window.electronAPI.compute.listJobs({ limit: 200 });
        return rows.filter((row) => row.id === cancelId || row.id === importId);
      }, seeded);
      expect(persisted).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ id: seeded.cancelId, state: 'canceled' }),
          expect.objectContaining({
            id: seeded.importId,
            state: 'imported',
            importedPaths: [modelPath],
          }),
        ])
      );
      expect(await readProviderRequests(page)).toEqual([
        {
          path: `/compute/${PROVIDER}/cancel`,
          body: expect.objectContaining({
            remote_id: CANCEL_REMOTE_ID,
            tool_id: TOOL_ID,
            granted_capabilities: ['external-compute:manage'],
          }),
        },
        {
          path: `/compute/${PROVIDER}/result`,
          body: expect.objectContaining({
            remote_id: IMPORT_REMOTE_ID,
            tool_id: TOOL_ID,
            granted_capabilities: expect.arrayContaining(['external-compute:submit']),
          }),
        },
      ]);
      const stopAck = await j1Event('stop', 'request', 'stop_accepted', j1After);
      expect(stopAck.properties).toMatchObject({
        jobs_authority: 'owner_ack',
        jobs_owner: 'hosted-compute',
        jobs_context_basis: 'intent_snapshot',
      });
      const stopRecord = await j1Event(
        'stop',
        'record',
        'terminal_cancelled',
        j1After,
        stopAck.properties?.operation_id
      );
      expect(stopRecord.properties).toMatchObject({
        jobs_authority: 'owner_record',
        jobs_freshness: 'current',
        jobs_execution_state: 'cancelled',
        jobs_context_basis: 'record_observation',
      });
      const imported = await j1Event('import', 'request', 'import_returned_true', j1After);
      const opened = await j1Event('open', 'request', 'open_presented', j1After);
      expect(imported.properties?.jobs_authority).toBe('adapter_return');
      expect(opened.properties?.jobs_authority).toBe('presenter_return');
      for (const event of [stopAck, imported, opened])
        j1Once(j1After, event.properties?.operation_id);

      expect(
        j1Collector.findLeaks(
          [
            seeded.cancelId,
            seeded.importId,
            CANCEL_REMOTE_ID,
            IMPORT_REMOTE_ID,
            TEST_CREDENTIAL,
            workspace.dir,
            modelPath,
            MODEL_PDB,
          ],
          { after: j1After, trafficAfter: j1TrafficAfter }
        )
      ).toEqual([]);
      expect(
        await electronApp.evaluate(() =>
          (
            globalThis as unknown as { __nativeResultBoundary: { calls(): number } }
          ).__nativeResultBoundary.calls()
        )
      ).toBe(1);
      expect(failedComputeResponses).toEqual([]);
      expect(pageErrors).toEqual([]);
      expect(consoleErrors).toEqual([]);
      expect(
        await page.evaluate(
          () =>
            (
              window as unknown as {
                __e2e3377ComputeRegression?: {
                  flags: { stopReturned: boolean; importReturned: boolean };
                };
              }
            ).__e2e3377ComputeRegression?.flags
        )
      ).toEqual({ stopReturned: false, importReturned: false });
    } finally {
      await restoreJ2ComputeRead(electronApp);
      await electronApp.evaluate(() =>
        (
          globalThis as unknown as { __nativeResultBoundary?: { restore(): Promise<void> } }
        ).__nativeResultBoundary?.restore()
      );
      await page.evaluate(() => {
        const app = window as unknown as { __e2e3377ComputeRegression?: { stop: () => void } };
        app.__e2e3377ComputeRegression?.stop();
        delete app.__e2e3377ComputeRegression;
      });
    }
  });
});
