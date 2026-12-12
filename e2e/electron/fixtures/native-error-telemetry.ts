import { randomUUID } from 'node:crypto';
import { test as base } from '../electron-fixtures';
import {
  loadPostHogTestCollector,
  type PostHogTestCollector,
} from '../helpers/load-posthog-test-collector';
import { setCollectorEnvironment } from '../helpers/suite-telemetry';

export function nativeErrorTelemetryTest(apiKey: string) {
  return base.extend<{
    errorCollector: PostHogTestCollector;
  }>({
    errorCollector: [
      async ({ browserName: _browserName }, use, testInfo) => {
        const { startPostHogTestCollector } = await loadPostHogTestCollector();
        const collector = await startPostHogTestCollector({
          apiKey,
          allowedOrigin: 'file://',
          ledgerPath: testInfo.outputPath('posthog-wire.jsonl'),
        });
        const environment = {
          POSTHOG_API_KEY: apiKey,
          POSTHOG_HOST: collector.url,
          DNAFORGE_RELEASE_CHANNEL: 'closed_beta',
          DNAFORGE_TELEMETRY_CANARY_ID: randomUUID(),
          DNAFORGE_ALLOW_SCENARIO_MUTATION: '1',
          DNAFORGE_ANALYTICS_CONSENT_REGIME: 'opt_out',
          DNAFORGE_DIAGNOSTICS_URL: `${collector.url}/__dnaforge_posthog/health`,
          DNAFORGE_DIAGNOSTICS_ALLOW_OVERRIDE: '1',
        };
        const restore = setCollectorEnvironment(environment);
        try {
          await use(collector);
        } finally {
          restore();
          await collector.close();
        }
      },
      { auto: true },
    ],
  });
}
