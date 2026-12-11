// @electron-lane linux
import { renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { expect, fileTreeItemByName, test as base } from './electron-fixtures';
import { createTestWorkspace, type TestWorkspace } from './fixtures/git-workspace';
import type { Page } from '@playwright/test';

const ORIGINAL = 'ATGGCTGAATTTCCGAAAGGTTCTTATTAA';
const REPLACEMENT = `${ORIGINAL}GG`;
const FILE_NAME = 'Docs_sequence_edit_02.gb';

const test = base.extend<{ workspace: TestWorkspace }>({
  // eslint-disable-next-line no-empty-pattern
  workspace: async ({}, use) => {
    const workspace = createTestWorkspace({ name: 'docs-sequence-edit-restart' });
    const file = join(workspace.dir, FILE_NAME);
    renameSync(workspace.gbFile, file);
    workspace.gbFile = file;
    writeFileSync(
      file,
      [
        'LOCUS       Docs_sequence_edit_02 30 bp    DNA     linear   SYN 13-SEP-2026',
        'FEATURES             Location/Qualifiers',
        'ORIGIN',
        `        1 ${ORIGINAL.toLowerCase()}`,
        '//',
        '',
      ].join('\n')
    );
    workspace.git('add -A');
    workspace.git('commit -m "add sequence edit guide fixture"');
    try {
      await use(workspace);
    } finally {
      workspace.cleanup();
    }
  },
});

async function openSequence(page: Page): Promise<void> {
  await fileTreeItemByName(page, FILE_NAME).dblclick();
  await expect(page.getByTestId('sequence-viewer-container')).toBeVisible({ timeout: 15_000 });
}

async function expectExactFind(page: Page, sequence: string, range: string): Promise<void> {
  const viewer = page.getByTestId('sequence-viewer-container');
  await viewer.click();
  await page.keyboard.press('ControlOrMeta+f');
  const input = page.getByPlaceholder('Search DNA bases...');
  await expect(input).toBeVisible();
  await expect(page.getByRole('button', { name: 'Search mode: DNA bases' })).toBeVisible();
  await input.fill(sequence);
  const result = page.getByTestId('findbar-aa-result-row');
  await expect(result).toHaveCount(1);
  await expect(result).toContainText(range);
  await page.getByRole('button', { name: 'Close find bar' }).click();
}

test('replace 30 bases with 32, save, restart, and reopen the same file', async ({
  page,
  workspace,
  relaunchElectron,
}) => {
  await openSequence(page);
  await expectExactFind(page, ORIGINAL, '1 → 30');

  await page.getByRole('button', { name: 'Edit sequence' }).click();
  const editingBar = page.getByTestId('edit-mode-bar');
  await expect(editingBar).toBeVisible();
  await expect(editingBar.getByRole('button', { name: 'Discard' })).toBeVisible();
  await expect(editingBar.getByRole('button', { name: 'Save' })).toBeVisible();

  const viewer = page.getByTestId('sequence-canvas-interactive');
  await viewer.click({ position: { x: 100, y: 50 }, force: true });
  await page.keyboard.press('ControlOrMeta+a');
  await page.keyboard.type(REPLACEMENT);
  await expect(page.getByTestId('sequence-info-bar')).toContainText('32 bp');
  await editingBar.getByRole('button', { name: 'Save' }).click();
  await expect(editingBar).toBeHidden({ timeout: 15_000 });
  await expectExactFind(page, REPLACEMENT, '1 → 32');

  page = await relaunchElectron(workspace.dir);
  await openSequence(page);
  await expectExactFind(page, REPLACEMENT, '1 → 32');
});
