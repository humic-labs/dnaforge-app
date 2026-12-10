// @electron-lane linux
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { expect, test as base } from './electron-fixtures';
import type { startPostHogTestCollector } from '../../tools/devops/analytics/posthog-test-collector.mjs';

const importCollector = new Function('specifier', 'return import(specifier)') as (
  specifier: string
) => Promise<typeof import('../../tools/devops/analytics/posthog-test-collector.mjs')>;

const test = base.extend<{
  exceptionCollector: Awaited<ReturnType<typeof startPostHogTestCollector>>;
}>({
  exceptionCollector: [
    async ({ browserName: _browserName }, use, testInfo) => {
      const { startPostHogTestCollector } = await importCollector(
        pathToFileURL(join(__dirname, '../../tools/devops/analytics/posthog-test-collector.mjs'))
          .href
      );
      const collector = await startPostHogTestCollector({
        apiKey: 'phc_e2e3550_native_exception',
        allowedOrigin: 'file://',
        ledgerPath: testInfo.outputPath('posthog-wire.jsonl'),
      });
      const environment = {
        POSTHOG_API_KEY: collector.apiKey,
        POSTHOG_HOST: collector.url,
        DNAFORGE_RELEASE_CHANNEL: 'closed_beta',
        DNAFORGE_TELEMETRY_CANARY_ID: randomUUID(),
        DNAFORGE_ALLOW_SCENARIO_MUTATION: '1',
        DNAFORGE_ANALYTICS_CONSENT_REGIME: 'opt_out',
        DNAFORGE_DIAGNOSTICS_URL: `${collector.url}/__dnaforge_posthog/health`,
        DNAFORGE_DIAGNOSTICS_ALLOW_OVERRIDE: '1',
      };
      const previous = Object.keys(environment).map((key) => ({ key, value: process.env[key] }));
      Object.assign(process.env, environment);
      try {
        await use(collector);
      } finally {
        for (const { key, value } of previous) {
          if (value === undefined) delete process.env[key];
          else process.env[key] = value;
        }
        await collector.close();
      }
    },
    { auto: true },
  ],
});

test('main and renderer unhandled exceptions reach the SDK wire without private content', async ({
  electronApp,
  exceptionCollector,
}) => {
  const page = await electronApp.firstWindow();
  await expect(page.getByTestId('files-button')).toBeVisible();
  await page.getByTestId('settings-button').click();
  await page.getByTestId('settings-nav-about').click();
  const privacy = page.getByTestId('settings-section-privacy');
  await privacy.scrollIntoViewIfNeeded();
  const consent = privacy.getByRole('switch', { name: 'Share usage analytics and crash reports' });
  if (!(await consent.isChecked())) await consent.click();
  await expect(consent).toBeChecked();
  await page.getByTestId('files-button').click();
  await exceptionCollector.waitForAcceptedEvent('app_session_started', { timeoutMs: 20_000 });
  const cursor = exceptionCollector.cursor();
  const privateMessage = 'E2E3550_PRIVATE_PATIENT alice@example.invalid ACGTACGTACGTACGTACGT';
  await electronApp.evaluate((_electron, message) => {
    process.nextTick(() => {
      throw new TypeError(message);
    });
  }, privateMessage);
  const main = await exceptionCollector.waitForAcceptedEvent(
    (event) => event.event === '$exception' && event.properties?.$lib === 'posthog-node',
    { after: cursor, timeoutMs: 15_000 }
  );
  await page.evaluate((message) => {
    queueMicrotask(() => {
      throw new TypeError(message);
    });
  }, privateMessage);
  const renderer = await exceptionCollector.waitForAcceptedEvent(
    (event) => event.event === '$exception' && event.properties?.$lib === 'web',
    { after: cursor, timeoutMs: 15_000 }
  );
  for (const event of [main, renderer]) {
    expect(event.properties).toMatchObject({
      app_version: expect.any(String),
      telemetry_actor: expect.any(String),
      environment: expect.any(String),
      $exception_list: [
        expect.objectContaining({ type: 'TypeError', value: 'Application exception' }),
      ],
    });
    expect(['canary', 'ci', 'dev', 'maintainer']).toContain(event.properties?.telemetry_actor);
  }
  expect(
    exceptionCollector.eventsSince(cursor).filter((event) => event.event === '$exception')
  ).toHaveLength(2);
  expect(
    exceptionCollector.findLeaks([
      'E2E3550_PRIVATE_PATIENT',
      'alice@example.invalid',
      'ACGTACGTACGTACGTACGT',
    ])
  ).toEqual([]);
  await expect(page.getByTestId('files-button')).toBeVisible();
});
