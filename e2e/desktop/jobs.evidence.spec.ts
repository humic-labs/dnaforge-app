import { join } from 'node:path';
import { test, expect, type Page } from './evidence-fixtures';

const JOBS_SCENARIO_ID = 'jobs-annotation-workspace';
const DOCUMENT_LABEL = 'pUC19.gb';

type TabSnapshot = {
  id: string | null;
  label: string | null;
  type: string | null;
  selected: string | null;
};

type RectSnapshot = {
  x: number;
  y: number;
  width: number;
  height: number;
};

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
    const scenarios = (
      window as unknown as {
        __scenarios?: { applyDevScenarioPreset?: (id: string) => Promise<void> };
      }
    ).__scenarios;
    await scenarios?.applyDevScenarioPreset?.(presetId);
  }, JOBS_SCENARIO_ID);
}

async function tabSnapshot(page: Page): Promise<TabSnapshot[]> {
  return page.locator('[role="tab"][data-tab-id]').evaluateAll((tabs) =>
    tabs.map((tab) => ({
      id: tab.getAttribute('data-tab-id'),
      label: tab.getAttribute('data-tab-label'),
      type: tab.getAttribute('data-tab-type'),
      selected: tab.getAttribute('aria-selected'),
    }))
  );
}

async function rectSnapshot(page: Page): Promise<RectSnapshot> {
  return page.getByTestId('canvas-layout-width-surface').evaluate((element) => {
    const rect = element.getBoundingClientRect();
    return {
      x: Math.round(rect.x),
      y: Math.round(rect.y),
      width: Math.round(rect.width),
      height: Math.round(rect.height),
    };
  });
}

test('@evidence Jobs uses the left sidebar without replacing the document', async ({
  desktopPage,
  evidenceScreenshotDir,
}) => {
  await applyJobsScenario(desktopPage);

  const tabs = desktopPage.locator('[role="tab"][data-tab-id]');
  const canvas = desktopPage.getByTestId('canvas-layout-width-surface');

  await expect(desktopPage.getByTestId('sequence-loaded')).toBeVisible({ timeout: 10_000 });
  await expect(tabs).toHaveCount(1);
  await expect(tabs.first()).toHaveAttribute('data-tab-label', DOCUMENT_LABEL);
  await expect(canvas).toBeVisible();

  const initialTabs = await tabSnapshot(desktopPage);
  const initialRect = await rectSnapshot(desktopPage);
  await canvas.evaluate((element) => {
    (element as HTMLElement & { __e2e2728Identity?: string }).__e2e2728Identity =
      'retained-document-layout';
  });

  await desktopPage.getByTestId('search-button').click();
  await expect(desktopPage.getByRole('heading', { name: 'Search', exact: true })).toBeVisible();
  expect(await tabSnapshot(desktopPage)).toEqual(initialTabs);
  expect(await rectSnapshot(desktopPage)).toEqual(initialRect);

  await desktopPage.getByTestId('files-button').click();
  await expect(desktopPage.getByRole('tree', { name: 'Project files' })).toBeVisible();
  expect(await tabSnapshot(desktopPage)).toEqual(initialTabs);
  expect(await rectSnapshot(desktopPage)).toEqual(initialRect);

  await tabs.first().focus();
  await desktopPage.getByTestId('jobs-button').evaluate((button) => {
    (button as HTMLButtonElement).click();
  });

  const jobs = desktopPage.getByTestId('jobs-sidebar');
  await expect(jobs).toBeVisible();
  await expect(tabs.first()).toBeFocused();
  expect(await tabSnapshot(desktopPage)).toEqual(initialTabs);
  expect(await rectSnapshot(desktopPage)).toEqual(initialRect);
  expect(
    await canvas.evaluate(
      (element) => (element as HTMLElement & { __e2e2728Identity?: string }).__e2e2728Identity
    )
  ).toBe('retained-document-layout');

  await expect(jobs.getByText('Job status is unavailable.')).toBeVisible();
  await expect(jobs.getByText('No tracked jobs yet.')).toHaveCount(0);
  await expect(desktopPage.getByTestId('jobs-button')).toHaveAttribute('aria-label', 'Jobs');

  await desktopPage.screenshot({
    path: join(evidenceScreenshotDir, 'jobs-left-sidebar-detached.png'),
    fullPage: true,
  });
});
