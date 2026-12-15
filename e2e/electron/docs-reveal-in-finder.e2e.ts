// @electron-lane linux
import { expect, test } from './electron-fixtures';
import {
  sequenceFixtureCatalogPath,
  sequenceFixtureTreeItem,
} from './helpers/workspace-file-tree-readiness';

test('reveal one file in Finder through the visible Explorer context menu', async ({
  page,
  workspace,
  electronApp,
}) => {
  await electronApp.evaluate(({ shell }) => {
    const state = globalThis as unknown as {
      __docsRevealCalls?: string[];
      __docsOriginalShowItemInFolder?: typeof shell.showItemInFolder;
    };
    state.__docsRevealCalls = [];
    state.__docsOriginalShowItemInFolder = shell.showItemInFolder;
    shell.showItemInFolder = (path: string) => {
      state.__docsRevealCalls?.push(path);
    };
  });

  try {
    const rowPath = sequenceFixtureCatalogPath(workspace.dir, workspace.gbFile);
    const fileRow = sequenceFixtureTreeItem(page, workspace.dir, workspace.gbFile);
    await expect(fileRow).toBeVisible({ timeout: 15_000 });
    await fileRow.click({ button: 'right' });
    await page.getByRole('menuitem', { name: 'Show in folder', exact: true }).click();

    await expect
      .poll(() =>
        electronApp.evaluate(() =>
          (globalThis as unknown as { __docsRevealCalls?: string[] }).__docsRevealCalls?.slice()
        )
      )
      .toEqual([rowPath]);
  } finally {
    await electronApp.evaluate(({ shell }) => {
      const state = globalThis as unknown as {
        __docsRevealCalls?: string[];
        __docsOriginalShowItemInFolder?: typeof shell.showItemInFolder;
      };
      if (state.__docsOriginalShowItemInFolder) {
        shell.showItemInFolder = state.__docsOriginalShowItemInFolder;
      }
      delete state.__docsRevealCalls;
      delete state.__docsOriginalShowItemInFolder;
    });
  }
});
