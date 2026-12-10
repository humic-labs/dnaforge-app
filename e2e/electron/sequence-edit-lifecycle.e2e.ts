// @electron-lane linux
import { test, expect } from './electron-fixtures';
import { readFileSync } from 'fs';
import { execFileSync, execSync } from 'child_process';
import { basename, relative } from 'path';
import type { Page } from 'playwright';
import type { ElectronApplication } from 'playwright';
import { sequenceDisplayName } from '../../apps/desktop/src/shared/sequence-presentation';

function commitCount(dir: string): number {
  return Number(execSync('git rev-list --count HEAD', { cwd: dir, encoding: 'utf8' }).trim());
}

async function enterEditMode(page: Page): Promise<void> {
  const canvas = page.locator('[data-testid="sequence-viewer-container"] canvas').first();
  const box = await canvas.boundingBox();
  if (!box) throw new Error('Canvas bounding box not found');
  const yPositions = [30, 50, 70, 90, 110, 130, 150, 170, 200, 230, 260, 300, 340, 380];
  for (const y of yPositions) {
    if (y >= box.height) continue;
    await canvas.click({ position: { x: 200, y }, button: 'right', force: true });
    const editItem = page.locator('text=Edit Sequence');
    if (await editItem.isVisible().catch(() => false)) {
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

async function typeBases(page: Page, bases: string): Promise<void> {
  const canvas = page.locator('[data-testid="sequence-viewer-container"] canvas').first();
  await canvas.click({ position: { x: 100, y: 50 }, force: true });
  await page.keyboard.type(bases);
}

async function triggerCloseActiveTab(electronApp: ElectronApplication): Promise<void> {
  await electronApp.evaluate(({ Menu }) => {
    const menu = Menu.getApplicationMenu();
    const find = (items: Electron.MenuItem[]): Electron.MenuItem | null => {
      for (const item of items) {
        if (item.label === 'Close Tab') return item;
        const sub = item.submenu?.items;
        if (sub) {
          const hit = find(sub);
          if (hit) return hit;
        }
      }
      return null;
    };
    const item = find(menu?.items ?? []);
    if (!item) throw new Error('Menu item not found: Close Tab');
    item.click();
  });
}

function fileCommitCount(dir: string, file: string): number {
  return Number(
    execFileSync('git', ['rev-list', '--count', 'HEAD', '--', relative(dir, file)], {
      cwd: dir,
      encoding: 'utf8',
    }).trim()
  );
}

async function openFile(page: Page, fileName: string): Promise<void> {
  await page
    .getByTestId('file-tree-item')
    .filter({ has: page.getByText(sequenceDisplayName(fileName), { exact: true }) })
    .dblclick();
  await expect(page.locator('[data-testid="sequence-viewer-container"]')).toBeVisible({
    timeout: 10000,
  });
}

async function openTrackedFile(
  page: Page,
  workspace: { dir: string; gbFile: string }
): Promise<number> {
  await openFile(page, basename(workspace.gbFile));
  await expect
    .poll(() => fileCommitCount(workspace.dir, workspace.gbFile), { timeout: 10000 })
    .toBeGreaterThan(0);
  return commitCount(workspace.dir);
}

test.describe('Sequence edit lifecycle — batch until explicit Save', () => {
  test('B2: typing in edit mode does NOT auto-persist or auto-commit', async ({
    page,
    workspace,
  }) => {
    const originalDisk = readFileSync(workspace.gbFile, 'utf8');
    const originalCommits = await openTrackedFile(page, workspace);
    await enterEditMode(page);
    await typeBases(page, 'AAAAA');

    // window: wait well past the old 1500ms auto-save debounce.
    await page.waitForTimeout(2500);

    expect(readFileSync(workspace.gbFile, 'utf8')).toBe(originalDisk);
    expect(commitCount(workspace.dir)).toBe(originalCommits);
    await expect(page.locator('[data-testid="edit-mode-bar"]')).toBeVisible();
  });

  test('B3: Cmd-W (Close Tab) on a mid-edit tab prompts the unsaved dialog', async ({
    page,
    workspace,
    electronApp,
  }) => {
    await openFile(page, basename(workspace.gbFile));
    await enterEditMode(page);
    await typeBases(page, 'AAAAA');

    await page.waitForTimeout(2000);

    await triggerCloseActiveTab(electronApp);

    await expect(page.locator('button:has-text("Don\'t Save")')).toBeVisible({ timeout: 5000 });
    await expect(page.getByRole('button', { name: 'Cancel', exact: true })).toBeVisible();
  });

  test('B4: close-without-save discards — disk unchanged on reopen, no commit', async ({
    page,
    workspace,
    electronApp,
  }) => {
    const fileName = basename(workspace.gbFile);
    const originalDisk = readFileSync(workspace.gbFile, 'utf8');
    const originalCommits = await openTrackedFile(page, workspace);
    await enterEditMode(page);
    await typeBases(page, 'AAAAA');

    await page.waitForTimeout(2000);

    await triggerCloseActiveTab(electronApp);
    await page.locator('button:has-text("Don\'t Save")').click();

    await openFile(page, fileName);
    expect(readFileSync(workspace.gbFile, 'utf8')).toBe(originalDisk);
    expect(commitCount(workspace.dir)).toBe(originalCommits);
  });

  test('close dialog "Save" writes + commits the batch (the untested branch #279 flagged)', async ({
    page,
    workspace,
    electronApp,
  }) => {
    const originalDisk = readFileSync(workspace.gbFile, 'utf8');
    const originalCommits = await openTrackedFile(page, workspace);
    await enterEditMode(page);
    await typeBases(page, 'GGGGG');

    await triggerCloseActiveTab(electronApp);
    await page
      .getByLabel('Do you want to save changes?')
      .getByRole('button', { name: 'Save', exact: true })
      .click();

    await expect
      .poll(() => readFileSync(workspace.gbFile, 'utf8') !== originalDisk, { timeout: 10000 })
      .toBe(true);
    await expect
      .poll(() => commitCount(workspace.dir), { timeout: 10000 })
      .toBe(originalCommits + 1);
  });

  test('Discard reverts the batch — no write, no commit, edit mode exits', async ({
    page,
    workspace,
  }) => {
    const originalDisk = readFileSync(workspace.gbFile, 'utf8');
    const originalCommits = await openTrackedFile(page, workspace);
    await enterEditMode(page);
    await typeBases(page, 'AAAAA');

    await page.click('[data-testid="edit-mode-discard-btn"]');
    await expect(page.locator('[data-testid="edit-mode-bar"]')).not.toBeVisible({ timeout: 5000 });

    expect(readFileSync(workspace.gbFile, 'utf8')).toBe(originalDisk);
    expect(commitCount(workspace.dir)).toBe(originalCommits);
  });

  test('explicit Save still writes + commits exactly one commit (happy-path guard)', async ({
    page,
    workspace,
  }) => {
    const originalDisk = readFileSync(workspace.gbFile, 'utf8');
    const originalCommits = await openTrackedFile(page, workspace);
    await enterEditMode(page);
    await typeBases(page, 'GGGGG');

    await page.click('[data-testid="edit-mode-save-btn"]');
    await expect(page.locator('[data-testid="edit-mode-bar"]')).not.toBeVisible({ timeout: 10000 });

    await expect
      .poll(() => readFileSync(workspace.gbFile, 'utf8') !== originalDisk, { timeout: 10000 })
      .toBe(true);
    await expect
      .poll(() => commitCount(workspace.dir), { timeout: 10000 })
      .toBe(originalCommits + 1);
  });
});
