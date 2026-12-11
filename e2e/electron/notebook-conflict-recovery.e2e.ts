// @electron-lane linux
import { pngAttachment } from '../helpers/test-attachments';
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, test } from './electron-fixtures';
import { openVerifiedFileTreeDocument } from './helpers/file-tree-document';
import fixture from './fixtures/notebook-pre4209-shape.json';
import { notebookPackagePaths } from '../../apps/desktop/src/db/notebook-package';
import { notebookProjectionFingerprint } from '../../apps/desktop/src/shared/notebook-projection';

test('a closed historical notebook conflict preserves both real versions and resolves through its warning', async ({
  page,
  electronApp,
  workspace,
  relaunchElectron,
}) => {
  const failures: string[] = [];
  page.on('pageerror', (error) => failures.push(error.message));
  const created = await page.evaluate(
    async ({ title, root }) => {
      const result = await window.electronAPI.notebook.create({
        title,
        workspaceRoot: root,
        requestId: 'historical-conflict-fixture',
      });
      if (result.status !== 'created') throw new Error(result.message);
      return result.snapshot;
    },
    { title: fixture.title, root: workspace.dir }
  );
  const paths = notebookPackagePaths(created.path);
  const asset = Buffer.from(fixture.assetBase64, 'base64');
  await mkdir(paths.assetsDir, { recursive: true });
  await writeFile(join(paths.assetsDir, 'result.png'), asset);
  await writeFile(paths.markdownPath, fixture.markdown);
  const profile = await electronApp.evaluate(
    ({ app }, { pageId, application, baseline }) => {
      const runtime = process as typeof process & { getBuiltinModule(id: string): unknown };
      const module = runtime.getBuiltinModule('module') as typeof import('node:module');
      const path = runtime.getBuiltinModule('path') as typeof import('node:path');
      const requireFromApp = module.createRequire(path.join(app.getAppPath(), 'package.json'));
      const Database = requireFromApp('better-sqlite3') as typeof import('better-sqlite3');
      const db = new Database(path.join(app.getPath('userData'), 'dnaforge.db'), {
        fileMustExist: true,
      });
      try {
        db.pragma('busy_timeout = 5000');
        db.transaction(() => {
          db.prepare('UPDATE pages SET content=? WHERE id=?').run(application, pageId);
          db.prepare(
            'UPDATE entity_projection_sources SET synchronized_fingerprint=? WHERE entity_id=?'
          ).run(baseline, pageId);
        }).immediate();
      } finally {
        db.close();
      }
      return app.getPath('userData');
    },
    {
      pageId: created.documentId,
      application: fixture.applicationContent,
      baseline: fixture.baseFingerprint,
    }
  );

  await openVerifiedFileTreeDocument(
    page.getByRole('treeitem', { name: fixture.title, exact: true })
  );
  await page
    .locator('[data-toast-definition="entity-reconcile-conflict"]')
    .getByRole('button', { name: 'Compare versions', exact: true })
    .click();
  const dialog = page.getByTestId('notebook-conflict-dialog');
  await expect(dialog.getByTestId('notebook-conflict-file')).toContainText(
    'Updated from an external Markdown editor.'
  );
  await expect(dialog.getByTestId('notebook-conflict-application')).toContainText(
    'Edited and saved inside DNAForge.'
  );
  await expect(dialog.getByTestId('notebook-conflict-application')).not.toContainText(
    'Updated from an external Markdown editor.'
  );
  await dialog.getByRole('button', { name: 'Use file version', exact: true }).click();
  await expect(dialog).toContainText('Both original versions have been retained.');
  const retainedRoot = join(profile, 'notebook-conflicts');
  const [snapshot] = await readdir(retainedRoot);
  const retained = join(retainedRoot, snapshot);
  expect(JSON.parse(await readFile(join(retained, 'application.json'), 'utf8')).content).toBe(
    fixture.applicationContent
  );
  expect(await readFile(join(retained, 'package', `${fixture.title}.md`), 'utf8')).toBe(
    fixture.markdown
  );
  expect(await readFile(join(retained, 'package', 'assets', 'result.png'))).toEqual(asset);
  expect(await readFile(paths.markdownPath, 'utf8')).toBe(fixture.markdown);
  await dialog.getByRole('button', { name: 'Done', exact: true }).click();
  await openVerifiedFileTreeDocument(
    page.getByRole('treeitem', { name: fixture.title, exact: true })
  );
  await expect(page.getByTestId('notebook-editor-body')).toContainText(
    'Updated from an external Markdown editor.'
  );
  await expect(page.getByText(/document conflicts?:/i)).toHaveCount(0);
  const reopened = await relaunchElectron();
  reopened.on('pageerror', (error) => failures.push(error.message));
  await openVerifiedFileTreeDocument(
    reopened.getByRole('treeitem', { name: fixture.title, exact: true })
  );
  await expect(reopened.getByTestId('notebook-editor-body')).toContainText(
    'Updated from an external Markdown editor.'
  );
  await writeFile(paths.markdownPath, fixture.markdown + '\nA later outside edit.\n');
  await expect(reopened.getByTestId('notebook-editor-body')).toContainText('A later outside edit.');
  const synchronized = async () => {
    const rows = await reopened.evaluate(
      (id) =>
        window.electronAPI.db.select<
          Array<{ title: string; content: string; synchronized_fingerprint: string }>
        >(
          'SELECT p.title,p.content,s.synchronized_fingerprint FROM pages p JOIN entity_projection_sources s ON s.entity_id=p.id WHERE p.id=?',
          [id]
        ),
      created.documentId
    );
    return (
      rows.length === 1 &&
      rows[0].synchronized_fingerprint ===
        notebookProjectionFingerprint(rows[0].title, rows[0].content)
    );
  };
  await expect.poll(synchronized).toBe(true);
  await expect(reopened.getByTestId('notebook-external-reload-error')).toHaveCount(0);
  await expect(reopened.getByText(/document conflicts?:/i)).toHaveCount(0);
  expect(failures).toEqual([]);
  await test
    .info()
    .attach('resolved-historical-notebook', pngAttachment(await reopened.screenshot()));
});
