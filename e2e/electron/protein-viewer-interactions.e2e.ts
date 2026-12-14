// @electron-lane linux
import { basename } from 'node:path';
import { expect, fileTreeItemByName, test } from './electron-fixtures';
import { createTestWorkspace, type TestWorkspace } from './fixtures/git-workspace';

const workspaceTest = test.extend<{ workspace: TestWorkspace }>({
  // eslint-disable-next-line no-empty-pattern
  workspace: async ({}, use) => {
    const ws = createTestWorkspace({
      name: 'e2e-protein-viewer',
      fixture: 'structureMg1655MioC',
    });
    await use(ws);
    ws.cleanup();
  },
});

async function contextMenuLabels(page: import('@playwright/test').Page): Promise<string[]> {
  return page.evaluate(() =>
    Array.from(document.querySelectorAll('[role="menu"] [role="menuitem"]')).map(
      (item) => item.textContent?.trim() ?? ''
    )
  );
}

async function clickMenuItemContaining(
  page: import('@playwright/test').Page,
  pattern: RegExp
): Promise<void> {
  await page.getByRole('menuitem', { name: pattern }).click();
}

async function createProteinAndOpenViewer(page: import('@playwright/test').Page, gbFile: string) {
  await fileTreeItemByName(page, basename(gbFile)).dblclick();
  await expect(page.getByTestId('sequence-viewer-container')).toBeVisible({ timeout: 15_000 });
  const canvas = page.getByTestId('sequence-canvas-interactive');
  await expect(canvas).toBeVisible({ timeout: 15_000 });

  let found = false;
  for (const yOffset of [40, 30, 50, 60, 70, 80]) {
    await page.keyboard.press('Escape').catch(() => undefined);
    await canvas.click({ button: 'right', position: { x: 200, y: yOffset }, force: true });
    if ((await contextMenuLabels(page)).some((l) => /create amino acid sequence/i.test(l))) {
      found = true;
      break;
    }
  }
  if (!found) throw new Error('"Create amino acid sequence" menu item never appeared');
  await clickMenuItemContaining(page, /create amino acid sequence/i);
  await page.getByTestId('create-amino-acid-sequence-confirm').click();

  const track = page.getByTestId('protein-residue-track');
  await expect(track).toBeVisible({ timeout: 15_000 });
  return track;
}

workspaceTest.describe('interactive protein viewer', () => {
  workspaceTest(
    'drag-select a residue range, right-click, and backtranslate ONLY the selection',
    async ({ page, workspace }) => {
      test.setTimeout(60_000);
      await createProteinAndOpenViewer(page, workspace.gbFile);

      const r3 = page.getByTestId('protein-residue-3');
      const r8 = page.getByTestId('protein-residue-8');
      await r3.hover();
      await page.mouse.down();
      await r8.hover();
      await page.mouse.up();

      await r8.click({ button: 'right' });
      await expect(page.getByTestId('protein-sequence-context-menu')).toBeVisible();
      const labels = await contextMenuLabels(page);
      expect(labels).toEqual(
        expect.arrayContaining([
          'Copy Selection',
          'Backtranslate selection…',
          'View Structure',
          'Ask AI about this protein',
        ])
      );

      await clickMenuItemContaining(page, /backtranslate/i);
      const dialog = page.getByTestId('backtranslate-result-dialog');
      await expect(dialog).toBeVisible({ timeout: 10_000 });
      const dna = (await page.getByTestId('backtranslate-result-body').textContent())!.trim();
      expect(dna).toHaveLength(18);
      expect(dna).toMatch(/^[ACGT]+$/);
    }
  );

  workspaceTest(
    'right-clicking with no selection scopes the menu to the whole sequence',
    async ({ page, workspace }) => {
      test.setTimeout(60_000);
      await createProteinAndOpenViewer(page, workspace.gbFile);
      const firstResidue = page.getByTestId('protein-residue-1');

      await firstResidue.click({ button: 'right' });
      await expect(page.getByTestId('protein-sequence-context-menu')).toBeVisible();
      const labels = await contextMenuLabels(page);
      expect(labels).toContain('Copy Sequence');
      expect(labels).not.toContain('Copy Selection');

      await clickMenuItemContaining(page, /backtranslate/i);
      const dna = (await page.getByTestId('backtranslate-result-body').textContent())!.trim();
      expect(dna.length).toBeGreaterThan(18);
    }
  );
});
