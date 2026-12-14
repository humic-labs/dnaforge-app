import { test, expect } from '../scenario-fixtures';
import { ensureAssemblyDrawerOpen } from '../helpers/assembly-drawer';
import { createWorkbenchScenario } from './fixtures';

test.describe('junction workbench smoke', () => {
  test('shows only its Draft controls before draft data exists', async ({
    desktopPage,
    applyScenario,
  }) => {
    await applyScenario(createWorkbenchScenario({ drafted: false }));
    await ensureAssemblyDrawerOpen(desktopPage);

    const workbench = desktopPage.getByTestId('junction-workbench');
    await expect(workbench).toBeVisible();
    await expect(workbench.getByTestId('draft-assembly-button')).toBeVisible();
    await expect(workbench.getByTestId('junction-workbench-card')).toHaveCount(0);
    await expect(desktopPage.getByText('No junction workbench data is available.')).toHaveCount(0);
    await expect(desktopPage.getByText(/No primer design yet/)).toHaveCount(0);
  });
});
