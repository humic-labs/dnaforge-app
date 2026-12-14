// @electron-lane linux
import { existsSync, renameSync } from 'fs';
import { join } from 'path';
import { expect, test } from './electron-fixtures';
import { standaloneGenBankTest } from './fixtures/standalone-genbank';

type EntityRow = { id: string; fields?: { sequence?: { relPath?: string } } };

async function reconcileAndWait(
  page: import('@playwright/test').Page,
  root: string
): Promise<void> {
  await page.evaluate((r) => {
    return new Promise<void>((resolve) => {
      const done = () => {
        window.removeEventListener('waypoint:workspace-reconciled', onDone);
        clearTimeout(timer);
        resolve();
      };
      const onDone = (e: Event) => {
        if ((e as CustomEvent).detail?.workspaceRoot === r) done();
      };
      window.addEventListener('waypoint:workspace-reconciled', onDone);

      const timer = setTimeout(done, 15_000);
      window.dispatchEvent(
        new CustomEvent('waypoint:workspace-files-changed', { detail: { workspaceRoot: r } })
      );
    });
  }, root);
}

test.describe('registry file relocation', () => {
  standaloneGenBankTest(
    'renaming a registry .gb via the file tree keeps the entity linked to it',
    async ({ page, workspace }) => {
      test.setTimeout(90_000);
      const failures: string[] = [];
      page.on('pageerror', (e) => failures.push(`pageerror: ${e.message}`));
      page.on('console', (m) => {
        if (m.type() === 'error' && /relocat|MOVE_|LIMS|registry|IPC|No handler/i.test(m.text())) {
          failures.push(`console:${m.text()}`);
        }
      });

      const oldPath = join(workspace.dir, 'pUC19.gb');
      const newPath = join(workspace.dir, 'pUC19-renamed.gb');

      await page.waitForSelector('[data-testid="file-tree-item"]', { timeout: 30_000 });

      const registered = (await page.evaluate(
        async ({ abs, root }) => {
          const [project] = await window.electronAPI.db.select<Array<{ id: number }>>(
            'SELECT id FROM workspaces WHERE path = ?',
            [root]
          );
          if (!project) throw new Error('Relocation requires its registered owning project.');
          const entity = await window.electronAPI.lims.registerEntity({
            id: 'e2e-reloc-plasmid',
            kind: 'plasmid',
            name: 'RelocTest',
            fields: {
              sequence: {
                mode: 'file',
                relPath: abs,
                topology: 'circular',
                length: 2686,
                contentHash: `sha256:${'a'.repeat(64)}`,
                sourceFormat: 'gb',
              },
            },
          });
          if (entity.workspaceId !== project.id)
            throw new Error('The file was assigned to a different project.');
          return entity;
        },
        { abs: oldPath, root: workspace.dir }
      )) as EntityRow;
      expect(registered.id).toBe('e2e-reloc-plasmid');
      expect(registered.fields?.sequence?.relPath).toBe(oldPath);

      const row = page
        .locator(`[data-testid="file-tree-item"][data-entry-path=${JSON.stringify(oldPath)}]`)
        .first();
      await row.click({ button: 'right' });
      await page.getByRole('menuitem', { name: 'Rename' }).click();

      const input = page.locator('[data-testid="file-tree-item"] input[type="text"]');
      await input.waitFor({ state: 'visible', timeout: 10_000 });
      await input.fill('pUC19-renamed.gb');
      await input.press('Enter');

      await expect
        .poll(
          async () => {
            const rows = (await page.evaluate(() =>
              window.electronAPI.lims.queryEntities({ kind: 'plasmid', nameLike: 'RelocTest' })
            )) as EntityRow[];
            return rows[0]?.fields?.sequence?.relPath ?? null;
          },
          { timeout: 20_000, message: 'entity sequence.relPath should rebase to the renamed file' }
        )
        .toBe(newPath);

      expect(existsSync(newPath)).toBe(true);
      expect(existsSync(oldPath)).toBe(false);

      await page
        .locator(`[data-testid="file-tree-item"][data-entry-path=${JSON.stringify(newPath)}]`)
        .first()
        .dblclick();
      await page.waitForSelector('[data-testid="sequence-viewer-container"]', { timeout: 30_000 });
      await expect(page.locator('[data-testid="canvas-missing-file-tab"]')).toHaveCount(0);

      expect(failures).toEqual([]);
    }
  );

  standaloneGenBankTest(
    'an EXTERNAL move (fs.rename outside the app) reconnects the entity on reconcile — E2E-1642',
    async ({ page, workspace }) => {
      test.setTimeout(90_000);
      const failures: string[] = [];
      page.on('pageerror', (e) => failures.push(`pageerror: ${e.message}`));

      const oldPath = join(workspace.dir, 'pUC19.gb');
      const newPath = join(workspace.dir, 'moved-by-agent.gb');

      await page.waitForSelector('[data-testid="file-tree-item"]', { timeout: 30_000 });

      await reconcileAndWait(page, workspace.dir);

      const hashBefore = (await page.evaluate(() =>
        window.electronAPI.db.select(
          `SELECT path, content_hash FROM catalog_entity_files WHERE path LIKE '%pUC19.gb'`
        )
      )) as Array<{ path: string; content_hash: string | null }>;
      expect(
        hashBefore[0]?.content_hash,
        'catalog row must carry a byte hash to match a move'
      ).toBeTruthy();

      const registered = (await page.evaluate(
        async ({ abs, root }) => {
          const [project] = await window.electronAPI.db.select<Array<{ id: number }>>(
            'SELECT id FROM workspaces WHERE path = ?',
            [root]
          );
          if (!project) throw new Error('Relocation requires its registered owning project.');
          const entity = await window.electronAPI.lims.registerEntity({
            id: 'e2e-extmove-plasmid',
            kind: 'plasmid',
            name: 'ExtMove',
            fields: {
              sequence: {
                mode: 'file',
                relPath: abs,
                topology: 'circular',
                length: 2686,
                contentHash: `sha256:${'b'.repeat(64)}`,
                sourceFormat: 'gb',
              },
            },
          });
          if (entity.workspaceId !== project.id)
            throw new Error('The file was assigned to a different project.');
          return entity;
        },
        { abs: oldPath, root: workspace.dir }
      )) as EntityRow;
      expect(registered.fields?.sequence?.relPath).toBe(oldPath);

      renameSync(oldPath, newPath);
      expect(existsSync(newPath)).toBe(true);
      expect(existsSync(oldPath)).toBe(false);

      await reconcileAndWait(page, workspace.dir);

      await expect
        .poll(
          async () => {
            const rows = (await page.evaluate(() =>
              window.electronAPI.lims.queryEntities({ kind: 'plasmid', nameLike: 'ExtMove' })
            )) as EntityRow[];
            return {
              count: rows.length,
              id: rows[0]?.id,
              relPath: rows[0]?.fields?.sequence?.relPath,
            };
          },
          {
            timeout: 25_000,
            message:
              'the external move should rebase the existing entity to the new path, not duplicate it',
          }
        )
        .toEqual({ count: 1, id: 'e2e-extmove-plasmid', relPath: newPath });

      await page
        .locator(`[data-testid="file-tree-item"][data-entry-path=${JSON.stringify(newPath)}]`)
        .first()
        .dblclick();
      await page.waitForSelector('[data-testid="sequence-viewer-container"]', { timeout: 30_000 });
      await expect(page.locator('[data-testid="canvas-missing-file-tab"]')).toHaveCount(0);

      expect(failures).toEqual([]);
    }
  );
});
