// @electron-lane linux
import { randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join } from 'node:path';
import {
  buildSequencePackageDocument,
  serializeSequencePackageDocument,
} from '../../apps/desktop/src/db/sequence-package';
import { test, expect, fileTreeItemByName } from './electron-fixtures';
import { readLimsEntityProjectionById } from './helpers/lims-audit-oracle';
import { ELECTRON_APPLICATION_ROOT } from './helpers/electron-application-paths';

for (const sourcePolicy of ['configured', 'remembered'] as const) {
  test(`${sourcePolicy} developer source preview stays outside Registry; intentional project import enters automatically`, async ({
    page,
    electronApp,
    workspace,
  }) => {
    const sourceRoot = mkdtempSync(
      sourcePolicy === 'configured'
        ? join(ELECTRON_APPLICATION_ROOT, 'test-fixtures/registry-import-source-')
        : join(dirname(workspace.dir), 'registry-remembered-source-')
    );
    const name = `Registry source ${randomUUID()}`;
    const id = randomUUID();
    const sourceGit = (...args: string[]) =>
      execFileSync('git', ['-C', sourceRoot, ...args], { encoding: 'utf8' }).trim();
    const packageRoot = join(sourceRoot, name);
    mkdirSync(join(packageRoot, '.forge'), { recursive: true });
    const product = readFileSync(workspace.gbFile, 'utf8');
    const marker = serializeSequencePackageDocument(
      buildSequencePackageDocument({ id, name, product: { file: 'source.gb' } })
    );
    writeFileSync(join(packageRoot, 'source.gb'), product);
    writeFileSync(join(packageRoot, '.forge/plasmid.json'), marker);
    writeFileSync(join(sourceRoot, 'Loose source.gb'), product);
    const errors: string[] = [];
    page.on('pageerror', (error) => errors.push(error.message));
    const openRegistry = async () => {
      await page.getByTestId('lims-button').click();
      if (await page.getByTestId('lims-registry-expand').isVisible()) {
        await page.getByTestId('lims-registry-expand').click();
      }
      await expect(page.getByTestId('lims-registry-search')).toBeVisible();
    };
    try {
      execFileSync('git', ['init', '--initial-branch=source-fixture', sourceRoot], {
        encoding: 'utf8',
      });
      expect(realpathSync(sourceGit('rev-parse', '--show-toplevel'))).toBe(
        realpathSync(sourceRoot)
      );
      sourceGit('config', 'user.name', 'Registry source fixture');
      sourceGit('config', 'user.email', '23063109+pnciaccia@users.noreply.github.com');
      sourceGit(
        'add',
        '-f',
        '--',
        join(name, 'source.gb'),
        join(name, '.forge/plasmid.json'),
        'Loose source.gb'
      );
      sourceGit('commit', '-m', 'Create isolated developer import source fixture');
      const baselineCommit = sourceGit('rev-parse', 'HEAD');
      const assertSourceGitUnchanged = () => {
        expect(sourceGit('rev-parse', 'HEAD')).toBe(baselineCommit);
        expect(sourceGit('status', '--porcelain')).toBe('');
      };
      assertSourceGitUnchanged();
      if (sourcePolicy === 'remembered') {
        await page.evaluate(async (root) => {
          const key = 'developer-import-source-roots';
          const rows = await window.electronAPI.db.select<Array<{ value: string }>>(
            'SELECT value FROM settings WHERE key=?',
            [key]
          );
          const roots = rows[0] ? (JSON.parse(rows[0].value) as string[]) : [];
          await window.electronAPI.db.execute(
            'INSERT INTO settings(key,value,updated_at) VALUES(?,?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value,updated_at=excluded.updated_at',
            [key, JSON.stringify([...roots, root]), Date.now()]
          );
        }, sourceRoot);
        await page.reload();
        await expect(page.getByTestId('files-button')).toBeVisible();
      }
      await expect
        .poll(() =>
          page.evaluate(
            async () =>
              (
                await window.electronAPI.db.select<Array<{ c: number }>>(
                  'SELECT COUNT(*) AS c FROM primers'
                )
              )[0]?.c
          )
        )
        .toBe(0);
      await page.evaluate((path) => {
        window.__workspaceStore
          .getState()
          .addFolder(path, 'Developer import source', { pinned: true });
      }, sourceRoot);
      if (!(await page.getByRole('tree', { name: 'Project files' }).isVisible())) {
        await page.getByTestId('files-button').click();
      }
      const sourceItem = fileTreeItemByName(page, name);
      await expect(sourceItem).toBeVisible();
      expect(
        await page.evaluate(
          async (root) =>
            window.electronAPI.db.select('SELECT * FROM workspaces WHERE path=?', [root]),
          sourceRoot
        )
      ).toEqual([]);
      await fileTreeItemByName(page, 'Loose source.gb').dblclick();
      await expect(page.locator('[data-tab-type="sequence"]')).toBeVisible();
      await expect(page.getByText('2,686 bp', { exact: true })).toBeVisible();
      const loosePreview = await page.evaluate((root) => {
        const tab = Object.values(window.__canvasStore.getState().panels)
          .flatMap((panel) => panel.tabs)
          .find(
            (tab) =>
              tab.sequenceDocument?.kind === 'import-source-sequence' &&
              tab.sequenceDocument.sourcePath === `${root}/Loose source.gb`
          );
        return { readOnly: tab?.readOnly, ref: tab?.sequenceDocument };
      }, sourceRoot);
      expect(loosePreview).toMatchObject({
        readOnly: true,
        ref: { kind: 'import-source-sequence', sourcePath: join(sourceRoot, 'Loose source.gb') },
      });
      expect(
        await page.evaluate(
          async (root) =>
            window.electronAPI.db.select('SELECT * FROM catalog_entity_files WHERE path LIKE ?', [
              `${root}/%`,
            ]),
          sourceRoot
        )
      ).toEqual([]);
      await page
        .getByRole('tab')
        .filter({ hasText: 'Loose source' })
        .getByRole('button', { name: /^Close/ })
        .click();
      assertSourceGitUnchanged();
      await sourceItem.dblclick();
      await expect(page.locator('[data-tab-type="sequence"]')).toBeVisible();
      await openRegistry();
      await page.getByTestId('lims-registry-search').fill(name);
      await expect(page.getByTestId(`lims-registry-row-${id}`)).toHaveCount(0);
      expect(await readLimsEntityProjectionById(electronApp, id)).toEqual([]);
      expect(
        await page.evaluate(
          async (root) =>
            window.electronAPI.db.select('SELECT id FROM workspaces WHERE path=?', [root]),
          sourceRoot
        )
      ).toEqual([]);
      expect(readFileSync(join(packageRoot, '.forge/plasmid.json'), 'utf8')).toBe(marker);
      expect(readFileSync(join(packageRoot, 'source.gb'), 'utf8')).toBe(product);
      expect(readdirSync(sourceRoot).sort()).toEqual(['.git', 'Loose source.gb', name].sort());
      expect(readdirSync(packageRoot).sort()).toEqual(['.forge', 'source.gb']);
      assertSourceGitUnchanged();
      expect(
        await page.evaluate(
          (entityId) =>
            Object.values(window.__canvasStore.getState().panels)
              .flatMap((panel) => panel.tabs)
              .find((tab) => tab.entityId === entityId)?.readOnly,
          id
        )
      ).toBe(true);

      await electronApp.evaluate(({ dialog }, path) => {
        dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [path] });
      }, sourceRoot);
      await page.getByTestId('files-button').click();
      await page.getByRole('button', { name: 'Manage projects', exact: true }).click();
      await page.getByRole('button', { name: 'Import project…', exact: true }).click();
      await expect(page.getByTestId('import-wizard')).toHaveCount(0);
      await expect(page.getByTestId('pending-import-row')).toHaveCount(0, { timeout: 30_000 });
      await expect
        .poll(() =>
          page.evaluate(
            async (entityId) =>
              (await window.electronAPI.lims.queryEntities({ id: entityId }))[0]?.id,
            id
          )
        )
        .toBe(id);
      await openRegistry();
      await page.getByTestId('lims-registry-search').fill(name);
      await expect(page.getByTestId(`lims-registry-row-${id}`)).toContainText(name);
      const binding = await page.evaluate(
        async (entityId) =>
          window.electronAPI.db.select<Array<{ path: string; workspace_id: number }>>(
            "SELECT path,workspace_id FROM catalog_entity_files WHERE entity_id=? AND status='current'",
            [entityId]
          ),
        id
      );
      expect(binding).toHaveLength(1);
      expect(binding[0].path).not.toContain(sourceRoot);
      expect(binding[0].path).not.toContain('/test-fixtures/');
      expect(readFileSync(join(binding[0].path, 'source.gb'), 'utf8')).toBe(product);
      const importedProjection = await page.evaluate(
        async (entityId) => (await window.electronAPI.lims.queryEntities({ id: entityId }))[0],
        id
      );

      await page.getByRole('button', { name: 'Collapse registry', exact: true }).click();
      await page
        .getByRole('tab')
        .filter({ has: page.getByRole('button', { name: `Close ${name}`, exact: true }) })
        .getByRole('button', { name: `Close ${name}`, exact: true })
        .click();
      await page.getByTestId('files-button').click();
      await page
        .locator(`[data-workspace-root-path="${sourceRoot}"]`)
        .locator(`[data-testid="file-tree-item"][data-entry-path=${JSON.stringify(packageRoot)}]`)
        .dblclick();
      await expect(page.locator('[data-tab-type="sequence"]')).toBeVisible();
      const afterSourceOpen = await page.evaluate(
        async (entityId) => ({
          binding: await window.electronAPI.db.select(
            "SELECT path,workspace_id FROM catalog_entity_files WHERE entity_id=? AND status='current'",
            [entityId]
          ),
          projection: (await window.electronAPI.lims.queryEntities({ id: entityId }))[0],
        }),
        id
      );
      expect(afterSourceOpen.binding).toEqual(binding);
      expect(afterSourceOpen.projection).toEqual(importedProjection);
      await openRegistry();
      await expect(page.getByTestId(`lims-registry-row-${id}`)).toContainText(name);
      expect(readFileSync(join(packageRoot, '.forge/plasmid.json'), 'utf8')).toBe(marker);
      expect(readFileSync(join(packageRoot, 'source.gb'), 'utf8')).toBe(product);
      expect(readdirSync(sourceRoot).sort()).toEqual(['.git', 'Loose source.gb', name].sort());
      expect(readdirSync(packageRoot).sort()).toEqual(['.forge', 'source.gb']);
      assertSourceGitUnchanged();
      await expect(page.getByTestId('lims-registry-preview').getByRole('alert')).toHaveCount(0);
      expect(errors).toEqual([]);
    } finally {
      rmSync(sourceRoot, { recursive: true, force: true });
    }
  });
}
