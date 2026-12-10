import { join } from 'node:path';
import { test, expect, type Page } from './evidence-fixtures';
import type { AppScenario } from '../../apps/desktop/src/test/scenarios/types';

const writableRoot = '/mock/test/workspace/recent-edit-writable';
const referenceRoot = '/mock/test/workspace/recent-edit-reference';
const writablePath = `${writableRoot}/results/future-sample.dnaforge-next`;
const referencePath = `${referenceRoot}/v09.expect`;

const BROWSER_SCENARIO: AppScenario = {
  files: {
    [writablePath]: 'future writable artifact',
    [referencePath]: 'reference fixture expectation',
  },
  sequenceSources: {
    'e2e2809:writable-future-artifact': {
      sourcePath: writablePath,
      name: 'future-sample.dnaforge-next',
    },
    'e2e2809:reference-fixture': {
      sourcePath: referencePath,
      name: 'v09.expect',
    },
  },
  workspace: {
    folders: [
      { path: writableRoot, name: 'Writable project' },
      { path: referenceRoot, name: 'test-fixtures', pinned: true },
    ],
    selectedPath: writableRoot,
  },
};

async function applyScenario(page: Page): Promise<void> {
  await page.waitForFunction(
    () =>
      typeof (
        window as unknown as {
          __scenarios?: { applyScenarioDev?: (scenario: AppScenario) => Promise<void> };
        }
      ).__scenarios?.applyScenarioDev === 'function',
    null,
    { timeout: 10_000 }
  );

  await page.evaluate(async (scenario) => {
    const scenarios = (
      window as unknown as {
        __scenarios?: { applyScenarioDev?: (input: AppScenario) => Promise<void> };
      }
    ).__scenarios;
    await scenarios?.applyScenarioDev?.(scenario);
  }, BROWSER_SCENARIO);
}

async function refreshHome(page: Page): Promise<void> {
  await page.getByTestId('files-button').click();
  await page.getByTestId('home-button').click();
  await expect(page.getByTestId('home-panel')).toBeVisible();
}

test('@evidence Recently Edited includes writable roots and excludes reference roots', async ({
  desktopPage,
  evidenceScreenshotDir,
}) => {
  await applyScenario(desktopPage);

  await expect
    .poll(
      async () => {
        await refreshHome(desktopPage);
        return desktopPage.getByTestId('home-recently-edited-list').innerText();
      },
      { timeout: 10_000 }
    )
    .toContain('future-sample.dnaforge-next');

  const recent = desktopPage.getByTestId('home-recently-edited-list');
  await expect(recent).toContainText('future-sample.dnaforge-next');
  await expect(recent).not.toContainText('v09.expect');
  await expect(recent).not.toContainText('annotation-input-revisions');
  await expect(recent).not.toContainText('test-fixtures');

  await desktopPage.screenshot({
    path: join(evidenceScreenshotDir, 'recently-edited-workspace-access.png'),
    fullPage: true,
  });
});
