// @electron-lane linux
import { readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { expect, test as base } from './electron-fixtures';
import { createTestWorkspace, type TestWorkspace } from './fixtures/git-workspace';

const BASES = 'ATGGCTGAATTTCCGAAAGGTTCTTATTAA';

const test = base.extend<{ workspace: TestWorkspace }>({
  // eslint-disable-next-line no-empty-pattern
  workspace: async ({}, use) => {
    const workspace = createTestWorkspace({ name: 'docs-sequence-translation' });
    const file = join(workspace.dir, 'Docs_sequence_tools_02.gb');
    renameSync(workspace.gbFile, file);
    workspace.gbFile = file;
    writeFileSync(
      file,
      [
        'LOCUS       Docs_sequence_tools_02 30 bp    DNA     linear   SYN 13-SEP-2026',
        'FEATURES             Location/Qualifiers',
        'ORIGIN',
        `        1 ${BASES.toLowerCase()}`,
        '//',
        '',
      ].join('\n')
    );
    workspace.git('add -A');
    workspace.git('commit -m "add translation guide fixture"');
    try {
      await use(workspace);
    } finally {
      workspace.cleanup();
    }
  },
});

test('select all 30 bases and inspect the documented forward-frame translation', async ({
  page,
  workspace,
}) => {
  const sourceBefore = readFileSync(workspace.gbFile);
  await page
    .locator('[data-testid="file-tree-item"]')
    .filter({ hasText: 'Docs_sequence_tools_02' })
    .dblclick();
  const viewer = page.getByTestId('sequence-viewer-container');
  await expect(viewer).toBeVisible({ timeout: 15_000 });

  await viewer.click();
  await page.keyboard.press('ControlOrMeta+a');
  await expect(page.getByTestId('selection-length')).toHaveText('30 bp');

  const canvas = page.getByTestId('sequence-canvas-interactive');
  const copyTranslation = page.getByRole('menuitem', { name: 'Copy Translation', exact: true });
  for (const position of [
    { x: 120, y: 50 },
    { x: 300, y: 50 },
    { x: 500, y: 50 },
  ]) {
    await canvas.click({ button: 'right', position, force: true });
    if ((await copyTranslation.count()) > 0) break;
    await page.keyboard.press('Escape');
  }
  await copyTranslation.click();

  const dialog = page.getByTestId('copy-translation-dialog');
  await expect(dialog).toBeVisible();
  await expect(dialog).toContainText('30 bp selected');
  await expect(dialog.getByTestId('translation-frame-forward-1')).toContainText('MAEFPKGSY*');
  await expect(dialog.getByTestId('translation-frame-length-forward-1')).toHaveText('10 aa');
  await dialog.getByTestId('copy-translation-dialog-close').click();
  await expect(dialog).toBeHidden();
  expect(readFileSync(workspace.gbFile)).toEqual(sourceBefore);
});

test('clipboard rejection retains the selected translation for a successful retry', async ({
  page,
  workspace,
}) => {
  const sourceBefore = readFileSync(workspace.gbFile);
  await page
    .locator('[data-testid="file-tree-item"]')
    .filter({ hasText: 'Docs_sequence_tools_02' })
    .dblclick();
  const viewer = page.getByTestId('sequence-viewer-container');
  await expect(viewer).toBeVisible({ timeout: 15_000 });
  await viewer.click();
  await page.keyboard.press('ControlOrMeta+a');
  await expect(page.getByTestId('selection-length')).toHaveText('30 bp');
  const canvas = page.getByTestId('sequence-canvas-interactive');
  const copyTranslation = page.getByRole('menuitem', { name: 'Copy Translation', exact: true });
  for (const position of [
    { x: 120, y: 50 },
    { x: 300, y: 50 },
    { x: 500, y: 50 },
  ]) {
    await canvas.click({ button: 'right', position, force: true });
    if ((await copyTranslation.count()) > 0) break;
    await page.keyboard.press('Escape');
  }
  await copyTranslation.click();
  await page.evaluate(() => {
    const writes: string[] = [];
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: {
        async writeText(text: string) {
          writes.push(text);
          if (writes.length === 1) throw new DOMException('Denied', 'NotAllowedError');
        },
        async readText() {
          return JSON.stringify(writes);
        },
      },
    });
  });

  const dialog = page.getByTestId('copy-translation-dialog');
  const frame = dialog.getByTestId('translation-frame-forward-1');
  await frame.click();
  await expect(page.getByText('Failed to copy translation', { exact: true })).toBeVisible();
  await expect(dialog).toBeVisible();
  await expect(dialog).toContainText('30 bp selected');
  await expect(dialog.getByTestId('copy-translation-genetic-code')).toContainText(
    'Genetic code 1 — Standard'
  );
  await expect(frame).toContainText('MAEFPKGSY*');
  await frame.click();
  await expect(dialog).toBeHidden();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(
    JSON.stringify(['MAEFPKGSY*', 'MAEFPKGSY*'])
  );
  expect(readFileSync(workspace.gbFile)).toEqual(sourceBefore);
});

test('a pending clipboard write cannot duplicate or close a reopened translation dialog', async ({
  page,
  workspace,
}) => {
  const sourceBefore = readFileSync(workspace.gbFile);
  await page
    .locator('[data-testid="file-tree-item"]')
    .filter({ hasText: 'Docs_sequence_tools_02' })
    .dblclick();
  const viewer = page.getByTestId('sequence-viewer-container');
  await expect(viewer).toBeVisible({ timeout: 15_000 });
  await viewer.click();
  await page.keyboard.press('ControlOrMeta+a');
  await expect(page.getByTestId('selection-length')).toHaveText('30 bp');
  const canvas = page.getByTestId('sequence-canvas-interactive');
  const copyTranslation = page.getByRole('menuitem', { name: 'Copy Translation', exact: true });
  for (const position of [
    { x: 120, y: 50 },
    { x: 300, y: 50 },
    { x: 500, y: 50 },
  ]) {
    await canvas.click({ button: 'right', position, force: true });
    if ((await copyTranslation.count()) > 0) break;
    await page.keyboard.press('Escape');
  }
  await copyTranslation.click();
  await page.evaluate(() => {
    const writes: string[] = [];
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: {
        writeText(text: string) {
          writes.push(text);
          if (writes.length === 1) {
            return new Promise<void>((resolve) => {
              window.addEventListener('release-owned-clipboard-write', () => resolve(), {
                once: true,
              });
            });
          }
          return Promise.resolve();
        },
        async readText() {
          return JSON.stringify(writes);
        },
      },
    });
  });
  const dialog = page.getByTestId('copy-translation-dialog');
  const forward = dialog.getByTestId('translation-frame-forward-1');
  const reverse = dialog.getByTestId('translation-frame-reverse-1');
  await forward.click();
  await expect(forward).toBeDisabled();
  await expect(reverse).toBeDisabled();
  await forward.evaluate((button: HTMLButtonElement) => button.click());
  await reverse.evaluate((button: HTMLButtonElement) => button.click());
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(
    JSON.stringify(['MAEFPKGSY*'])
  );
  await dialog.getByTestId('copy-translation-dialog-close').click();
  await expect(dialog).toBeHidden();
  for (const position of [
    { x: 120, y: 50 },
    { x: 300, y: 50 },
    { x: 500, y: 50 },
  ]) {
    await canvas.click({ button: 'right', position, force: true });
    if ((await copyTranslation.count()) > 0) break;
    await page.keyboard.press('Escape');
  }
  await copyTranslation.click();
  await expect(dialog).toBeVisible();
  await expect(forward).toBeEnabled();
  await page.evaluate(() => window.dispatchEvent(new Event('release-owned-clipboard-write')));
  await expect(dialog).toBeVisible();
  await expect(page.getByText('Copied MAEFPKGSY*', { exact: true })).toHaveCount(0);
  await forward.click();
  await expect(dialog).toBeHidden();
  await expect(page.getByText('Copied MAEFPKGSY*', { exact: true })).toHaveCount(1);
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(
    JSON.stringify(['MAEFPKGSY*', 'MAEFPKGSY*'])
  );
  expect(readFileSync(workspace.gbFile)).toEqual(sourceBefore);
});
