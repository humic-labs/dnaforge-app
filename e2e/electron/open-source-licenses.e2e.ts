// @electron-lane linux
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, expect } from './electron-fixtures';

type LicensesProbe = typeof globalThis & {
  __licensesOpenedPaths?: string[];
  __licensesRestore?: () => void;
};

const NOTICES = [
  '# Third-party notices for DNAForge e2e',
  '',
  '## Source code for copyleft components',
  '',
  '- Example 1.0 (GPL-3.0-only): https://example.com/example-1.0.tar.gz',
  '',
  '## License texts',
  '',
  'zeta-marker-license',
  '',
].join('\n');

test('About opens the packaged open-source license list and the Chromium list', async ({
  page,
  electronApp,
}) => {
  const appRoot = mkdtempSync(join(tmpdir(), 'dnaforge-licenses-'));
  mkdirSync(join(appRoot, 'resources'));
  writeFileSync(join(appRoot, 'resources', 'THIRD_PARTY_NOTICES.md'), NOTICES);
  const chromiumList = join(appRoot, 'resources', 'LICENSES.chromium.html');
  writeFileSync(chromiumList, '<html></html>');
  await electronApp.evaluate(({ app, shell }, root) => {
    const probe = globalThis as LicensesProbe;
    const getAppPath = app.getAppPath.bind(app);
    const openPath = shell.openPath.bind(shell);
    probe.__licensesOpenedPaths = [];
    app.getAppPath = () => root;
    shell.openPath = async (file: string) => {
      probe.__licensesOpenedPaths!.push(file);
      return '';
    };
    probe.__licensesRestore = () => {
      app.getAppPath = getAppPath;
      shell.openPath = openPath;
    };
  }, appRoot);
  try {
    await page.getByTestId('settings-button').click();
    await page.getByTestId('settings-nav').getByRole('button', { name: 'About' }).click();
    const row = page.getByTestId('settings-section-open-source-licenses');
    await row.scrollIntoViewIfNeeded();
    await row.getByTestId('settings-open-licenses').click();

    const dialog = page.getByTestId('open-source-licenses-dialog');
    const list = dialog.getByTestId('code-editor-content');
    await expect(list).toContainText('Third-party notices for DNAForge e2e');
    await expect(list).toContainText('https://example.com/example-1.0.tar.gz');
    await expect(list).toHaveAttribute('contenteditable', 'false');

    const find = dialog.getByTestId('open-source-licenses-find');
    await find.fill('zeta-marker');
    await find.press('Enter');
    await expect(dialog.getByTestId('open-source-licenses-no-match')).toHaveCount(0);
    await find.fill('absent-from-the-list');
    await find.press('Enter');
    await expect(dialog.getByTestId('open-source-licenses-no-match')).toBeVisible();

    await dialog.getByTestId('open-source-licenses-chromium').click();
    await expect
      .poll(() => electronApp.evaluate(() => (globalThis as LicensesProbe).__licensesOpenedPaths))
      .toEqual([chromiumList]);
    await expect(dialog.getByTestId('open-source-licenses-chromium-failed')).toHaveCount(0);

    await page.keyboard.press('Escape');
    await expect(dialog).toHaveCount(0);
    await expect(page.getByTestId('settings-section-about')).toBeVisible();
  } finally {
    await electronApp.evaluate(() => (globalThis as LicensesProbe).__licensesRestore?.());
    rmSync(appRoot, { recursive: true, force: true });
  }
});
