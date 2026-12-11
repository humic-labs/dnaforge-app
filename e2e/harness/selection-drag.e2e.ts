import type { Page } from '@playwright/test';
import { test, expect, type GenomeName, type Harness } from './harness-fixtures';
import { dragSelection } from './cdp-gesture';
import { startPixelSampler, stopPixelSampler } from './pixel-sampler';
import type { DesktopTestWindow } from '../helpers/desktop-test-window';
import { jsonAttachment } from '../helpers/test-attachments';

interface DragCase {
  id: string;
  fixture: GenomeName;
  zoomStart: number;
  dragPx: number;
  durationMs: number;
}

async function runDragScenario(page: Page, harness: Harness, c: DragCase): Promise<void> {
  await harness.open(c.fixture, { zoomStart: c.zoomStart });
  await harness.wait(200);

  const container = await page.$('[data-testid="sequence-scroll-container"]');
  const box = await container!.boundingBox();
  if (!box) throw new Error(`[${c.id}] no box`);

  const startX = box.x + Math.round(box.width * 0.25);
  let startY = box.y + Math.round(box.height * 0.5);

  const rowY = await page.evaluate(
    ({ cx, y0, y1 }) => {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const w: any = window;
      const a = w.__harnessAnchor;
      if (!a?.bpAt) return null;
      const sc = document.querySelector('[data-testid="sequence-scroll-container"]');
      if (!sc) return null;
      for (let y = y0; y < y1; y++) {
        const el = document.elementFromPoint(cx, y);
        if (!(el instanceof HTMLCanvasElement)) continue;
        if (!sc.contains(el)) continue;
        const bp = a.bpAt(cx, y);
        if (bp !== null && bp !== undefined) return y;
      }
      return null;
    },
    { cx: startX, y0: box.y + 120, y1: box.y + box.height - 20 }
  );
  if (rowY !== null) startY = rowY;

  const endX = startX + c.dragPx;
  const endY = startY;

  await page.evaluate(() => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const w: any = window;
    w.__dsSamples = [];
    w.__dsStopped = false;
    const tick = () => {
      if (w.__dsStopped) return;
      const state = w.__harnessState?.();
      let selectionLen = 0;
      try {
        const we = w.__workspaceEditor;
        const s = we?.getSelection?.();
        const h = we?.getHighlightedRange?.();
        const pick = s ?? h;
        if (pick && typeof pick.start === 'number' && typeof pick.end === 'number') {
          selectionLen = Math.abs(pick.end - pick.start);
        }
      } catch {}
      w.__dsSamples.push({
        t: +performance.now().toFixed(1),
        selectionLen,
        state,
      });
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  });

  await startPixelSampler(page);
  await harness.wait(200);
  const t_dragStart = await page.evaluate(() => performance.now());

  await dragSelection(page, {
    startX,
    startY,
    endX,
    endY,
    durationMs: c.durationMs,
    hz: 60,
  });

  const t_dragEnd = await page.evaluate(() => performance.now());
  await harness.wait(200);
  const pixChanges = await stopPixelSampler(page);
  const pixAll: Array<{ t: number; canvases: Array<{ ci: number; hash: number }> }> =
    await page.evaluate(() => {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      return (window as unknown as DesktopTestWindow).__pixAll ?? [];
    });

  const samples: Array<{ t: number; selectionLen: number }> = await page.evaluate(() => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const w: any = window;
    w.__dsStopped = true;
    return w.__dsSamples;
  });

  const dragSamples = samples.filter((s) => s.t >= t_dragStart && s.t <= t_dragEnd);
  const uniqueLens = new Set(dragSamples.map((s) => s.selectionLen));
  uniqueLens.delete(0);
  const intermediateUpdates = uniqueLens.size;

  const finalLen = samples[samples.length - 1]?.selectionLen ?? 0;

  const pixInDrag = pixChanges.filter((p) => p.t >= t_dragStart && p.t <= t_dragEnd);

  const pixAllInDrag = pixAll.filter((p) => p.t >= t_dragStart && p.t <= t_dragEnd);
  const perCanvasUnique: Record<number, Set<number>> = {};
  for (const fr of pixAllInDrag) {
    for (const c0 of fr.canvases) {
      (perCanvasUnique[c0.ci] ??= new Set()).add(c0.hash);
    }
  }
  const perCanvasDistinct = Object.fromEntries(
    Object.entries(perCanvasUnique).map(([k, v]) => [k, v.size])
  );

  const report = {
    id: c.id,
    fixture: c.fixture,
    zoomStart: c.zoomStart,
    dragPx: c.dragPx,
    durationMs: c.durationMs,
    samplesTotal: samples.length,
    samplesDuringDrag: dragSamples.length,
    uniqueSelectionLenDuringDrag: intermediateUpdates,
    finalSelectionLen: finalLen,
    canvasChangesDuringDrag: pixInDrag.length,
    pixFramesDuringDrag: pixAllInDrag.length,
    perCanvasDistinctHashes: perCanvasDistinct,
    lengthsDuringDrag: Array.from(uniqueLens).slice(0, 20),
  };

  await test.info().attach(`${c.id}-selection-drag`, jsonAttachment(report, 2));

  // eslint-disable-next-line no-console
  console.log(
    `[${c.id}] samples=${dragSamples.length}  selLen distinct=${intermediateUpdates} final=${finalLen}  ` +
      `perCanvas=${JSON.stringify(perCanvasDistinct)}  main-canvas changes during drag=${perCanvasDistinct['0'] ?? 0}`
  );

  const LIVE_MIN_DISTINCT = 8;
  const mainDistinct = perCanvasDistinct['0'] ?? 0;
  const overlayDistinct = perCanvasDistinct['1'] ?? 0;
  const liveCanvasDistinct = Math.max(mainDistinct, overlayDistinct);

  expect(
    liveCanvasDistinct,
    `[${c.id}] neither canvas updated more than ${liveCanvasDistinct} times during the ${c.durationMs}ms drag ` +
      `(main=${mainDistinct}, overlay=${overlayDistinct}). Target ≥${LIVE_MIN_DISTINCT}. ` +
      `If the highlight only paints at mouseup, neither canvas receives live updates — that's the original bug.`
  ).toBeGreaterThanOrEqual(LIVE_MIN_DISTINCT);
}

test.describe('selection drag @selection-drag', () => {
  test('D0: pUC19 short drag — small-sequence main-thread fallback path', async ({
    harness,
    page,
  }) => {
    await runDragScenario(page, harness, {
      id: 'D0',
      fixture: 'puc19',
      zoomStart: 75,
      dragPx: 300,
      durationMs: 500,
    });
  });

  test('D1: chr1 short drag — highlight should grow continuously', async ({ harness, page }) => {
    await runDragScenario(page, harness, {
      id: 'D1',
      fixture: 's288c_chr1',
      zoomStart: 75,
      dragPx: 300,
      durationMs: 500,
    });
  });

  test('D2: chr4 long drag', async ({ harness, page }) => {
    await runDragScenario(page, harness, {
      id: 'D2',
      fixture: 's288c_chr4',
      zoomStart: 75,
      dragPx: 500,
      durationMs: 600,
    });
  });
});
