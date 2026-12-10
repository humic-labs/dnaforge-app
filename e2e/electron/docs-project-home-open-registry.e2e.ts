// @electron-lane linux
import type { Page } from '@playwright/test';
import { expect, test } from './electron-fixtures';

type WorkspaceRow = { path: string; name: string };

async function mountManagedWorkspace(page: Page, sourcePath: string): Promise<WorkspaceRow> {
  await page.waitForFunction(
    () =>
      Boolean(
        (
          window as unknown as {
            __test?: { openWorkspaceFolder?: (path: string) => Promise<unknown> };
          }
        ).__test?.openWorkspaceFolder
      ),
    null,
    { timeout: 20_000 }
  );
  await page.evaluate(
    (path) =>
      (
        window as unknown as {
          __test: { openWorkspaceFolder: (value: string) => Promise<unknown> };
        }
      ).__test.openWorkspaceFolder(path),
    sourcePath
  );

  let row: WorkspaceRow | null = null;
  await expect
    .poll(
      async () => {
        row = await page.evaluate(async (originPath) => {
          const rows = await window.electronAPI.db.select<WorkspaceRow[]>(
            `SELECT path, name FROM workspaces
             WHERE origin_path = ? AND repo_uuid IS NOT NULL`,
            [originPath]
          );
          return rows[0] ?? null;
        }, sourcePath);
        return row?.path ?? null;
      },
      { timeout: 20_000 }
    )
    .not.toBeNull();
  if (!row) throw new Error('managed workspace import did not create a row');
  return row;
}

test('reveal the selected project and open Registry from Project Home', async ({
  noWorkspacePage,
  noWorkspaceElectronApp,
  workspace,
}) => {
  const page = noWorkspacePage;
  await noWorkspaceElectronApp.evaluate(({ shell }) => {
    const state = globalThis as unknown as {
      __docsProjectRevealCalls?: string[];
      __docsOriginalShowItemInFolder?: typeof shell.showItemInFolder;
    };
    state.__docsProjectRevealCalls = [];
    state.__docsOriginalShowItemInFolder = shell.showItemInFolder;
    shell.showItemInFolder = (path: string) => {
      state.__docsProjectRevealCalls?.push(path);
    };
  });

  try {
    const managed = await mountManagedWorkspace(page, workspace.dir);
    const rootMenu = page.locator(
      `[data-testid="project-root-menu-button"][data-project-path=${JSON.stringify(managed.path)}]`
    );
    await expect(rootMenu).toBeVisible({ timeout: 15_000 });
    await rootMenu.click();
    await page.getByRole('menuitem', { name: /project history/i }).click();

    const projectHome = page.getByTestId('project-home');
    await expect(projectHome).toBeVisible({ timeout: 10_000 });
    await expect(projectHome.getByRole('heading', { name: managed.name })).toBeVisible();

    await projectHome.getByTestId('project-home-reveal').click();
    await expect
      .poll(() =>
        noWorkspaceElectronApp.evaluate(() =>
          (
            globalThis as unknown as { __docsProjectRevealCalls?: string[] }
          ).__docsProjectRevealCalls?.slice()
        )
      )
      .toEqual([managed.path]);
    await expect(projectHome).toBeVisible();

    await projectHome.getByTestId('project-home-open-registry').click();
    await expect(projectHome).not.toBeVisible({ timeout: 10_000 });
    await expect(page.getByTestId('lims-registry-compact')).toBeVisible({ timeout: 10_000 });
  } finally {
    await noWorkspaceElectronApp.evaluate(({ shell }) => {
      const state = globalThis as unknown as {
        __docsProjectRevealCalls?: string[];
        __docsOriginalShowItemInFolder?: typeof shell.showItemInFolder;
      };
      if (state.__docsOriginalShowItemInFolder) {
        shell.showItemInFolder = state.__docsOriginalShowItemInFolder;
      }
      delete state.__docsProjectRevealCalls;
      delete state.__docsOriginalShowItemInFolder;
    });
  }
});
