// @electron-lane linux
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { test as base, expect } from './electron-fixtures';
import { createTestWorkspace, type TestWorkspace } from './fixtures/git-workspace';

const test = base.extend<{ workspace: TestWorkspace; otherProject: TestWorkspace }>({
  // eslint-disable-next-line no-empty-pattern
  workspace: async ({}, use) => {
    const workspace = createTestWorkspace({ name: 'collapse-others' });
    for (const folder of ['alpha/nested/deep', 'alphabet', 'beta']) {
      mkdirSync(join(workspace.dir, folder), { recursive: true });
      writeFileSync(join(workspace.dir, folder, 'notes.txt'), `${folder}\n`);
    }
    workspace.git('add .');
    workspace.git('commit -m "Seed collapse branches"');
    try {
      await use(workspace);
    } finally {
      workspace.cleanup();
    }
  },
  // eslint-disable-next-line no-empty-pattern
  otherProject: async ({}, use) => {
    const workspace = createTestWorkspace({ name: 'collapse-others-second' });
    mkdirSync(join(workspace.dir, 'other'));
    writeFileSync(join(workspace.dir, 'other', 'retained.txt'), 'retained\n');
    try {
      await use(workspace);
    } finally {
      workspace.cleanup();
    }
  },
});

test('context menus collapse other projects and folders without changing the selected branch', async ({
  page,
  workspace,
  otherProject,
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
  expect(
    await page.evaluate(
      async (path) =>
        window.__test!.openProjectSourceForTest(
          { kind: 'local-folder', path, name: path.split('/').at(-1)! },
          { inPlace: true, makeCurrent: false, telemetrySource: 'e2e' }
        ),
      otherProject.dir
    )
  ).toBe(true);
  if (!(await page.getByRole('tree', { name: 'Project files' }).isVisible()))
    await page.getByTestId('files-button').click();
  const root = (path: string) => page.locator(`button[role="treeitem"][data-entry-path="${path}"]`);
  const row = (path: string) =>
    page.locator(`[data-testid="file-tree-item"][data-entry-path="${path}"]`);
  const expandRoot = async (path: string) => {
    await expect(root(path)).toBeVisible();
    if ((await root(path).getAttribute('aria-expanded')) !== 'true') await root(path).click();
    await expect(root(path)).toHaveAttribute('aria-expanded', 'true');
  };
  await expandRoot(workspace.dir);
  await expandRoot(otherProject.dir);
  for (const folder of ['alpha', 'alpha/nested', 'alpha/nested/deep', 'alphabet', 'beta']) {
    await row(join(workspace.dir, folder)).click();
    await expect(row(join(workspace.dir, folder))).toHaveAttribute('aria-expanded', 'true');
  }
  await row(join(otherProject.dir, 'other')).click();
  await expect(row(join(otherProject.dir, 'other/retained.txt'))).toBeVisible();
  const selected = () =>
    page.evaluate(
      () =>
        (
          window as unknown as {
            __workspaceStore: { getState(): { selectedPath: string | null } };
          }
        ).__workspaceStore.getState().selectedPath
    );
  const beforeProject = await selected();
  await root(workspace.dir).click({ button: 'right' });
  await expect(
    page.getByRole('menuitem', { name: 'Collapse Other Projects', exact: true })
  ).toBeVisible();
  await test
    .info()
    .attach('project-collapse-action', { body: await page.screenshot(), contentType: 'image/png' });
  await page.getByRole('menuitem', { name: 'Collapse Other Projects', exact: true }).click();
  await expect(root(otherProject.dir)).toHaveAttribute('aria-expanded', 'false');
  await expect(row(join(otherProject.dir, 'other'))).toHaveCount(0);
  await expect(row(join(workspace.dir, 'alpha/nested/deep/notes.txt'))).toBeVisible();
  expect(await selected()).toBe(beforeProject);
  await expandRoot(otherProject.dir);
  await expect(row(join(otherProject.dir, 'other'))).toHaveAttribute('aria-expanded', 'false');
  await row(join(otherProject.dir, 'other')).click();

  await row(join(workspace.dir, 'alpha/nested')).click({ button: 'right' });
  await expect(
    page.getByRole('menuitem', { name: 'Collapse Other Folders', exact: true })
  ).toBeVisible();
  const beforeFolder = await selected();
  await test
    .info()
    .attach('folder-collapse-action', { body: await page.screenshot(), contentType: 'image/png' });
  await page.getByRole('menuitem', { name: 'Collapse Other Folders', exact: true }).click();
  await expect(root(otherProject.dir)).toHaveAttribute('aria-expanded', 'false');
  for (const folder of ['alpha', 'alpha/nested', 'alpha/nested/deep'])
    await expect(row(join(workspace.dir, folder))).toHaveAttribute('aria-expanded', 'true');
  for (const folder of ['alphabet', 'beta']) {
    await expect(row(join(workspace.dir, folder))).toHaveAttribute('aria-expanded', 'false');
    await expect(row(join(workspace.dir, folder, 'notes.txt'))).toHaveCount(0);
  }
  await expect(row(join(workspace.dir, 'alpha/nested/deep/notes.txt'))).toBeVisible();
  expect(await selected()).toBe(beforeFolder);
  for (const path of [workspace.dir, otherProject.dir]) {
    const border = await page
      .locator(`[data-workspace-root-path="${path}"]`)
      .evaluate((node) => getComputedStyle(node).borderBottomWidth);
    expect(border).toBe('0px');
  }
  await row(join(workspace.dir, 'alpha/nested/deep/notes.txt')).click({ button: 'right' });
  await expect(page.getByRole('menuitem', { name: /Collapse Other/ })).toHaveCount(0);
  await page.keyboard.press('Escape');
  await test
    .info()
    .attach('collapsed-result', { body: await page.screenshot(), contentType: 'image/png' });
  await page.reload();
  await expect(page.getByTestId('files-button')).toBeVisible();
  if (!(await page.getByRole('tree', { name: 'Project files' }).isVisible()))
    await page.getByTestId('files-button').click();
  await expandRoot(workspace.dir);
  await expect(row(join(workspace.dir, 'alpha/nested/deep/notes.txt'))).toBeVisible();
  for (const folder of ['alphabet', 'beta'])
    await expect(row(join(workspace.dir, folder))).toHaveAttribute('aria-expanded', 'false');
  for (const folder of ['alpha/nested/deep', 'alphabet', 'beta'])
    expect(readFileSync(join(workspace.dir, folder, 'notes.txt'), 'utf8')).toBe(`${folder}\n`);
  expect(readFileSync(join(otherProject.dir, 'other/retained.txt'), 'utf8')).toBe('retained\n');
  expect(errors).toEqual([]);
  await test.info().attach('collapse-others-result', {
    body: JSON.stringify({
      project: basename(workspace.dir),
      other: basename(otherProject.dir),
      beforeProject,
      beforeFolder,
      errors,
    }),
    contentType: 'application/json',
  });
});
