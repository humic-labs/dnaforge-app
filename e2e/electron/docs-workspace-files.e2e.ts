// @electron-lane linux
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Locator, Page } from '@playwright/test';

import { expect, test as base } from './electron-fixtures';
import { createTestWorkspace, type TestWorkspace } from './fixtures/git-workspace';
import { TextEditorTab } from '../page-objects/components/TextEditorTab';

const SAMPLE_TEXT = 'Synthetic local file\nSample A: unchanged';
const NOTES_BEFORE = 'Local text note\nSample A: pending';
const NOTES_AFTER = 'Local text note\nSample A: recorded\nReviewer: documentation';

const test = base.extend<{ workspace: TestWorkspace }>({
  // eslint-disable-next-line no-empty-pattern
  workspace: async ({}, use) => {
    const workspace = createTestWorkspace({ name: 'docs-workspace-files' });
    writeFileSync(join(workspace.dir, 'sample.txt'), SAMPLE_TEXT);
    writeFileSync(join(workspace.dir, 'keep.txt'), 'Untouched sibling fixture\n');
    writeFileSync(join(workspace.dir, 'notes.txt'), NOTES_BEFORE);
    workspace.git('add sample.txt keep.txt notes.txt');
    workspace.git('commit -m "add workspace guide fixtures"');
    await use(workspace);
    workspace.cleanup();
  },
});

function fileRow(page: Page, path: string): Locator {
  const cssPath = path.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
  return page.locator(`[data-testid="file-tree-item"][data-entry-path="${cssPath}"]`);
}

async function commitInlineName(page: Page, name: string): Promise<void> {
  const input = page.getByTestId('file-tree-rename-input');
  await expect(input).toBeVisible();
  await input.fill(name);
  await input.press('Enter');
}

async function expandIfClosed(folder: Locator): Promise<void> {
  if ((await folder.getAttribute('aria-expanded')) === 'false') await folder.click();
  await expect(folder).toHaveAttribute('aria-expanded', 'true');
}

async function dragOnto(page: Page, source: Locator, destination: Locator): Promise<void> {
  await destination.evaluate((element) =>
    element.scrollIntoView({ block: 'center', inline: 'nearest' })
  );
  await expect(destination).toBeInViewport();
  const sourceBox = await source.boundingBox();
  const destinationBox = await destination.boundingBox();
  if (!sourceBox || !destinationBox) throw new Error('Guide drag target has no layout box.');
  const sourceCenter = {
    x: sourceBox.x + sourceBox.width / 2,
    y: sourceBox.y + sourceBox.height / 2,
  };
  const destinationCenter = {
    x: destinationBox.x + destinationBox.width / 2,
    y: destinationBox.y + destinationBox.height / 2,
  };
  const scrollBox = await page.getByTestId('file-browser-scroll-container').boundingBox();
  if (scrollBox) {
    const scrollTop = scrollBox.y;
    const scrollBottom = scrollBox.y + scrollBox.height;
    const destinationPoints = [
      destinationBox.y + 2,
      destinationCenter.y,
      destinationBox.y + destinationBox.height - 2,
    ];
    destinationCenter.y = destinationPoints.reduce((best, point) => {
      const bestEdgeDistance = Math.min(best - scrollTop, scrollBottom - best);
      const pointEdgeDistance = Math.min(point - scrollTop, scrollBottom - point);
      return pointEdgeDistance > bestEdgeDistance ? point : best;
    });
  }
  await page.mouse.move(sourceCenter.x, sourceCenter.y);
  await page.mouse.down();
  await page.mouse.move(sourceCenter.x + 8, sourceCenter.y + 8, { steps: 4 });
  await expect(page.getByTestId('file-drag-preview')).toBeVisible();
  await page.mouse.move(destinationCenter.x, destinationCenter.y);
  const dropWasActive = await destination.getAttribute('data-drop-active');
  await page.mouse.up();
  expect(dropWasActive).toBe('true');
}

test('create a folder, rename and move a text file, then reopen it after an app restart', async ({
  page,
  workspace,
  relaunchElectron,
}) => {
  const samplePath = join(workspace.dir, 'sample.txt');
  const folderPath = join(workspace.dir, 'Reviewed files');
  const renamedPath = join(workspace.dir, 'reviewed.txt');
  const movedPath = join(folderPath, 'reviewed.txt');
  const sample = fileRow(page, samplePath);
  await expect(sample).toBeVisible({ timeout: 15_000 });

  await sample.click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'New Folder' }).click();
  await commitInlineName(page, 'Reviewed files');
  const folder = fileRow(page, folderPath);
  await expect(folder).toBeVisible();

  await sample.click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Rename' }).click();
  const renameInput = page.getByTestId('file-tree-rename-input');
  await expect(renameInput).toBeFocused();
  const renameLayout = await renameInput.evaluate((input) => {
    const row = input.closest('[role="treeitem"]');
    if (!row) throw new Error('Rename input is not inside a file row.');
    const field = input.getBoundingClientRect();
    const item = row.getBoundingClientRect();
    return { remainingWidth: item.right - field.right, fieldWidth: field.width };
  });
  expect(renameLayout.fieldWidth).toBeGreaterThan(100);
  expect(renameLayout.remainingWidth).toBeLessThan(16);
  await renameInput.evaluate((input: HTMLInputElement) => {
    input.setSelectionRange(input.value.length, input.value.length);
  });
  const caretBeforeArrow = await renameInput.evaluate(
    (input: HTMLInputElement) => input.selectionStart
  );
  await renameInput.press('ArrowLeft');
  await expect(renameInput).toBeFocused();
  expect(await renameInput.evaluate((input: HTMLInputElement) => input.selectionStart)).toBe(
    caretBeforeArrow! - 1
  );
  await commitInlineName(page, 'reviewed.txt');
  const renamed = fileRow(page, renamedPath);
  await expect(renamed).toBeVisible();
  expect(readFileSync(renamedPath, 'utf8')).toBe(SAMPLE_TEXT);

  await expect(page.getByRole('status').filter({ hasText: 'File renamed.' })).toBeHidden();
  await dragOnto(page, renamed, folder);
  await expect.poll(() => existsSync(movedPath)).toBe(true);
  expect(existsSync(renamedPath)).toBe(false);
  await expandIfClosed(folder);
  await fileRow(page, movedPath).dblclick();
  const editor = new TextEditorTab(page);
  await editor.waitForLoad();
  await editor.expectFilename('reviewed.txt');
  await editor.expectContent(SAMPLE_TEXT.trimEnd());

  const restartedPage = await relaunchElectron();
  const restartedFolder = fileRow(restartedPage, folderPath);
  await expect(restartedFolder).toBeVisible({ timeout: 15_000 });
  await expandIfClosed(restartedFolder);
  await fileRow(restartedPage, movedPath).dblclick();
  const restartedEditor = new TextEditorTab(restartedPage);
  await restartedEditor.waitForLoad();
  await restartedEditor.expectFilename('reviewed.txt');
  await restartedEditor.expectContent(SAMPLE_TEXT.trimEnd());
  expect(existsSync(samplePath)).toBe(false);
  expect(existsSync(renamedPath)).toBe(false);
  expect(readFileSync(join(workspace.dir, 'keep.txt'), 'utf8')).toBe('Untouched sibling fixture\n');
});

test('open, edit, save, and reopen a local text file after an app restart', async ({
  page,
  workspace,
  relaunchElectron,
}) => {
  const notesPath = join(workspace.dir, 'notes.txt');
  await fileRow(page, notesPath).dblclick();
  const editor = new TextEditorTab(page);
  await editor.waitForLoad();
  await editor.expectFilename('notes.txt');
  await editor.expectContent(NOTES_BEFORE.trimEnd());
  await editor.setContent(NOTES_AFTER);
  await editor.expectModified();
  await editor.clickSave();
  await editor.expectSaveSuccess();
  await editor.expectNotModified();
  await expect.poll(() => readFileSync(notesPath, 'utf8')).toBe(NOTES_AFTER);

  const restartedPage = await relaunchElectron();
  await fileRow(restartedPage, notesPath).dblclick();
  const restartedEditor = new TextEditorTab(restartedPage);
  await restartedEditor.waitForLoad();
  await restartedEditor.expectFilename('notes.txt');
  await restartedEditor.expectContent(NOTES_AFTER);
  await restartedEditor.expectNotModified();
  await expect(
    restartedEditor.container.getByRole('button', { name: 'Save', exact: true })
  ).toHaveCount(0);
});
