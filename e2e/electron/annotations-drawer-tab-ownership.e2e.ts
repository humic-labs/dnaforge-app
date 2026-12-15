// @electron-lane linux
import { test, expect, fileTreeItemByName } from './electron-fixtures';
import { basename } from 'path';

test.describe('annotations drawer — tab ownership survives a drawer remount', () => {
  test.beforeEach(async ({ page, workspace }) => {
    const fileName = basename(workspace.gbFile);
    await fileTreeItemByName(page, fileName).dblclick();
    await expect(page.locator('[data-testid="sequence-viewer-container"]')).toBeVisible({
      timeout: 10_000,
    });
  });

  test('reopening the drawer keeps the pLannotate tab (single source of truth)', async ({
    page,
  }) => {
    const openDrawerButton = page.getByTestId('toolbar-auto-annotate');
    const plannotateTab = page.getByRole('tab', { name: /plannotate/i });
    const runButton = page.getByRole('button', { name: /run plannotate/i });

    await openDrawerButton.click();
    await plannotateTab.click();
    await expect(runButton).toBeVisible();

    await openDrawerButton.click();
    await expect(runButton).toBeHidden();

    await openDrawerButton.click();
    await expect(runButton).toBeVisible();
    await expect(plannotateTab).toHaveAttribute('aria-selected', 'true');
  });
});
