// @electron-lane linux
import { copyFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { assertCanvasHasContentEventually } from '../helpers/canvas-pixel-assertions';
import { expect, fileTreeItemByName, test } from './electron-fixtures';
import {
  installOpenDialogQueue,
  readOpenDialogCalls,
  restoreOpenDialog,
} from './custom-reference-import/native-open-dialog';

test('File Import Files permits a PDF in the native picker and imports it into the continuous reader', async ({
  page,
  electronApp,
  workspace,
}, testInfo) => {
  const sourceDirectory = testInfo.outputPath('pdf-import-source');
  mkdirSync(sourceDirectory, { recursive: true });
  const sourcePath = join(sourceDirectory, 'selected-research-paper.pdf');
  copyFileSync(
    join(__dirname, '../../test-fixtures/documents/paper-protocol-synthetic.pdf'),
    sourcePath
  );
  const sourceBytes = readFileSync(sourcePath);
  expect(sourceBytes.subarray(0, 5).toString()).toBe('%PDF-');
  const destination = join(workspace.dir, basename(sourcePath));
  const errors: string[] = [];
  const onPageError = (error: Error) => errors.push(error.message);
  page.on('pageerror', onPageError);
  await installOpenDialogQueue(electronApp, [[sourcePath]]);
  try {
    await electronApp.evaluate(({ Menu }) => {
      const pending = [...(Menu.getApplicationMenu()?.items ?? [])];
      while (pending.length) {
        const item = pending.shift()!;
        if (item.label === 'Import Files...') {
          setTimeout(() => item.click(), 0);
          return;
        }
        if (item.submenu) pending.push(...item.submenu.items);
      }
      throw new Error('Import Files application-menu item missing');
    });
    await expect.poll(async () => (await readOpenDialogCalls(electronApp)).length).toBe(1);
    const [nativePicker] = await readOpenDialogCalls(electronApp);
    if (!nativePicker) throw new Error('Import Files did not reach the native picker');
    expect(nativePicker.properties).toContain('openFile');
    expect(nativePicker.properties).toContain('multiSelections');
    expect(nativePicker.filters[0]).toEqual({ name: 'All files', extensions: ['*'] });
    expect(nativePicker.returnedPaths).toEqual([sourcePath]);
    const wizard = page.getByTestId('import-wizard');
    await expect(wizard).toBeVisible();
    await expect(wizard.getByTestId('import-review-row')).toHaveCount(1);
    await expect(wizard.getByTestId('import-review-row')).toContainText(basename(sourcePath));
    await wizard.getByTestId('import-destination-button').click();
    await page.getByTestId(`import-folder-picker-folder-${workspace.dir}`).click();
    await page.getByRole('button', { name: 'Use folder', exact: true }).click();
    await expect(wizard.getByTestId('import-confirm')).toBeEnabled();
    expect(existsSync(destination)).toBe(false);
    expect(readFileSync(sourcePath)).toEqual(sourceBytes);
    await testInfo.attach('pdf-import-native-picker-and-review', {
      body: JSON.stringify({ nativePicker, sourcePath, destination }),
      contentType: 'application/json',
    });
    await wizard.getByTestId('import-confirm').click();
    await expect(wizard).toHaveCount(0);
    await expect.poll(() => existsSync(destination)).toBe(true);
    expect(readFileSync(destination)).toEqual(sourceBytes);
    expect(readFileSync(sourcePath)).toEqual(sourceBytes);
    await expect(page.getByTestId('toast-error')).toHaveCount(0);
    const importedFile = fileTreeItemByName(page, basename(destination));
    await expect(importedFile).toBeVisible();
    await expect(importedFile).toHaveAttribute('data-document-availability', 'ready');
    await importedFile.dblclick();
    const pdf = page.getByTestId('pdf-tab');
    await expect(pdf).toBeVisible();
    const firstPage = pdf.locator('[data-pdf-page="1"]');
    await expect(firstPage).toHaveAttribute('data-render-phase', 'ready');
    await expect(firstPage.locator('.pdf-text-layer')).toContainText('Protein Purification');
    await assertCanvasHasContentEventually(page, 'pdf-tab', {
      canvasSelector: '[data-pdf-page="1"] canvas',
      minNonBackground: 200,
    });
    await expect(pdf.getByLabel('Current PDF page')).toHaveValue('1');
    await testInfo.attach('imported-pdf-before-scroll', {
      body: await page.screenshot(),
      contentType: 'image/png',
    });
    const viewport = pdf.getByTestId('pdf-viewport');
    const viewportBounds = await viewport.boundingBox();
    const firstBounds = await firstPage.boundingBox();
    if (!viewportBounds || !firstBounds) throw new Error('Imported PDF has no reading bounds');
    await viewport.evaluate((element, delta) => {
      element.scrollTop += delta;
    }, firstBounds.height + viewportBounds.height);
    await expect(pdf.getByLabel('Current PDF page')).toHaveValue('2');
    const secondPage = pdf.locator('[data-pdf-page="2"]');
    await expect(secondPage).toHaveAttribute('data-render-phase', 'ready');
    await expect(secondPage).toBeInViewport({ ratio: 0.1 });
    await expect(secondPage.locator('.pdf-text-layer')).toContainText('Supplementary Table S3');
    await assertCanvasHasContentEventually(page, 'pdf-tab', {
      canvasSelector: '[data-pdf-page="2"] canvas',
      minNonBackground: 100,
    });
    await expect(page.getByTestId('pdf-tab-error')).toHaveCount(0);
    await expect(page.getByTestId('pdf-page-error')).toHaveCount(0);
    await expect(page.getByTestId('pdf-evidence-mismatch')).toHaveCount(0);
    expect(errors).toEqual([]);
    expect(readFileSync(destination)).toEqual(sourceBytes);
    await testInfo.attach('imported-pdf-after-scroll', {
      body: await page.screenshot(),
      contentType: 'image/png',
    });
  } finally {
    page.removeListener('pageerror', onPageError);
    await restoreOpenDialog(electronApp);
  }
});
