import { test, expect } from './base-fixtures';
import type { Page } from './base-fixtures';
import { waitForCanvasContent, waitForPaintFlush } from '../helpers/wait-for-settled';

const MOCK_GENBANK_CONTENT = `LOCUS       pTest    5000 bp    DNA     circular SYN 01-JAN-2024
DEFINITION  Test plasmid for annotation CRUD e2e testing.
ACCESSION   .
VERSION     .
FEATURES             Location/Qualifiers
     CDS             100..500
                     /label="TestCDS"
                     /gene="testGene"
                     /note="CDS for annotation CRUD testing"
     promoter        50..90
                     /label="TestPromoter"
                     /note="Promoter region"
ORIGIN
        1 ${'atcgatcg'.repeat(625)}
//`;

const MOCK_FILE_PATH = '/mock/test/workspace/plasmid.gb';

async function injectMockSequenceFile(page: Page): Promise<void> {
  await page.evaluate(
    ({ path, content }) => {
      const w = window as Record<string, unknown>;
      const mockUtils = w.__mockUtils as
        | { setMockFileContent: (path: string, content: string) => void }
        | undefined;
      if (mockUtils) {
        mockUtils.setMockFileContent(path, content);
      }
    },
    { path: MOCK_FILE_PATH, content: MOCK_GENBANK_CONTENT }
  );
}

function getInteractiveCanvas(page: Page) {
  return page.getByTestId('sequence-canvas-interactive');
}

async function openSequenceFile(page: Page): Promise<void> {
  const baseUrl = process.env.PLAYWRIGHT_DESKTOP_URL!;
  await page.goto(`${baseUrl}?e2e=true`);
  await page.waitForLoadState('domcontentloaded');

  const whatsNew = page.locator('[data-testid="whats-new-dialog"]');
  if (await whatsNew.isVisible({ timeout: 2000 }).catch(() => false)) {
    await whatsNew.locator('button').first().click();
    await whatsNew.waitFor({ state: 'hidden', timeout: 2000 }).catch(() => undefined);
  }

  await page.waitForFunction(
    () => Boolean((window as Record<string, unknown>).__e2eTestUtils),
    undefined,
    { timeout: 15000 }
  );

  await injectMockSequenceFile(page);

  await page.evaluate(
    (path) => (window as Record<string, unknown>).__e2eTestUtils.openFile(path),
    MOCK_FILE_PATH
  );

  await page.waitForSelector('canvas', { timeout: 15000 });
  await waitForCanvasContent(page, { timeout: 15000 }).catch(() => waitForPaintFlush(page, 2));
}

async function rightClickCanvas(page: Page, options?: { x?: number; y?: number }): Promise<void> {
  const canvas = getInteractiveCanvas(page);
  const box = await canvas.boundingBox();
  if (!box) throw new Error('Canvas not visible');

  const x = options?.x ?? 200;
  const y = options?.y ?? box.height / 2;

  await canvas.click({ position: { x, y }, button: 'right' });
}

async function selectCanvasRange(page: Page, startX: number, endX: number): Promise<void> {
  const canvas = getInteractiveCanvas(page);
  const box = await canvas.boundingBox();
  if (!box) throw new Error('Canvas not visible');

  const y = box.height / 2;

  await canvas.click({ position: { x: startX, y } });
  await canvas.click({ position: { x: endX, y }, modifiers: ['Shift'] });
}

test.describe('Annotation CRUD', () => {
  test('shows "Add Annotation" in context menu when sequence is selected', async ({
    desktopPage,
  }) => {
    await openSequenceFile(desktopPage);

    await selectCanvasRange(desktopPage, 100, 300);

    await rightClickCanvas(desktopPage, { x: 200 });

    await expect(desktopPage.locator('text=Add Annotation')).toBeVisible({ timeout: 5000 });
  });

  test('@evidence context-menu add form replaces the toolbar Add action', async ({
    desktopPage,
  }) => {
    await openSequenceFile(desktopPage);

    await selectCanvasRange(desktopPage, 100, 300);
    await rightClickCanvas(desktopPage, { x: 200 });

    await desktopPage.click('text=Add Annotation');

    await expect(desktopPage.locator('[data-testid="drawer-drag-handle"]')).toBeVisible({
      timeout: 5000,
    });
    await expect(
      desktopPage
        .locator('button[role="tab"][aria-selected="true"]')
        .filter({ hasText: 'Annotations' })
    ).toBeVisible();

    await expect(desktopPage.getByTestId('annotation-add-form')).toBeVisible();
    await expect(desktopPage.getByTestId('add-annotation-button')).toHaveCount(0);
    await expect(desktopPage.getByTestId('add-save-button')).toBeVisible();
    await expect(desktopPage.getByTestId('add-cancel-button')).toBeVisible();

    await desktopPage.getByTestId('add-cancel-button').click();
    await expect(desktopPage.getByTestId('annotation-add-form')).toHaveCount(0);
    await expect(desktopPage.getByTestId('add-annotation-button')).toBeVisible();
  });

  test.fixme('right-click annotation shows Edit and Delete options', async ({ desktopPage }) => {
    await openSequenceFile(desktopPage);

    const canvas = getInteractiveCanvas(desktopPage);
    const box = await canvas.boundingBox();
    if (!box) throw new Error('Canvas not visible');

    await canvas.click({ position: { x: 200, y: 10 }, button: 'right' });

    await expect(desktopPage.locator('text=Edit Annotation')).toBeVisible({ timeout: 5000 });
    await expect(desktopPage.locator('text=Delete Annotation')).toBeVisible();
  });

  test.fixme('deleting annotation removes it from viewer', async ({ desktopPage }) => {
    await openSequenceFile(desktopPage);

    const canvas = getInteractiveCanvas(desktopPage);
    const box = await canvas.boundingBox();
    if (!box) throw new Error('Canvas not visible');

    await canvas.click({ position: { x: 200, y: 10 }, button: 'right' });

    await desktopPage.click('text=Delete Annotation');
    await desktopPage.keyboard.press('Escape');

    await canvas.click({ position: { x: 200, y: 10 }, button: 'right' });
    await expect(desktopPage.locator('text=Edit Annotation')).not.toBeVisible({ timeout: 3000 });
  });
});
