// @electron-lane linux
import type { Page } from '@playwright/test';

import { test as base, expect } from './electron-fixtures';
import { createTestWorkspace } from './fixtures/git-workspace';
import { MOCLO_NOTEBOOK_TITLE, seedMocloNotebookWorkspace } from './fixtures/moclo-notebook';
import { mockMocloStructureBytes } from './helpers/mock-moclo-structure-bytes';
import { readScrollportAudit } from './perf/helpers/notebook-seed';

const test = base.extend({
  // eslint-disable-next-line no-empty-pattern
  workspace: async ({}, use) => {
    const ws = createTestWorkspace({ name: 'moclo-scrollport' });
    seedMocloNotebookWorkspace(ws);
    await use(ws);
    ws.cleanup();
  },
});

async function openMoclo(page: Page): Promise<void> {
  await page.waitForSelector('[data-testid="file-tree-item"]', { timeout: 20_000 });
  await mockMocloStructureBytes(page);
  await page.locator('[data-testid="file-tree-item"]', { hasText: 'notebooks' }).first().click();
  const item = page
    .locator('[data-testid="file-tree-item"]', { hasText: MOCLO_NOTEBOOK_TITLE })
    .first();
  await item.waitFor({ timeout: 15_000 });
  await item.dblclick();
  await page.waitForSelector('.ProseMirror', { timeout: 20_000 });
}

test('opened MoClo notebook has no idle embed auto-Y scrollports', async ({ page }) => {
  test.setTimeout(90_000);
  await openMoclo(page);
  await expect(page.locator('[data-embed-type="3d"]')).toHaveCount(1);
  await expect(page.locator('[data-testid="structure-chain-table"]')).toBeVisible();
  await expect(page.locator('[data-embed-type="table"]')).toHaveCount(3);

  const audit = await readScrollportAudit(page);
  await test.info().attach('moclo-settled', {
    body: await page.screenshot(),
    contentType: 'image/png',
  });
  await test.info().attach('scrollport-audit', {
    body: JSON.stringify(audit, null, 2),
    contentType: 'application/json',
  });
  expect(
    audit.nestedAutoYNoOverflow,
    JSON.stringify(audit.nestedAutoYNoOverflowElements, null, 2)
  ).toBe(0);
});
