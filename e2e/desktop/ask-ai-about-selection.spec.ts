import { test, expect, ensureWorkspaceSelected, type Page } from './base-fixtures';
import * as fs from 'fs';
import * as path from 'path';
import { readSingleSequenceDocumentId } from './helpers/sequence-documents';
import type { DesktopTestWindow } from '../helpers/desktop-test-window';

const FIXTURE_PATH = '/mock/test/workspace/pUC19.gb';
const FIXTURE_CONTENT = fs.readFileSync(
  path.resolve(__dirname, '../../test-fixtures/sequences/circular/pUC19.gb'),
  'utf-8'
);

const ASK_AGENT_LABEL = 'Ask Agent';

type RangeSelection = { kind: 'range'; start: number; end: number; wraps?: boolean };
type MenuSnapshot = { selection: unknown; labels: string[] };
type ClientPoint = { x: number; y: number; position: number };
type NucleotideDragPoints = {
  source: ClientPoint;
  midpoint: ClientPoint;
  target: ClientPoint;
};

async function openFixture(page: Page): Promise<void> {
  await ensureWorkspaceSelected(page);
  await page.evaluate(
    ({ p, content }) => {
      const mockUtils = (window as unknown as DesktopTestWindow).__mockUtils as
        | { setMockFileContent: (path: string, content: string) => void }
        | undefined;
      if (!mockUtils?.setMockFileContent) throw new Error('mockUtils not available');
      mockUtils.setMockFileContent(p, content);

      const bridge = (window as unknown as DesktopTestWindow).__test as
        | { openFile: (path: string) => unknown }
        | undefined;
      if (!bridge?.openFile) throw new Error('window.__test.openFile not available');
      bridge.openFile(p);
    },
    { p: FIXTURE_PATH, content: FIXTURE_CONTENT }
  );
  await page.waitForSelector('[data-testid="sequence-canvas-interactive"]', { timeout: 15_000 });
  await expect(page.getByTestId('sequence-canvas-main')).toHaveAttribute(
    'data-render-status',
    'ready'
  );
}

async function currentSelection(page: Page): Promise<unknown> {
  return page.evaluate(
    (p) =>
      (window as unknown as DesktopTestWindow).__test.workspaceSelection?.[p]?.selection ?? null,
    await readSingleSequenceDocumentId(page)
  );
}

async function findNucleotideDragPoints(page: Page): Promise<NucleotideDragPoints> {
  await page.waitForFunction(
    () =>
      typeof (window as unknown as DesktopTestWindow).__sequenceViewerDiagnostics?.hitTargetAt ===
      'function'
  );

  const points = await page.evaluate(() => {
    const canvas = document.querySelector<HTMLCanvasElement>(
      'canvas[data-testid="sequence-canvas-interactive"]'
    );
    const diagnostics = (window as unknown as DesktopTestWindow).__sequenceViewerDiagnostics as
      | { hitTargetAt?: (clientX: number, clientY: number) => unknown }
      | undefined;
    const scrollContainer = canvas?.closest<HTMLElement>(
      '[data-testid="sequence-scroll-container"]'
    );
    if (!canvas || !scrollContainer || !diagnostics?.hitTargetAt) return null;

    const rect = canvas.getBoundingClientRect();
    const scrollRect = scrollContainer.getBoundingClientRect();
    const top = Math.max(rect.top + 8, scrollRect.top + 64, 0);
    const bottom = Math.min(rect.bottom - 8, scrollRect.bottom - 64, window.innerHeight);
    const localXs = [0.15, 0.3, 0.45].map((fraction) => Math.round(rect.width * fraction));
    for (let localY = Math.ceil(top - rect.top); rect.top + localY < bottom; localY += 2) {
      if (
        !localXs.every(
          (localX) => document.elementFromPoint(rect.left + localX, rect.top + localY) === canvas
        )
      ) {
        continue;
      }
      const hits = localXs.map((localX) => {
        const hit = diagnostics.hitTargetAt?.(rect.left + localX, rect.top + localY) as
          | { type?: string; position?: number }
          | null
          | undefined;
        return { hit, localX };
      });
      if (!hits.every(({ hit }) => hit?.type === 'nucleotide')) continue;

      const positions = hits.map(({ hit }) => hit?.position);
      if (positions.some((position) => typeof position !== 'number')) continue;
      if (new Set(positions).size !== positions.length) continue;

      const toPoint = (
        entry: (typeof hits)[number],
        position: number | undefined
      ): ClientPoint => ({
        x: rect.left + entry.localX,
        y: rect.top + localY,
        position: position as number,
      });
      return {
        source: toPoint(hits[0], positions[0]),
        midpoint: toPoint(hits[1], positions[1]),
        target: toPoint(hits[2], positions[2]),
      };
    }
    return null;
  });

  if (!points) throw new Error('Could not find a visible nucleotide row for selection');
  return points;
}

async function seed2DSelection(
  page: Page
): Promise<{ selection: RangeSelection; contextPoint: ClientPoint }> {
  await page.keyboard.press('Escape').catch(() => undefined);
  await page.getByTestId('sequence-wrap-mode').waitFor({ state: 'visible' });
  const canvas = page.getByTestId('sequence-canvas-interactive');
  await expect(canvas).toBeVisible({ timeout: 10_000 });
  const points = await findNucleotideDragPoints(page);
  await page.mouse.move(points.source.x, points.source.y);
  await page.mouse.down();
  for (let step = 1; step <= 10; step += 1) {
    const progress = step / 10;
    await page.mouse.move(
      points.source.x + (points.target.x - points.source.x) * progress,
      points.source.y + (points.target.y - points.source.y) * progress
    );
  }
  await page.mouse.up();
  await expect
    .poll(() => currentSelection(page), { timeout: 5_000 })
    .toMatchObject({
      kind: 'range',
    });
  return {
    selection: (await currentSelection(page)) as RangeSelection,
    contextPoint: points.midpoint,
  };
}

async function menuSnapshot(page: Page): Promise<MenuSnapshot> {
  return page.evaluate(
    (p) => {
      const menus = Array.from(document.querySelectorAll('div')).filter((el) => {
        const style = getComputedStyle(el);
        return style.position === 'fixed' && style.zIndex === '10000';
      });
      return {
        selection:
          (window as unknown as DesktopTestWindow).__test.workspaceSelection?.[p]?.selection ??
          null,
        labels: menus.flatMap((el) =>
          Array.from(el.querySelectorAll('button')).map((b) => b.textContent?.trim() ?? '')
        ),
      };
    },
    await readSingleSequenceDocumentId(page)
  );
}

async function openMenuInsideSelection(
  page: Page
): Promise<{ selection: RangeSelection; snapshot: MenuSnapshot }> {
  const { selection, contextPoint } = await seed2DSelection(page);
  const contextTarget = await page.evaluate(({ x, y }) => {
    const canvas = document.querySelector<HTMLCanvasElement>(
      'canvas[data-testid="sequence-canvas-interactive"]'
    );
    const diagnostics = (window as unknown as DesktopTestWindow).__sequenceViewerDiagnostics as
      | {
          hitTargetAt?: (
            clientX: number,
            clientY: number
          ) => { type?: string; position?: number } | null;
        }
      | undefined;
    return {
      canvasOwnsPoint: !!canvas && document.elementFromPoint(x, y) === canvas,
      hit: diagnostics?.hitTargetAt?.(x, y) ?? null,
    };
  }, contextPoint);
  const relationship = JSON.stringify({ selection, contextPoint, contextTarget });
  expect(contextTarget.canvasOwnsPoint, relationship).toBe(true);
  expect(contextTarget.hit?.type, relationship).toBe('nucleotide');
  const contextPosition = contextTarget.hit?.position;
  const isInsideSelection =
    typeof contextPosition === 'number' &&
    (selection.wraps || selection.end < selection.start
      ? contextPosition >= selection.start || contextPosition <= selection.end
      : contextPosition >= selection.start && contextPosition <= selection.end);
  expect(
    isInsideSelection,
    `Right-click must remain inside the completed range: ${relationship}`
  ).toBe(true);
  await page.mouse.click(contextPoint.x, contextPoint.y, { button: 'right' });
  const askAiItem = page.locator('button', { hasText: ASK_AGENT_LABEL });
  await expect(askAiItem).toBeVisible();
  return { selection, snapshot: await menuSnapshot(page) };
}

test.describe('Ask AI about this selection (user → agent)', () => {
  test('seeds a coordinate-carrying chip in the composer without auto-sending', async ({
    desktopPage,
  }) => {
    await openFixture(desktopPage);

    const { selection } = await openMenuInsideSelection(desktopPage);

    const askAiItem = desktopPage.locator('button', { hasText: ASK_AGENT_LABEL });
    await expect(askAiItem).toBeVisible();
    await askAiItem.click();

    const chip = desktopPage.locator('[data-testid^="ref-chip-"]').first();
    await expect(chip).toBeVisible({ timeout: 10_000 });
    const expectedStart = String(selection.start + 1);
    const expectedEnd = String(selection.end + 1);
    const chipText = (await chip.textContent()) ?? '';
    expect(chipText, `chip "${chipText}" must carry the 1-indexed selection coordinates`).toContain(
      expectedStart
    );
    expect(chipText).toContain(expectedEnd);

    await expect(desktopPage.getByTestId('user-message')).toHaveCount(0);
    await expect(desktopPage.getByTestId('assistant-message')).toHaveCount(0);
    const pendingDraft = await desktopPage.evaluate(
      () => (window as unknown as DesktopTestWindow).__chatStore?.getState?.().pendingDraft ?? null
    );
    expect(pendingDraft, 'pendingDraft consumed by the composer, not left dangling').toBeNull();

    await expect(chip).toBeVisible();
    const pickerInput = desktopPage.getByTestId('ask-ai-picker-input');
    await expect(pickerInput).toBeVisible();
    await expect(pickerInput).toBeFocused();
  });
});
