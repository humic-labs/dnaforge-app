import { test, expect, ensureWorkspaceSelected, type Page } from './base-fixtures';
import type { DesktopTestWindow } from '../helpers/desktop-test-window';
import { waitForCanvasContent, waitForPaintFlush } from '../helpers/wait-for-settled';

const FIXTURE_PATH = '/mock/test/workspace/e2e-587-context-menu.gb';
const FIXTURE_CONTENT = `LOCUS       pDNA587      306 bp    DNA     linear SYN 01-JAN-2026
DEFINITION  E2E-587 context menu selection fixture.
FEATURES             Location/Qualifiers
     CDS             1..300
                     /label="E2E587FullCds"
ORIGIN
        1 atggccgacatggccgacatggccgacatggccgacatggccgacatggccgac
       61 atggccgacatggccgacatggccgacatggccgacatggccgacatggccgac
      121 atggccgacatggccgacatggccgacatggccgacatggccgacatggccgac
      181 atggccgacatggccgacatggccgacatggccgacatggccgacatggccgac
      241 atggccgacatggccgacatggccgacatggccgacatggccgacatggccgac
      301 atggcc
//`;

type RangeSelection = { kind: 'range'; start: number; end: number; wraps?: boolean };
type MenuSnapshot = {
  selection: unknown;
  labels: string[];
};

async function openFixture(page: Page): Promise<void> {
  await ensureWorkspaceSelected(page);
  await page.evaluate(
    ({ path, content }) => {
      const mockUtils = (window as unknown as DesktopTestWindow).__mockUtils as
        | { setMockFileContent: (path: string, content: string) => void }
        | undefined;
      if (!mockUtils?.setMockFileContent) throw new Error('mockUtils not available');
      mockUtils.setMockFileContent(path, content);

      const testBridge = (window as unknown as DesktopTestWindow).__test as
        | { openFile: (path: string) => string }
        | undefined;
      if (!testBridge?.openFile) throw new Error('window.__test.openFile not available');
      testBridge.openFile(path);
    },
    { path: FIXTURE_PATH, content: FIXTURE_CONTENT }
  );
  await page.waitForSelector('[data-testid="sequence-canvas-interactive"]', { timeout: 15_000 });
  await waitForCanvasContent(page, { timeout: 15_000 }).catch(() => waitForPaintFlush(page, 2));
}

async function seed2DSelection(page: Page): Promise<RangeSelection> {
  await page.keyboard.press('Escape').catch(() => undefined);
  await page.getByTestId('sequence-wrap-mode').waitFor({ state: 'visible' });
  const canvas = page.getByTestId('sequence-canvas-interactive');
  await expect(canvas).toBeVisible({ timeout: 10_000 });
  await canvas.dragTo(canvas, {
    sourcePosition: { x: 80, y: 60 },
    targetPosition: { x: 220, y: 60 },
    force: true,
  });
  await expect
    .poll(() => currentSelection(page), { timeout: 5_000 })
    .toMatchObject({
      kind: 'range',
    });
  return (await currentSelection(page)) as RangeSelection;
}

async function open2DAnnotationMenuWithSelection(page: Page): Promise<{
  selection: RangeSelection;
  snapshot: MenuSnapshot;
}> {
  const attempts = [
    { x: 500, y: 50 },
    { x: 420, y: 50 },
    { x: 300, y: 50 },
    { x: 120, y: 50 },
    { x: 500, y: 45 },
    { x: 500, y: 55 },
    { x: 300, y: 45 },
    { x: 120, y: 45 },
  ];
  const failures: Array<{ position: { x: number; y: number }; snapshot: MenuSnapshot }> = [];

  for (const position of attempts) {
    const selection = await seed2DSelection(page);
    await page
      .getByTestId('sequence-canvas-interactive')
      .click({ button: 'right', position, force: true });
    await page
      .waitForFunction(
        () =>
          Array.from(document.querySelectorAll('div')).some((el) => {
            const style = getComputedStyle(el);
            return (
              style.position === 'fixed' &&
              style.zIndex === '10000' &&
              el.querySelectorAll('button').length > 0
            );
          }),
        undefined,
        { timeout: 500 }
      )
      .catch(() => undefined);

    const snapshot = await menuSnapshot(page);
    if (
      snapshot.labels.includes('Copy Sequence') &&
      snapshot.labels.includes('Add Annotation') &&
      snapshot.labels.includes('Edit Annotation') &&
      snapshot.labels.includes('Delete Annotation')
    ) {
      return { selection, snapshot };
    }
    failures.push({ position, snapshot });
  }

  throw new Error(`Could not open combined 2D annotation menu: ${JSON.stringify(failures)}`);
}

async function currentSelection(page: Page): Promise<unknown> {
  return page.evaluate((path) => {
    return (
      (window as unknown as DesktopTestWindow).__test.workspaceSelection?.[path]?.selection ?? null
    );
  }, FIXTURE_PATH);
}

async function menuSnapshot(page: Page): Promise<MenuSnapshot> {
  return page.evaluate((path) => {
    const menus = Array.from(document.querySelectorAll('div')).filter((el) => {
      const style = getComputedStyle(el);
      return style.position === 'fixed' && style.zIndex === '10000';
    });
    return {
      selection:
        (window as unknown as DesktopTestWindow).__test.workspaceSelection?.[path]?.selection ??
        null,
      labels: menus.flatMap((el) =>
        Array.from(el.querySelectorAll('button')).map((button) => {
          const clone = button.cloneNode(true) as HTMLElement;
          clone
            .querySelectorAll('[data-testid="sequence-context-menu-shortcut"]')
            .forEach((n) => n.remove());
          return clone.textContent?.trim() ?? '';
        })
      ),
    };
  }, FIXTURE_PATH);
}

function expectFullSelectionMenu(snapshot: MenuSnapshot, expected: RangeSelection): void {
  expect(snapshot.selection).toMatchObject({
    kind: 'range',
    start: expected.start,
    end: expected.end,
  });
  expect(snapshot.labels[0]).toBe('Copy Sequence');
  expect(snapshot.labels[1]).toBe('Copy Sequence (Reverse Complement)');
  expect(snapshot.labels[2]).toBe('Copy Translation');
  expect(snapshot.labels[3]).toMatch(/^Copy CDS Translation/);
  expect(snapshot.labels).toEqual(
    expect.arrayContaining([
      'Add Annotation',
      'Copy Sequence',
      'Copy Sequence (Reverse Complement)',
    ])
  );
  expect(snapshot.labels.some((label) => label.startsWith('Create Forward Primer'))).toBe(true);
  expect(snapshot.labels.some((label) => label.startsWith('Create Reverse Primer'))).toBe(true);
  expect(snapshot.labels.some((label) => label.startsWith('Copy CDS Translation'))).toBe(true);
  expect(snapshot.labels.some((label) => label.startsWith('View Structure'))).toBe(true);
}

function expectCombinedAnnotationMenu(snapshot: MenuSnapshot, expected: RangeSelection): void {
  expectFullSelectionMenu(snapshot, expected);
  expect(snapshot.labels).toEqual(
    expect.arrayContaining(['Add Annotation', 'Edit Annotation', 'Delete Annotation'])
  );
}

test.describe('context menu selection evidence @evidence', () => {
  test('Wrap right-clicks inside active selections keep the full menu', async ({ desktopPage }) => {
    await openFixture(desktopPage);

    const twoDSelection = await seed2DSelection(desktopPage);
    await desktopPage
      .getByTestId('sequence-canvas-interactive')
      .click({ button: 'right', position: { x: 120, y: 60 }, force: true });
    await expect
      .poll(() => menuSnapshot(desktopPage), { timeout: 5_000 })
      .toMatchObject({
        labels: expect.arrayContaining(['Copy Sequence']),
      });
    expectFullSelectionMenu(await menuSnapshot(desktopPage), twoDSelection);

    const twoDAnnotation = await open2DAnnotationMenuWithSelection(desktopPage);
    expectCombinedAnnotationMenu(twoDAnnotation.snapshot, twoDAnnotation.selection);
  });
});
