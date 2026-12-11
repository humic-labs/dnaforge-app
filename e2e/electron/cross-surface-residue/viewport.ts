import { expect } from '../electron-fixtures';
import type { DesktopTestWindow } from '../../helpers/desktop-test-window';

export async function findVisibleCdsAnnotationTarget(
  page: import('playwright').Page,
  labelIncludes: string
): Promise<{
  clientX: number;
  clientY: number;
  localX: number;
  localY: number;
  label: string;
}> {
  let visibleTarget: {
    clientX: number;
    clientY: number;
    localX: number;
    localY: number;
    label: string;
  } | null = null;
  await expect
    .poll(
      async () => {
        visibleTarget = await page.evaluate(async (expectedLabel) => {
          const canvas = document.querySelector<HTMLCanvasElement>(
            'canvas[data-testid="sequence-canvas-interactive"]'
          );
          const diagnostics = (window as unknown as DesktopTestWindow).__sequenceViewerDiagnostics;
          if (!canvas || !diagnostics?.hitTargetAt) return null;
          const isExpectedCds = (clientX: number, clientY: number) => {
            const hit = diagnostics.hitTargetAt(clientX, clientY);
            const label = String(hit?.annotation?.name ?? hit?.annotation?.label ?? '');
            return hit?.type === 'annotation' &&
              hit.annotation?.type === 'CDS' &&
              label.includes(expectedLabel)
              ? label
              : null;
          };
          const initialRect = canvas.getBoundingClientRect();
          const candidates: Array<{ localX: number; localY: number; score: number }> = [];
          for (let localY = 8; localY < Math.min(initialRect.height - 8, 1200); localY += 2) {
            for (let localX = 8; localX < Math.min(initialRect.width - 8, 1200); localX += 4) {
              const clientX = initialRect.left + localX;
              const clientY = initialRect.top + localY;
              if (!isExpectedCds(clientX, clientY)) continue;

              const neighborhood = [
                [-3, 0],
                [3, 0],
                [0, -3],
                [0, 3],
                [-2, -2],
                [2, -2],
                [-2, 2],
                [2, 2],
              ];
              const score = neighborhood.reduce(
                (total, [dx, dy]) =>
                  total + Number(Boolean(isExpectedCds(clientX + dx, clientY + dy))),
                0
              );
              candidates.push({ localX, localY, score });
            }
          }
          candidates.sort((a, b) => b.score - a.score);

          const beforeScrollTop = diagnostics.viewportAnchor?.().scrollTop ?? null;
          await new Promise<void>((resolve) =>
            requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
          );
          const stableRect = canvas.getBoundingClientRect();
          const afterScrollTop = diagnostics.viewportAnchor?.().scrollTop ?? null;
          const viewportIsStable =
            beforeScrollTop !== null &&
            afterScrollTop !== null &&
            Math.abs(afterScrollTop - beforeScrollTop) <= 0.5;
          if (!viewportIsStable) return null;

          for (const candidate of candidates) {
            const clientX = stableRect.left + candidate.localX;
            const clientY = stableRect.top + candidate.localY;
            const stableLabel = isExpectedCds(clientX, clientY);
            if (stableLabel && document.elementFromPoint(clientX, clientY) === canvas) {
              return {
                clientX,
                clientY,
                localX: candidate.localX,
                localY: candidate.localY,
                label: stableLabel,
              };
            }
          }
          return null;
        }, labelIncludes);
        return visibleTarget;
      },
      { timeout: 15_000, intervals: [100, 250, 500] }
    )
    .not.toBeNull();

  if (!visibleTarget) throw new Error(`Visible CDS annotation ${labelIncludes} disappeared`);
  return visibleTarget;
}
