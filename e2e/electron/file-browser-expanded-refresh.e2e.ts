// @electron-lane linux
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test as base, expect } from './electron-fixtures';
import { createTestWorkspace, type TestWorkspace } from './fixtures/git-workspace';

const folders = ['alpha', 'beta', 'gamma', 'delta', 'epsilon'];
const test = base.extend<{ workspace: TestWorkspace }>({
  // eslint-disable-next-line no-empty-pattern
  workspace: async ({}, use) => {
    const workspace = createTestWorkspace({ name: 'expanded-refresh' });
    for (const folder of folders) {
      mkdirSync(join(workspace.dir, folder));
      writeFileSync(join(workspace.dir, folder, `${folder}.txt`), `${folder}\n`);
    }
    mkdirSync(join(workspace.dir, 'alpha', 'nested'));
    writeFileSync(join(workspace.dir, 'alpha', 'nested', 'deep.txt'), 'deep\n');
    workspace.git('add .');
    workspace.git('commit -m "Seed expanded directories"');
    try {
      await use(workspace);
    } finally {
      workspace.cleanup();
    }
  },
});

test('creating a folder refreshes every expanded directory and retains nested children', async ({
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
  if (!(await page.getByRole('tree', { name: 'Project files' }).isVisible())) {
    await page.getByTestId('files-button').click();
  }
  for (const folder of folders) {
    const directory = row(join(workspace.dir, folder));
    await expect(directory).toBeVisible();
    await directory.click();
    await expect(row(join(workspace.dir, folder, `${folder}.txt`))).toBeVisible();
  }
  await row(join(workspace.dir, 'alpha', 'nested')).click();
  await expect(row(join(workspace.dir, 'alpha', 'nested', 'deep.txt'))).toBeVisible();
  await test
    .info()
    .attach('expanded-before-create', { body: await page.screenshot(), contentType: 'image/png' });
  for (const folder of folders)
    writeFileSync(join(workspace.dir, folder, 'updated.txt'), `${folder} updated\n`);

  const root = page.locator(`button[role="treeitem"][data-entry-path="${workspace.dir}"]`);
  await root.click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'New Folder', exact: true }).click();
  const rename = page.locator('[data-testid="file-tree-item"] input');
  await expect(rename).toBeVisible();
  await rename.fill('refresh-created');
  await rename.press('Enter');
  await expect(rename).toHaveCount(0);
  await expect(row(join(workspace.dir, 'refresh-created'))).toBeVisible();
  for (const folder of folders) {
    await expect(row(join(workspace.dir, folder, `${folder}.txt`))).toBeVisible();
    await expect(row(join(workspace.dir, folder, 'updated.txt'))).toBeVisible();
    expect(readFileSync(join(workspace.dir, folder, 'updated.txt'), 'utf8')).toBe(
      `${folder} updated\n`
    );
  }
  await expect(row(join(workspace.dir, 'alpha', 'nested', 'deep.txt'))).toBeVisible();
  expect(errors).toEqual([]);
  await test
    .info()
    .attach('expanded-after-refresh', { body: await page.screenshot(), contentType: 'image/png' });
  await test.info().attach('expanded-refresh-result', {
    body: JSON.stringify({
      workspace: workspace.dir,
      folders,
      nestedChild: 'alpha/nested/deep.txt',
      errors,
    }),
    contentType: 'application/json',
  });
});
