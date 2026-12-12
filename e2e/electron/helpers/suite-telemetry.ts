import { loadPostHogTestCollector, type PostHogTestCollector as SuiteCollector } from './load-posthog-test-collector';
import { writeFileSync } from 'node:fs';
import type { TestInfo } from '@playwright/test';

export function setCollectorEnvironment(env: Record<string, string>) {
  const previous = Object.entries(env).map(([key]) => [key, process.env[key]] as const);
  Object.assign(process.env, env);
  return () => {
    for (const [key, value] of previous) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  };
}

export function createSuiteTelemetry(apiKey: string, canaryId: string) {
  let collector: SuiteCollector;
  let restore: (() => void) | undefined;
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
    restore = setCollectorEnvironment(env);
  }

  async function stop() {
    restore?.();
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
