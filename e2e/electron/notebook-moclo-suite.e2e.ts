// @electron-lane linux
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test as base, expect } from './electron-fixtures';
import { createTestWorkspace } from './fixtures/git-workspace';
import {
  MOCLO_NOTEBOOK_DIR,
  MOCLO_NOTEBOOK_TITLE,
  seedMocloNotebookWorkspace,
} from './fixtures/moclo-notebook';
import { mockMocloStructureBytes } from './helpers/mock-moclo-structure-bytes';
import { openVerifiedFileTreeDocument } from './helpers/file-tree-document';

const test = base.extend({
  // eslint-disable-next-line no-empty-pattern
  workspace: async ({}, use) => {
    const ws = createTestWorkspace({ name: 'moclo-notebook-suite' });
    seedMocloNotebookWorkspace(ws);
    await use(ws);
    ws.cleanup();
  },
});

async function openMoclo(page: import('@playwright/test').Page): Promise<void> {
  await page.waitForSelector('[data-testid="file-tree-item"]', { timeout: 20_000 });
  await mockMocloStructureBytes(page);
  await page.locator('[data-testid="file-tree-item"]', { hasText: 'notebooks' }).first().click();
  const item = page
    .locator('[data-testid="file-tree-item"]', { hasText: MOCLO_NOTEBOOK_TITLE })
    .first();
  await item.waitFor({ timeout: 15_000 });
  await openVerifiedFileTreeDocument(item);
  await page.waitForSelector('.ProseMirror', { timeout: 20_000 });
}

test.describe('MoClo notebook suite (real sample)', () => {
  test('opens and mounts structure + table + image embeds', async ({ page }) => {
    test.setTimeout(90_000);
    await openMoclo(page);

    await expect(page.locator('[data-embed-type="3d"]')).toHaveCount(1);
    await expect(page.locator('[data-embed-type="table"]')).toHaveCount(3);
    await expect(page.locator('[data-embed-type="image"]')).toHaveCount(1);
    await expect(page.locator('[data-testid="table-grid-scroll"]')).toHaveCount(3);
    await expect(page.getByText('Fusion-site grammar', { exact: false }).first()).toBeVisible();
  });

  test('sequence @-mention from MoClo notebook opens a sequence viewer', async ({ page }) => {
    test.setTimeout(90_000);
    await openMoclo(page);

    const mention = page.locator('.mention', { hasText: 'J23106' }).first();
    await mention.waitFor({ timeout: 15_000 });
    await expect(page.locator('[data-testid="sequence-viewer-container"]')).toHaveCount(0);
    await mention.click();
    await page.waitForSelector('[data-testid="sequence-viewer-container"]', { timeout: 20_000 });
  });

  test('typing in the editor marks dirty then returns to saved', async ({ page, workspace }) => {
    test.setTimeout(90_000);
    await openMoclo(page);

    const editor = page.locator('.ProseMirror').first();
    await expect(editor).toHaveAttribute('contenteditable', 'true');
    await expect(page.getByText(/^Saved /)).toBeVisible();
    await page.clock.install();
    await editor.getByRole('heading', { name: 'The five parts', exact: true }).click();
    await page.keyboard.press('End');
    const saveNow = page.getByRole('button', { name: 'Save now', exact: true });
    await page.clock.pauseAt(new Date(await page.evaluate(() => Date.now() + 100)));
    try {
      await page.keyboard.insertText(' e2e-scroll-marker');
      await expect(editor).toContainText('e2e-scroll-marker');
      await expect(saveNow).toBeVisible();
      await expect(saveNow.locator('xpath=..')).toContainText('Unsaved changes');
    } finally {
      await page.clock.resume();
    }
    await expect(page.getByText(/^Saved /)).toBeVisible({ timeout: 15_000 });
    await expect(saveNow).toHaveCount(0);
    await expect
      .poll(() =>
        readFileSync(join(workspace.dir, MOCLO_NOTEBOOK_DIR, `${MOCLO_NOTEBOOK_TITLE}.md`), 'utf8')
      )
      .toContain('e2e-scroll-marker');
  });

  test('table grid is interactive (focus sink receives keys)', async ({ page }) => {
    test.setTimeout(90_000);
    await openMoclo(page);

    const grid = page.locator('[data-testid="table-grid"]').first();
    await grid.waitFor({ timeout: 15_000 });
    await grid.click({ position: { x: 80, y: 60 } });
    const sink = page.locator('.table-focus-sink').first();
    await expect(sink).toBeFocused({ timeout: 5_000 });
  });

  test('reopen MoClo notebook from file tree restores ProseMirror + embeds', async ({
    page,
    electronApp,
  }) => {
    test.setTimeout(120_000);
    await openMoclo(page);
    await page.waitForSelector('[data-testid="table-grid-scroll"]');

    await electronApp.evaluate(({ Menu }) => {
      const find = (items: Electron.MenuItem[]): Electron.MenuItem | null => {
        for (const item of items) {
          if (item.label === 'Close Tab') return item;
          const child = item.submenu?.items;
          if (child) {
            const match = find(child);
            if (match) return match;
          }
        }
        return null;
      };
      const item = find(Menu.getApplicationMenu()?.items ?? []);
      if (!item) throw new Error('Menu item not found: Close Tab');
      item.click();
    });
    await expect(page.locator('.ProseMirror')).toHaveCount(0);

    const item = page
      .locator('[data-testid="file-tree-item"]', { hasText: MOCLO_NOTEBOOK_TITLE })
      .first();
    await item.dblclick();
    await page.waitForSelector('.ProseMirror', { timeout: 20_000 });
    await expect(page.locator('[data-embed-type="table"]')).toHaveCount(3);
    await expect(page.locator('[data-embed-type="3d"]')).toHaveCount(1);
  });
});
