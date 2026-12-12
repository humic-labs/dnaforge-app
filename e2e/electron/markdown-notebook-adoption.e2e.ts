// @electron-lane linux
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { notebookPackagePaths } from '../../apps/desktop/src/db/notebook-package';
import { notebookProjectionFingerprint } from '../../apps/desktop/src/shared/notebook-projection';
import { expect, test } from './electron-fixtures';

async function readPublishedText(path: string): Promise<string> {
  try {
    return await readFile(path, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return '';
    throw error;
  }
}

test('externally written Markdown becomes a full notebook and survives external editing and restart', async ({
  page,
  workspace,
  relaunchElectron,
}) => {
  const failures: string[] = [];
  page.on('pageerror', (error) => failures.push(error.message));
  const title = 'Agent report';
  const source = join(workspace.dir, `${title}.md`);
  const paths = notebookPackagePaths(join(workspace.dir, title));
  const png = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
    'base64'
  );
  await mkdir(join(workspace.dir, 'figures'));
  await writeFile(join(workspace.dir, 'figures', 'gel.png'), png);
  await writeFile(
    source,
    `# ${title}\n\nAn **agent result**.\n\n![Gel](figures/gel.png)\n\n\`\`\`python\nprint("result")\n\`\`\`\n`
  );
  await expect
    .poll(() => readPublishedText(paths.metaPath), { timeout: 30_000 })
    .toContain('waypoint.notebook.v1');
  const original = JSON.parse(await readFile(paths.metaPath, 'utf8'));
  await page
    .locator(`[data-testid="file-tree-item"][data-entry-path="${join(workspace.dir, title)}"]`)
    .dblclick();
  const editor = page.getByTestId('notebook-editor-body').locator('[contenteditable="true"]');
  await expect(editor.locator('strong')).toHaveText('agent result');
  await expect(editor.locator('pre')).toContainText('print("result")');
  await expect(page.locator('[data-embed-type="image"] img')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Bold', exact: true })).toBeVisible();
  await editor.click();
  await page.keyboard.press('ControlOrMeta+End');
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Enter');
  await page.keyboard.insertText('Human addition');
  await page.keyboard.press('ControlOrMeta+s');
  await expect.poll(() => readFile(paths.markdownPath, 'utf8')).toContain('Human addition');
  const saved = await readFile(paths.markdownPath, 'utf8');
  expect(saved).toContain('![Gel]');
  expect(saved).toContain('```python');
  await expect(page.getByText(/^Saved /)).toBeVisible();
  await test.info().attach('adopted-notebook', {
    body: await page.screenshot(),
    contentType: 'image/png',
  });
  await writeFile(paths.markdownPath, `# ${title}\n\nOutside **Markdown edit**.\n`);
  await expect(editor.locator('strong')).toHaveText('Markdown edit');
  await expect(page.getByTestId('notebook-external-reload-error')).toHaveCount(0);
  const nextTitle = 'Renamed Markdown notebook';
  await page.getByRole('treeitem', { name: title, exact: true }).click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Rename', exact: true }).click();
  const rename = page.getByTestId('file-tree-rename-input');
  await rename.fill(nextTitle);
  await rename.press('Enter');
  const nextPaths = notebookPackagePaths(join(workspace.dir, nextTitle));
  await expect.poll(() => readPublishedText(nextPaths.metaPath)).toContain(nextTitle);
  expect(JSON.parse(await readFile(nextPaths.metaPath, 'utf8')).id).toBe(original.id);
  const restarted = await relaunchElectron();
  await restarted.getByRole('treeitem', { name: nextTitle, exact: true }).dblclick();
  await expect(restarted.getByTestId('notebook-title')).toHaveText(nextTitle);
  await expect(restarted.locator('.ProseMirror strong')).toHaveText('Markdown edit');
  await expect(restarted.getByTestId('notebook-external-reload-error')).toHaveCount(0);
  expect(JSON.parse(await readFile(nextPaths.metaPath, 'utf8')).id).toBe(original.id);
  expect(failures).toEqual([]);
  await test.info().attach('reopened-notebook', {
    body: await restarted.screenshot(),
    contentType: 'image/png',
  });
});

test('a saved Markdown notebook accepts a clean outside edit without a document conflict', async ({
  page,
  workspace,
}) => {
  const title = 'Clean outside edit';
  const paths = notebookPackagePaths(join(workspace.dir, title));
  await writeFile(join(workspace.dir, `${title}.md`), `# ${title}\n\nOriginal report.\n`);
  await expect
    .poll(() => readPublishedText(paths.metaPath), { timeout: 30_000 })
    .toContain('waypoint.notebook.v1');
  const identity = JSON.parse(await readFile(paths.metaPath, 'utf8')).id;
  await page
    .locator(`[data-testid="file-tree-item"][data-entry-path="${join(workspace.dir, title)}"]`)
    .dblclick();
  const editor = page.getByTestId('notebook-editor-body').locator('[contenteditable="true"]');
  await expect(editor).toContainText('Original report.');
  await editor.click();
  await page.keyboard.press('ControlOrMeta+End');
  await page.keyboard.press('Enter');
  await page.keyboard.insertText('Human addition.');
  await page.keyboard.press('ControlOrMeta+s');
  await expect.poll(() => readFile(paths.markdownPath, 'utf8')).toContain('Human addition.');
  const synchronized = async () => {
    const rows = await page.evaluate(
      (name) =>
        window.electronAPI.db.select<
          Array<{ title: string; content: string; synchronized_fingerprint: string }>
        >(
          'SELECT p.title,p.content,s.synchronized_fingerprint FROM pages p JOIN entity_projection_sources s ON s.entity_id=p.id WHERE p.title=?',
          [name]
        ),
      title
    );
    return (
      rows.length === 1 &&
      rows[0].synchronized_fingerprint ===
        notebookProjectionFingerprint(rows[0].title, rows[0].content)
    );
  };
  await expect.poll(synchronized).toBe(true);
  await expect(page.getByText('Saving...', { exact: true })).toHaveCount(0);
  await writeFile(
    paths.markdownPath,
    `# ${title}\n\nOriginal report.\n\nHuman addition.\n\nOutside **revision**.\n`
  );
  await expect(editor.locator('strong')).toHaveText('revision');
  await expect.poll(synchronized).toBe(true);
  await expect(page.getByText(/document conflicts?:/i)).toHaveCount(0);
  await expect(page.getByTestId('notebook-external-reload-error')).toHaveCount(0);
  expect(JSON.parse(await readFile(paths.metaPath, 'utf8')).id).toBe(identity);
  await test
    .info()
    .attach('clean-outside-edit', { body: await page.screenshot(), contentType: 'image/png' });
});
