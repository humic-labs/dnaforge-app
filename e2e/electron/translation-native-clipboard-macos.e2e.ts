// @electron-lane macos-gpu
import { readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { expect, test as base } from './electron-fixtures';
import { createTestWorkspace, type TestWorkspace } from './fixtures/git-workspace';
import { preserveDigestClipboard } from './helpers/digest-clipboard-custody';

const bases = 'ATGGCTGAATTTCCGAAAGGTTCTTATTAA';
const expectedTranslation = 'MAEFPKGSY*';
const clipboardControl = 'e2e3366-owned-translation-clipboard-control';

const test = base.extend<{ workspace: TestWorkspace }>({
  // eslint-disable-next-line no-empty-pattern
  workspace: async ({}, use) => {
    const workspace = createTestWorkspace({ name: 'translation-native-clipboard' });
    const file = join(workspace.dir, 'NativeTranslationClipboard.gb');
    renameSync(workspace.gbFile, file);
    workspace.gbFile = file;
    writeFileSync(
      file,
      [
        'LOCUS       NativeTranslationClipboard 30 bp DNA linear SYN 01-JAN-2026',
        'FEATURES             Location/Qualifiers',
        'ORIGIN',
        `        1 ${bases.toLowerCase()}`,
        '//',
        '',
      ].join('\n')
    );
    workspace.git('add -A');
    workspace.git('commit -m "Add native translation clipboard fixture"');
    try {
      await use(workspace);
    } finally {
      workspace.cleanup();
    }
  },
});

test.beforeAll(() => {
  if (
    process.platform !== 'darwin' ||
    process.env.GITHUB_ACTIONS !== 'true' ||
    process.env.CI !== 'true' ||
    process.env.RUNNER_OS !== 'macOS' ||
    process.env.RUNNER_ENVIRONMENT !== 'github-hosted'
  ) {
    throw new Error(
      'Native translation clipboard proof requires a disposable GitHub-hosted macOS runner.'
    );
  }
});

test.use({ sidecarOwnership: 'electron' });

test('Copy Translation delivers the selected frame to the native clipboard', async ({
  page,
  workspace,
  electronApp,
}, info) => {
  const sourceBefore = readFileSync(workspace.gbFile);
  const runtime = await electronApp.evaluate(({ app }) => ({
    version: app.getVersion(),
    appPath: app.getAppPath(),
    executable: process.execPath,
  }));
  const restoreClipboard = await preserveDigestClipboard([clipboardControl, expectedTranslation]);
  let nativeReadback = '';
  try {
    await electronApp.evaluate(
      ({ clipboard }, text) => clipboard.writeText(text),
      clipboardControl
    );
    await restoreClipboard.claimSyntheticText(clipboardControl);
    expect(await electronApp.evaluate(({ clipboard }) => clipboard.readText())).toBe(
      clipboardControl
    );

    await page.setViewportSize({ width: 1200, height: 800 });
    await page
      .locator('[data-testid="file-tree-item"]')
      .filter({ hasText: 'NativeTranslationClipboard' })
      .dblclick();
    const viewer = page.getByTestId('sequence-viewer-container');
    await expect(viewer).toBeVisible();
    await viewer.click();
    await page.keyboard.press('ControlOrMeta+a');
    await expect(page.getByTestId('selection-length')).toHaveText('30 bp');

    const canvas = page.getByTestId('sequence-canvas-interactive');
    const copyTranslation = page.getByRole('menuitem', { name: 'Copy Translation', exact: true });
    for (const position of [
      { x: 120, y: 50 },
      { x: 300, y: 50 },
      { x: 500, y: 50 },
    ]) {
      await canvas.click({ button: 'right', position, force: true });
      if ((await copyTranslation.count()) > 0) break;
      await page.keyboard.press('Escape');
    }
    await copyTranslation.click();
    const dialog = page.getByTestId('copy-translation-dialog');
    await expect(dialog).toBeVisible();
    await expect(dialog).toContainText('30 bp selected');
    await expect(dialog.getByTestId('copy-translation-genetic-code')).toContainText(
      'Genetic code 1 — Standard'
    );
    const frame = dialog.getByTestId('translation-frame-forward-1');
    await expect(frame).toContainText(expectedTranslation);
    await expect(dialog.getByTestId('translation-frame-length-forward-1')).toHaveText('10 aa');
    await frame.click();
    await expect(dialog).toBeHidden();
    await expect
      .poll(async () => {
        nativeReadback = await electronApp.evaluate(({ clipboard }) => clipboard.readText());
        return nativeReadback;
      })
      .toBe(expectedTranslation);
    await restoreClipboard.claimSyntheticText(expectedTranslation);
    expect(nativeReadback).not.toBe(clipboardControl);
    expect(readFileSync(workspace.gbFile)).toEqual(sourceBefore);
  } finally {
    await restoreClipboard();
  }
  await info.attach('actual-native-translation-clipboard', {
    body: Buffer.from(
      JSON.stringify({
        runtime,
        platform: process.platform,
        sourceSha256: createHash('sha256').update(sourceBefore).digest('hex'),
        selectedBaseCount: bases.length,
        geneticCode: 1,
        strand: 'forward',
        frame: 1,
        expectedTranslation,
        nativeReadback,
        productionClipboardUnmodified: true,
        dialogClosed: true,
        fileBytesUnchanged: true,
        clipboardCustodyReturned: true,
      })
    ),
    contentType: 'application/json',
  });
});
