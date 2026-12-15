// @electron-lane linux
import { renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test as base } from './electron-fixtures';
import { createTestWorkspace, type TestWorkspace } from './fixtures/git-workspace';

const bases = 'ACGTACGTACGAATTCTGCACTGCACTGCA';
const firstFragment = bases.slice(0, 11);

const test = base.extend<{ workspace: TestWorkspace }>({
  // eslint-disable-next-line no-empty-pattern
  workspace: async ({}, use) => {
    const ws = createTestWorkspace({ name: 'docs-digest-copy' });
    const file = join(ws.dir, 'Docs_digest_copy.gb');
    renameSync(ws.gbFile, file);
    ws.gbFile = file;
    writeFileSync(
      file,
      [
        'LOCUS       Docs_digest_copy       30 bp    DNA     linear   SYN 01-JAN-2026',
        'FEATURES             Location/Qualifiers',
        'ORIGIN',
        '        1 ACGTACGTAC GAATTCTGCA CTGCACTGCA',
        '//',
        '',
      ].join('\n')
    );
    ws.git('add -A');
    ws.git('commit -m "Add synthetic digest copy input"');
    try {
      await use(ws);
    } finally {
      ws.cleanup();
    }
  },
});

test('copy one EcoRI virtual fragment through visible controls', async ({ page, electronApp }) => {
  const previousClipboard = await electronApp.evaluate(({ clipboard }) => clipboard.readText());
  try {
    await page
      .locator('[data-testid="file-tree-item"]')
      .filter({ hasText: 'Docs_digest_copy' })
      .dblclick();
    await expect(page.getByTestId('sequence-loaded')).toBeVisible({ timeout: 15000 });
    await page.getByTestId('toolbar-restriction-enzymes').click();
    await page.getByPlaceholder('Name').fill('EcoRI');
    await page
      .getByTestId('restriction-enzymes-drawer')
      .getByText('EcoRI', { exact: false })
      .first()
      .click();
    await expect(page.getByText('Active Enzymes (1)')).toBeVisible();
    await page.getByTitle('Virtual digest with EcoRI').click();
    const panel = page.getByTestId('virtual-digest-panel');
    await expect(panel).toContainText('EcoRI • 2 fragments');
    const firstRow = panel.getByTestId('fragment-row-0');
    await expect(firstRow).toContainText('11 bp');
    await firstRow.getByTitle('Copy fragment sequence to clipboard').click();
    await expect(firstRow).toContainText('Copied');
    await expect
      .poll(() => electronApp.evaluate(({ clipboard }) => clipboard.readText()))
      .toBe(firstFragment);
  } finally {
    await electronApp.evaluate(
      ({ clipboard }, text) => clipboard.writeText(text),
      previousClipboard
    );
  }
});
