// @electron-lane linux
import { fileTreeItemByPath as row } from './helpers/project-files';
import type { Page } from '@playwright/test';
import { closeAndVerifyExited, expect, testWithWorkspace } from './electron-fixtures';
import { join } from 'node:path';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';

const test = testWithWorkspace({ name: 'sidebar-filetree' }, ({ dir }) => {
  const nested = join(dir, 'level-1', 'level-2');
  mkdirSync(nested, { recursive: true });
  writeFileSync(join(dir, 'level-1', 'one.txt'), 'one\n');
  writeFileSync(join(nested, 'two.txt'), 'two\n');
});

async function expandRow(page: Page, absPath: string) {
  const target = row(page, absPath);
  await expect(target).toBeVisible({ timeout: 30_000 });
  await expect(target).toHaveAttribute('aria-expanded', 'false');
  await target.click();
  await expect(target).toHaveAttribute('aria-expanded', 'true', { timeout: 15_000 });
}

test.describe('sidebar + file tree persistence (real Electron)', () => {
  test('session: the tree is NOT torn down by a sidebar tool switch', async ({
    page,
    workspace: { dir: workspaceDir },
  }) => {
    const l1 = join(workspaceDir, 'level-1');
    const l2 = join(workspaceDir, 'level-1', 'level-2');
    await expandRow(page, l1);
    await expandRow(page, l2);
    await expect(row(page, join(l2, 'two.txt'))).toBeVisible({ timeout: 15_000 });

    const scroller = page.locator('[data-testid="file-browser-scroll-container"]');
    await scroller.evaluate((el) => {
      (el as HTMLElement & { __e2e1690?: string }).__e2e1690 = 'scroller';
    });
    await row(page, l2).evaluate((el) => {
      (el as HTMLElement & { __e2e1690?: string }).__e2e1690 = 'deep-row';
    });

    await page.locator('[data-testid="search-button"]').click();
    await page.locator('[data-testid="files-button"]').click();

    await expect(row(page, l1)).toHaveAttribute('aria-expanded', 'true', { timeout: 15_000 });
    await expect(row(page, l2)).toHaveAttribute('aria-expanded', 'true', { timeout: 15_000 });
    await expect(row(page, join(l2, 'two.txt'))).toBeVisible({ timeout: 15_000 });

    expect(
      await scroller.evaluate((el) => (el as HTMLElement & { __e2e1690?: string }).__e2e1690)
    ).toBe('scroller');
    expect(
      await row(page, l2).evaluate((el) => (el as HTMLElement & { __e2e1690?: string }).__e2e1690)
    ).toBe('deep-row');
  });

  test('relaunch: expansion, sidebar view and width survive quitting the app', async ({
    page: p1,
    relaunchElectron,
    workspace: { dir: workspaceDir },
  }) => {
    const l1 = join(workspaceDir, 'level-1');
    const l2 = join(workspaceDir, 'level-1', 'level-2');

    await expandRow(p1, l1);
    await expandRow(p1, l2);

    const sidebar = p1.locator('[data-testid="files-sidebar"]');
    const startBox = await sidebar.boundingBox();
    expect(startBox).not.toBeNull();
    const startWidth = Math.round(startBox!.width);
    await p1.mouse.move(startBox!.x + startBox!.width, startBox!.y + 200);
    await p1.mouse.down();
    await p1.mouse.move(startBox!.x + startBox!.width + 70, startBox!.y + 200, { steps: 8 });
    await p1.mouse.up();
    await expect
      .poll(async () => Math.round((await sidebar.boundingBox())!.width), { timeout: 10_000 })
      .toBeGreaterThan(startWidth);
    const widenedWidth = Math.round((await sidebar.boundingBox())!.width);

    const p2 = await relaunchElectron();

    const pageErrors: string[] = [];
    p2.on('pageerror', (err) => pageErrors.push(err.message));
    p2.on('crash', () => pageErrors.push('renderer crashed'));

    await expect(
      p2.locator(`button[role="treeitem"][data-entry-path="${workspaceDir}"]`)
    ).toHaveAttribute('aria-expanded', 'true', { timeout: 30_000 });

    await expect(row(p2, l1)).toHaveAttribute('aria-expanded', 'true', { timeout: 30_000 });
    await expect(row(p2, l2)).toHaveAttribute('aria-expanded', 'true', { timeout: 30_000 });
    await expect(row(p2, join(l2, 'two.txt'))).toBeVisible({ timeout: 30_000 });

    await expect
      .poll(
        async () =>
          Math.round((await p2.locator('[data-testid="files-sidebar"]').boundingBox())!.width),
        { timeout: 15_000 }
      )
      .toBe(widenedWidth);

    expect(pageErrors).toEqual([]);
  });

  test('relaunch: a folder deleted while the app was closed is dropped silently', async ({
    page: p1,
    electronApp,
    relaunchElectron,
    workspace: { dir: workspaceDir },
  }) => {
    const l1 = join(workspaceDir, 'level-1');
    const l2 = join(workspaceDir, 'level-1', 'level-2');

    await expandRow(p1, l1);
    await expandRow(p1, l2);
    await closeAndVerifyExited(electronApp);

    rmSync(l2, { recursive: true, force: true });

    const p2 = await relaunchElectron();

    await expect(row(p2, l1)).toHaveAttribute('aria-expanded', 'true', { timeout: 30_000 });
    await expect(row(p2, join(l1, 'one.txt'))).toBeVisible({ timeout: 30_000 });
    await expect(row(p2, l2)).toHaveCount(0);
    await expect(p2.locator('[data-testid="toast-stack-item"]')).toHaveCount(0);
  });
});
