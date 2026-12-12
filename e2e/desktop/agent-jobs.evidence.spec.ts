import { join } from 'node:path';
import { test, expect, type Page } from './evidence-fixtures';

const JOBS_SCENARIO_ID = 'jobs-agent-actions-registry';

async function applyJobsScenario(page: Page): Promise<void> {
  await page.waitForFunction(
    () =>
      typeof (
        window as unknown as {
          __scenarios?: { applyDevScenarioPreset?: (presetId: string) => Promise<void> };
        }
      ).__scenarios?.applyDevScenarioPreset === 'function',
    null,
    { timeout: 10_000 }
  );

  await page.evaluate(async (presetId) => {
    await (
      window as unknown as {
        __scenarios?: { applyDevScenarioPreset?: (id: string) => Promise<void> };
      }
    ).__scenarios?.applyDevScenarioPreset?.(presetId);
  }, JOBS_SCENARIO_ID);
}

test('@evidence Jobs shows an independently owned long-running agent action', async ({
  desktopPage,
  evidenceScreenshotDir,
}) => {
  await applyJobsScenario(desktopPage);

  const tabs = desktopPage.locator('[role="tab"][data-tab-id]');
  await expect(desktopPage.getByTestId('sequence-loaded')).toBeVisible({ timeout: 10_000 });
  await expect(tabs).toHaveCount(1);
  await expect(tabs.first()).toHaveAttribute('data-tab-label', 'pUC19.gb');

  await desktopPage.getByTestId('jobs-button').click();
  const jobs = desktopPage.getByTestId('jobs-sidebar');
  const row = jobs.getByTestId('job-row-agent-action:action-e2e2835-running');

  await expect(jobs).toBeVisible();
  await expect(row).toHaveCount(1);
  await expect(row.getByText('align_reads', { exact: true })).toBeVisible();
  await expect(row.getByText('Running', { exact: true })).toBeVisible();
  await expect(row.getByRole('button', { name: 'Stop', exact: true })).toBeVisible();
  await expect(tabs).toHaveCount(1);
  await expect(tabs.first()).toHaveAttribute('data-tab-label', 'pUC19.gb');

  await row.getByRole('button', { name: /Show details for align_reads/ }).click();
  await expect(row.getByText('In-app agent', { exact: true })).toBeVisible();
  await expect(row.getByText('desktop-chat', { exact: true })).toBeVisible();
  await expect(
    row.getByText('Durable admission; owner loss is reported as interrupted')
  ).toBeVisible();

  await desktopPage.screenshot({
    path: join(evidenceScreenshotDir, 'agent-action-jobs-registry.png'),
    fullPage: true,
  });
});
