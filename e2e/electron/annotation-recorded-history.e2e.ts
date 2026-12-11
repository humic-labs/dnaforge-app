// @electron-lane linux
import { test, expect } from './electron-fixtures';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { createJobTelemetry, enableJobTelemetry } from './helpers/job-telemetry';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { createElectronMcpStdioTransport } from './helpers/mcp-stdio-launch';
import { recordedAnnotationReceipt } from './helpers/annotation-recorded-receipt';
import type { InstalledMainTestGlobals } from '../../apps/desktop/src/main/test-bridge';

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
              globalThis as unknown as InstalledMainTestGlobals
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

const jobsTelemetry = createJobTelemetry();
test.beforeAll(jobsTelemetry.start);
test.afterAll(jobsTelemetry.stop);

test('J1 records history, declines Release, then releases retained output with durable history', async ({
  page,
  electronApp,
  workspace,
  relaunchElectron,
}, testInfo) => {
  test.setTimeout(120_000);
  await enableJobTelemetry(page);
  const after = jobsTelemetry.collector.cursor();
  const trafficAfter = jobsTelemetry.collector.trafficCursor();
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
  const declined = await jobsTelemetry.waitForEvent(
    'release',
    'request',
    'confirmation_cancelled',
    after
  );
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
  const added = await jobsTelemetry.waitForEvent(
    'record_completed',
    'request',
    'recorded_history_added',
    after
  );
  const releaseEvent = await jobsTelemetry.waitForEvent(
    'release',
    'request',
    'release_returned',
    after
  );
  const historyEvent = await jobsTelemetry.waitForEvent(
    'history',
    'request',
    'history_returned',
    after
  );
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
    jobsTelemetry.expectOnce(after, event.properties?.operation_id);
  expect(
    jobsTelemetry.collector.findLeaks(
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
  await enableJobTelemetry(page);
  if (!(await page.getByTestId('jobs-sidebar').isVisible()))
    await page.getByTestId('jobs-button').click();
  row = page.getByTestId(`job-row-${operation.id}`);
  await expect(row).toBeVisible({ timeout: 30_000 });
  const restartedHistoryAfter = jobsTelemetry.collector.cursor();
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

  await jobsTelemetry.collector.waitForAcceptedEvent(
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
    jobsTelemetry.collector.findLeaks(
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
