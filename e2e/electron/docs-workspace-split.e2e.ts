// @electron-lane linux
import { sequenceFixtureTreeItem } from './helpers/workspace-file-tree-readiness';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Page } from '@playwright/test';

import { expect, test as base } from './electron-fixtures';
import { createTestWorkspace, type TestWorkspace } from './fixtures/git-workspace';

const SEQUENCE_A = 'ATGGCTGAATTTCCGAAAGGTTCTTATTAA';
const SEQUENCE_B = 'CGTACCATGAGTCCGATTCAGGACCTTGAC';

function linearGenBank(name: string, sequence: string): string {
  return [
    `LOCUS       ${name.padEnd(16)} ${sequence.length} bp    DNA     linear   SYN 13-SEP-2026`,
    'DEFINITION  DNAForge documentation split-pane fixture.',
    `ACCESSION   ${name}`,
    'FEATURES             Location/Qualifiers',
    'ORIGIN',
    `        1 ${sequence.toLowerCase()}`,
    '//',
    '',
  ].join('\n');
}

const test = base.extend<{ workspace: TestWorkspace }>({
  // eslint-disable-next-line no-empty-pattern
  workspace: async ({}, use) => {
    const workspace = createTestWorkspace({ name: 'docs-workspace-split' });
    writeFileSync(
      join(workspace.dir, 'Docs_split_A_03.gb'),
      linearGenBank('DOCS_SPLIT_A_03', SEQUENCE_A)
    );
    writeFileSync(
      join(workspace.dir, 'Docs_split_B_03.gb'),
      linearGenBank('DOCS_SPLIT_B_03', SEQUENCE_B)
    );
    workspace.git('add Docs_split_A_03.gb Docs_split_B_03.gb');
    workspace.git('commit -m "add split guide fixtures"');
    await use(workspace);
    workspace.cleanup();
  },
});

async function panelForTab(page: Page, tabLabel: string): Promise<string> {
  return page.evaluate((label) => {
    const store = (
      window as unknown as {
        __canvasStore: {
          getState: () => {
            panels: Record<string, { tabs: Array<{ label: string }> }>;
          };
        };
      }
    ).__canvasStore.getState();
    const entry = Object.entries(store.panels).find(([, panel]) =>
      panel.tabs.some((tab) => tab.label === label)
    );
    if (!entry) throw new Error(`No panel contains ${label}`);
    return entry[0];
  }, tabLabel);
}

async function findExactSequence(page: Page, tabLabel: string, sequence: string): Promise<void> {
  await page.getByRole('tab', { name: tabLabel }).click();
  await page.keyboard.press(process.platform === 'darwin' ? 'Meta+f' : 'Control+f');
  const input = page.getByPlaceholder('Search DNA bases...');
  await expect(input).toBeVisible();
  await input.fill(sequence);
  const result = page.getByTestId('findbar-aa-result-row');
  await expect(result).toHaveCount(1);
  await expect(result).toContainText('1 → 30');
  await page.getByRole('button', { name: 'Close find bar' }).click();
}

test('split two sequences right and find the exact bases in each selected pane', async ({
  page,
  workspace,
}) => {
  const labelA = 'Docs_split_A_03';
  const labelB = 'Docs_split_B_03';
  await sequenceFixtureTreeItem(
    page,
    workspace.dir,
    join(workspace.dir, `${labelA}.gb`)
  ).dblclick();
  await sequenceFixtureTreeItem(
    page,
    workspace.dir,
    join(workspace.dir, `${labelB}.gb`)
  ).dblclick();

  const tabA = page.getByRole('tab', { name: labelA });
  const tabB = page.getByRole('tab', { name: labelB });
  await expect(tabA).toBeVisible({ timeout: 30_000 });
  await expect(tabB).toBeVisible({ timeout: 30_000 });
  expect(await panelForTab(page, labelA)).toBe(await panelForTab(page, labelB));

  await tabA.click({ button: 'right' });
  await page.getByTestId('tab-context-menu').getByText('Split Right', { exact: true }).click();
  await expect(page.locator('[data-panel-content]')).toHaveCount(2);
  expect(await panelForTab(page, labelA)).not.toBe(await panelForTab(page, labelB));
  await expect(page.getByTestId('sequence-viewer-container')).toHaveCount(2);

  await findExactSequence(page, labelA, SEQUENCE_A);
  await findExactSequence(page, labelB, SEQUENCE_B);
  await expect(page.getByTestId('sequence-viewer-container')).toHaveCount(2);
});
