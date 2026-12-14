import { test, expect } from './scenario-fixtures';

test('F22 project library distinguishes confirmed no-match and retains an unsent create draft through refresh @scenario @evidence', async ({
  desktopPage,
  applyScenario,
}) => {
  await applyScenario({
    workspace: {
      folders: [{ path: '/mock/test/workspace', name: 'Controlled project' }],
      selectedPath: '/mock/test/workspace',
    },
  });
  const sidebar = desktopPage.getByTestId('files-sidebar');
  if ((await sidebar.getAttribute('aria-hidden')) === 'true')
    await desktopPage.getByTestId('files-button').click();
  await expect(sidebar).toBeVisible();
  await desktopPage.getByRole('button', { name: 'Manage projects', exact: true }).click();
  const popover = desktopPage.getByTestId('project-switcher-popover');
  await expect(popover.getByRole('button', { name: 'Refresh projects' })).toBeEnabled();
  await expect(popover.getByRole('alert')).toHaveCount(0);
  await popover.getByTestId('project-switcher-search').fill('Controlled unmatched filter');
  await expect(popover.getByText('No matching projects', { exact: true }).first()).toBeVisible();
  await popover.getByTestId('project-switcher-new-project').click();
  await popover.getByLabel('New project name').fill('Controlled unsent draft');
  await popover.getByRole('button', { name: 'Refresh projects' }).click();
  await expect(popover.getByRole('button', { name: 'Refresh projects' })).toBeEnabled();
  await expect(popover.getByLabel('New project name')).toHaveValue('Controlled unsent draft');
  await expect(popover.getByTestId('project-switcher-search')).toHaveValue(
    'Controlled unmatched filter'
  );
  await expect(popover.getByRole('alert')).toHaveCount(0);
});
