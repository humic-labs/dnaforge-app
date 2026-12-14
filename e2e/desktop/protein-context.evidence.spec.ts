import { test, expect } from './base-fixtures';
import type { DesktopTestWindow } from '../helpers/desktop-test-window';

test('@evidence stale clone alignment prevents protein-context inspection', async ({
  desktopPage,
}) => {
  await desktopPage.waitForFunction(
    () =>
      typeof (window as unknown as DesktopTestWindow).__scenarios?.applyScenarioDev === 'function'
  );
  await desktopPage.evaluate(async () => {
    const scenarios = (window as unknown as DesktopTestWindow).__scenarios;
    await scenarios.applyScenarioDev(scenarios.staleAlignmentSession({ isStale: true }));
  });
  await expect(desktopPage.getByTestId('sequence-loaded')).toBeVisible();
  await desktopPage.getByTestId('toolbar-alignments').click();
  await desktopPage
    .getByRole('listbox', { name: 'Mutations', exact: true })
    .getByRole('option')
    .first()
    .click();
  await expect(
    desktopPage.getByRole('button', { name: 'View protein context', exact: true })
  ).toBeDisabled();
  await expect(
    desktopPage.getByText('Re-run this alignment before mapping changes to the current protein.', {
      exact: true,
    })
  ).toBeVisible();
  await expect(desktopPage.getByTestId('structure-drawer-content')).toHaveCount(0);
});
