import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { expect, type Page, type TestInfo } from '@playwright/test';

type JobEvent = { event: string; properties?: Record<string, unknown> };
interface JobEventCollector {
  url: string;
  cursor(): number;
  trafficCursor(): number;
  eventsSince(after?: number): JobEvent[];
  waitForAcceptedEvent(
    predicate: (row: JobEvent) => boolean,
    options?: { after?: number; timeoutMs?: number }
  ): Promise<JobEvent>;
  findLeaks(values: string[], options?: { after?: number; trafficAfter?: number }): unknown[];
  close(): Promise<void>;
}

export async function enableJobTelemetry(page: Page) {
  expect(
    await page.evaluate(() =>
      (
        window as unknown as { __test: { setAnalyticsConsent(value: boolean): Promise<boolean> } }
      ).__test.setAnalyticsConsent(true)
    )
  ).toBe(true);
}

export function createJobTelemetry() {
  let collector: JobEventCollector;
  let previousEnv: Record<string, string | undefined>;
  // eslint-disable-next-line no-empty-pattern -- Playwright requires fixture destructuring.
  async function start({}: object, info: TestInfo) {
    const ingestionLedger = info.outputPath('posthog-ingestion.jsonl');
    writeFileSync(ingestionLedger, '', { mode: 0o600 });
    const load = new Function('url', 'return import(url)') as (url: string) => Promise<{
      startPostHogTestCollector(options: {
        apiKey: string;
        allowedOrigin: string;
        ledgerPath: string;
      }): Promise<JobEventCollector>;
    }>;
    const module = await load(
      pathToFileURL(join(__dirname, '../../../tools/devops/analytics/posthog-test-collector.mjs'))
        .href
    );
    const apiKey = ['phc', 'e2e3377', 'jobs', 'management'].join('_');
    collector = await module.startPostHogTestCollector({
      apiKey,
      allowedOrigin: 'file://',
      ledgerPath: ingestionLedger,
    });
    const env = {
      POSTHOG_API_KEY: apiKey,
      POSTHOG_HOST: collector.url,
      DNAFORGE_TELEMETRY_CANARY_ID: '33770000-0000-4000-8000-000000000059',
    };
    previousEnv = Object.fromEntries(Object.keys(env).map((key) => [key, process.env[key]]));
    Object.assign(process.env, env);
  }

  async function stop() {
    for (const [key, value] of Object.entries(previousEnv ?? {})) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    await collector?.close();
  }

  async function waitForEvent(
    action: string,
    stage: string,
    result: string,
    after: number,
    operationId?: unknown
  ) {
    return collector.waitForAcceptedEvent(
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
    const rows = collector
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

  return {
    start,
    stop,
    waitForEvent,
    expectOnce,
    get collector() {
      return collector;
    },
  };
}
