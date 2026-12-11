// @electron-lane linux
import { jsonAttachment } from '../helpers/test-attachments';
import { test as base, expect } from './electron-fixtures';
import { createNcbiDatasetsReferenceFixture } from './custom-reference-import/fixtures';
import {
  installOpenDialogQueue,
  restoreOpenDialog,
} from './custom-reference-import/native-open-dialog';
import { assertCanvasHasContentEventually } from '../helpers/canvas-pixel-assertions';
import { waitForViewerAlive } from './indexed-view/harness';

const test = base.extend<{ referenceZipPath: string }>({
  referenceZipPath: async ({ workspace }, use) => {
    await use(createNcbiDatasetsReferenceFixture(workspace.dir).zipPath);
  },
});
test.use({ sidecarOwnership: 'electron' });

test('the Mutations drawer keeps the genome drawing area at a 1024 px window', async ({
  page,
  electronApp,
  referenceZipPath,
}, testInfo) => {
  test.setTimeout(180_000);
  const pageErrors: string[] = [];
  page.on('pageerror', (error) => pageErrors.push(error.message));
  await electronApp.evaluate(({ BrowserWindow }) => {
    BrowserWindow.getAllWindows()[0]?.setContentSize(1024, 768);
  });
  await installOpenDialogQueue(electronApp, [[referenceZipPath]]);
  try {
    await page.getByTestId('reference-picker-open').click();
    const library = page.getByRole('region', { name: 'Reference genome library' });
    await expect(library).toBeVisible();
    await library.getByTestId('reference-import-custom').click();
    const addReference = page.getByRole('dialog', { name: 'Add reference' });
    await expect(addReference).toBeVisible();
    await addReference.getByTestId('reference-import-browse').click();
    await expect(page.getByTestId('indexed-genome-tab')).toBeVisible({ timeout: 120_000 });
    expect(await waitForViewerAlive(page, 60_000)).toBe(true);
    await assertCanvasHasContentEventually(
      page,
      'indexed-genome-canvas-host',
      { bandTopY: 0, bandHeight: 14, minNonBackground: 20 },
      { timeout: 30_000 }
    );

    await page.getByTestId('open-mutation-navigator').click();
    await expect(page.getByTestId('mutation-navigator')).toBeVisible();
    const layout = await page.evaluate(() => {
      const box = (testId: string) => {
        const rect = document.querySelector(`[data-testid="${testId}"]`)?.getBoundingClientRect();
        return rect ? { left: rect.left, right: rect.right, width: rect.width } : null;
      };
      return {
        windowWidth: window.innerWidth,
        drawing: box('indexed-genome-canvas-host'),
        drawer: box('mutation-navigator'),
      };
    });
    await testInfo.attach('narrow-window-layout', jsonAttachment(layout));
    await page.screenshot({ path: testInfo.outputPath('narrow-window-mutation-drawer.png') });
    expect(layout.windowWidth).toBe(1024);
    expect(
      layout.drawing?.width ?? 0,
      'genome drawing width with the drawer open'
    ).toBeGreaterThanOrEqual(150);
    expect(layout.drawer?.width ?? 0, 'the drawer stays open').toBeGreaterThan(0);
    expect(layout.drawer?.right ?? Infinity, 'the drawer fits in the window').toBeLessThanOrEqual(
      layout.windowWidth
    );
    await assertCanvasHasContentEventually(
      page,
      'indexed-genome-canvas-host',
      { bandTopY: 0, bandHeight: 14, minNonBackground: 20 },
      { timeout: 30_000 }
    );
    expect(pageErrors).toEqual([]);
  } finally {
    await restoreOpenDialog(electronApp);
  }
});
