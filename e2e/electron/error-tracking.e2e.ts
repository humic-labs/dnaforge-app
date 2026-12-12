// @electron-lane linux
import { nativeErrorTelemetryTest } from './fixtures/native-error-telemetry';
import { expect } from './electron-fixtures';
import { enableUsageAnalyticsInSettings } from './helpers/usage-analytics-settings';

const test = nativeErrorTelemetryTest('phc_e2e3550_native_exception');

test('main and renderer unhandled exceptions reach the SDK wire without private content', async ({
  electronApp,
  errorCollector,
}) => {
  const page = await electronApp.firstWindow();
  await expect(page.getByTestId('files-button')).toBeVisible();
  await enableUsageAnalyticsInSettings(page);
  await page.getByTestId('files-button').click();
  await errorCollector.waitForAcceptedEvent('app_session_started', { timeoutMs: 20_000 });
  const cursor = errorCollector.cursor();
  const privateMessage = 'E2E3550_PRIVATE_PATIENT alice@example.invalid ACGTACGTACGTACGTACGT';
  await electronApp.evaluate((_electron, message) => {
    process.nextTick(() => {
      throw new TypeError(message);
    });
  }, privateMessage);
  const main = await errorCollector.waitForAcceptedEvent(
    (event) => event.event === '$exception' && event.properties?.$lib === 'posthog-node',
    { after: cursor, timeoutMs: 15_000 }
  );
  await page.evaluate((message) => {
    queueMicrotask(() => {
      throw new TypeError(message);
    });
  }, privateMessage);
  const renderer = await errorCollector.waitForAcceptedEvent(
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
    errorCollector.eventsSince(cursor).filter((event) => event.event === '$exception')
  ).toHaveLength(2);
  expect(
    errorCollector.findLeaks([
      'E2E3550_PRIVATE_PATIENT',
      'alice@example.invalid',
      'ACGTACGTACGTACGTACGT',
    ])
  ).toEqual([]);
  await expect(page.getByTestId('files-button')).toBeVisible();
});
