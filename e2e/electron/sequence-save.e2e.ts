// @electron-lane linux
import { test, expect, fileTreeItemByName } from './electron-fixtures';
import { readFileSync } from 'fs';
import { execSync } from 'child_process';
import { basename, dirname, relative, sep } from 'path';

async function enterEditMode(page: import('playwright').Page): Promise<void> {
  const canvas = page.locator('[data-testid="sequence-viewer-container"] canvas').first();
  const box = await canvas.boundingBox();
  if (!box) throw new Error('Canvas bounding box not found');

  const yPositions = [30, 50, 70, 90, 110, 130, 150, 170, 200, 230, 260, 300, 340, 380];
  for (const y of yPositions) {
    if (y >= box.height) continue;
    await canvas.click({ position: { x: 200, y }, button: 'right', force: true });

    const editItem = page.locator('text=Edit Sequence');
    const isVisible = await editItem.isVisible().catch(() => false);
    if (isVisible) {
      await editItem.click();
      await expect(page.locator('[data-testid="edit-mode-bar"]')).toBeVisible({ timeout: 5000 });
      return;
    }

    await page.keyboard.press('Escape');

    await page
      .locator('text=Edit Sequence')
      .waitFor({ state: 'hidden', timeout: 1000 })
      .catch(() => {});
  }

  throw new Error('Could not find nucleotide row to enter edit mode');
}

test.describe('Sequence save flow', () => {
  test('opens .gb file and enters edit mode via context menu', async ({ page, workspace }) => {
    const fileName = basename(workspace.gbFile);

    await fileTreeItemByName(page, fileName).dblclick();
    await expect(page.locator('[data-testid="sequence-viewer-container"]')).toBeVisible({
      timeout: 10000,
    });
    await enterEditMode(page);

    await expect(page.locator('[data-testid="edit-mode-save-btn"]')).toBeVisible();
    await expect(page.locator('[data-testid="edit-mode-discard-btn"]')).toBeVisible();
  });

  test('typing bases and saving modifies the file on disk', async ({ page, workspace }) => {
    const fileName = basename(workspace.gbFile);
    const originalContent = readFileSync(workspace.gbFile, 'utf8');

    await fileTreeItemByName(page, fileName).dblclick();
    await expect(page.locator('[data-testid="sequence-viewer-container"]')).toBeVisible({
      timeout: 10000,
    });
    await enterEditMode(page);

    const canvas = page.locator('[data-testid="sequence-viewer-container"] canvas').first();
    await canvas.click({ position: { x: 100, y: 50 }, force: true });
    await page.keyboard.type('ATCG');

    await page.click('[data-testid="edit-mode-save-btn"]');
    await expect(page.locator('[data-testid="edit-mode-bar"]')).not.toBeVisible({ timeout: 10000 });
    await expect
      .poll(() => readFileSync(workspace.gbFile, 'utf8'), {
        timeout: 15000,
        message: 'editor save should write the edited sequence to disk',
      })
      .not.toBe(originalContent);
  });

  test('saving auto-commits the edited file (always-committed model)', async ({
    page,
    workspace,
  }) => {
    const fileName = basename(workspace.gbFile);
    const packageDirectory = dirname(relative(workspace.dir, workspace.gbFile))
      .split(sep)
      .join('/');
    expect(packageDirectory).not.toBe('.');

    await fileTreeItemByName(page, fileName).dblclick();
    await expect(page.locator('[data-testid="sequence-viewer-container"]')).toBeVisible({
      timeout: 10000,
    });

    await enterEditMode(page);

    const canvas = page.locator('[data-testid="sequence-viewer-container"] canvas').first();
    await canvas.click({ position: { x: 100, y: 50 }, force: true });
    await page.keyboard.type('GGG');
    await page.click('[data-testid="edit-mode-save-btn"]');
    await expect(page.locator('[data-testid="edit-mode-bar"]')).not.toBeVisible({ timeout: 10000 });

    await expect
      .poll(() => execSync('git status --porcelain', { cwd: workspace.dir, encoding: 'utf8' }), {
        timeout: 15000,
        message: 'editor save should auto-commit the edited file',
      })
      .not.toContain(`${packageDirectory}/`);

    const log = execSync('git log --oneline', { cwd: workspace.dir, encoding: 'utf8' });
    expect(log).toContain('Auto-save');
  });

  test('commit flow: edit → save → auto-commit lands in git log', async ({ page, workspace }) => {
    const fileName = basename(workspace.gbFile);

    await fileTreeItemByName(page, fileName).dblclick();
    await expect(page.locator('[data-testid="sequence-viewer-container"]')).toBeVisible({
      timeout: 10000,
    });

    await enterEditMode(page);

    const canvas = page.locator('[data-testid="sequence-viewer-container"] canvas').first();
    await canvas.click({ position: { x: 100, y: 50 }, force: true });
    await page.keyboard.type('CCC');
    await page.click('[data-testid="edit-mode-save-btn"]');
    await expect(page.locator('[data-testid="edit-mode-bar"]')).not.toBeVisible({ timeout: 10000 });

    await expect
      .poll(
        () =>
          execSync('git log --oneline', { cwd: workspace.dir, encoding: 'utf8' })
            .split('\n')
            .filter(Boolean).length,
        { timeout: 15000, message: 'editor save should auto-commit a new revision' }
      )
      .toBeGreaterThanOrEqual(2);
    const log = execSync('git log --oneline', { cwd: workspace.dir, encoding: 'utf8' });
    expect(log).toContain('Auto-save');
  });
});
