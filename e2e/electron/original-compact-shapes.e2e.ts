// @electron-lane macos-gpu
import { basename } from 'node:path';
import { gzipSync } from 'node:zlib';
import { test as base, expect, fileTreeItemByName } from './electron-fixtures';
import { createTestWorkspace, type TestWorkspace } from './fixtures/git-workspace';
import { scrollWrapToPosition } from '../helpers/wrap-viewer';
import { recordScientificFrames } from '../helpers/sequence-scientific-frame-diagnostics';
import type { DesktopTestWindow } from '../helpers/desktop-test-window';

const test = base.extend<{ workspace: TestWorkspace; genomeFixture: 'mg1655Complete' }>({
  genomeFixture: ['mg1655Complete', { option: true }],
  workspace: async ({ genomeFixture }, use) => {
    const workspace = createTestWorkspace({ fixture: genomeFixture });
    try {
      await use(workspace);
    } finally {
      workspace.cleanup();
    }
  },
});

test('complete MG1655 zoomed-out wrap submits the original filled bodies and aligned hit targets', async ({
  page,
  workspace,
}, info) => {
  test.setTimeout(180_000);
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.evaluate(() => {
    (window as unknown as DesktopTestWindow).__canvasDrawnRowDiagnostics = true;
  });
  await fileTreeItemByName(page, basename(workspace.gbFile)).dblclick();
  await expect(page.getByTestId('sequence-canvas-main')).toHaveAttribute('data-renderer', 'webgl2');
  await page.getByTestId('sequence-renderer-visibility-sequence').click();
  const evidence: unknown[] = [];
  for (const zoom of [1.6, 1.8, 2]) {
    const receipt = await recordScientificFrames(page, async () => {
      const slider = page.getByTestId('sequence-pane-zoom-slider');
      await slider.focus();
      await slider.press('Home');
      let value = Number(await slider.inputValue());
      while (value < zoom - 0.11) {
        await slider.press(zoom - value >= 10 ? 'PageUp' : 'ArrowRight');
        await expect.poll(() => slider.inputValue().then(Number)).not.toBe(value);
        value = Number(await slider.inputValue());
      }

      await expect
        .poll(() =>
          page.evaluate(
            () => (window as unknown as DesktopTestWindow).__canvasContentReport.zoomLevel
          )
        )
        .toBeCloseTo(zoom, 10);
      await scrollWrapToPosition(page, 349001);
      await expect
        .poll(() =>
          page.evaluate(() => {
            const d = (window as unknown as DesktopTestWindow).__sequenceViewerDiagnostics,
              a = d.viewportAnchor();
            return a.ackMatchesDisplayedLayout && !a.presentationPending;
          })
        )
        .toBe(true);
      await page.mouse.move(10, 10);
      await page.waitForFunction(
        (zoom) => {
          const w = window as unknown as DesktopTestWindow;
          const anchor = w.__sequenceViewerDiagnostics.viewportAnchor();
          const frame = w.__scientificFrameTrace?.frames.at(-1);
          return (
            anchor.ackMatchesDisplayedLayout &&
            !anchor.presentationPending &&
            frame?.config.lodLevel === 'feature' &&
            Math.abs(frame.zoom - zoom) < 0.11 &&
            Math.abs(frame.dom.scrollTop - anchor.scrollTop) <= 0.5 &&
            Math.abs(frame.draw?.scrollTop - anchor.scrollTop) <= 0.5 &&
            frame.batches.some((batch: any) => batch.primitives?.length > 0)
          );
        },
        zoom,
        { polling: 'raf' }
      );
    });

    await info.attach(`original-shape-frames-${zoom}pct`, {
      body: gzipSync(JSON.stringify(receipt)),
      contentType: 'application/gzip',
    });
    await info.attach(`compact-review-${zoom}pct`, {
      body: await page.screenshot(),
      contentType: 'image/png',
    });
    expect(receipt.staleFrames).toEqual([]);
    expect(receipt.missingRows).toEqual([]);
    expect(receipt.emptyRows).toEqual([]);
    expect(receipt.errors).toEqual([]);
    const compact = receipt.frames
      .filter((f: any) => f.config.lodLevel === 'feature' && Math.abs(f.zoom - zoom) < 0.11)
      .at(-1);
    expect(compact).toBeDefined();
    expect(compact.content.sequenceLength).toBe(4_641_652);
    const dpr = compact.canvas.width / compact.canvas.rect.width;
    const blue = compact.batches
      .flatMap((b: any) => b.primitives ?? [])
      .filter(
        (p: any) =>
          Math.abs(p.color[0] - 59 / 255) < 0.01 &&
          Math.abs(p.color[1] - 130 / 255) < 0.01 &&
          Math.abs(p.color[2] - 246 / 255) < 0.01 &&
          p.bounds[2] - p.bounds[0] > 128 * dpr
      );
    expect(blue.length, 'actual submitted wide CDS geometry must exist').toBeGreaterThan(0);
    expect(
      blue.some((p: any) => Math.abs((p.bounds[3] - p.bounds[1]) / dpr - 14) < 0.1),
      'the submitted body must be the original 14 px filled shape, not a 2 px line'
    ).toBe(true);
    const inlineNameGlyphs = compact.batches
      .flatMap((b: any) => b.primitives ?? [])
      .filter(
        (p: any) =>
          p.textured &&
          p.color.slice(0, 3).every((c: number) => c > 0.9) &&
          blue.some(
            (body: any) =>
              p.bounds[0] >= body.bounds[0] &&
              p.bounds[2] <= body.bounds[2] &&
              p.bounds[1] >= body.bounds[1] &&
              p.bounds[3] <= body.bounds[3]
          )
      );
    expect(
      inlineNameGlyphs.length,
      'actual name glyphs must be inside the original filled body'
    ).toBeGreaterThan(0);
    const compactPills = await page.evaluate(() =>
      (window as unknown as DesktopTestWindow).__sequenceViewerDiagnostics
        .layoutGeometry()
        .rows.flatMap((row: any) =>
          (row.cds ?? []).flatMap((cds: any) => [
            ...(cds.namePills ?? []),
            ...(cds.exonPills ?? []),
            ...(cds.intronPills ?? []),
          ])
        )
    );
    expect(
      compactPills,
      'compact labels must not acquire separate pill backgrounds or hit targets'
    ).toEqual([]);
    const target = await page.evaluate(() => {
      const d = (window as unknown as DesktopTestWindow).__sequenceViewerDiagnostics,
        a = d.viewportAnchor();
      const canvas = document.querySelector<HTMLCanvasElement>(
        '[data-testid="sequence-canvas-interactive"]'
      )!;
      const rect = canvas.getBoundingClientRect();
      const geometry = d.layoutGeometry();
      const codingShapes = geometry.rows.flatMap((row: any) =>
        (row.cds ?? []).flatMap((cds: any) => {
          if (!cds.presentation || cds.start > cds.end || cds.exonPills.length) return [];
          const left = Math.max(row.startPos, cds.start - 1),
            right = Math.min(row.endPos, cds.end);
          const xStart =
            geometry.config.marginLeft +
            (row.xOffset ?? 0) +
            (left - row.startPos) * geometry.config.charWidth;
          const xEnd = xStart + (right - left) * geometry.config.charWidth;
          return [
            {
              type: 'CDS',
              name: cds.name,
              xStart,
              xEnd,
              xCenter: (xStart + xEnd) / 2,
              yStart: cds.presentation.barY,
              yEnd: cds.presentation.barY + cds.presentation.barHeight,
            },
          ];
        })
      );
      for (const shape of [...d.annotationGeometry(), ...codingShapes]) {
        if (
          shape.type !== 'CDS' ||
          shape.xEnd - shape.xStart < 128 ||
          shape.yStart - a.scrollTop < 10 ||
          shape.yEnd - a.scrollTop > rect.height - 10
        )
          continue;
        const x = rect.left + shape.xCenter;
        const ys = [shape.yStart + 2, (shape.yStart + shape.yEnd) / 2, shape.yEnd - 2].map(
          (y) => rect.top + y - a.scrollTop
        );
        if (ys.some((y) => document.elementFromPoint(x, y) !== canvas)) continue;
        const hits = ys.map((y) => d.hitTargetAt(x, y));
        if (hits.every((h) => h?.type === 'annotation' && h.annotation.name === shape.name))
          return { x, y: ys[1], shape, hits };
      }
      return null;
    });
    expect(
      target,
      'top, center and bottom of the filled shape must hit the same annotation'
    ).not.toBeNull();
    await page.mouse.dblclick(target!.x, target!.y);
    const wanted = {
      start: target!.hits[1].annotation.start - 1,
      end: target!.hits[1].annotation.end - 1,
    };
    await expect
      .poll(() =>
        page.evaluate(() => {
          const b = Object.values(
            (window as unknown as DesktopTestWindow).__test.sequenceSelection ?? {}
          )[0] as any;
          const s = b?.getSelection();
          return s?.kind === 'range' ? { start: s.start, end: s.end } : null;
        })
      )
      .toEqual(wanted);
    await info.attach(`original-shapes-${zoom}pct`, {
      body: await page.screenshot(),
      contentType: 'image/png',
    });
    evidence.push({
      zoom,
      submittedFilledTriangles: blue.slice(0, 20),
      target,
      frames: receipt.frames.length,
    });
  }
  await info.attach('original-compact-shape-geometry', {
    body: JSON.stringify(evidence, null, 2),
    contentType: 'application/json',
  });
  await expect(page.getByTestId('sequence-render-error')).toHaveCount(0);
  expect(errors).toEqual([]);
});
