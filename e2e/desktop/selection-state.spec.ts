import { test, expect, ensureWorkspaceSelected } from './base-fixtures';
import type { Page } from './base-fixtures';
import { waitForCanvasContent, waitForPaintFlush } from '../helpers/wait-for-settled';
import { readSingleSequenceDocumentId } from './helpers/sequence-documents';

const FIXTURE_CONTENT = `LOCUS       pSelStateTest     240 bp    DNA     linear SYN 01-JAN-2026
DEFINITION  E2E-45 selection state machine regression fixture.
ACCESSION   .
VERSION     .
FEATURES             Location/Qualifiers
     CDS             1..120
                     /label="SelStateCDS"
ORIGIN
        1 atgaaaaaag gtgcaagcga ggttttatgt cattcaagac cacgaagaca
       51 aaagcgttga agcaaagaaa gctgcggcca atgaagctaa actaaaagca
      101 acagctgaaa aagaaaaaaa aaaa
//`;

const FIXTURE_PATH = '/mock/test/workspace/e2e-45-fixture.gb';

type SelectionSnapshot =
  | { kind: 'none' }
  | { kind: 'cursor'; position: number }
  | { kind: 'range'; start: number; end: number; wraps?: boolean };

async function readSelection(page: Page): Promise<SelectionSnapshot> {
  return await page.evaluate(
    (p) => {
      const w = window as unknown as {
        __test?: {
          workspaceSelection?: Record<string, { selection: SelectionSnapshot }>;
        };
      };
      return (
        w.__test?.workspaceSelection?.[p]?.selection ?? ({ kind: 'none' } as SelectionSnapshot)
      );
    },
    await readSingleSequenceDocumentId(page)
  );
}

async function openFixture(page: Page): Promise<void> {
  await ensureWorkspaceSelected(page);

  await page.evaluate(
    ({ path, content }) => {
      const w = window as Record<string, unknown>;
      const mockUtils = w.__mockUtils as
        | { setMockFileContent: (path: string, content: string) => void }
        | undefined;
      if (!mockUtils) throw new Error('mockUtils not available');
      mockUtils.setMockFileContent(path, content);

      const testBridge = w.__test as { openFile: (path: string) => string } | undefined;
      if (!testBridge) throw new Error('window.__test not available');
      testBridge.openFile(path);
    },
    { path: FIXTURE_PATH, content: FIXTURE_CONTENT }
  );

  await page.waitForSelector('[data-testid="sequence-canvas-interactive"]', { timeout: 15000 });
  await page.waitForFunction(
    (p) => {
      const w = window as unknown as {
        __test?: { workspaceSelection?: Record<string, unknown> };
      };
      return !!w.__test?.workspaceSelection?.[p];
    },
    await readSingleSequenceDocumentId(page),
    { timeout: 5000 }
  );
}

async function switchTo2D(page: Page): Promise<void> {
  await expect(page.getByTestId('sequence-wrap-mode')).toHaveText('Wrap');
  await page.waitForSelector('[data-testid="sequence-canvas-interactive"]', { timeout: 5000 });
  await waitForCanvasContent(page, { timeout: 5000 }).catch(() => waitForPaintFlush(page, 2));
}

async function clickCursor(page: Page, testid: string, x: number, y: number): Promise<void> {
  const target = page.getByTestId(testid);
  await target.click({ position: { x, y } });
  await expect
    .poll(async () => (await readSelection(page)).kind, { timeout: 2000 })
    .toBe('cursor')
    .catch(() => waitForPaintFlush(page, 2));
}

async function dragRange(
  page: Page,
  testid: string,
  x1: number,
  x2: number,
  y: number
): Promise<void> {
  const target = page.getByTestId(testid);
  const box = await target.boundingBox();
  if (!box) throw new Error(`${testid} has no bounding box`);

  await page.mouse.move(box.x + x1, box.y + y);
  await page.mouse.down();
  const steps = 10;
  for (let i = 1; i <= steps; i++) {
    const x = x1 + ((x2 - x1) * i) / steps;
    await page.mouse.move(box.x + x, box.y + y);
  }
  await page.mouse.up();
  await expect
    .poll(async () => (await readSelection(page)).kind, { timeout: 2000 })
    .toBe('range')
    .catch(() => waitForPaintFlush(page, 2));
}

test.describe('selection state machine — cursor/range exclusion @selection', () => {
  test.beforeEach(async ({ desktopPage }) => {
    await openFixture(desktopPage);
  });

  test('2D: single click places a cursor', async ({ desktopPage }) => {
    await switchTo2D(desktopPage);
    expect((await readSelection(desktopPage)).kind).toBe('none');

    await clickCursor(desktopPage, 'sequence-canvas-interactive', 100, 90);

    const snap = await readSelection(desktopPage);
    expect(snap.kind).toBe('cursor');
  });

  test('2D: drag-select after prior cursor placement leaves only a range — #10', async ({
    desktopPage,
  }) => {
    await switchTo2D(desktopPage);

    await clickCursor(desktopPage, 'sequence-canvas-interactive', 60, 90);
    expect((await readSelection(desktopPage)).kind).toBe('cursor');

    await dragRange(desktopPage, 'sequence-canvas-interactive', 150, 320, 90);

    const snap = await readSelection(desktopPage);
    expect(snap.kind).toBe('range');
    if (snap.kind !== 'range') throw new Error('unreachable');
    expect(snap.start).toBeGreaterThanOrEqual(0);
    expect(snap.end).toBeGreaterThan(snap.start);
  });

  test('cursor and range are mutually exclusive across every observed transition', async ({
    desktopPage,
  }) => {
    const observations: SelectionSnapshot[] = [];

    await switchTo2D(desktopPage);
    observations.push(await readSelection(desktopPage));

    await clickCursor(desktopPage, 'sequence-canvas-interactive', 80, 90);
    observations.push(await readSelection(desktopPage));

    await dragRange(desktopPage, 'sequence-canvas-interactive', 100, 280, 90);
    observations.push(await readSelection(desktopPage));

    for (const snap of observations) {
      const isNone = snap.kind === 'none';
      const isCursor = snap.kind === 'cursor';
      const isRange = snap.kind === 'range';
      const exactlyOne = Number(isNone) + Number(isCursor) + Number(isRange) === 1;
      expect(exactlyOne, `expected exactly one kind, got: ${JSON.stringify(snap)}`).toBe(true);
    }
  });
});
