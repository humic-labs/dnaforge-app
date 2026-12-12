import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { ensureWorkspaceSelected } from './base-fixtures';
import { expect, test } from './evidence-fixtures';

const FIXTURE_PATH = '/mock/test/workspace/e2e2825-primer-target.gb';
const FIXTURE_CONTENT = readFileSync(
  join(process.cwd(), 'test-fixtures', 'sequences', 'linear', 'sfgfp-cds.gb'),
  'utf8'
);

test('@evidence Find and Jobs remain detached surfaces around one sequence', async ({
  desktopPage,
  evidenceScreenshotDir,
}) => {
  await ensureWorkspaceSelected(desktopPage);
  await desktopPage.evaluate(
    ({ path, content }) => {
      if (!window.__mockUtils?.setMockFileContent) throw new Error('mockUtils not available');
      window.__mockUtils.setMockFileContent(path, content);
      const openFile = (
        window as unknown as { __test?: { openFile?: (sourcePath: string) => string } }
      ).__test?.openFile;
      if (!openFile) throw new Error('window.__test.openFile not available');
      openFile(path);
    },
    { path: FIXTURE_PATH, content: FIXTURE_CONTENT }
  );
  const viewer = desktopPage.getByTestId('sequence-viewer-container');
  await expect(viewer).toBeVisible({ timeout: 15_000 });
  const tabs = desktopPage.locator('[role="tab"][data-tab-id]');
  await expect(tabs).toHaveCount(1);
  const initialTabs = await tabs.evaluateAll((elements) =>
    elements.map((element) => ({
      id: element.getAttribute('data-tab-id'),
      label: element.getAttribute('data-tab-label'),
      selected: element.getAttribute('aria-selected'),
    }))
  );
  expect(initialTabs[0]?.selected).toBe('true');
  const initialSequence = await desktopPage.evaluate(() => {
    const bridge = window.__test;
    if (!bridge) throw new Error('window.__test is not available');
    const store = bridge.getSequenceStore();
    return Object.entries(store.sequences).map(([id, value]) => ({
      id,
      length: value.sequence.length,
    }));
  });
  expect(initialSequence).toHaveLength(1);
  expect(initialSequence[0]?.length).toBeGreaterThan(100);
  await viewer.evaluate((element) => {
    (element as HTMLElement & { __e2e2825Identity?: string }).__e2e2825Identity =
      'retained-primer-target';
  });

  await desktopPage.getByTestId('toolbar-primers').click();
  await expect(desktopPage.getByTestId('primers-drawer')).toBeVisible();
  await desktopPage.getByTestId('primers-tab-find').click();
  await expect(desktopPage.getByTestId('primer-search-panel')).toBeVisible();
  await desktopPage.getByTestId('max-mismatches').fill('0');
  await expect(desktopPage.getByTestId('max-mismatches')).toHaveValue('0');

  await desktopPage.getByTestId('toolbar-primers').click();
  await expect(desktopPage.getByTestId('primers-drawer')).toHaveCount(0);
  await expect(viewer).toBeVisible();

  await desktopPage.getByTestId('jobs-button').click();
  await expect(desktopPage.getByTestId('jobs-sidebar')).toBeVisible();
  await expect(viewer).toBeVisible();
  expect(
    await tabs.evaluateAll((elements) =>
      elements.map((element) => ({
        id: element.getAttribute('data-tab-id'),
        label: element.getAttribute('data-tab-label'),
        selected: element.getAttribute('aria-selected'),
      }))
    )
  ).toEqual(initialTabs);
  expect(
    await desktopPage.evaluate(() => {
      const bridge = window.__test;
      if (!bridge) throw new Error('window.__test is not available');
      const store = bridge.getSequenceStore();
      return Object.entries(store.sequences).map(([id, value]) => ({
        id,
        length: value.sequence.length,
      }));
    })
  ).toEqual(initialSequence);
  expect(
    await viewer.evaluate(
      (element) => (element as HTMLElement & { __e2e2825Identity?: string }).__e2e2825Identity
    )
  ).toBe('retained-primer-target');
  await expect(desktopPage.getByTestId('jobs-button')).toHaveAttribute('aria-label', 'Jobs');
  await desktopPage.screenshot({
    path: join(evidenceScreenshotDir, 'primer-search-jobs-detached.png'),
    fullPage: true,
  });
});
