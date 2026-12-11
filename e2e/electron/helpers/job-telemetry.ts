import type { InstalledRendererTestWindow } from '../../../apps/desktop/src/test/renderer-test-bridge';
import { expect, type Page } from '@playwright/test';
import { createSuiteTelemetry } from './suite-telemetry';

export async function enableJobTelemetry(page: Page) {
  expect(
    await page.evaluate(() =>
      (window as unknown as InstalledRendererTestWindow).__test.setAnalyticsConsent(true)
    )
  ).toBe(true);
}

export function createJobTelemetry() {
  const fixture = createSuiteTelemetry(
    ['phc', 'e2e3377', 'jobs', 'management'].join('_'),
    '33770000-0000-4000-8000-000000000059'
  );

  async function waitForEvent(
    action: string,
    stage: string,
    result: string,
    after: number,
    operationId?: unknown
  ) {
    return fixture.collector.waitForAcceptedEvent(
      (row) =>
        row.event === 'job_management_observed' &&
        row.properties?.jobs_action === action &&
        row.properties?.jobs_stage === stage &&
        row.properties?.jobs_result === result &&
        (operationId === undefined || row.properties?.operation_id === operationId),
      { after, timeoutMs: 15_000 }
    );
  }

  function expectOnce(after: number, operationId: unknown) {
    const rows = fixture.collector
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

  return Object.assign(fixture, { waitForEvent, expectOnce });
}