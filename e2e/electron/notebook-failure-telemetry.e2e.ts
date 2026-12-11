// @electron-lane linux
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { notebookPackagePaths } from '../../apps/desktop/src/db/notebook-package';
import { expect, test as base } from './electron-fixtures';
import type { startPostHogTestCollector } from '../../tools/devops/analytics/posthog-test-collector.mjs';
import { pngAttachment } from '../helpers/test-attachments';

const importCollector = new Function('specifier', 'return import(specifier)') as (
  specifier: string
) => Promise<typeof import('../../tools/devops/analytics/posthog-test-collector.mjs')>;

const test = base.extend<{
  notebookCollector: Awaited<ReturnType<typeof startPostHogTestCollector>>;
}>({
  notebookCollector: [
    async ({ browserName: _browserName }, use, testInfo) => {
      const { startPostHogTestCollector } = await importCollector(
        pathToFileURL(join(__dirname, '../../tools/devops/analytics/posthog-test-collector.mjs'))
          .href
      );
      const collector = await startPostHogTestCollector({
        apiKey: 'phc_e2e4237_notebook_failures',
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

test('caught notebook failures retain every attempt and safe native reason on the SDK wire', async ({
  page,
  workspace,
  notebookCollector,
}) => {
  await page.getByTestId('settings-button').click();
  await page.getByTestId('settings-nav-about').click();
  const privacy = page.getByTestId('settings-section-privacy');
  await privacy.scrollIntoViewIfNeeded();
  const consent = privacy.getByRole('switch', { name: 'Share usage analytics and crash reports' });
  if (!(await consent.isChecked())) await consent.click();
  await expect(consent).toBeChecked();
  await page.getByTestId('files-button').click();
  await notebookCollector.waitForAcceptedEvent('app_session_started', { timeoutMs: 20_000 });

  const title = 'E2E4237_PRIVATE_NOTEBOOK';
  await page
    .getByRole('button', { name: `Create in ${basename(workspace.dir)}`, exact: true })
    .click();
  await page.getByRole('menuitem', { name: 'Notebook Entry', exact: true }).click();
  await page
    .getByRole('menu', { name: 'Notebook Entry actions', exact: true })
    .getByRole('menuitem', { name: 'Create', exact: true })
    .click();
  const input = page.getByTestId('file-tree-rename-input');
  await input.fill(title);
  await input.press('Enter');
  await expect(input).toHaveCount(0);
  const editor = page.getByTestId('notebook-editor-body').locator('[contenteditable="true"]');
  await editor.fill('E2E4237_PRIVATE_CONTENT');
  await editor.press('ControlOrMeta+s');
  const paths = notebookPackagePaths(join(workspace.dir, title));
  await expect
    .poll(() => readFile(paths.markdownPath, 'utf8'))
    .toContain('E2E4237_PRIVATE_CONTENT');
  const document = JSON.parse(await readFile(paths.metaPath, 'utf8'));
  const documentId = await page.locator('[data-page-id]').getAttribute('data-page-id');
  if (!documentId)
    throw new Error('The notebook editor did not publish its native document identity.');
  const cursor = notebookCollector.cursor();
  await test
    .info()
    .attach('before-stale-notebook-requests', pngAttachment(await page.screenshot()));
  const failures = await page.evaluate(async (documentId) => {
    const results: boolean[] = [];
    for (let index = 0; index < 8; index++) {
      try {
        await window.electronAPI.notebook.execute({
          documentId,
          expectedRevision: 'stale-fixture-revision',
          requestId: crypto.randomUUID(),
          operation: { kind: 'capture-save' },
        });
        results.push(false);
      } catch {
        results.push(true);
      }
    }
    return results;
  }, documentId);
  expect(failures).toEqual(Array(8).fill(true));
  await expect
    .poll(
      () =>
        notebookCollector
          .eventsSince(cursor)
          .filter(
            (event) =>
              event.event === 'notebook_operation_observed' &&
              event.properties?.notebook_phase === 'failed' &&
              event.properties?.notebook_error_code === 'STALE_NOTEBOOK'
          ).length,
      { timeout: 20_000 }
    )
    .toBe(8);
  const events = notebookCollector
    .eventsSince(cursor)
    .filter((event) => event.event === 'notebook_operation_observed');
  const failed = events.filter((event) => event.properties?.notebook_phase === 'failed');
  expect(new Set(failed.map((event) => event.properties?.operation_id)).size).toBe(8);
  for (const event of failed) {
    expect(event.properties).toMatchObject({
      notebook_operation: 'capture-save',
      notebook_state_changed: 'no',
      app_version: expect.any(String),
      $session_id: expect.any(String),
    });
    expect(
      events.filter((other) => other.properties?.operation_id === event.properties?.operation_id)
    ).toHaveLength(2);
  }
  expect(
    notebookCollector.findLeaks([
      title,
      'E2E4237_PRIVATE_CONTENT',
      document.id,
      documentId,
      workspace.dir,
    ])
  ).toEqual([]);
  await expect(editor).toContainText('E2E4237_PRIVATE_CONTENT');
  await test
    .info()
    .attach('after-caught-notebook-requests', pngAttachment(await page.screenshot()));
  await test.info().attach('safe-native-notebook-observations', {
    body: Buffer.from(JSON.stringify(events)),
    contentType: 'application/json',
  });
});
