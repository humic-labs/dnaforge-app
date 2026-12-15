// @electron-lane linux
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, join } from 'node:path';
import { test, expect } from './electron-fixtures';

for (const action of ['archive', 'trash'] as const) {
  test(`registered project without Git can ${action} and restore after reload`, async ({
    page,
  }) => {
    const base = join(homedir(), '.waypoint-test');
    mkdirSync(base, { recursive: true });
    const root = mkdtempSync(join(base, `untracked-${action}-`));
    const name = basename(root);
    const contents = 'Retain the original experiment bytes.\n';
    writeFileSync(join(root, 'experiment.txt'), contents);
    const errors: string[] = [];
    page.on('pageerror', (error) => errors.push(error.message));
    page.on('console', (message) => {
      if (
        message.type() === 'error' &&
        /archive|trash|restore|workspace.*lifecycle/i.test(message.text())
      )
        errors.push(message.text());
    });
    try {
      expect(
        await page.evaluate(
          async ({ root, name }) => {
            return window.__test!.openProjectSourceForTest(
              { kind: 'local-folder', path: root, name },
              { inPlace: true, makeCurrent: true, telemetrySource: 'e2e' }
            );
          },
          { root, name }
        )
      ).toBe(true);
      const state = () =>
        page.evaluate(async (root) => {
          const rows = await window.electronAPI.db.select<
            Array<{
              id: number;
              repo_uuid: string | null;
              archived_at: number | null;
              trashed_at: number | null;
            }>
          >('SELECT id, repo_uuid, archived_at, trashed_at FROM workspaces WHERE path = ?', [root]);
          return rows[0];
        }, root);
      const before = await state();
      expect(before.repo_uuid).toBeNull();
      if (!(await page.getByRole('tree', { name: 'Project files' }).isVisible()))
        await page.getByTestId('files-button').click();
      const actions = () =>
        page.locator(`[data-testid="project-root-menu-button"][data-project-path="${root}"]`);
      await expect(actions()).toBeVisible();
      await test.info().attach('before-project-removal', {
        body: await page.screenshot(),
        contentType: 'image/png',
      });
      await actions().click();
      await page
        .getByRole('menuitem', {
          name: action === 'archive' ? 'Archive project…' : 'Move to Trash…',
          exact: true,
        })
        .click();
      const dialog = page.getByRole('dialog');
      await expect(dialog).toBeVisible();
      await dialog
        .getByRole('button', {
          name: action === 'archive' ? 'Archive' : 'Move to Trash',
          exact: true,
        })
        .click();
      await expect
        .poll(async () => (await state())[action === 'archive' ? 'archived_at' : 'trashed_at'])
        .toBeGreaterThan(0);
      await expect(actions()).toHaveCount(0);
      await page.reload();
      await expect(page.getByTestId('files-button')).toBeVisible();
      if (!(await page.getByRole('tree', { name: 'Project files' }).isVisible()))
        await page.getByTestId('files-button').click();
      await expect(actions()).toHaveCount(0);
      await page.getByRole('button', { name: 'Manage projects', exact: true }).click();
      const section = page.getByTestId(
        `project-switcher-${action === 'archive' ? 'archived' : 'trashed'}`
      );
      const project = section.getByTestId(`project-switcher-row-wrap-${root}`);
      await expect(project).toHaveCount(1);
      if (action === 'trash')
        await expect(project.getByRole('button', { name: 'Delete now', exact: true })).toHaveCount(
          0
        );
      await test.info().attach('removed-project-in-library', {
        body: await page.screenshot(),
        contentType: 'image/png',
      });
      if (action === 'archive')
        await project.locator('[data-testid^="project-switcher-row-"]').click();
      else await project.getByRole('button', { name: 'Restore', exact: true }).click();
      await expect(actions()).toBeVisible();
      await expect.poll(state).toEqual(before);
      expect(readFileSync(join(root, 'experiment.txt'), 'utf8')).toBe(contents);
      expect(errors).toEqual([]);
      await test
        .info()
        .attach('restored-project', { body: await page.screenshot(), contentType: 'image/png' });
      await test.info().attach('registered-project-lifecycle', {
        body: JSON.stringify({ action, before, after: await state(), errors }),
        contentType: 'application/json',
      });
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
}
