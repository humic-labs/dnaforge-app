// @electron-lane linux
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test as base, expect } from './electron-fixtures';

const keptContents = 'Saved file remains available after Files refresh.';
const arrivedContents = 'New file opens from the refreshed folder.';
const test = base.extend({
  workspace: async ({ workspace }, use) => {
    mkdirSync(join(workspace.dir, 'opened-folder'));
    mkdirSync(join(workspace.dir, 'sibling-folder'));
    writeFileSync(join(workspace.dir, 'opened-folder', 'kept.txt'), keptContents);
    writeFileSync(join(workspace.dir, 'sibling-folder', 'sibling.txt'), 'Sibling file.');
    workspace.git('add .');
    workspace.git('commit -m "Seed Files refresh coverage"');
    await use(workspace);
  },
});

test('expanded Files retain readable children while filesystem changes refresh the project', async ({
  page,
  workspace,
}) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  page.on('console', (message) => {
    if (
      message.type() === 'error' &&
      /Failed to (refresh expanded|read) directory|WORKSPACE_BROWSER/.test(message.text())
    )
      errors.push(message.text());
  });
  const row = (path: string) =>
    page.locator(`[data-testid="file-tree-item"][data-entry-path="${path}"]`);
  if (!(await page.getByRole('tree', { name: 'Project files' }).isVisible()))
    await page.getByTestId('files-button').click();
  const openedPath = join(workspace.dir, 'opened-folder');
  const siblingPath = join(workspace.dir, 'sibling-folder');
  const keptPath = join(openedPath, 'kept.txt');
  const arrivedPath = join(openedPath, 'arrived.txt');
  const rootChangePath = join(workspace.dir, 'root-change.txt');
  const opened = row(openedPath);
  const sibling = row(siblingPath);
  await expect(opened).toBeVisible();
  if ((await opened.getAttribute('aria-expanded')) === 'false') await opened.click();
  await expect(opened).toHaveAttribute('aria-expanded', 'true');
  await expect(row(keptPath)).toBeVisible();
  await test.info().attach('expanded-before-filesystem-change', {
    body: await page.screenshot(),
    contentType: 'image/png',
  });

  writeFileSync(rootChangePath, 'Project directory changed.');
  writeFileSync(arrivedPath, arrivedContents);
  await expect(sibling).toBeVisible();
  if ((await sibling.getAttribute('aria-expanded')) === 'false') await sibling.click();
  await expect(sibling).toHaveAttribute('aria-expanded', 'true');
  await expect(row(join(siblingPath, 'sibling.txt'))).toBeVisible();
  const rootName = page
    .locator(`[data-workspace-root-path="${workspace.dir}"]`)
    .getByTestId('project-root-name');
  await rootName.click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'New Folder', exact: true }).click();
  const rename = page.getByTestId('file-tree-rename-input');
  await expect(rename).toBeVisible();
  await rename.fill('refresh-trigger');
  await rename.press('Enter');
  await expect(rename).toHaveCount(0);
  await expect(row(rootChangePath)).toBeVisible();
  await expect(row(arrivedPath)).toBeVisible();
  await expect(row(keptPath)).toBeVisible();
  await expect(opened).toHaveAttribute('aria-expanded', 'true');

  await row(keptPath).dblclick();
  await expect(page.getByText(keptContents, { exact: false })).toBeVisible();
  await row(arrivedPath).dblclick();
  await expect(page.getByText(arrivedContents, { exact: false })).toBeVisible();
  expect(readFileSync(keptPath, 'utf8')).toBe(keptContents);
  expect(readFileSync(arrivedPath, 'utf8')).toBe(arrivedContents);
  expect(readFileSync(rootChangePath, 'utf8')).toBe('Project directory changed.');
  await expect(row(keptPath)).toBeVisible();
  await expect(opened).toHaveAttribute('aria-expanded', 'true');
  await expect(sibling).toHaveAttribute('aria-expanded', 'true');
  expect(errors).toEqual([]);
  await test.info().attach('expanded-after-filesystem-refresh', {
    body: await page.screenshot(),
    contentType: 'image/png',
  });
  await test.info().attach('files-refresh-result', {
    body: JSON.stringify({
      openedPath,
      siblingPath,
      keptPath,
      arrivedPath,
      rootChangePath,
      errors,
    }),
    contentType: 'application/json',
  });
});
