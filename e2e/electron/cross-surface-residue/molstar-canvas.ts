import type { StructureHoverResidue } from './bridge';
import { MG1655_ATPG_CDS_END } from './fixtures';
import type { DesktopTestWindow } from '../../helpers/desktop-test-window';

const MOLSTAR_DRAWER_CANVAS_SELECTOR =
  '[data-testid="structure-drawer-content"] [data-testid="structure-3d-panel"] .molstar-viewer-container canvas, ' +
  '[data-testid="structure-drawer-content"] [data-testid="structure-3d-panel"] canvas';

async function readLiveMolstarCanvasSample(
  page: import('playwright').Page,
  xRatio: number,
  yRatio: number
) {
  return page.evaluate(
    ({ selector, xRatio, yRatio }) => {
      const candidates = Array.from(document.querySelectorAll<HTMLCanvasElement>(selector))
        .map((canvas, index) => {
          const rect = canvas.getBoundingClientRect();
          const style = window.getComputedStyle(canvas);
          let left = Math.max(0, rect.left);
          let top = Math.max(0, rect.top);
          let right = Math.min(window.innerWidth, rect.right);
          let bottom = Math.min(window.innerHeight, rect.bottom);
          for (let parent = canvas.parentElement; parent; parent = parent.parentElement) {
            const parentStyle = window.getComputedStyle(parent);
            const parentRect = parent.getBoundingClientRect();
            if (/(hidden|clip|auto|scroll)/.test(parentStyle.overflowX)) {
              left = Math.max(left, parentRect.left);
              right = Math.min(right, parentRect.right);
            }
            if (/(hidden|clip|auto|scroll)/.test(parentStyle.overflowY)) {
              top = Math.max(top, parentRect.top);
              bottom = Math.min(bottom, parentRect.bottom);
            }
          }
          return { canvas, index, rect, style, left, top, right, bottom };
        })
        .filter(
          ({ canvas, rect, style, left, top, right, bottom }) =>
            canvas.isConnected &&
            rect.width > 100 &&
            rect.height > 100 &&
            right > left &&
            bottom > top &&
            style.visibility !== 'hidden' &&
            style.display !== 'none'
        )
        .sort(
          (a, b) =>
            (b.right - b.left) * (b.bottom - b.top) - (a.right - a.left) * (a.bottom - a.top)
        );
      const candidate = candidates[0];
      if (!candidate) return null;
      const { canvas, index, rect, left, top, right, bottom } = candidate;
      const x = left + (right - left) * xRatio;
      const y = top + (bottom - top) * yRatio;
      return {
        x,
        y,
        index,
        geometry: [rect.left, rect.top, rect.width, rect.height, canvas.width, canvas.height],
        clippedBounds: { left, top, right, bottom },
        receivesPointer: document.elementFromPoint(x, y) === canvas,
        sampledAt: performance.now(),
        priorHoverFrameAt:
          (window as unknown as DesktopTestWindow).__WAYPOINT_MOLSTAR_INTERACTION_HOVER__?.last
            ?.frameAt ?? -1,
      };
    },
    { selector: MOLSTAR_DRAWER_CANVAS_SELECTOR, xRatio, yRatio }
  );
}

export async function findLiveMolstarCanvasResidueTarget(page: import('playwright').Page): Promise<{
  x: number;
  y: number;
  residue: Exclude<StructureHoverResidue, null>;
}> {
  const samples: unknown[] = [];
  for (const yStep of [-0.45, -0.3, -0.15, 0, 0.15, 0.3, 0.45]) {
    for (const xStep of [-0.45, -0.3, -0.15, 0, 0.15, 0.3, 0.45]) {
      const sample = await readLiveMolstarCanvasSample(
        page,
        0.5 + 0.78 * xStep,
        0.5 + 0.78 * yStep
      );
      if (!sample)
        throw new Error('Could not find a visible MolStar canvas in the structure drawer');
      if (!sample.receivesPointer) {
        samples.push({ ...sample, status: 'occluded' });
        continue;
      }
      await page.mouse.move(sample.x, sample.y);
      let result;
      try {
        const handle = await page.waitForFunction(
          ({ selector, point }) => {
            const canvas = document.querySelectorAll<HTMLCanvasElement>(selector)[point.index];
            if (!canvas?.isConnected || document.elementFromPoint(point.x, point.y) !== canvas) {
              return { status: 'occluded', residue: null };
            }
            const rect = canvas.getBoundingClientRect();
            const geometry = [
              rect.left,
              rect.top,
              rect.width,
              rect.height,
              canvas.width,
              canvas.height,
            ];
            if (geometry.some((value, index) => value !== point.geometry[index])) {
              return { status: 'geometry-changed', residue: null };
            }
            const hover = (window as unknown as DesktopTestWindow)
              .__WAYPOINT_MOLSTAR_INTERACTION_HOVER__?.last;
            if (
              !hover ||
              hover.eventAt < point.sampledAt ||
              hover.frameAt <= point.priorHoverFrameAt
            ) {
              return false;
            }
            return {
              status: 'fresh',
              residue: hover.residue,
              eventAt: hover.eventAt,
              frameAt: hover.frameAt,
            };
          },
          { selector: MOLSTAR_DRAWER_CANVAS_SELECTOR, point: sample },
          { timeout: 80, polling: 'raf' }
        );
        try {
          result = await handle.jsonValue();
        } finally {
          await handle.dispose();
        }
      } catch (error) {
        if (!(error instanceof Error) || error.name !== 'TimeoutError') throw error;
        samples.push({ ...sample, status: 'no-fresh-hover' });
        continue;
      }
      if (!result) throw new Error('MolStar hover completion returned a falsy result');
      samples.push({ ...sample, ...result });
      const residue = result.residue;
      if (
        result.status === 'fresh' &&
        residue &&
        residue.authAsymId === 'G' &&
        Number.isInteger(residue.position) &&
        residue.position >= 1 &&
        residue.position <= MG1655_ATPG_CDS_END / 3
      ) {
        return { x: sample.x, y: sample.y, residue };
      }
    }
  }

  const recentEvents = await page.evaluate(
    () =>
      (
        window as unknown as DesktopTestWindow
      ).__WAYPOINT_MOLSTAR_INTERACTION_HOVER__?.events?.slice(-10) ?? []
  );
  throw new Error(
    `Could not locate a live MolStar chain G residue on the canvas; samples: ${JSON.stringify(samples)}; recent hover events: ${JSON.stringify(recentEvents)}`
  );
}

export async function findLiveMolstarEmptyCanvasPoint(
  page: import('playwright').Page,
  structureId: string
): Promise<{ x: number; y: number }> {
  const canvasBox = await page.evaluate(() => {
    const canvases = Array.from(
      document.querySelectorAll<HTMLCanvasElement>(
        '[data-testid="structure-drawer-content"] [data-testid="structure-3d-panel"] .molstar-viewer-container canvas, [data-testid="structure-drawer-content"] [data-testid="structure-3d-panel"] canvas'
      )
    )
      .map((canvas) => {
        const rect = canvas.getBoundingClientRect();
        const style = window.getComputedStyle(canvas);
        return {
          left: rect.left,
          top: rect.top,
          width: rect.width,
          height: rect.height,
          visible:
            rect.width > 100 &&
            rect.height > 100 &&
            style.visibility !== 'hidden' &&
            style.display !== 'none',
        };
      })
      .filter((entry) => entry.visible)
      .sort((a, b) => b.width * b.height - a.width * a.height);
    return canvases[0] ?? null;
  });
  if (!canvasBox) {
    throw new Error('Could not find a visible MolStar canvas in the structure drawer');
  }

  const samples: Array<{
    xRatio: number;
    yRatio: number;
    tag: string | null;
    hovered: StructureHoverResidue;
  }> = [];
  for (const yRatio of [0.08, 0.12, 0.18, 0.25, 0.35, 0.5, 0.7, 0.9]) {
    for (const xRatio of [0.05, 0.1, 0.2, 0.4, 0.6, 0.8, 0.95]) {
      const point = {
        x: canvasBox.left + canvasBox.width * xRatio,
        y: canvasBox.top + canvasBox.height * yRatio,
      };
      const tag = await page.evaluate(
        ({ x, y }) => document.elementFromPoint(x, y)?.tagName ?? null,
        point
      );
      if (tag !== 'CANVAS') {
        samples.push({ xRatio, yRatio, tag, hovered: null });
        continue;
      }
      await page.mouse.move(point.x, point.y, { steps: 2 });
      await page.waitForTimeout(220);
      const hovered = await page.evaluate(
        async (id) => (await window.__test!.getStructureInteractionState(id))?.hovered ?? null,
        structureId
      );
      samples.push({ xRatio, yRatio, tag, hovered });
      if (!hovered) return point;
    }
  }

  throw new Error(`Could not locate an empty MolStar canvas point: ${JSON.stringify(samples)}`);
}
