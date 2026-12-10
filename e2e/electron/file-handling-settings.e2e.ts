// @electron-lane linux
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { assertCanvasHasContentEventually } from '../helpers/canvas-pixel-assertions';
import { test, expect } from './electron-fixtures';

test('File Handling stays usable through compact navigation and a canceled picker', async ({
  page,
  electronApp,
}) => {
  await page.getByTestId('settings-button').click();
  const cdp = await page.context().newCDPSession(page);
  try {
    await cdp.send('Emulation.setDeviceMetricsOverride', {
      width: 700,
      height: 800,
      deviceScaleFactor: 1,
      mobile: false,
    });
    await page.getByTestId('settings-section-picker').click();
    await page.getByRole('option', { name: 'App · File Handling', exact: true }).click();
    await expect(page.getByTestId('settings-section-picker')).toHaveAttribute(
      'data-value',
      'file-handling'
    );
    await expect(page.getByTestId('settings-section-file-handling')).toBeVisible();
    expect(
      await page
        .getByTestId('settings-scroll-container')
        .evaluate((element) => element.scrollWidth <= element.clientWidth)
    ).toBe(true);
    await electronApp.evaluate(({ dialog }) => {
      const original = dialog.showOpenDialog;
      dialog.showOpenDialog = async () => {
        dialog.showOpenDialog = original;
        return { canceled: true, filePaths: [] };
      };
    });
    await page.getByTestId('file-handler-preview-genbank').click();
    await expect(page.getByTestId('file-handler-preview-genbank')).toBeEnabled();
    await expect(page.getByTestId('settings-section-file-handling')).toBeVisible();
    await expect(page.getByTestId('toast-error')).toHaveCount(0);
  } finally {
    await cdp.send('Emulation.clearDeviceMetricsOverride');
    await cdp.detach();
  }
});

for (const fixture of [
  { family: 'genbank', file: 'circular/pUC19.gb' },
  { family: 'snapgene', file: 'snapgene/sample-f.dna' },
] as const) {
  test(`${fixture.family === 'genbank' ? '@tripwire ' : ''}File Handling discovers and previews ${fixture.family} without changing its source`, async ({
    page,
    electronApp,
  }, testInfo) => {
    const sourcePath = join(__dirname, '../../test-fixtures/sequences', fixture.file);
    const sourceBytes = readFileSync(sourcePath);
    const sourceHash = createHash('sha256').update(sourceBytes).digest('hex');
    const failures: string[] = [];
    page.on('pageerror', (error) => failures.push(error.message));
    page.on('console', (message) => {
      if (
        message.type() === 'error' &&
        /file.association|quick.look|parse|sequence.*(error|fail)/i.test(message.text())
      ) {
        failures.push(message.text());
      }
    });
    page.on('response', (response) => {
      if (!response.ok() && /\/(parse|sequences|files)\b/.test(new URL(response.url()).pathname)) {
        failures.push(`${response.status()} ${response.url()}`);
      }
    });

    await page.getByTestId('settings-button').click();
    await page.getByTestId('settings-nav-file-handling').click();
    const section = page.getByTestId('settings-section-file-handling');
    await expect(section).toBeVisible();
    await expect(page.getByTestId('settings-scope')).toContainText('This device');
    const statuses = await page.evaluate(() => window.electronAPI.fileAssociations.queryHandlers());
    expect(statuses.map((status) => status.familyId).sort()).toEqual([
      'chromatogram',
      'fasta',
      'genbank',
      'snapgene',
      'structure',
    ]);
    for (const status of statuses) {
      if (process.platform === 'darwin' || process.platform === 'win32') {
        expect(['default', 'other', 'none'], JSON.stringify(status)).toContain(status.state);
      }
      const expected =
        status.state === 'default'
          ? 'DNAForge is default'
          : status.state === 'other'
            ? `Default: ${status.handlerName ?? 'another app'}`
            : status.state === 'none'
              ? 'No default app selected'
              : (status.detail ?? 'Default-app status is unavailable');
      await expect(page.getByTestId(`file-handler-status-${status.familyId}`)).toHaveText(expected);
    }

    await page.getByTestId('settings-nav-appearance').click();
    await page
      .getByRole('searchbox', { name: 'Search settings' })
      .fill(fixture.family === 'genbank' ? 'gbff' : 'SnapGene');
    await page.locator('[data-settings-result="file-handling"]').click();
    await expect(section.getByRole('heading', { name: 'File Handling' })).toBeFocused();
    await expect(page.getByTestId('settings-nav-file-handling')).toHaveAttribute(
      'aria-current',
      'location'
    );
    await expect(page.getByTestId('file-handler-refresh')).toBeEnabled();

    await page.evaluate(async () => {
      await document.fonts.ready;
      await new Promise<void>((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
      );
    });
    const windowHandle = await electronApp.browserWindow(page);
    const screenshot = await windowHandle.evaluate(async (window) => {
      const capture = await window.webContents.capturePage(undefined, { stayHidden: true });
      if (capture.isEmpty()) throw new Error('Settings capture was empty');
      return capture.toPNG().toString('base64');
    });
    await testInfo.attach('file-handling-settings', {
      body: Buffer.from(screenshot, 'base64'),
      contentType: 'image/png',
    });

    await electronApp.evaluate(({ dialog }, selected) => {
      const original = dialog.showOpenDialog;
      dialog.showOpenDialog = async () => {
        dialog.showOpenDialog = original;
        return { canceled: false, filePaths: [selected] };
      };
    }, sourcePath);
    await page.getByTestId(`file-handler-preview-${fixture.family}`).click();
    await expect(page.getByTestId('settings-panel')).not.toBeVisible();
    await expect(
      page.getByRole('group', { name: 'Read-only preview · Not imported' })
    ).toContainText('Preview');
    await expect(page.getByTestId('sequence-info-path')).toHaveText(basename(sourcePath));
    await expect(page.getByTestId('quick-look-import-button')).toHaveText('Import to Edit');
    await expect(page.getByTestId('sequence-edit-button')).toHaveCount(0);
    await assertCanvasHasContentEventually(page, 'sequence-viewer-container', {
      canvasSelector: 'canvas[data-testid="sequence-canvas-main"]',
    });
    const opened = await page.evaluate((path) => {
      const canvas = window.__test!.getCanvasStore();
      const tab = Object.values(canvas.panels)
        .flatMap((panel) => panel.tabs)
        .find((candidate) => candidate.quickLookSource?.sourcePath === path);
      return tab ? { readOnly: tab.readOnly, receipt: tab.quickLookSource } : null;
    }, sourcePath);
    expect(opened?.readOnly).toBe(true);
    expect(opened?.receipt).toMatchObject({
      sourcePath,
      familyId: fixture.family,
      contentHash: sourceHash,
    });
    const receipt = opened?.receipt;
    if (!receipt) throw new Error('Preview omitted its source receipt');
    expect(receipt.records.length).toBeGreaterThan(0);
    expect(receipt.records[0].sequenceLength).toBeGreaterThan(0);
    if (fixture.family === 'genbank') {
      expect(receipt.records[0]).toMatchObject({ sequenceLength: 2686, circular: true });
      expect(readFileSync(receipt.productPath)).toEqual(sourceBytes);
    } else {
      expect(receipt.records[0]).toMatchObject({ sequenceLength: 1000, circular: true });
      expect(receipt.productPath).toMatch(/\.gb$/);
      expect(readFileSync(join(receipt.packageRoot, 'contents', basename(sourcePath)))).toEqual(
        sourceBytes
      );
    }
    expect(readFileSync(sourcePath)).toEqual(sourceBytes);
    await expect(page.getByTestId('toast-error')).toHaveCount(0);
    expect(failures).toEqual([]);
    await testInfo.attach('native-file-handling-receipt', {
      body: JSON.stringify(
        { statuses, opened, sourceHash, pickerSelectionSubstituted: true },
        null,
        2
      ),
      contentType: 'application/json',
    });
  });
}
