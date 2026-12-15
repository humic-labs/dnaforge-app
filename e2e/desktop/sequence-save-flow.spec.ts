import { test, expect, ensureWorkspaceSelected } from './base-fixtures';
import { waitForAnimationWindow, waitForPaintFlush } from '../helpers/wait-for-settled';

const MOCK_GENBANK_CONTENT = `LOCUS       pTest                   40 bp    DNA     circular
DEFINITION  Test plasmid for save flow.
FEATURES             Location/Qualifiers
     CDS             5..30
                     /label="TestGene"
                     /note="Test annotation"
ORIGIN
        1 atcgatcgat cgatcgatcg atcgatcgat cgatcgatcg
//
`;

async function injectMockGenBankFile(
  page: import('@playwright/test').Page,
  path: string,
  content: string
): Promise<void> {
  await page.evaluate(
    ({ filePath, fileContent }) => {
      // @ts-expect-error - __mockUtils injected by mock-setup.ts
      if (window.__mockUtils) {
        // @ts-expect-error - __mockUtils injected by mock-setup.ts
        window.__mockUtils.setMockFileContent(filePath, fileContent);
      }
    },
    { filePath: path, fileContent: content }
  );
}

async function openGenBankFile(page: import('@playwright/test').Page): Promise<void> {
  await ensureWorkspaceSelected(page);

  await injectMockGenBankFile(page, '/mock/test/workspace/plasmid.gb', MOCK_GENBANK_CONTENT);

  const gbFile = page.locator(
    '[data-testid="file-tree-item"][data-entry-path="/mock/test/workspace/plasmid.gb"]'
  );
  await expect(gbFile).toBeVisible({ timeout: 15000 });
  await gbFile.dblclick();

  const canvas = page.locator('[data-testid="sequence-viewer-container"] canvas').first();
  await expect(canvas).toBeVisible({ timeout: 10000 });
}

async function enterEditMode(page: import('@playwright/test').Page): Promise<void> {
  const canvas = page.locator('[data-testid="sequence-viewer-container"] canvas').first();
  const box = await canvas.boundingBox();
  if (!box) throw new Error('Canvas bounding box not found');

  const yPositions = [50, 70, 90, 40, 30];
  for (const y of yPositions) {
    if (y >= box.height) continue;
    await canvas.click({ position: { x: 200, y }, button: 'right', force: true });

    const editItem = page.locator('text=Edit Sequence');
    const isVisible = await editItem.isVisible().catch(() => false);
    if (isVisible) {
      await editItem.click();
      await expect(page.locator('[data-testid="edit-mode-save-btn"]')).toBeVisible({
        timeout: 3000,
      });
      return;
    }

    await page.keyboard.press('Escape');
    await waitForPaintFlush(page, 2);
  }

  throw new Error('Could not find nucleotide row to enter edit mode');
}

test.describe('Sequence Save Flow', () => {
  test('edit mode commit button is visible after entering edit mode', async ({ desktopPage }) => {
    await openGenBankFile(desktopPage);
    await enterEditMode(desktopPage);

    await expect(desktopPage.locator('[data-testid="edit-mode-save-btn"]')).toBeVisible();
    await expect(desktopPage.locator('[data-testid="edit-mode-discard-btn"]')).toBeVisible();
  });

  test('typing bases and committing does not crash', async ({ desktopPage }) => {
    await openGenBankFile(desktopPage);
    await enterEditMode(desktopPage);

    const canvas = desktopPage.locator('[data-testid="sequence-viewer-container"] canvas').first();
    await canvas.click({ position: { x: 100, y: 50 }, force: true });

    await desktopPage.keyboard.type('ATCG');

    await desktopPage.click('[data-testid="edit-mode-save-btn"]');

    await expect(desktopPage.locator('[data-testid="edit-mode-save-btn"]')).not.toBeVisible({
      timeout: 5000,
    });

    await expect(desktopPage.locator('text=encountered an error')).not.toBeVisible();
  });

  test('after commit, can enter edit mode again without error', async ({ desktopPage }) => {
    await openGenBankFile(desktopPage);

    await enterEditMode(desktopPage);
    const canvas = desktopPage.locator('[data-testid="sequence-viewer-container"] canvas').first();
    await canvas.click({ position: { x: 100, y: 50 }, force: true });
    await desktopPage.keyboard.type('AA');
    await desktopPage.click('[data-testid="edit-mode-save-btn"]');
    await expect(desktopPage.locator('[data-testid="edit-mode-save-btn"]')).not.toBeVisible({
      timeout: 5000,
    });

    await enterEditMode(desktopPage);

    await expect(desktopPage.locator('[data-testid="edit-mode-save-btn"]')).toBeVisible();

    await canvas.click({ position: { x: 150, y: 50 }, force: true });
    await desktopPage.keyboard.type('CC');
    await desktopPage.click('[data-testid="edit-mode-save-btn"]');

    await expect(desktopPage.locator('[data-testid="edit-mode-save-btn"]')).not.toBeVisible({
      timeout: 5000,
    });

    await expect(desktopPage.locator('text=encountered an error')).not.toBeVisible();
  });

  test('discard after edit reverts without error', async ({ desktopPage }) => {
    await openGenBankFile(desktopPage);
    await enterEditMode(desktopPage);

    const canvas = desktopPage.locator('[data-testid="sequence-viewer-container"] canvas').first();
    await canvas.click({ position: { x: 100, y: 50 }, force: true });
    await desktopPage.keyboard.type('GGGG');

    await desktopPage.click('[data-testid="edit-mode-discard-btn"]');

    await expect(desktopPage.locator('[data-testid="edit-mode-save-btn"]')).not.toBeVisible();

    await expect(desktopPage.locator('text=encountered an error')).not.toBeVisible();
  });

  test('Cmd+S does not crash when not in edit mode', async ({ desktopPage }) => {
    await openGenBankFile(desktopPage);

    await desktopPage.keyboard.press('Meta+s');

    await waitForAnimationWindow(desktopPage, { minFrames: 6, minDurationMs: 500 });
    await expect(desktopPage.locator('text=encountered an error')).not.toBeVisible();
  });
});
