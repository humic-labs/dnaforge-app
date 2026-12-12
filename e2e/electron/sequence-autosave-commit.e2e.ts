// @electron-lane linux
import { execFileSync } from 'child_process';
import { expect, test } from './electron-fixtures';
import type { DesktopTestWindow } from '../helpers/desktop-test-window';

function gitLog(dir: string): string {
  return execFileSync('git', ['log', '--oneline', '-n', '20'], { cwd: dir, encoding: 'utf8' });
}

test.describe('Sequence auto-save + auto-commit (git-native edit)', () => {
  test('editing an annotation auto-saves to disk and auto-commits', async ({ page, workspace }) => {
    const opened = await page.evaluate(
      async (path) => window.__test!.openFileAndGetDocument(path),
      workspace.gbFile
    );
    expect(opened?.documentId).toBeTruthy();
    const documentId = opened!.documentId;
    await expect(page.locator('[data-testid="sequence-loaded"]')).toBeVisible({ timeout: 15000 });

    await page.waitForFunction(
      (path) => {
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const t = (window as unknown as DesktopTestWindow).__test;
        const seq = t?.getSequenceStore?.().sequences?.[path];
        return (
          Boolean(seq?.annotations?.length) && typeof t?.editAnnotationFromViewer === 'function'
        );
      },
      documentId,
      { timeout: 15000 }
    );

    const commitsBefore = gitLog(workspace.dir).split('\n').filter(Boolean).length;
    const firstAnn = await page.evaluate((path) => {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const anns = (window as unknown as DesktopTestWindow).__test.getSequenceStore().sequences[
        path
      ].annotations as Array<{
        name: string;
        start: number;
        end: number;
      }>;
      const a = anns.find((x) => x.name) ?? anns[0];
      return { name: a.name, start: a.start, end: a.end };
    }, documentId);

    await page.evaluate(
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      (a) => (window as unknown as DesktopTestWindow).__test.editAnnotationFromViewer(a),
      firstAnn
    );
    await expect(page.locator('[data-testid="annotation-edit-form"]')).toBeVisible({
      timeout: 5000,
    });

    const nameInput = page.locator('[data-testid="edit-name-input"]');
    await nameInput.clear();
    await nameInput.fill('AUTOSAVE-PROOF');
    await page.click('[data-testid="edit-save-button"]');

    await expect
      .poll(() => workspace.readFile().includes('AUTOSAVE-PROOF'), {
        timeout: 10000,
        message: 'edit must auto-save to disk without a manual Cmd+S',
      })
      .toBe(true);

    await expect
      .poll(() => gitLog(workspace.dir).split('\n').filter(Boolean).length, {
        timeout: 10000,
        message: 'edit must auto-commit to the workspace git repo',
      })
      .toBeGreaterThan(commitsBefore);
    expect(gitLog(workspace.dir)).toContain('Edit annotation AUTOSAVE-PROOF');
  });
});
