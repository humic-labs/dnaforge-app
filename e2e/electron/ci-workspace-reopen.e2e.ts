// @electron-lane linux

import { jsonAttachment } from '../helpers/test-attachments';
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import type { Page } from '@playwright/test';

import { TextEditorTab } from '../page-objects/components/TextEditorTab';
import { expect, test as base } from './electron-fixtures';

const COUNT = 250;
const SAVED = 'Recovered result 000\nReads: 42\nReviewed after recovery';

const test = base.extend({
  workspace: async ({ workspace }, use) => {
    const results = join(workspace.dir, 'recovered-results');
    mkdirSync(results);
    for (let index = 0; index < COUNT; index += 1) {
      const id = String(index).padStart(3, '0');
      writeFileSync(join(results, `result-${id}.txt`), `Recovered result ${id}\nReads: 42`);
    }
    workspace.git('add recovered-results');
    workspace.git('commit -m "add recovered result fixtures"');
    await use(workspace);
  },
});

function row(page: Page, file: string) {
  return page.locator(`[data-testid="file-tree-item"][data-entry-path=${JSON.stringify(file)}]`);
}

async function openResult(page: Page, root: string) {
  await expect(page.getByTestId('files-button')).toBeVisible();
  if ((await page.getByTestId('files-sidebar').getAttribute('aria-hidden')) === 'true') {
    await page.getByTestId('files-button').click();
  }
  const folder = row(page, join(root, 'recovered-results'));
  await expect(
    folder,
    'a populated native project must expose its real result folder'
  ).toBeVisible();
  if ((await folder.getAttribute('aria-expanded')) !== 'true') await folder.click();
  const file = row(page, join(root, 'recovered-results/result-000.txt'));
  await expect(file, 'the visible tree must contain the recovered result').toBeVisible();
  await file.dblclick();
  const editor = new TextEditorTab(page);
  await editor.waitForLoad();
  await editor.expectFilename('result-000.txt');
  return editor;
}

test('populated project remains usable after native save and restart without a fixture remount', async ({
  page,
  workspace,
  relaunchElectron,
}, testInfo) => {
  test.setTimeout(90_000);
  const errors: string[] = [];
  const watch = (target: Page) => {
    target.on('pageerror', (error) => errors.push(error.message));
    target.on('console', (message) => {
      if (
        message.type() === 'error' &&
        /FileBrowser|readDirectory|WorkspaceSession|LOCAL_WORKSPACE_CONFLICT/.test(message.text())
      )
        errors.push(message.text());
    });
  };
  watch(page);
  const folder = join(workspace.dir, 'recovered-results');
  expect(readdirSync(folder)).toHaveLength(COUNT);
  const listed = await page.evaluate(
    (workspaceRoot) =>
      window.electronAPI.workspace.listChildren({
        workspaceRoot,
        parentRelativePath: 'recovered-results',
      }),
    workspace.dir
  );
  expect(
    listed.entries.filter((entry) => entry.kind === 'filesystem' && entry.isFile)
  ).toHaveLength(COUNT);
  expect(listed.partialError).toBeNull();
  expect(existsSync(workspace.gbFile)).toBe(true);
  await testInfo.attach(
    'narrow-file-and-index-checks',
    jsonAttachment({
      nativeResultFiles: COUNT,
      head: workspace.git('rev-parse HEAD'),
      primarySequence: relative(workspace.dir, workspace.gbFile),
    })
  );

  const editor = await openResult(page, workspace.dir);
  await editor.expectContent('Recovered result 000\nReads: 42');
  await editor.setContent(SAVED);
  await editor.clickSave();
  await editor.expectNotModified();
  await expect.poll(() => readFileSync(join(folder, 'result-000.txt'), 'utf8')).toBe(SAVED);

  const app = await relaunchElectron(undefined, 'app');
  const reopened = await app.firstWindow();
  watch(reopened);
  await reopened.waitForLoadState('domcontentloaded');
  const reopenedEditor = await openResult(reopened, workspace.dir);
  await reopenedEditor.expectContent(SAVED);
  await reopenedEditor.expectNotModified();
  expect(readdirSync(folder)).toHaveLength(COUNT);
  expect(readFileSync(join(folder, 'result-249.txt'), 'utf8')).toBe(
    'Recovered result 249\nReads: 42'
  );
  expect(errors).toEqual([]);
});
