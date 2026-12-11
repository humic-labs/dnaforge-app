import { expect } from '../electron-fixtures';
import type { CodingDnaSelectionSnapshot, PixelDiffStats, PixelStats } from './bridge';
import sharp from 'sharp';
import type { DesktopTestWindow } from '../../helpers/desktop-test-window';
import { waitForPaintFlush } from '../../helpers/wait-for-settled';

type CodonPointerTarget = {
  clientX: number;
  clientY: number;
  codon: CodingDnaSelectionSnapshot;
  viewport: {
    scrollTop: number;
    height: number;
    layoutVersion: number | null;
    left: number;
    top: number;
    width: number;
    canvasHeight: number;
  };
};

export async function findVisibleCodonTarget(
  page: import('playwright').Page,
  expected: CodingDnaSelectionSnapshot,
  options: { scrollClippedLaneIntoView?: boolean; candidate?: CodonPointerTarget } = {}
): Promise<CodonPointerTarget | null> {
  return page.evaluate(
    ({ target, scrollClippedLaneIntoView, candidate }) => {
      const canvas = document.querySelector<HTMLCanvasElement>(
        'canvas[data-testid="sequence-canvas-interactive"]'
      );
      const scroll = document.querySelector<HTMLElement>(
        '[data-testid="sequence-scroll-container"]'
      );
      const diagnostics = (window as unknown as DesktopTestWindow).__sequenceViewerDiagnostics;
      if (!canvas || !scroll || !diagnostics?.hitTargetAt) return null;
      const rect = canvas.getBoundingClientRect();
      const anchor = diagnostics.viewportAnchor();
      const drawn = (window as unknown as DesktopTestWindow).__canvasLastDrawnRows;
      const geometry = diagnostics.canvasGeometry?.();
      if (!geometry || !(geometry.charWidth > 0) || !Number.isFinite(geometry.marginLeft)) {
        throw new Error('Current renderer canvas geometry is unavailable; rebuild the test app');
      }
      const diagnostic = {
        target,
        candidate,
        scrollClippedLaneIntoView,
        geometry,
        viewport: anchor,
        canvasRect: rect.toJSON(),
        scrollRect: scroll.getBoundingClientRect().toJSON(),
        window: {
          width: window.innerWidth,
          height: window.innerHeight,
          dpr: window.devicePixelRatio,
        },
        drawn,
        reason: 'checking-painted-rows',
      };
      (window as unknown as DesktopTestWindow).__lastCodonTargetDiagnostic = diagnostic;
      const fail = (reason: string) => {
        diagnostic.reason = reason;
        return null;
      };
      const rowOracle = (window as unknown as DesktopTestWindow).__canvasRowOracle;
      if (
        !drawn ||
        typeof rowOracle !== 'function' ||
        Math.abs(scroll.scrollTop - anchor.scrollTop) > 0.5 ||
        Math.abs(drawn.scrollTop - anchor.scrollTop) > 0.5 ||
        Math.abs(drawn.height - anchor.height) > 0.5
      ) {
        return fail('paint-does-not-match-live-scroll');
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
            current.annotationHash !== row.annotationHash ||
            current.classifiedCdsHash !== row.classifiedCdsHash ||
            current.translationLaneCount !== row.translationLaneCount
          );
        })
      ) {
        return fail('painted-row-payload-does-not-match-current-row');
      }
      const hitCache = new Map<string, boolean>();
      const isCodon = (localX: number, localY: number) => {
        const key = `${localX}:${localY}`;
        const cached = hitCache.get(key);
        if (cached !== undefined) return cached;
        const clientX = rect.left + localX;
        const clientY = rect.top + localY;
        const hit = diagnostics.hitTargetAt(clientX, clientY);
        const matches =
          hit?.type === 'codon' &&
          hit.isOverlayClick === false &&
          hit.start === target.start &&
          hit.end === target.end &&
          hit.strand === target.strand;
        hitCache.set(key, matches);
        return matches;
      };
      const isTarget = (localX: number, localY: number) =>
        isCodon(localX, localY) &&
        document.elementFromPoint(rect.left + localX, rect.top + localY) === canvas;
      const viewport = {
        scrollTop: anchor.scrollTop,
        height: anchor.height,
        layoutVersion: anchor.layoutVersion,
        left: rect.left,
        top: rect.top,
        width: rect.width,
        canvasHeight: rect.height,
      };
      if (candidate) {
        if (JSON.stringify(candidate.viewport) !== JSON.stringify(viewport)) {
          return fail('candidate-viewport-changed');
        }
        if (!isTarget(candidate.clientX - rect.left, candidate.clientY - rect.top)) {
          return fail('candidate-no-longer-has-exact-native-hit-and-receiver');
        }
        diagnostic.reason = 'candidate-rechecked';
        return { ...candidate, codon: target };
      }
      const neighbors = [
        [-3, 0],
        [3, 0],
        [0, -3],
        [0, 3],
        [-3, -3],
        [3, -3],
        [-3, 3],
        [3, 3],
      ];

      const scrollRect = scroll.getBoundingClientRect();
      const minVisibleX = Math.max(0, scrollRect.left - rect.left, -rect.left);
      const minVisibleY = Math.max(0, scrollRect.top - rect.top, -rect.top);
      const maxY = Math.min(
        rect.height,
        scrollRect.bottom - rect.top,
        window.innerHeight - rect.top
      );
      const maxX = Math.min(
        rect.width,
        scrollRect.right - rect.left,
        window.innerWidth - rect.left
      );

      const targetRows = drawn.rows.filter(
        (row: any) => target.end >= row.startPos && target.start < row.endPos
      );
      for (const row of targetRows) {
        const startX = Math.max(
          minVisibleX,
          geometry.marginLeft +
            (Math.max(row.startPos, target.start) - row.startPos) * geometry.charWidth -
            1
        );
        const endX = Math.min(
          maxX,
          geometry.marginLeft +
            (Math.min(row.endPos - 1, target.end) - row.startPos + 1) * geometry.charWidth +
            1
        );
        const targetXs: number[] = [];
        for (let x = startX; x < endX; x += 2) targetXs.push(x);

        const rowStartY = Math.floor(row.viewportYStart);

        const minY = scrollClippedLaneIntoView
          ? rowStartY
          : rowStartY + Math.max(0, Math.ceil((minVisibleY - rowStartY) / 2)) * 2;
        const rowMaxY = scrollClippedLaneIntoView
          ? Math.ceil(row.viewportYEnd)
          : Math.min(maxY, Math.ceil(row.viewportYEnd));
        for (let localY = minY; localY < rowMaxY; localY += 2) {
          for (const localX of targetXs) {
            if (!isCodon(localX, localY)) continue;

            const candidates: Array<{ x: number; y: number }> = [];
            for (
              let y = Math.max(Math.floor(row.viewportYStart), localY - 24);
              y < Math.min(localY + 24, Math.ceil(row.viewportYEnd));
              y += 2
            ) {
              for (
                let x = Math.max(minVisibleX, localX - 24);
                x < Math.min(localX + 24, maxX);
                x += 2
              ) {
                if (!isCodon(x, y)) continue;
                candidates.push({ x, y });
              }
            }
            const centerX = candidates.reduce((sum, p) => sum + p.x, 0) / candidates.length;
            const centerY = candidates.reduce((sum, p) => sum + p.y, 0) / candidates.length;
            const bandTop = Math.min(...candidates.map((p) => p.y));
            const bandBottom = Math.max(...candidates.map((p) => p.y));
            if (
              scrollClippedLaneIntoView &&
              (bandTop - 12 < minVisibleY ||
                bandBottom + 12 > maxY ||
                !candidates.some((p) => isTarget(p.x, p.y)))
            ) {
              const nextScroll = Math.max(
                0,
                Math.min(
                  scroll.scrollHeight - scroll.clientHeight,
                  scroll.scrollTop + centerY - (minVisibleY + maxY) / 2
                )
              );
              if (Math.abs(nextScroll - scroll.scrollTop) > 0.5) {
                scroll.scrollTop = nextScroll;
                return fail('scrolled-clipped-lane-awaiting-new-paint');
              }
            }

            const visible = candidates.filter((p) => isTarget(p.x, p.y));
            if (!visible.length) continue;
            visible.sort(
              (a, b) =>
                Math.abs(a.x - centerX) +
                Math.abs(a.y - centerY) -
                Math.abs(b.x - centerX) -
                Math.abs(b.y - centerY)
            );
            const clickable =
              visible.find(({ x, y }) => neighbors.every(([dx, dy]) => isTarget(x + dx, y + dy))) ??
              visible[0];
            diagnostic.reason = 'exact-visible-target-resolved';
            return {
              clientX: rect.left + clickable.x,
              clientY: rect.top + clickable.y,
              codon: target,
              viewport,
            };
          }
        }
      }
      return fail(targetRows.length ? 'no-visible-exact-codon-hit' : 'target-row-not-painted');
    },
    {
      target: expected,
      scrollClippedLaneIntoView: options.scrollClippedLaneIntoView === true,
      candidate: options.candidate,
    }
  );
}

export async function waitForVisibleCodonTarget(
  page: import('playwright').Page,
  expected: CodingDnaSelectionSnapshot,
  options: { positionPointer?: boolean; candidate?: CodonPointerTarget } = {}
): Promise<CodonPointerTarget> {
  let visibleTarget: CodonPointerTarget | null = null;
  let previousFingerprint: string | null = null;

  await page.evaluate((position) => {
    (
      window as unknown as DesktopTestWindow
    ).__sequenceViewerDiagnostics?.scrollToBiologicalPosition(position, {
      animate: false,
    });
  }, expected.start + 1);
  try {
    await expect
      .poll(
        async () => {
          await page.evaluate(
            () => new Promise<void>((resolve) => requestAnimationFrame(() => resolve()))
          );
          let candidate = options.candidate
            ? await findVisibleCodonTarget(page, expected, { candidate: options.candidate })
            : null;
          candidate ??= await findVisibleCodonTarget(page, expected, {
            scrollClippedLaneIntoView: true,
          });
          if (candidate && options.positionPointer) {
            await page.mouse.move(candidate.clientX, candidate.clientY);
            await page.evaluate(
              () => new Promise<void>((resolve) => requestAnimationFrame(() => resolve()))
            );
            const afterMove = await findVisibleCodonTarget(page, expected, { candidate });
            candidate =
              afterMove && JSON.stringify(afterMove) === JSON.stringify(candidate)
                ? afterMove
                : null;
          }
          const fingerprint = candidate ? JSON.stringify(candidate) : null;
          visibleTarget = fingerprint && fingerprint === previousFingerprint ? candidate : null;
          previousFingerprint = fingerprint;
          return { visible: visibleTarget !== null };
        },
        { timeout: 15_000, intervals: [100, 250, 500] }
      )
      .toMatchObject({ visible: true });
  } catch (error) {
    const diagnostic = await page
      .evaluate(() => (window as unknown as DesktopTestWindow).__lastCodonTargetDiagnostic)
      .catch(() => null);
    if (error instanceof Error)
      error.message += '\nNative codon target state: ' + JSON.stringify(diagnostic);
    throw error;
  }

  if (!visibleTarget) {
    throw new Error(`expected visible codon ${expected.start}-${expected.end}`);
  }
  return visibleTarget;
}

export async function clickVisibleCodonTarget(
  page: import('playwright').Page,
  expected: CodingDnaSelectionSnapshot,
  candidate?: CodonPointerTarget
): Promise<CodonPointerTarget> {
  const target = await waitForVisibleCodonTarget(page, expected, { positionPointer: true, candidate });

  const current = await findVisibleCodonTarget(page, expected, { candidate: target });
  if (!current || JSON.stringify(current) !== JSON.stringify(target)) {
    throw new Error(
      `Codon target changed before click: expected=${JSON.stringify(target)} current=${JSON.stringify(current)}`
    );
  }
  await page.mouse.click(current.clientX, current.clientY);
  return current;
}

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

export async function expectNativeMolstarGreenSelectionMarking(
  page: import('playwright').Page,
  structureKey: string
): Promise<void> {
  const diagnostics = await expect
    .poll(
      async () => {
        const entries = await page.evaluate(
          (key) => window.__test!.getStructureSpinDiagnostics(key),
          structureKey
        );
        return entries.find((entry) => entry.isConnected && entry.structureCount > 0);
      },
      { timeout: 10_000, intervals: [100, 250, 500] }
    )
    .toMatchObject({
      canvasMarking: {
        enabled: true,
        selectEdgeColor: 0x00ca00,
        selectEdgeStrength: 1,
      },
    })
    .then(async () => {
      const entries = await page.evaluate(
        (key) => window.__test!.getStructureSpinDiagnostics(key),
        structureKey
      );
      return entries.find((entry) => entry.isConnected && entry.structureCount > 0);
    });
  expect(Math.max(...(diagnostics?.renderObjectMarkerAverages ?? [0]))).toBeGreaterThan(0);
}

export async function waitForVisible1DCodonTarget(
  page: import('playwright').Page,
  expected: CodingDnaSelectionSnapshot
): Promise<{ clientX: number; clientY: number; codon: CodingDnaSelectionSnapshot }> {
  await expect
    .poll(
      async () =>
        page.evaluate(() => {
          const bridge = (window as unknown as DesktopTestWindow).__test?.sequenceViewer1D;
          return Boolean(bridge?.getScrollState && bridge?.scrollToBpImmediate);
        }),
      { timeout: 15_000, intervals: [100, 250, 500] }
    )
    .toBe(true);

  let visibleTarget:
    | ({ clientX: number; clientY: number; codon: CodingDnaSelectionSnapshot } & {
        visible: true;
      })
    | null = null;
  let lastFailure: unknown = null;
  const centerBp = Math.floor((expected.start + expected.end) / 2) + 1;
  await expect
    .poll(
      async () => {
        await page.evaluate((bp) => {
          (window as unknown as DesktopTestWindow).__test?.sequenceViewer1D?.scrollToBpImmediate?.(
            bp
          );
        }, centerBp);
        await waitForPaintFlush(page, 2);
        const result = await page.evaluate((target) => {
          const pointer = document.querySelector<HTMLElement>(
            '[data-testid="sequence-viewer-1d-pointer"]'
          );
          const viewer = document.querySelector<HTMLElement>('[data-testid="sequence-viewer-1d"]');
          const bridge = (window as unknown as DesktopTestWindow).__test?.sequenceViewer1D;
          const state = bridge?.getScrollState?.();
          if (!pointer || !viewer || !state) {
            return {
              visible: false,
              reason: 'missing-1d-render-surface',
              hasPointer: !!pointer,
              hasViewer: !!viewer,
              hasState: !!state,
            };
          }
          const translationBandTop = Number(viewer.dataset.layoutTranslationBandTop);
          const translationLaneHeight = Number(viewer.dataset.layoutTranslationLaneHeight);
          const translationLabelHeight = Number(viewer.dataset.layoutTranslationLabelHeight);
          const translationLaneCount = Number(viewer.dataset.layoutTranslationLaneCount);
          if (
            !Number.isFinite(translationBandTop) ||
            !Number.isFinite(translationLaneHeight) ||
            !Number.isFinite(translationLabelHeight) ||
            translationLaneCount < 1
          ) {
            return {
              visible: false,
              reason: 'missing-1d-translation-layout',
              dataset: { ...viewer.dataset },
            };
          }

          const pointerRect = pointer.getBoundingClientRect();
          const centerCol = (target.start + target.end) / 2;
          const localX = state.hpad + (centerCol + 0.5) * state.pxPerBase - state.scrollLeft;
          const chevronBandHeight = Math.max(2, translationLaneHeight - translationLabelHeight);
          const yInLane = translationLabelHeight + chevronBandHeight / 2;
          const clientX = pointerRect.left + localX;
          const clientY = pointerRect.top + translationBandTop + yInLane;
          const element = document.elementFromPoint(clientX, clientY);
          const elementInsidePointer =
            element instanceof HTMLElement && (element === pointer || pointer.contains(element));
          const visible =
            clientX >= pointerRect.left &&
            clientX <= pointerRect.right &&
            clientY >= pointerRect.top &&
            clientY <= pointerRect.bottom &&
            elementInsidePointer;
          return {
            visible,
            reason: visible ? null : 'computed-1d-codon-target-not-clickable',
            clientX,
            clientY,
            codon: target,
            elementAtPoint:
              element instanceof HTMLElement
                ? {
                    tag: element.tagName,
                    testId: element.getAttribute('data-testid'),
                    className: element.className,
                  }
                : null,
            pointerRect: {
              left: pointerRect.left,
              right: pointerRect.right,
              top: pointerRect.top,
              bottom: pointerRect.bottom,
              width: pointerRect.width,
              height: pointerRect.height,
            },
            state,
            layout: {
              translationBandTop,
              translationLaneHeight,
              translationLabelHeight,
              translationLaneCount,
            },
          };
        }, expected);
        lastFailure = result;
        if (result.visible) {
          visibleTarget = {
            clientX: result.clientX,
            clientY: result.clientY,
            codon: expected,
            visible: true,
          };
        }
        return { visible: result.visible };
      },
      { timeout: 15_000, intervals: [100, 250, 500] }
    )
    .toEqual({ visible: true });

  if (!visibleTarget) {
    throw new Error(
      `expected visible 1D codon ${expected.start}-${expected.end}: ${JSON.stringify(lastFailure)}`
    );
  }
  return visibleTarget;
}

export async function resetSelectedCodonOutlineDiagnostics(
  page: import('playwright').Page
): Promise<void> {
  await page.evaluate(() => {
    (window as unknown as DesktopTestWindow).__WAYPOINT_SELECTED_CODON_OUTLINE_DRAWS__ = {
      last: null,
      events: [],
    };
  });
}

export async function waitForSelectedCodonOutlineDraw(
  page: import('playwright').Page,
  expected: CodingDnaSelectionSnapshot,
  viewer: '1d' | '2d'
): Promise<void> {
  await expect
    .poll(
      async () =>
        page.evaluate(
          ({ target, viewerKind }) => {
            const diagnostics = (window as unknown as DesktopTestWindow)
              .__WAYPOINT_SELECTED_CODON_OUTLINE_DRAWS__;
            const events = Array.isArray(diagnostics?.events) ? diagnostics.events : [];
            return events.filter(
              (event: {
                viewer?: string;
                start?: number;
                end?: number;
                strand?: 1 | -1;
                width?: number;
                height?: number;
              }) =>
                event.viewer === viewerKind &&
                event.start === target.start &&
                event.end === target.end &&
                event.strand === target.strand &&
                typeof event.width === 'number' &&
                event.width > 0 &&
                typeof event.height === 'number' &&
                event.height > 0
            ).length;
          },
          { target: expected, viewerKind: viewer }
        ),
      { timeout: 5_000, intervals: [100, 250, 500] }
    )
    .toBeGreaterThan(0);
}

export function topDrawerResidueLocator(
  page: import('playwright').Page,
  chain: string,
  position: number
): import('playwright').Locator {
  return page.locator(
    `[data-testid="structure-drawer-content"] [data-testid="structure-sequence-viewer"] ` +
      `[data-testid="chain-track-${chain}"] [data-testid="residue-${chain}-${position}"]`
  );
}

export function structurePanelCanvasLocator(
  page: import('playwright').Page
): import('playwright').Locator {
  return page
    .locator(
      '[data-testid="structure-drawer-content"] [data-testid="structure-3d-panel"] .molstar-viewer-container canvas, ' +
        '[data-testid="structure-drawer-content"] [data-testid="structure-3d-panel"] canvas'
    )
    .first();
}

export async function screenshotAroundPoint(
  page: import('playwright').Page,
  point: { clientX: number; clientY: number },
  size: { width: number; height: number }
): Promise<Buffer> {
  return page.screenshot({
    clip: {
      x: Math.max(0, point.clientX - size.width / 2),
      y: Math.max(0, point.clientY - size.height / 2),
      width: size.width,
      height: size.height,
    },
  });
}

export async function pixelStats(png: Buffer): Promise<PixelStats> {
  const { data, info } = await sharp(png).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  let nonWhite = 0;
  let saturatedGreen = 0;
  let greenTint = 0;
  let canonicalMolstarSelectionGreen = 0;
  let hash = 2166136261;
  for (let offset = 0; offset < data.length; offset += 4) {
    const r = data[offset] ?? 0;
    const g = data[offset + 1] ?? 0;
    const b = data[offset + 2] ?? 0;
    const a = data[offset + 3] ?? 0;
    if (a > 8 && (r < 245 || g < 245 || b < 245)) nonWhite += 1;
    if (a > 8 && g > 180 && r < 140 && b < 140) saturatedGreen += 1;
    if (a > 8 && g > 120 && g > r + 8 && g > b + 8) greenTint += 1;

    if (a > 8 && r === 0 && g === 202 && b === 0) canonicalMolstarSelectionGreen += 1;
    hash ^= r;
    hash = Math.imul(hash, 16777619);
    hash ^= g;
    hash = Math.imul(hash, 16777619);
    hash ^= b;
    hash = Math.imul(hash, 16777619);
    hash ^= a;
    hash = Math.imul(hash, 16777619);
  }
  return {
    width: info.width,
    height: info.height,
    pixels: info.width * info.height,
    nonWhite,
    saturatedGreen,
    greenTint,
    canonicalMolstarSelectionGreen,
    hash: hash >>> 0,
  };
}

export async function pixelDiffStats(leftPng: Buffer, rightPng: Buffer): Promise<PixelDiffStats> {
  const left = await sharp(leftPng).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  const right = await sharp(rightPng).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  if (left.info.width !== right.info.width || left.info.height !== right.info.height) {
    throw new Error(
      `Cannot diff screenshots with different dimensions: ${left.info.width}x${left.info.height} vs ${right.info.width}x${right.info.height}`
    );
  }
  let changed = 0;
  let big = 0;
  let sum = 0;
  for (let offset = 0; offset < left.data.length; offset += 4) {
    const lr = left.data[offset] ?? 0;
    const lg = left.data[offset + 1] ?? 0;
    const lb = left.data[offset + 2] ?? 0;
    const rr = right.data[offset] ?? 0;
    const rg = right.data[offset + 1] ?? 0;
    const rb = right.data[offset + 2] ?? 0;
    const delta = Math.abs(lr - rr) + Math.abs(lg - rg) + Math.abs(lb - rb);
    sum += delta;
    if (delta > 8) changed += 1;
    if (delta > 48) big += 1;
  }
  return {
    pixels: left.info.width * left.info.height,
    changed,
    big,
    sum,
  };
}

export async function stableCanvasFrames(
  capture: () => Promise<Buffer>
): Promise<[Buffer, Buffer]> {
  let previous = await capture();
  let latest = previous;
  await expect
    .poll(
      async () => {
        previous = latest;
        latest = await capture();
        return (await pixelDiffStats(previous, latest)).changed;
      },
      { timeout: 6_000, intervals: [100, 250, 500] }
    )
    .toBe(0);
  return [previous, latest];
}
