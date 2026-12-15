import { test, expect, ensureWorkspaceSelected, type Page } from './base-fixtures';

async function openPlanner(page: Page) {
  await ensureWorkspaceSelected(page);
  await page.keyboard.press('ControlOrMeta+Shift+G');
  const wizard = page.getByTestId('adjacency-graph-wizard');
  await expect(wizard).toBeVisible();
  return wizard;
}

test.describe(
  'Adjacency Graph Wizard',
  {
    tag: process.env.EVIDENCE_TASK_ID === 'E2E-2733' ? '@evidence' : [],
  },
  () => {
    test('planner opens through the application shortcut and cannot run an empty pool', async ({
      desktopPage: page,
    }) => {
      const wizard = await openPlanner(page);
      await expect(
        wizard.getByText('Drop GenBank and primer files to infer assembly relationships')
      ).toBeVisible();
      await expect(
        wizard.getByRole('button', { name: 'Run Assembly Engine on 0 files', exact: true })
      ).toBeDisabled();
    });

    test('the wizard exposes the file-tree drop target', async ({ desktopPage: page }) => {
      const wizard = await openPlanner(page);
      await expect(wizard).toHaveAttribute('data-file-drop-zone', 'true');
    });

    test('drag the seeded GenBank file from the file tree and select it as the planning target', async ({
      desktopPage: page,
    }) => {
      const wizard = await openPlanner(page);
      const file = page.getByRole('treeitem', { name: 'plasmid gb', exact: true });
      await expect(file).toBeVisible();
      const fileBox = await file.boundingBox();
      const dropBox = await wizard.boundingBox();
      expect(fileBox).not.toBeNull();
      expect(dropBox).not.toBeNull();
      if (!fileBox || !dropBox)
        throw new Error('The fixture file and planner must have visible bounds.');
      const startX = fileBox.x + fileBox.width / 2;
      const startY = fileBox.y + fileBox.height / 2;
      await page.mouse.move(startX, startY);
      await page.mouse.down();
      await page.mouse.move(startX + 10, startY, { steps: 2 });
      await expect(page.getByTestId('file-drag-preview')).toBeVisible();
      await page.mouse.move(dropBox.x + dropBox.width / 2, dropBox.y + dropBox.height / 2, {
        steps: 15,
      });
      await page.mouse.up();
      await expect(page.getByTestId('file-drag-preview')).toBeHidden();
      const picker = wizard.getByRole('combobox', { name: 'Planning target', exact: true });
      await expect(picker).toBeVisible();
      await picker.selectOption({ value: '/mock/test/workspace/plasmid.gb' });
      await expect(picker).toHaveValue('/mock/test/workspace/plasmid.gb');
      await expect(
        wizard.getByRole('button', { name: 'Find minimum route for plasmid', exact: true })
      ).toBeEnabled();
    });
  }
);
