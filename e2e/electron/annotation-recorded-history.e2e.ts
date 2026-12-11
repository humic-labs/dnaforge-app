// @electron-lane linux
import type { InstalledRendererTestWindow } from '../../apps/desktop/src/test/renderer-test-bridge';
import { test, expect } from './electron-fixtures';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { Page } from '@playwright/test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { createElectronMcpStdioTransport } from './helpers/mcp-stdio-launch';
import { recordedAnnotationReceipt } from './helpers/annotation-recorded-receipt';

test('a receipt adds reported Jobs history without analysis or document edits', async ({
  page,
  electronApp,
  workspace,
}, testInfo) => {
  test.setTimeout(120_000);
  const receipt = await recordedAnnotationReceipt();
  const path = testInfo.outputPath('external-run-receipt.json');
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, JSON.stringify(receipt));
  const sourceBefore = readFileSync(workspace.gbFile, 'utf8');
  await electronApp.evaluate(({ dialog }, selected) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [selected] });
  }, path);
  const scientificSubmissions: string[] = [];
  page.on('request', (request) => {
    const path = new URL(request.url()).pathname;
    if (request.method() === 'POST' && ['/annotation', '/operations/annotation'].includes(path))
      scientificSubmissions.push(path);
  });
  await page.getByTestId('jobs-button').click();
  const responsePromise = page.waitForResponse(
    (response) =>
      response.request().method() === 'POST' &&
      new URL(response.url()).pathname === '/operations/annotation/import-recorded'
  );
  await page.getByRole('button', { name: /Record completed run/ }).click();
  const response = await responsePromise;
  expect(response.status()).toBe(200);
  const operation = await response.json();
  expect(operation.origin).toBe('recorded');
  expect(operation.channel).toBe('desktop_ui');
  expect(operation.started_at).toBeNull();
  expect(operation.provenance.reported_run_id).toBe(receipt.run_id);
  expect(operation.provenance.resources.custom).toBeNull();
  const row = page.getByTestId(`job-row-${operation.id}`);
  await expect(row).toBeVisible();
  await expect(row.getByText(/Imported by/)).toBeVisible();
  await expect(row.locator('button[aria-expanded]')).toContainText('outside-pipeline-sample');
  await row.locator('button[aria-expanded]').click();
  await expect(row.getByText('Recorded history', { exact: true })).toBeVisible();
  const technical = row.locator('summary', { hasText: 'Technical details' });
  await technical.click();
  const reportedInput = row
    .getByText('Reported input', { exact: true })
    .locator('..')
    .locator('dd');
  await expect(reportedInput).toBeVisible();
  await expect(reportedInput).toContainText('outside-pipeline-sample');
  await technical.press('Enter');
  await expect(row.getByRole('button', { name: 'Stop', exact: true })).toHaveCount(0);
  await expect(row.getByRole('button', { name: 'Open result', exact: true })).toHaveCount(0);
  await expect(row.getByRole('button', { name: 'Refresh history', exact: true })).toBeEnabled();
  await expect(row.locator('ol')).toContainText('Human');
  await expect(row.locator('ol')).not.toContainText('Release result');
  await expect
    .poll(
      () =>
        electronApp.evaluate(
          () =>
            (
              globalThis as unknown as {
                __waypointTest: { getSidecarSessionState(): { state: string } };
              }
            ).__waypointTest.getSidecarSessionState().state
        ),
      { timeout: 45_000 }
    )
    .toBe('ready');
  const client = new Client({ name: 'e2e2728-job-history-proof', version: '0.0.0' });
  await client.connect(await createElectronMcpStdioTransport(page));
  try {
    const released = await client.callTool({
      name: 'operations.release_result',
      arguments: { operation_id: operation.id },
    });
    expect(released.isError, JSON.stringify(released)).not.toBe(true);
    expect(released.structuredContent).toMatchObject({ disposition: 'released' });
    const historyResponsePromise = page.waitForResponse(
      (response) =>
        response.request().method() === 'GET' &&
        new URL(response.url()).pathname === `/operations/${operation.id}/actions`
    );
    await row.getByRole('button', { name: 'Refresh history', exact: true }).click();
    const historyResponse = await historyResponsePromise;
    expect(historyResponse.status()).toBe(200);
    const history = await historyResponse.json();
    const releaseAction = history.actions.find(
      (action: { action: string }) => action.action === 'release_result'
    );
    expect(releaseAction).toMatchObject({
      actor_kind: 'agent',
      channel: 'agent',
      outcome: 'released',
    });
    const releaseEntry = row.locator('ol li').filter({ hasText: 'Release result' });
    await expect(releaseEntry).toContainText('Released');
    await expect(releaseEntry).toContainText(`Agent ${releaseAction.actor_id}`);
    await expect(row.locator('ol')).toContainText('Human');
  } finally {
    await client.close();
  }
  expect(readFileSync(workspace.gbFile, 'utf8')).toBe(sourceBefore);
  expect(scientificSubmissions).toEqual([]);
});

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

test('J1 records history, declines Release, then releases retained output with durable history', async ({
  page,
  electronApp,
  workspace,
  relaunchElectron,
}, testInfo) => {
  test.setTimeout(120_000);
  await j1Enable(page);
  const after = j1Collector.cursor();
  const trafficAfter = j1Collector.trafficCursor();
  const receipt = await recordedAnnotationReceipt();
  const path = testInfo.outputPath('J1-private-recorded-receipt.json');
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, JSON.stringify(receipt));
  const sourceBefore = readFileSync(workspace.gbFile, 'utf8');
  await electronApp.evaluate(({ dialog }, selected) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [selected] });
  }, path);
  const scientificSubmissions: string[] = [];
  const releaseRequests: string[] = [];
  page.on('request', (request) => {
    const path = new URL(request.url()).pathname;
    if (request.method() === 'POST' && ['/annotation', '/operations/annotation'].includes(path))
      scientificSubmissions.push(path);
    if (request.method() === 'POST' && path.endsWith('/release-result')) releaseRequests.push(path);
  });
  await page.getByTestId('jobs-button').click();
  const record = page.getByRole('button', { name: /Record completed run/ });
  await expect(record).toBeEnabled();
  const imported = page.waitForResponse(
    (response) =>
      response.request().method() === 'POST' &&
      new URL(response.url()).pathname === '/operations/annotation/import-recorded'
  );
  await record.click();
  const response = await imported;
  expect(response.status()).toBe(200);
  const operation = await response.json();
  expect(operation).toMatchObject({
    origin: 'recorded',
    state: 'succeeded',
    started_at: null,
    result_status: 'available',
    channel: 'desktop_ui',
  });
  let row = page.getByTestId(`job-row-${operation.id}`);
  await expect(row).toBeVisible();
  const historyPath = `/operations/${operation.id}/actions`;
  const initialHistoryResponse = page.waitForResponse(
    (value) => value.request().method() === 'GET' && new URL(value.url()).pathname === historyPath
  );
  await row.locator('button[aria-expanded]').click();
  const initialHistory = await (await initialHistoryResponse).json();
  expect(initialHistory.actions).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        action: 'import_recorded',
        actor_kind: 'human',
        channel: 'desktop_ui',
        outcome: 'imported',
      }),
    ])
  );
  await expect(row.getByText('Recorded history', { exact: true })).toBeVisible();
  await expect(row.getByRole('button', { name: 'Stop', exact: true })).toHaveCount(0);
  await expect(row.getByRole('button', { name: 'Open result', exact: true })).toHaveCount(0);
  await row.getByRole('button', { name: 'Release result', exact: true }).click();
  const dialog = page.getByRole('alertdialog', { name: 'Release retained result?' });
  await expect(dialog).toContainText('execution history');
  await dialog.getByRole('button', { name: 'Keep result', exact: true }).click();
  const declined = await j1Event('release', 'request', 'confirmation_cancelled', after);
  expect(releaseRequests).toEqual([]);
  const afterDecline = page.waitForResponse(
    (value) => value.request().method() === 'GET' && new URL(value.url()).pathname === historyPath
  );
  await row.getByRole('button', { name: 'Refresh history', exact: true }).click();
  expect((await (await afterDecline).json()).actions).toEqual(initialHistory.actions);
  await expect(row.getByRole('button', { name: 'Release result', exact: true })).toBeVisible();
  expect(readFileSync(workspace.gbFile, 'utf8')).toBe(sourceBefore);

  await row.getByRole('button', { name: 'Release result', exact: true }).click();
  const releaseResponse = page.waitForResponse(
    (value) =>
      value.request().method() === 'POST' &&
      new URL(value.url()).pathname === `/operations/${operation.id}/release-result`
  );
  await dialog.getByRole('button', { name: 'Release result', exact: true }).click();
  const releasedResponse = await releaseResponse;
  expect(releasedResponse.status()).toBe(200);
  const released = await releasedResponse.json();
  expect(released).toMatchObject({
    disposition: 'released',
    snapshot: {
      id: operation.id,
      origin: 'recorded',
      state: 'succeeded',
      result_status: 'released',
    },
  });
  expect(releaseRequests).toEqual([`/operations/${operation.id}/release-result`]);
  await expect(row).toContainText('Released');
  await expect(row.getByRole('button', { name: 'Release result', exact: true })).toHaveCount(0);
  const updatedHistory = page.waitForResponse(
    (value) => value.request().method() === 'GET' && new URL(value.url()).pathname === historyPath
  );
  await row.getByRole('button', { name: 'Refresh history', exact: true }).click();
  const history = await (await updatedHistory).json();
  for (const action of initialHistory.actions) expect(history.actions).toContainEqual(action);
  expect(history.actions).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        action: 'release_result',
        actor_kind: 'human',
        channel: 'desktop_ui',
        outcome: 'released',
      }),
    ])
  );
  await expect(row.locator('ol')).toContainText('Release result');
  await expect(row.locator('ol')).toContainText('Human');
  expect(scientificSubmissions).toEqual([]);
  expect(readFileSync(workspace.gbFile, 'utf8')).toBe(sourceBefore);
  const added = await j1Event('record_completed', 'request', 'recorded_history_added', after);
  const releaseEvent = await j1Event('release', 'request', 'release_returned', after);
  const historyEvent = await j1Event('history', 'request', 'history_returned', after);
  expect(added.properties).toMatchObject({
    jobs_origin: 'recorded',
    jobs_execution_mode: 'recorded',
    jobs_authority: 'owner_ack',
  });
  expect(releaseEvent.properties).toMatchObject({
    jobs_origin: 'recorded',
    jobs_result_availability: 'released',
    jobs_authority: 'owner_ack',
  });
  expect(historyEvent.properties?.jobs_authority).toBe('owner_history_return');
  for (const event of [declined, added, releaseEvent, historyEvent])
    j1Once(after, event.properties?.operation_id);
  expect(
    j1Collector.findLeaks(
      [
        operation.id,
        receipt.run_id,
        receipt.input.path,
        receipt.input.sequence_id,
        receipt.input.revision,
        path,
        workspace.dir,
        workspace.gbFile,
      ],
      { after, trafficAfter }
    )
  ).toEqual([]);

  page = await relaunchElectron();
  await j1Enable(page);
  if (!(await page.getByTestId('jobs-sidebar').isVisible()))
    await page.getByTestId('jobs-button').click();
  row = page.getByTestId(`job-row-${operation.id}`);
  await expect(row).toBeVisible({ timeout: 30_000 });
  const restartedHistoryAfter = j1Collector.cursor();
  const restartedHistoryNotBefore = await page.evaluate(() => Date.now());
  const reopenedHistory = page.waitForResponse(
    (value) => value.request().method() === 'GET' && new URL(value.url()).pathname === historyPath
  );
  await row.locator('button[aria-expanded]').click();
  const retained = await (await reopenedHistory).json();
  await expect(row).toContainText('Released');
  await expect(row.getByRole('button', { name: 'Stop', exact: true })).toHaveCount(0);
  await expect(row.getByRole('button', { name: 'Open result', exact: true })).toHaveCount(0);
  await expect(row.getByRole('button', { name: 'Release result', exact: true })).toHaveCount(0);
  expect(retained.actions).toEqual(history.actions);
  expect(readFileSync(workspace.gbFile, 'utf8')).toBe(sourceBefore);

  await j1Collector.waitForAcceptedEvent(
    (event) =>
      event.event === 'job_management_observed' &&
      event.properties?.jobs_action === 'history' &&
      event.properties?.jobs_stage === 'request' &&
      event.properties?.jobs_result === 'history_returned' &&
      event.properties?.jobs_authority === 'owner_history_return' &&
      typeof event.properties?.occurred_at_ms === 'number' &&
      event.properties.occurred_at_ms >= restartedHistoryNotBefore,
    { after: restartedHistoryAfter, timeoutMs: 15_000 }
  );
  expect(
    j1Collector.findLeaks(
      [
        operation.id,
        receipt.run_id,
        receipt.input.path,
        receipt.input.sequence_id,
        receipt.input.revision,
        path,
        workspace.dir,
        workspace.gbFile,
      ],
      { after, trafficAfter }
    )
  ).toEqual([]);
});
