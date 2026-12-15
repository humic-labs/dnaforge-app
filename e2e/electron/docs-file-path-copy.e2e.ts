// @electron-lane linux
import { relative } from 'node:path';
import { expect, test } from './electron-fixtures';
import {
  sequenceFixtureCatalogPath,
  sequenceFixtureTreeItem,
} from './helpers/workspace-file-tree-readiness';

test('copy absolute and project-relative file paths through visible Explorer controls', async ({
  page,
  workspace,
  electronApp,
}) => {
  const previousClipboard = await electronApp.evaluate(({ clipboard }) => clipboard.readText());
  const rowPath = sequenceFixtureCatalogPath(workspace.dir, workspace.gbFile);
  const fileRow = sequenceFixtureTreeItem(page, workspace.dir, workspace.gbFile);

  try {
    await expect(fileRow).toBeVisible({ timeout: 15_000 });

    await fileRow.click({ button: 'right' });
    await page.getByRole('menuitem', { name: 'Copy Path', exact: true }).click();
    await expect
      .poll(() => electronApp.evaluate(({ clipboard }) => clipboard.readText()))
      .toBe(rowPath);

    await fileRow.click({ button: 'right' });
    await page.getByRole('menuitem', { name: 'Copy Relative Path', exact: true }).click();
    await expect
      .poll(() => electronApp.evaluate(({ clipboard }) => clipboard.readText()))
      .toBe(relative(workspace.dir, rowPath));
  } finally {
    await electronApp.evaluate(
      ({ clipboard }, text) => clipboard.writeText(text),
      previousClipboard
    );
  }
});
