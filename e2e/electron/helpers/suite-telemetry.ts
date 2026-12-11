import { loadPostHogTestCollector } from './load-posthog-test-collector';
import { writeFileSync } from 'node:fs';
import type { TestInfo } from '@playwright/test';

type TelemetryEvent = { event: string; properties?: Record<string, unknown> };
interface SuiteCollector {
  url: string;
  cursor(): number;
  trafficCursor(): number;
  eventsSince(after?: number): TelemetryEvent[];
  waitForAcceptedEvent(
    predicate: (row: TelemetryEvent) => boolean,
    options?: { after?: number; timeoutMs?: number }
  ): Promise<TelemetryEvent>;
  findLeaks(values: string[], options?: { after?: number; trafficAfter?: number }): unknown[];
  close(): Promise<void>;
}

export function createSuiteTelemetry(apiKey: string, canaryId: string) {
  let collector: SuiteCollector;
  let previousEnv: Record<string, string | undefined>;
  // eslint-disable-next-line no-empty-pattern -- Playwright requires fixture destructuring.
  async function start({}: object, info: TestInfo) {
    const ingestionLedger = info.outputPath('posthog-ingestion.jsonl');
    writeFileSync(ingestionLedger, '', { mode: 0o600 });
    const module = await loadPostHogTestCollector();
    collector = await module.startPostHogTestCollector({
      apiKey,
      allowedOrigin: 'file://',
      ledgerPath: ingestionLedger,
    });
    const env = {
      POSTHOG_API_KEY: apiKey,
      POSTHOG_HOST: collector.url,
      DNAFORGE_TELEMETRY_CANARY_ID: canaryId,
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

  return {
    start,
    stop,
    get collector() {
      return collector;
    },
  };
}
