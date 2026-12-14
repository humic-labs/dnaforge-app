// @electron-lane linux
import { basename } from 'node:path';
import { test, expect } from './electron-fixtures';
import { declareStandaloneGenBank } from './fixtures/standalone-genbank';
import { sequenceFixtureTreeItem } from './helpers/workspace-file-tree-readiness';

test.describe('Toast Notifications', () => {
  test('auto-commit toast appears when opening a staged-only file', async ({
    page,
    stagedWorkspace,
    electronApp,
  }) => {
    const fileName = basename(stagedWorkspace.gbFile);
    declareStandaloneGenBank(stagedWorkspace, fileName);
    stagedWorkspace.git('add -- .forge/catalog.json');
    stagedWorkspace.git('commit -m "Declare standalone sequence file" -- .forge/catalog.json');
    expect(stagedWorkspace.git(`status --short -- "${fileName}"`)).toBe(`A  ${fileName}`);

    await electronApp.evaluate(async ({ BrowserWindow }, wsPath) => {
      const win = BrowserWindow.getAllWindows()[0];
      if (win) {
        win.webContents.send('workspace:set-path', wsPath);
      }
    }, stagedWorkspace.dir);

    const stagedFileLocator = sequenceFixtureTreeItem(
      page,
      stagedWorkspace.dir,
      stagedWorkspace.gbFile
    );
    await expect(stagedFileLocator).toBeVisible({ timeout: 15000 });
    expect(stagedWorkspace.git(`log --oneline -- "${fileName}"`)).toBe('');

    await stagedFileLocator.dblclick();
    await expect(page.locator('[data-testid="sequence-loaded"]')).toBeVisible({ timeout: 15000 });

    await expect(
      page.locator('[data-testid="toast-info"]').filter({ hasText: /initial version/i })
    ).toBeVisible({ timeout: 10000 });

    const log = stagedWorkspace.git('log --oneline');
    expect(log).toContain('Initial version');
  });
});
