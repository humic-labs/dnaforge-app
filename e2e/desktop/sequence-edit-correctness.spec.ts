import { test, expect, ensureWorkspaceSelected } from './base-fixtures';
import { TestHarness } from './helpers/test-harness';
import { waitForPaintFlush } from '../helpers/wait-for-settled';
import type { DesktopTestWindow } from '../helpers/desktop-test-window';

const MOCK_FILE_PATH = '/mock/test/workspace/plasmid.gb';

const MOCK_GENBANK = `LOCUS       pTest                   40 bp    DNA     circular
DEFINITION  Test plasmid for edit correctness.
FEATURES             Location/Qualifiers
     CDS             5..30
                     /label="TestGene"
                     /note="Test annotation"
ORIGIN
        1 atcgatcgat cgatcgatcg atcgatcgat cgatcgatcg
//
`;

const RICH_PASTE_GENBANK = `LOCUS       pasted                    8 bp    DNA     linear
FEATURES             Location/Qualifiers
     promoter        2..6
                     /label="PastedPromoter"
ORIGIN
        1 ggatccaa
//`;

async function injectAndOpen(
  page: import('@playwright/test').Page,
  harness: TestHarness
): Promise<string> {
  await ensureWorkspaceSelected(page);

  await harness.injectFile(MOCK_FILE_PATH, MOCK_GENBANK);

  const gbFile = page.locator(
    `[data-testid="file-tree-item"][data-entry-path="${MOCK_FILE_PATH}"]`
  );
  await expect(gbFile).toBeVisible({ timeout: 15000 });
  await gbFile.dblclick();

  const canvas = page.locator('[data-testid="sequence-viewer-container"] canvas').first();
  await expect(canvas).toBeVisible({ timeout: 10000 });
  const documentIds = await harness.getOpenSequenceDocumentIds();
  if (documentIds.length !== 1) {
    throw new Error(`Expected one open sequence document, found ${documentIds.length}`);
  }
  return documentIds[0];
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
      await waitForPaintFlush(page, 2);
      return;
    }

    await page.keyboard.press('Escape');
    await waitForPaintFlush(page, 2);
  }

  throw new Error('Could not find nucleotide row to enter edit mode');
}

async function typeNucleotides(
  page: import('@playwright/test').Page,
  bases: string
): Promise<void> {
  for (const base of bases.toUpperCase()) {
    await page.evaluate((k) => {
      window.dispatchEvent(
        new KeyboardEvent('keydown', { key: k, code: `Key${k}`, bubbles: true, cancelable: true })
      );
    }, base);
    await waitForPaintFlush(page, 1);
  }
}

async function pressBackspace(page: import('@playwright/test').Page, count: number): Promise<void> {
  for (let i = 0; i < count; i++) {
    await page.evaluate(() => {
      window.dispatchEvent(
        new KeyboardEvent('keydown', {
          key: 'Backspace',
          code: 'Backspace',
          bubbles: true,
          cancelable: true,
        })
      );
    });
    await waitForPaintFlush(page, 1);
  }
}

async function clickSave(page: import('@playwright/test').Page): Promise<void> {
  await page.click('[data-testid="edit-mode-save-btn"]');
  await expect(page.locator('[data-testid="edit-mode-save-btn"]')).not.toBeVisible({
    timeout: 5000,
  });
}

test.describe('Sequence Edit Correctness', () => {
  test('harness can read sequence state after opening file', async ({ desktopPage }) => {
    const harness = new TestHarness(desktopPage);
    const documentId = await injectAndOpen(desktopPage, harness);

    const state = await harness.getSequence(documentId);

    expect(state).not.toBeNull();
    expect(state!.length).toBe(40);

    const annotation = state!.annotations.find((a) => a.name === 'TestGene');
    expect(annotation).toBeDefined();
    expect(annotation!.start).toBe(5);
    expect(annotation!.end).toBe(30);
  });

  test('insert bases → save → sequence length increases in store', async ({ desktopPage }) => {
    const harness = new TestHarness(desktopPage);
    const documentId = await injectAndOpen(desktopPage, harness);
    await enterEditMode(desktopPage);

    await typeNucleotides(desktopPage, 'ATCG');

    await clickSave(desktopPage);

    const after = await harness.getSequence(documentId);
    expect(after).not.toBeNull();
    expect(after!.sequence.length).toBe(44);
  });

  test('insert bases near start → save → annotation positions shift in store', async ({
    desktopPage,
  }) => {
    const harness = new TestHarness(desktopPage);
    const documentId = await injectAndOpen(desktopPage, harness);
    await enterEditMode(desktopPage);

    await desktopPage.keyboard.press('Home');
    await typeNucleotides(desktopPage, 'GGGG');

    await clickSave(desktopPage);

    const after = await harness.getSequence(documentId);
    expect(after).not.toBeNull();

    const annotation = after!.annotations.find((a) => a.name === 'TestGene');
    expect(annotation).toBeDefined();
    expect(after!.sequence.startsWith('GGGG')).toBe(true);
    expect(annotation!.start).toBe(9);
    expect(annotation!.end).toBe(34);
  });

  test('GenBank clipboard paste adds bases and annotations through the real edit shortcut', async ({
    desktopPage,
    context,
  }) => {
    await context.grantPermissions(['clipboard-write', 'clipboard-read']);

    const harness = new TestHarness(desktopPage);
    const documentId = await injectAndOpen(desktopPage, harness);
    await enterEditMode(desktopPage);

    await desktopPage.evaluate((text) => navigator.clipboard.writeText(text), RICH_PASTE_GENBANK);
    await desktopPage.keyboard.press('Home');
    await desktopPage.keyboard.press('ControlOrMeta+v');
    await clickSave(desktopPage);

    const after = await harness.getSequence(documentId);
    expect(after).not.toBeNull();
    expect(after!.sequence.toUpperCase().startsWith('GGATCCAA')).toBe(true);
    expect(after!.sequence.length).toBe(48);
    expect(after!.annotations).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ name: 'PastedPromoter', start: 2, end: 6 }),
        expect.objectContaining({ name: 'TestGene', start: 13, end: 38 }),
      ])
    );
  });

  test('insert bases → save → saved file has updated annotation positions', async ({
    desktopPage,
  }) => {
    const harness = new TestHarness(desktopPage);
    await injectAndOpen(desktopPage, harness);
    await enterEditMode(desktopPage);

    await desktopPage.keyboard.press('Home');
    await typeNucleotides(desktopPage, 'GGGG');

    await clickSave(desktopPage);

    const saved = await harness.getFileContent(MOCK_FILE_PATH);
    expect(saved).not.toBeNull();

    expect(saved).not.toContain('CDS             5..30');
    expect(saved).toContain('CDS             9..34');

    expect(saved).toContain('LOCUS');
    expect(saved).toContain('//');
  });

  test('delete bases → save → sequence length decreases', async ({ desktopPage }) => {
    const harness = new TestHarness(desktopPage);
    const documentId = await injectAndOpen(desktopPage, harness);
    await enterEditMode(desktopPage);

    await typeNucleotides(desktopPage, 'A');
    await pressBackspace(desktopPage, 4);

    await clickSave(desktopPage);

    const after = await harness.getSequence(documentId);
    expect(after).not.toBeNull();
    expect(after!.sequence.length).toBe(37);
  });

  test('platform save shortcut is handled but clean state performs no write', async ({
    desktopPage,
  }) => {
    const harness = new TestHarness(desktopPage);
    const documentId = await injectAndOpen(desktopPage, harness);

    await enterEditMode(desktopPage);
    await typeNucleotides(desktopPage, 'AA');
    await clickSave(desktopPage);

    const v1 = await harness.getSequenceVersion(documentId);
    const fileBefore = await harness.getFileContent(MOCK_FILE_PATH);

    await desktopPage.evaluate(() => {
      (window as unknown as DesktopTestWindow).__cleanSaveShortcutHandled = false;
      window.addEventListener('keydown', (event) => {
        if (event.key.toLowerCase() === 's' && (event.metaKey || event.ctrlKey)) {
          (window as unknown as DesktopTestWindow).__cleanSaveShortcutHandled =
            event.defaultPrevented;
        }
      });
    });
    await desktopPage.keyboard.press('ControlOrMeta+s');
    await expect
      .poll(() =>
        desktopPage.evaluate(
          () => (window as unknown as DesktopTestWindow).__cleanSaveShortcutHandled
        )
      )
      .toBe(true);

    const v2 = await harness.getSequenceVersion(documentId);
    expect(v2).toBe(v1);
    expect(await harness.getFileContent(MOCK_FILE_PATH)).toBe(fileBefore);
  });
});
