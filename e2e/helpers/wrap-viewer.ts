import { expect, type Page } from '@playwright/test';
import type { DesktopTestWindow } from './desktop-test-window';

export async function wrapNucleotidePoint(page: Page, biologicalPosition: number) {
  await expect(page.getByTestId('sequence-canvas-interactive')).toBeVisible();
  await page.waitForFunction(
    () =>
      typeof (window as unknown as DesktopTestWindow).__sequenceViewerDiagnostics?.hitTargetAt ===
      'function'
  );
  // Hit targets follow the drawn rows, which catch up with a scroll on the next paint.
  let point = null as { x: number; y: number } | null;
  await expect
    .poll(
      async () =>
        (point = await page.evaluate((bp) => {
          const canvas = document.querySelector<HTMLCanvasElement>(
            '[data-testid="sequence-canvas-interactive"]'
          );
          if (!canvas) throw new Error('Missing Wrap canvas');
          const rect = canvas.getBoundingClientRect();
          const diagnostics = (window as unknown as DesktopTestWindow).__sequenceViewerDiagnostics;
          const ys: number[] = [];
          for (let y = 4; y < rect.height - 4; y += 4) ys.push(y);
          ys.sort((a, b) => Math.abs(a - rect.height / 2) - Math.abs(b - rect.height / 2));
          for (const y of ys) {
            for (let x = 4; x < rect.width - 4; x += 3) {
              const hit = diagnostics.hitTargetAt(rect.left + x, rect.top + y);
              if (hit?.type === 'nucleotide' && hit.position === bp - 1) return { x, y };
            }
          }
          return null;
        }, biologicalPosition)),
      { message: `Nucleotide ${biologicalPosition} is not visible in Wrap` }
    )
    .not.toBeNull();
  if (!point) throw new Error(`Nucleotide ${biologicalPosition} is not visible in Wrap`);
  return point;
}

export async function wrapNucleotidePoints(page: Page, biologicalPositions: number[]) {
  let points: Array<{ x: number; y: number }> | null = null;
  let previousFingerprint: string | null = null;
  await expect
    .poll(async () => {
      await page.evaluate(
        () => new Promise<void>((resolve) => requestAnimationFrame(() => resolve()))
      );
      const candidate = await page.evaluate((positions) => {
        const canvas = document.querySelector<HTMLCanvasElement>(
          '[data-testid="sequence-canvas-interactive"]'
        );
        const scroll = document.querySelector<HTMLElement>(
          '[data-testid="sequence-scroll-container"]'
        );
        const diagnostics = (window as unknown as DesktopTestWindow).__sequenceViewerDiagnostics;
        if (!canvas || !scroll || typeof diagnostics?.hitTargetAt !== 'function') return null;
        const rect = canvas.getBoundingClientRect();
        const anchor = diagnostics.viewportAnchor();
        const drawn = (window as unknown as DesktopTestWindow).__canvasLastDrawnRows;
        const rowOracle = (window as unknown as DesktopTestWindow).__canvasRowOracle;
        if (
          !drawn ||
          typeof rowOracle !== 'function' ||
          Math.abs(scroll.scrollTop - anchor.scrollTop) > 0.5 ||
          Math.abs(drawn.scrollTop - anchor.scrollTop) > 0.5 ||
          Math.abs(drawn.height - anchor.height) > 0.5
        ) {
          return null;
        }
        const currentRows = rowOracle(drawn.rows.map((row: any) => row.lineIndex));
        if (
          drawn.rows.some((row: any) => {
            const current = currentRows.find((value: any) => value.lineIndex === row.lineIndex);
            return (
              !current ||
              current.startPos !== row.startPos ||
              current.endPos !== row.endPos ||
              current.absoluteYStart !== row.absoluteYStart ||
              current.absoluteYEnd !== row.absoluteYEnd ||
              current.annotationHash !== row.annotationHash
            );
          })
        ) {
          return null;
        }
        const ys: number[] = [];
        for (let y = 4; y < rect.height - 4; y += 4) ys.push(y);
        ys.sort((a, b) => Math.abs(a - rect.height / 2) - Math.abs(b - rect.height / 2));
        const found: Array<{ x: number; y: number }> = [];
        for (const bp of positions) {
          let point = null as { x: number; y: number } | null;
          for (const y of ys) {
            for (let x = 4; x < rect.width - 4; x += 3) {
              if (document.elementFromPoint(rect.left + x, rect.top + y) !== canvas) continue;
              const hit = diagnostics.hitTargetAt(rect.left + x, rect.top + y);
              if (hit?.type === 'nucleotide' && hit.position === bp - 1) {
                point = { x, y };
                break;
              }
            }
            if (point) break;
          }
          if (!point) return null;
          found.push(point);
        }
        return {
          points: found,
          viewport: {
            scrollTop: anchor.scrollTop,
            height: anchor.height,
            layoutVersion: anchor.layoutVersion,
            left: rect.left,
            top: rect.top,
            width: rect.width,
            canvasHeight: rect.height,
          },
        };
      }, biologicalPositions);
      const fingerprint = candidate ? JSON.stringify(candidate) : null;
      points = fingerprint && fingerprint === previousFingerprint ? candidate!.points : null;
      previousFingerprint = fingerprint;
      return points;
    })
    .not.toBeNull();
  return points!;
}

export async function scrollWrapToPosition(page: Page, biologicalPosition: number) {
  await page.waitForFunction(
    () =>
      typeof (window as unknown as DesktopTestWindow).__sequenceViewerDiagnostics
        ?.scrollToBiologicalPosition === 'function'
  );
  await page.evaluate((bp) => {
    (window as unknown as DesktopTestWindow).__sequenceViewerDiagnostics.scrollToBiologicalPosition(
      bp,
      { animate: false }
    );
  }, biologicalPosition);
  await page.evaluate(() => new Promise<void>((resolve) => requestAnimationFrame(() => resolve())));
}

type WrapAnnotation = { name: string; type: string; start: number; end: number };

export async function wrapAnnotationTarget(
  page: Page,
  wanted?: WrapAnnotation
): Promise<{ clientX: number; clientY: number; annotation: WrapAnnotation }> {
  let target: { clientX: number; clientY: number; annotation: WrapAnnotation } | null = null;
  let previousFingerprint: string | null = null;
  await expect
    .poll(async () => {
      await page.evaluate(
        () => new Promise<void>((resolve) => requestAnimationFrame(() => resolve()))
      );
      const candidateTarget = await page.evaluate((annotation) => {
        const canvas = document.querySelector<HTMLCanvasElement>(
          '[data-testid="sequence-canvas-interactive"]'
        );
        const diagnostics = (window as unknown as DesktopTestWindow).__sequenceViewerDiagnostics;
        if (!canvas || typeof diagnostics?.hitTargetAt !== 'function') return null;
        const rect = canvas.getBoundingClientRect();
        const anchor = diagnostics.viewportAnchor();
        const drawn = (window as unknown as DesktopTestWindow).__canvasLastDrawnRows;
        const rowOracle = (window as unknown as DesktopTestWindow).__canvasRowOracle;
        if (
          !drawn ||
          typeof rowOracle !== 'function' ||
          Math.abs(drawn.scrollTop - anchor.scrollTop) > 0.5 ||
          Math.abs(drawn.height - anchor.height) > 0.5
        ) {
          return null;
        }
        const currentRows = rowOracle(drawn.rows.map((row: any) => row.lineIndex));
        if (
          drawn.rows.some((row: any) => {
            const current = currentRows.find((value: any) => value.lineIndex === row.lineIndex);
            return (
              !current ||
              current.startPos !== row.startPos ||
              current.endPos !== row.endPos ||
              current.absoluteYStart !== row.absoluteYStart ||
              current.absoluteYEnd !== row.absoluteYEnd ||
              current.annotationHash !== row.annotationHash
            );
          })
        ) {
          return null;
        }
        const ys: number[] = [];
        for (let y = 4; y < rect.height - 4; y += 4) ys.push(y);
        ys.sort((a, b) => Math.abs(a - rect.height / 2) - Math.abs(b - rect.height / 2));
        for (const y of ys) {
          for (let x = 4; x < rect.width - 4; x += 3) {
            const clientX = rect.left + x;
            const clientY = rect.top + y;
            if (document.elementFromPoint(clientX, clientY) !== canvas) continue;
            const hit = diagnostics.hitTargetAt(clientX, clientY);
            if (hit?.type !== 'annotation') continue;
            const candidate = hit.annotation;
            if (
              candidate.start > candidate.end ||
              ['source', 'CDS', 'primer_bind', 'protein_bind'].includes(candidate.type)
            ) {
              continue;
            }
            if (
              annotation &&
              (candidate.start !== annotation.start ||
                candidate.end !== annotation.end ||
                candidate.name !== annotation.name ||
                candidate.type !== annotation.type)
            ) {
              continue;
            }
            return {
              clientX,
              clientY,
              annotation: {
                name: candidate.name,
                type: candidate.type,
                start: candidate.start,
                end: candidate.end,
              },
              viewport: {
                scrollTop: anchor.scrollTop,
                height: anchor.height,
                layoutVersion: anchor.layoutVersion,
                left: rect.left,
                top: rect.top,
                width: rect.width,
                canvasHeight: rect.height,
              },
            };
          }
        }
        return null;
      }, wanted ?? null);
      const fingerprint = candidateTarget ? JSON.stringify(candidateTarget) : null;
      target = fingerprint && fingerprint === previousFingerprint ? candidateTarget : null;
      previousFingerprint = fingerprint;
      return target;
    })
    .not.toBeNull();
  return target!;
}
