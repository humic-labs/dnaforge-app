// @electron-lane macos-gpu
/* eslint-disable @typescript-eslint/no-explicit-any */
import { cdsReplacementZoomPresentation } from '../../packages/core/sequence-utils/src/rendering/sequence-zoom';
import { CDS_GLYPH_STYLE } from '../../packages/core/sequence-utils/src/rendering/cds-glyph';
import assert from 'node:assert/strict';
import { basename } from 'node:path';
import { gzipSync } from 'node:zlib';
import type { Page, TestInfo } from '@playwright/test';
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

test.use({ trace: 'off' });

async function setCaptureZoom(page: Page, target: number) {
  const slider = page.getByTestId('sequence-pane-zoom-slider');
  await slider.focus();
  const before = Number(await slider.inputValue());
  await slider.fill(String(target));
  try {
    await expect
      .poll(() =>
        page.evaluate((target) => {
          const w = window as unknown as DesktopTestWindow;
          const diagnostics = w.__sequenceViewerDiagnostics;
          const anchor = diagnostics.viewportAnchor();
          const geometry = diagnostics.layoutGeometry();
          const frame = w.__canvasLastDrawnFrame;
          const slider = document.querySelector<HTMLInputElement>(
            '[data-testid="sequence-pane-zoom-slider"]'
          );

          if (
            !anchor.ackMatchesDisplayedLayout ||
            anchor.presentationPending ||
            !frame ||
            frame.charWidth !== geometry.config.charWidth ||
            Math.abs(frame.scrollTop - anchor.scrollTop) > 0.5
          )
            return Infinity;
          return Math.max(
            Math.abs(Number(slider?.value) - target),
            Math.abs(Number(w.__canvasContentReport?.zoomLevel) - target)
          );
        }, target)
      )
      .toBeLessThanOrEqual(0.11);
  } catch (error) {
    await test.info().attach('keyboard-zoom-failure', {
      body: JSON.stringify(
        await page.evaluate(
          ({ before, target }) => {
            const w = window as unknown as DesktopTestWindow,
              s = document.querySelector<HTMLInputElement>(
                '[data-testid="sequence-pane-zoom-slider"]'
              );
            return {
              before,
              target,
              slider: s && { value: s.value, min: s.min, max: s.max, step: s.step },
              activeElement: document.activeElement?.outerHTML.slice(0, 500),
              actualZoom: w.__canvasContentReport?.zoomLevel,
              viewport: w.__sequenceViewerDiagnostics.viewportAnchor(),
              samples: w.__zoomPerf?.samples?.slice(-8),
              diagnostics: w.__diag?.events?.().slice(-12),
            };
          },
          { before, target }
        )
      ),
      contentType: 'application/json',
    });
    throw error;
  }
}

async function submittedInsN(page: Page, bp: number) {
  await scrollWrapToPosition(page, bp + 1);
  let receipt: any;
  const submitted = expect
    .poll(
      async () => {
        receipt = await page.evaluate((bp) => {
          const w = window as unknown as DesktopTestWindow,
            d = w.__sequenceViewerDiagnostics;
          const anchor = d.viewportAnchor(),
            geometry = d.layoutGeometry(),
            frame = w.__canvasLastDrawnFrame;
          if (
            !anchor.ackMatchesDisplayedLayout ||
            anchor.presentationPending ||
            !frame ||
            Math.abs(frame.scrollTop - anchor.scrollTop) > 0.5 ||
            frame.cpr !== geometry.config.charsPerLine
          )
            return null;
          const row = geometry.rows.find(
            (row: any) =>
              row.startPos <= bp &&
              row.endPos > bp &&
              frame.rows.some(
                (submitted: any) =>
                  submitted.index === row.lineIndex &&
                  Math.abs(submitted.sequenceY - (row.paintedTracks.sequenceY - anchor.scrollTop)) <
                    0.5
              )
          );
          const cds = row?.cds.find((cds: any) => cds.name === 'insN');
          if (!cds || (!cds.presentation && geometry.config.lodLevel !== 'feature')) return null;
          const canvas = document.querySelector<HTMLCanvasElement>(
            '[data-testid="sequence-canvas-main"]'
          )!;
          const gl = canvas.getContext('webgl2')!;
          const gpuInfo = gl.getExtension('WEBGL_debug_renderer_info');
          return {
            zoom: w.__canvasContentReport.zoomLevel,
            sequenceLength: w.__canvasContentReport.sequenceLength,
            config: geometry.config,
            row,
            cds,
            sourceCds: d
              .assemblyDisplay()
              .annotations.find(
                (feature: any) =>
                  feature.type === 'CDS' &&
                  feature.name === cds.name &&
                  feature.start === cds.start &&
                  feature.end === cds.end
              ),
            anchor,
            renderedWithWebgl2: Boolean(gl),
            gpuRenderer: gpuInfo ? gl.getParameter(gpuInfo.UNMASKED_RENDERER_WEBGL) : null,
            connections: frame.intronConnectors?.filter(
              (stroke: any) =>
                stroke.lineIndex === row.lineIndex &&
                stroke.intronStart === 270540 &&
                stroke.intronEnd === 271763
            ),
          };
        }, bp);
        return Boolean(receipt?.renderedWithWebgl2);
      },
      { message: 'The actual submitted MG1655 row must expose its painted CDS presentation' }
    )
    .toBe(true);
  try {
    await submitted;
  } catch (error) {
    const state = await page.evaluate((bp) => {
      const w = window as unknown as DesktopTestWindow,
        d = w.__sequenceViewerDiagnostics,
        geometry = d.layoutGeometry();
      return {
        bp,
        anchor: d.viewportAnchor(),
        config: geometry.config,
        summary: { cpr: geometry.summary.cpr, totalRows: geometry.summary.totalRows },
        frame: w.__canvasLastDrawnFrame,
        rows: geometry.rows.map((row: any) => ({
          index: row.lineIndex,
          start: row.startPos,
          end: row.endPos,
          y: row.paintedTracks.sequenceY,
          height: row.paintedSequenceHeight,
          cds: row.cds.map((cds: any) => ({
            name: cds.name,
            start: cds.start,
            end: cds.end,
            presentation: cds.presentation,
          })),
        })),
      };
    }, bp);
    await test.info().attach('submitted-insn-failure-state', {
      body: JSON.stringify(state),
      contentType: 'application/json',
    });
    throw error;
  }
  expect(receipt.sequenceLength).toBe(4_641_652);
  if (process.env.PLAYWRIGHT_GPU_AVAILABLE === '1') {
    expect(receipt.gpuRenderer).toBeTruthy();
    expect(receipt.gpuRenderer).not.toMatch(/SwiftShader|llvmpipe|software/i);
  }
  expect(receipt.cds.exonPills).toEqual([]);
  expect(receipt.cds.intronPills).toEqual([]);
  expect(receipt.cds.namePills).toHaveLength(receipt.cds.presentation.bandProgress > 0 ? 1 : 0);
  expectReplacementPhases(receipt.config, receipt.cds.presentation);
  if (receipt.config.lodLevel === 'feature') {
    expect(receipt.cds.presentation.progress).toBe(0);
    expect(receipt.cds.presentation.barHeight + receipt.cds.presentation.topLineHeight).toBeCloseTo(
      14,
      8
    );
    expect(receipt.cds.presentation.colorAlpha).toBe(0);
    expect(receipt.row.translationLaneCount).toBeGreaterThan(0);
    return receipt;
  }
  expect(receipt.cds.presentation.barY).toBeCloseTo(receipt.cds.presentation.aaY, 4);
  expect(receipt.cds.presentation.barHeight).toBeCloseTo(receipt.cds.presentation.aaHeight, 4);
  const expected = cdsReplacementZoomPresentation(
    receipt.config.charWidth,
    receipt.config.cdsZoomPresentation.viewportSpanPx
  );
  expect(receipt.cds.presentation.progress).toBeCloseTo(expected.progress, 10);
  expect(receipt.cds.presentation.barHeight).toBeCloseTo(expected.barHeight, 8);
  if (expected.colorAlpha > 0)
    expect(receipt.cds.presentation.intronY).toBeCloseTo(
      receipt.cds.presentation.aaY + receipt.cds.presentation.aaHeight / 2,
      4
    );

  expect(receipt.cds.presentation.detailStyle).toBe('replacement-band');
  expect(receipt.cds.presentation.chevronProgress).toBe(expected.chevronProgress);
  expect(receipt.cds.presentation.residueAlpha).toBe(expected.residueAlpha);
  expect(receipt.cds.presentation.aaFontSize).toBeCloseTo(expected.aaFontSize, 8);
  expect(receipt.cds.presentation.color).toBe('#3B82F6');
  expect(receipt.cds.presentation.barAlpha * (1 - 0.6 * expected.colorAlpha)).toBeCloseTo(
    1 - expected.colorAlpha,
    10
  );
  expect(receipt.config.aaColorScheme).toBe('rasmol');
  return receipt;
}

async function selectChip(
  page: Page,
  receipt: any,
  chip: any,
  expected: { start: number; end: number }
) {
  const rect = await page.getByTestId('sequence-canvas-interactive').boundingBox();
  if (!rect) throw Error('Missing interactive sequence canvas');
  await page.mouse.dblclick(
    rect.x + (receipt.row.xOffset ?? 0) + chip.x + chip.w / 2,
    rect.y + chip.y + chip.h / 2 - receipt.anchor.scrollTop
  );
  await expect
    .poll(() =>
      page.evaluate(() => {
        const bridge = Object.values(
          (window as unknown as DesktopTestWindow).__test.sequenceSelection ?? {}
        )[0] as any;
        const selection = bridge?.getSelection();
        return selection?.kind === 'range' ? { start: selection.start, end: selection.end } : null;
      })
    )
    .toEqual(expected);
}

async function hoverRegion(page: Page, receipt: any, bp: number, expected: string) {
  const rect = await page.getByTestId('sequence-canvas-interactive').boundingBox();
  if (!rect) throw Error('Missing interactive sequence canvas');
  await page.mouse.move(
    rect.x +
      (receipt.row.xOffset ?? 0) +
      receipt.config.marginLeft +
      (bp - receipt.row.startPos + 0.5) * receipt.config.charWidth,
    rect.y + receipt.cds.presentation.intronY - receipt.anchor.scrollTop
  );
  const tooltip = page.getByTestId('annotation-hover-tooltip');
  await expect(tooltip).toBeVisible();
  await expect(tooltip.locator('div').first()).toHaveText('insN');
  await expect(
    tooltip.locator('div').filter({ hasText: new RegExp('^' + expected + '$') })
  ).toHaveCount(1);
  await expect(tooltip).not.toContainText(/(?:Exon|Intron) \d+.*\d+\s*bp/);
}

async function attach(info: TestInfo, name: string, receipt: unknown) {
  await info.attach(name, {
    body: JSON.stringify(receipt, null, 2),
    contentType: 'application/json',
  });
}

function isCdsCell(frame: any, row: any, cds: any, primitive: any): boolean {
  const dpr = frame.canvas.width / frame.canvas.rect.width;
  const left =
    ((row.xOffset ?? 0) +
      frame.config.marginLeft +
      (Math.max(cds.start - 1, row.startPos) - row.startPos) * frame.config.charWidth) *
    dpr;
  const right =
    ((row.xOffset ?? 0) +
      frame.config.marginLeft +
      (Math.min(cds.end, row.endPos) - row.startPos) * frame.config.charWidth) *
    dpr;
  return primitive.bounds[2] > left + 0.1 && primitive.bounds[0] < right - 0.1;
}

function isOwnChip(frame: any, row: any, cds: any, primitive: any): boolean {
  const dpr = frame.canvas.width / frame.canvas.rect.width;
  const parts = [...(cds.namePills ?? []), ...(cds.exonPills ?? []), ...(cds.intronPills ?? [])]
    .map((p: any) => ({
      left: ((row.xOffset ?? 0) + p.x) * dpr,
      right: ((row.xOffset ?? 0) + p.x + p.w) * dpr,
      top: (p.y - frame.dom.scrollTop) * dpr,
      bottom: (p.y + p.h - frame.dom.scrollTop) * dpr,
    }))
    .sort((a, b) => a.top - b.top || a.left - b.left);
  const groups: typeof parts = [];
  for (const part of parts) {
    const last = groups.at(-1);
    if (
      last &&
      Math.abs(last.top - part.top) < 0.1 &&
      part.left <= last.right + CDS_GLYPH_STYLE.gap * dpr + 0.1
    )
      last.right = Math.max(last.right, part.right);
    else groups.push({ ...part });
  }
  return groups.some(
    (p) =>
      primitive.bounds[0] >= p.left - 0.1 &&
      primitive.bounds[2] <= p.right + 0.1 &&
      primitive.bounds[1] >= p.top - 0.1 &&
      primitive.bounds[3] <= p.bottom + 0.1
  );
}

function expectReplacementPhases(config: any, pose: any) {
  const onset = Math.max(0.2, (config.cdsZoomPresentation.viewportSpanPx + 256) / 3000);
  const smoothstep = (start: number, end: number) => {
    const p = Math.max(0, Math.min(1, (config.charWidth - start) / (end - start)));
    return p * p * (3 - 2 * p);
  };
  assertSnapshotCloseTo(pose.bandProgress, smoothstep(onset * 0.75, onset * 0.875), 10);
  assertSnapshotCloseTo(pose.colorAlpha, smoothstep(onset, onset * 1.25), 10);
  assertSnapshotCloseTo(pose.topLineHeight, 4.5 * smoothstep(onset * 1.25, onset * 1.375), 10);
  if (pose.colorAlpha > 0) assert.equal(pose.bandProgress, 1);
  if (pose.bandProgress < 1) assert.equal(pose.colorAlpha, 0);
}

function expectSubmittedOpaqueName(frame: any, row: any, cds: any, includeBody = false) {
  expect(cds.namePills).toHaveLength(1);
  const name = cds.namePills[0];
  const dpr = frame.canvas.width / frame.canvas.rect.width;
  const bounds = [
    ((row.xOffset ?? 0) + name.x) * dpr,
    (name.y - frame.dom.scrollTop) * dpr,
    ((row.xOffset ?? 0) + name.x + name.w) * dpr,
    (name.y + name.h - frame.dom.scrollTop) * dpr,
  ];
  const primitives = frame.batches.flatMap((batch: any) => batch.primitives ?? []);
  const rgb = [59 / 255, 130 / 255, 246 / 255];
  expect(cds.presentation.color).toBe('#3B82F6');
  const pill = primitives.filter(
    (p: any) =>
      !p.textured &&
      rgb.every((channel, i) => Math.abs(p.color[i] - channel) < 0.01) &&
      isOwnChip(frame, row, cds, p)
  );
  expect(pill.length, `the opaque ${cds.name} pill must reach the GPU`).toBeGreaterThan(0);
  for (const p of pill) expect(p.color[3]).toBeCloseTo(1, 6);
  for (const axis of [0, 1]) {
    expect(Math.min(...pill.map((p: any) => p.bounds[axis]))).toBeCloseTo(bounds[axis], 1);
    expect(Math.max(...pill.map((p: any) => p.bounds[axis + 2]))).toBeCloseTo(bounds[axis + 2], 1);
  }
  const bottom = includeBody
    ? Math.max(
        bounds[3],
        (cds.presentation.aaY + cds.presentation.aaHeight - frame.dom.scrollTop) * dpr
      )
    : bounds[3];
  if (includeBody) expect(frame.config.charWidth * 3).toBeLessThanOrEqual(8);
  const names = primitives.filter((p: any) => {
    const centerX = (p.bounds[0] + p.bounds[2]) / 2;
    const centerY = (p.bounds[1] + p.bounds[3]) / 2;
    return (
      p.textured &&
      p.color.slice(0, 3).every((channel: number) => Math.abs(channel - 1) < 1e-6) &&
      p.color[3] > 0 &&
      p.color[3] <= 0.85 + 1e-6 &&
      centerY >= bounds[1] &&
      centerY <= bottom &&
      (includeBody
        ? isCdsCell(frame, row, cds, { bounds: [centerX, 0, centerX, 0] })
        : centerX >= bounds[0] && centerX <= bounds[2])
    );
  });
  expect(names, `one submitted name quad for ${cds.name}, with no fading duplicate`).toHaveLength(
    2
  );
  for (const p of names) {
    expect(p.color[3]).toBeCloseTo(0.85, 6);
    expect((p.bounds[1] + p.bounds[3]) / 2).toBeGreaterThanOrEqual(bounds[1]);
    expect((p.bounds[1] + p.bounds[3]) / 2).toBeLessThanOrEqual(bounds[3]);
  }
  for (let i = 0; i < 4; i++) expect(names[0].bounds[i]).toBeCloseTo(names[1].bounds[i], 5);
  return {
    pillX: bounds[0] / dpr,
    pillWidth: (bounds[2] - bounds[0]) / dpr,
    textX: names[0].bounds[0] / dpr,
    textWidth: (names[0].bounds[2] - names[0].bounds[0]) / dpr,
  };
}

async function recordCdsScientificFrames(page: Page, drive: () => Promise<void>) {
  const trace = await recordScientificFrames(page, drive, { captureVertices: true });
  for (const frame of trace.frames) {
    const dpr = frame.canvas.width / frame.canvas.rect.width;
    frame.capTriangles = frame.batches
      .flatMap((batch: any) => batch.primitives ?? [])
      .filter(
        (p: any) =>
          !p.textured &&
          p.points &&
          Math.abs(p.color[0] - 59 / 255) < 0.01 &&
          Math.abs(p.color[1] - 130 / 255) < 0.01 &&
          Math.abs(p.color[2] - 246 / 255) < 0.01 &&
          Math.abs(p.color[3] - 1) < 1e-6 &&
          p.bounds[3] > p.bounds[1] &&
          p.bounds[3] - p.bounds[1] <= CDS_GLYPH_STYLE.replacementTopEdgeHeight * dpr + 0.1
      )
      .map((p: any) => p.points);
  }
  return trace;
}

function expectSubmittedSymmetricBodies(frame: any, row: any, cds: any) {
  const dpr = frame.canvas.width / frame.canvas.rect.width;
  const top = (cds.presentation.aaY - frame.dom.scrollTop) * dpr;
  const bottom = top + cds.presentation.aaHeight * dpr;
  const groups = new Map<string, number[][][]>();
  for (const p of frame.batches.flatMap((batch: any) => batch.primitives ?? [])) {
    if (
      p.textured ||
      !p.points ||
      !isCdsCell(frame, row, cds, p) ||
      isOwnChip(frame, row, cds, p) ||
      p.bounds[1] < top - 0.1 ||
      p.bounds[3] > bottom + 0.1 ||
      p.bounds[3] - p.bounds[1] < 0.1
    )
      continue;
    const blue = [59 / 255, 130 / 255, 246 / 255].every(
      (channel, i) => Math.abs(p.color[i] - channel) < 0.01
    );
    const overview =
      blue &&
      cds.presentation.barAlpha > 0 &&
      Math.abs(p.color[3] - cds.presentation.barAlpha) < 1e-6;
    const cell =
      cds.presentation.colorAlpha > 0 &&
      Math.abs(p.color[3] - 0.6 * cds.presentation.colorAlpha) < 1e-6;
    if (!overview && !cell) continue;
    const key = p.color.map((v: number) => v.toFixed(6)).join(',');
    const triangles = groups.get(key) ?? [];
    triangles.push(p.points);
    groups.set(key, triangles);
  }
  expect(
    groups.size,
    'the symmetric body must have actual submitted fill geometry'
  ).toBeGreaterThan(0);
  const inside = (triangle: number[][], point: number[]) => {
    const distances = triangle.map((a, i) => {
      const b = triangle[(i + 1) % 3];
      const length = Math.hypot(b[0] - a[0], b[1] - a[1]);
      return length
        ? ((b[0] - a[0]) * (point[1] - a[1]) - (b[1] - a[1]) * (point[0] - a[0])) / length
        : 0;
    });
    return distances.every((d) => d >= -0.1) || distances.every((d) => d <= 0.1);
  };
  const missingReflections: number[][] = [];
  for (const triangles of groups.values())
    for (const [x, y] of triangles.flat())
      if (!triangles.some((triangle) => inside(triangle, [x, top + bottom - y])))
        missingReflections.push([x, y]);

  expect(
    missingReflections,
    `submitted ${cds.name} body must contain every reflected vertex`
  ).toEqual([]);
}

async function captureReveal(page: Page, info: TestInfo, name: string) {
  let receipt: any;
  const scientific = await recordCdsScientificFrames(page, async () => {
    receipt = await submittedInsN(page, 270400);
    const rect = await page.getByTestId('sequence-canvas-interactive').boundingBox();
    if (!rect) throw Error('Missing interactive canvas');
    await page.mouse.move(
      rect.x +
        (receipt.row.xOffset ?? 0) +
        receipt.config.marginLeft +
        (270400 - receipt.row.startPos + 0.5) * receipt.config.charWidth,
      rect.y +
        receipt.cds.presentation.aaY +
        receipt.cds.presentation.aaHeight / 2 -
        receipt.anchor.scrollTop
    );
    await page.mouse.move(10, 10);
  });

  await info.attach(name + '-submissions', {
    body: gzipSync(JSON.stringify(scientific)),
    contentType: 'application/gzip',
  });
  expect(scientific.staleFrames).toEqual([]);
  expect(scientific.missingRows).toEqual([]);
  expect(scientific.emptyRows).toEqual([]);
  expect(scientific.errors).toEqual([]);
  const frame = scientific.frames
    .filter(
      (f: any) =>
        Math.abs(f.dom.scrollTop - receipt.anchor.scrollTop) < 0.5 &&
        f.config.charWidth === receipt.config.charWidth
    )
    .at(-1);
  expect(frame).toBeDefined();
  const row = frame.rows.find((r: any) => r.lineIndex === receipt.row.lineIndex);
  const cds = row.cds.find((c: any) => c.name === 'insN');
  expectSubmittedSymmetricBodies(frame, row, cds);
  if (cds.presentation.bandProgress > 0) {
    if (cds.presentation.topLineHeight > 0) {
      expect(cds.presentation.colorAlpha).toBe(1);
      expect(
        submittedTopEdges(frame, row, cds).length,
        'the annotation must retain its same-color edge flush above the chevrons'
      ).toBeGreaterThan(0);
      expectSubmittedTopEdgeGeometry(frame, row, cds, receipt.sourceCds);
    } else expect(submittedTopEdges(frame, row, cds)).toEqual([]);
    expectSubmittedOpaqueName(frame, row, cds, frame.config.charWidth * 3 <= 8);
    if (cds.presentation.bandProgress === 1)
      for (const name of cds.namePills)
        expect(name.y + name.h).toBeCloseTo(cds.presentation.aaY, 5);
  }
  return { receipt, frame };
}

function submittedTopEdges(frame: any, row: any, cds: any) {
  const dpr = frame.canvas.width / frame.canvas.rect.width;
  const top = (cds.presentation.aaY - frame.dom.scrollTop) * dpr;
  const height = cds.presentation.topLineHeight * dpr;
  return frame.batches
    .flatMap((batch: any) => batch.primitives ?? [])
    .filter(
      (p: any) =>
        !p.textured &&
        isCdsCell(frame, row, cds, p) &&
        !isOwnChip(frame, row, cds, p) &&
        Math.abs(p.color[0] - 59 / 255) < 0.01 &&
        Math.abs(p.color[1] - 130 / 255) < 0.01 &&
        Math.abs(p.color[2] - 246 / 255) < 0.01 &&
        Math.abs(p.color[3] - 1) < 1e-6 &&
        Math.abs(p.bounds[3] - top) < 0.1 &&
        Math.abs(p.bounds[3] - p.bounds[1] - height) < 0.1
    );
}

function expectSubmittedTopEdgeGeometry(frame: any, row: any, cds: any, source: any) {
  expect(source).toBeDefined();
  expect(source.start).toBeLessThan(source.end);
  const dpr = frame.canvas.width / frame.canvas.rect.width;
  const edges = submittedTopEdges(frame, row, cds);
  const bottom = (cds.presentation.aaY - frame.dom.scrollTop) * dpr;
  const capHeight = cds.presentation.topLineHeight;
  if (capHeight === 0) {
    expect(edges, 'the top line must remain absent until color replacement finishes').toEqual([]);
    return;
  }
  expect(cds.presentation.colorAlpha).toBe(1);
  const top = bottom - capHeight * dpr;
  const ranges = source.segments?.length
    ? source.segments
    : [{ start: source.start, end: source.end }];
  const expected = ranges.flatMap((range: any) => {
    const start = Math.max(range.start - 1, row.startPos),
      end = Math.min(range.end, row.endPos);
    if (end <= start) return [];
    const width = (end - start) * frame.config.charWidth;
    const left =
      (row.xOffset ?? 0) +
      frame.config.marginLeft +
      (start - row.startPos) * frame.config.charWidth;
    return [{ left: left * dpr, right: (left + width) * dpr }];
  });
  expect(frame.capTriangles, 'the actual cap vertices must be recorded').toBeDefined();
  const near = (a: number[], b: number[]) =>
    Math.abs(a[0] - b[0]) < 0.1 && Math.abs(a[1] - b[1]) < 0.1;

  const overhang =
    ((2 * Math.round(cds.presentation.aaHeight * 0.17) * capHeight) / cds.presentation.aaHeight) *
    dpr;
  for (const range of expected) {
    const triangles = frame.capTriangles.filter(
      (points: number[][]) =>
        points.every(
          (p) => p[0] >= range.left - overhang - 0.1 && p[0] <= range.right + overhang + 0.1
        ) &&
        Math.abs(Math.min(...points.map((p) => p[1])) - top) < 0.1 &&
        Math.abs(Math.max(...points.map((p) => p[1])) - bottom) < 0.1
    );
    expect(triangles, 'the retained band must submit one complete quadrilateral').toHaveLength(2);
    const points = triangles.flat();
    const shoulders = [range.left, range.right];
    for (const shoulder of [
      [shoulders[0], bottom],
      [shoulders[1], bottom],
    ])
      expect(
        points.some((point: number[]) => near(point, shoulder)),
        'the join must reach both current body shoulders without an inset'
      ).toBe(true);
    expect(
      points.every(
        (point: number[]) => Math.abs(point[1] - top) < 0.1 || Math.abs(point[1] - bottom) < 0.1
      )
    ).toBe(true);
    const upper = points.filter((point: number[]) => Math.abs(point[1] - top) < 0.1);
    const upperWidth =
      Math.max(...upper.map((p: number[]) => p[0])) - Math.min(...upper.map((p: number[]) => p[0]));
    const expectedArea = ((upperWidth + shoulders[1] - shoulders[0]) * (bottom - top)) / 2;
    const area = triangles.reduce(
      (sum: number, [a, b, c]: number[][]) =>
        sum + Math.abs((b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0])) / 2,
      0
    );
    expect(
      Math.abs(area - expectedArea),
      'the cap must fill its perimeter without overlap'
    ).toBeLessThan(expectedArea * 1e-4 + 0.05);
  }
  for (const p of edges)
    expect(
      expected.some(
        (range: any) =>
          p.bounds[0] >= range.left - overhang - 0.1 && p.bounds[2] <= range.right + overhang + 0.1
      ),
      'the retained edge may not bridge a biological intron'
    ).toBe(true);
}

test('complete MG1655 keeps CDS shapes and gene labels with exon and intron information only in hover tooltips', async ({
  page,
  workspace,
}, info) => {
  test.setTimeout(180_000);
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.evaluate(() => {
    (window as unknown as DesktopTestWindow).__canvasDrawnRowDiagnostics = true;
  });
  await fileTreeItemByName(page, basename(workspace.gbFile)).dblclick();
  await expect(page.getByTestId('sequence-canvas-main')).toHaveAttribute('data-renderer', 'webgl2');
  await page.getByTestId('sequence-renderer-visibility-sequence').click();
  await page.getByTestId('files-button').click();
  await expect(page.getByTestId('files-sidebar')).toHaveAttribute('aria-hidden', 'true');
  expect(
    (await page.getByTestId('sequence-scroll-container').boundingBox())!.width
  ).toBeGreaterThan(800);
  await page.getByTestId('toolbar-zoom-display').click();
  await expect.poll(() => page.getByTestId('sequence-pane-zoom-slider').inputValue()).toBe('100');
  const { receipt: full } = await captureReveal(page, info, 'full-CDS-top-edge');
  expect(full.cds.presentation.progress).toBe(1);
  await attach(info, 'full-CDS-presentation', full);
  await hoverRegion(page, full, 270400, 'Exon 1');
  await info.attach('exon-hover-tooltip', {
    body: await page.screenshot(),
    contentType: 'image/png',
  });
  await selectChip(page, full, full.cds.namePills[0], { start: 270277, end: 272189 });

  for (const bp of [270540, 271000, 271763]) {
    let detail: any;
    const scientific = await recordScientificFrames(page, async () => {
      detail = await submittedInsN(page, bp);
      await page.mouse.move(10, 10);
    });
    expect(scientific.staleFrames).toEqual([]);
    expect(scientific.emptyRows).toEqual([]);
    expect(scientific.missingRows).toEqual([]);
    expect(scientific.errors).toEqual([]);
    const frame = scientific.frames
      .filter(
        (f: any) => f.zoom === 100 && Math.abs(f.dom.scrollTop - detail.anchor.scrollTop) < 0.5
      )
      .at(-1);
    expect(frame).toBeDefined();
    await info.attach(`indexed-detail-submission-${bp}`, {
      body: gzipSync(JSON.stringify(scientific)),
      contentType: 'application/gzip',
    });
    const row = frame.rows.find((r: any) => r.lineIndex === detail.row.lineIndex),
      cds = row.cds.find((c: any) => c.name === 'insN'),
      pose = cds.presentation;
    expect(cds.intronPills).toEqual([]);
    expect(cds.exonPills).toEqual([]);
    for (const name of cds.namePills) expect(name.y + name.h).toBeCloseTo(pose.aaY, 5);
    const gapLeft =
        frame.config.marginLeft +
        (Math.max(270540, row.startPos) - row.startPos) * frame.config.charWidth,
      gapRight =
        frame.config.marginLeft +
        (Math.min(271763, row.endPos) - row.startPos) * frame.config.charWidth;
    const dpr = frame.canvas.width / frame.canvas.rect.width;
    const submitted = frame.batches
      .flatMap((batch: any) => batch.primitives ?? [])
      .filter(
        (p: any) =>
          Math.abs(p.color[0] - 59 / 255) < 0.01 &&
          Math.abs(p.color[1] - 130 / 255) < 0.01 &&
          Math.abs(p.color[2] - 246 / 255) < 0.01
      );
    const lowerY = (pose.intronY - frame.dom.scrollTop) * dpr;
    const actualLine = submitted.filter(
      (p: any) =>
        Math.abs(p.color[3] - 0.5) < 0.01 &&
        Math.abs((p.bounds[1] + p.bounds[3]) / 2 - lowerY) < 0.1 &&
        Math.abs(p.bounds[3] - p.bounds[1] - dpr) < 0.1 &&
        p.bounds[2] - p.bounds[0] > 20 * dpr
    );
    expect(
      actualLine.length,
      'the actual GL connection must lie on the chevron centerline'
    ).toBeGreaterThan(0);
    expect(detail.connections).toHaveLength(1);
    expect(detail.connections[0].source).toBe('amino-acid');
    if (bp === 271000) {
      const top = (pose.barY - frame.dom.scrollTop) * dpr;
      const unexpectedUpperStrip = submitted.filter(
        (p: any) =>
          p.color[3] > 1 - 1e-6 &&
          !isOwnChip(frame, row, cds, p) &&
          p.bounds[1] < top + 5 * dpr &&
          p.bounds[3] > top &&
          p.bounds[0] < gapRight * dpr &&
          p.bounds[2] > gapLeft * dpr
      );
      await attach(info, 'intron-only-strip-inspection', {
        unexpectedUpperStrip,
        row,
        cds,
        top,
        gapLeft,
        gapRight,
        dpr,
        scrollTop: frame.dom.scrollTop,
      });
      expect(
        unexpectedUpperStrip,
        'an intron-only row must have no CDS strip outside its ordinary gene label'
      ).toEqual([]);
    }
    await hoverRegion(page, detail, bp, bp < 271763 ? 'Intron 1' : 'Exon 2');
    await attach(info, `indexed-detail-${bp}`, { detail, actualLine });
    await info.attach(`indexed-detail-view-${bp}`, {
      body: await page.screenshot(),
      contentType: 'image/png',
    });
  }

  const viewport = await page.getByTestId('sequence-scroll-container').boundingBox();
  if (!viewport) throw Error('Missing viewport');
  const fullDensity = Math.max(0.2, (viewport.width + 256) / 3000);
  const morphZoom = Math.round(((fullDensity * 0.7) / 8) * 100 * 5) / 5;
  await setCaptureZoom(page, morphZoom);
  const morph = await captureReveal(page, info, 'indexed-blue-body-morph');
  expect(
    morph.receipt.cds.presentation.barHeight + morph.receipt.cds.presentation.topLineHeight
  ).toBeCloseTo(14, 8);
  expect(morph.receipt.cds.presentation.bandProgress).toBe(0);
  expect(morph.receipt.cds.presentation.colorAlpha).toBe(0);
  expect(morph.receipt.cds.presentation.residueAlpha).toBe(0);
  await attach(info, 'indexed-blue-body-geometry', morph.receipt);
  await info.attach('indexed-blue-body-view', {
    body: await page.screenshot(),
    contentType: 'image/png',
  });
  const neighboringCds = morph.receipt.row.cds.find((cds: any) => cds.name === 'insI1');
  expect(neighboringCds).toBeDefined();
  expect(morph.receipt.cds.intronPills).toEqual([]);
  expect(morph.receipt.cds.exonPills).toEqual([]);
  await hoverRegion(page, morph.receipt, 270400, 'Exon 1');

  const accommodationZoom = Math.round(((fullDensity * 0.8125) / 8) * 100 * 5) / 5;
  await setCaptureZoom(page, accommodationZoom);
  const accommodation = await captureReveal(page, info, 'indexed-opaque-name-lift');
  expect(accommodation.receipt.cds.presentation.bandProgress).toBeGreaterThan(0);
  expect(accommodation.receipt.cds.presentation.bandProgress).toBeLessThan(1);
  expect(accommodation.receipt.cds.presentation.colorAlpha).toBe(0);
  expect(
    accommodation.receipt.cds.presentation.barHeight +
      accommodation.receipt.cds.presentation.topLineHeight
  ).toBeCloseTo(14, 8);
  const accommodatedZoom = Math.round(((fullDensity * 0.9375) / 8) * 100 * 5) / 5;
  await setCaptureZoom(page, accommodatedZoom);
  const accommodated = await captureReveal(page, info, 'indexed-opaque-name-before-color');
  expect(accommodated.receipt.cds.presentation.bandProgress).toBe(1);
  expect(accommodated.receipt.cds.presentation.colorAlpha).toBe(0);
  expect(
    accommodated.receipt.cds.presentation.barHeight +
      accommodated.receipt.cds.presentation.topLineHeight
  ).toBeCloseTo(14, 8);
  await setCaptureZoom(page, morphZoom);
  await submittedInsN(page, 270400);

  const colorZoom = Math.round(((fullDensity * 1.1) / 8) * 100 * 5) / 5;
  await setCaptureZoom(page, colorZoom);
  const earlyColor = await captureReveal(page, info, 'indexed-color-handoff');
  const thin = earlyColor.receipt;
  expect(thin.config.showNucleotideLetters).toBe(false);
  expect(thin.config.showReverseComplement).toBe(false);
  expect(thin.cds.presentation.bandProgress).toBe(1);
  expect(thin.cds.presentation.barHeight).toBe(14);
  expect(thin.cds.presentation.topLineHeight).toBe(0);
  expect(thin.cds.topLines).toEqual([]);
  expect(thin.cds.presentation.colorAlpha).toBeGreaterThan(0);
  expect(thin.cds.presentation.colorAlpha).toBeLessThan(1);
  expect(thin.cds.presentation.chevronProgress).toBe(1);
  expect(thin.cds.presentation.residueAlpha).toBe(0);
  const colorFrame = earlyColor.frame,
    colorDpr = colorFrame.canvas.width / colorFrame.canvas.rect.width,
    colorY = (thin.cds.presentation.aaY - colorFrame.dom.scrollTop) * colorDpr,
    colorHeight = thin.cds.presentation.aaHeight * colorDpr;
  const submitted = colorFrame.batches.flatMap((b: any) => b.primitives ?? []);
  const actualColors = submitted.filter(
    (p: any) =>
      !p.textured &&
      isCdsCell(colorFrame, thin.row, thin.cds, p) &&
      Math.abs(p.color[3] - 0.6 * thin.cds.presentation.colorAlpha) < 0.01 &&
      Math.max(...p.color.slice(0, 3)) - Math.min(...p.color.slice(0, 3)) > 0.1 &&
      Math.abs(p.bounds[1] - colorY) < 0.1 &&
      Math.abs(p.bounds[3] - p.bounds[1] - colorHeight) < 0.1
  );
  expect(
    actualColors.length,
    'actual colored cells must be submitted at the indexed handoff'
  ).toBeGreaterThan(0);
  const blueBodies = submitted.filter(
    (p: any) =>
      !p.textured &&
      p.color[3] > 1 - 1e-6 &&
      Math.abs(p.color[0] - 59 / 255) < 0.01 &&
      Math.abs(p.color[1] - 130 / 255) < 0.01 &&
      Math.abs(p.color[2] - 246 / 255) < 0.01
  );
  const intersections = actualColors.flatMap((color: any) =>
    blueBodies
      .filter(
        (blue: any) =>
          !isOwnChip(colorFrame, thin.row, thin.cds, blue) &&
          Math.min(color.bounds[2], blue.bounds[2]) - Math.max(color.bounds[0], blue.bounds[0]) >
            0.1 &&
          Math.min(color.bounds[3], blue.bounds[3]) - Math.max(color.bounds[1], blue.bounds[1]) >
            0.1
      )
      .map((blue: any) => ({ color, blue }))
  );
  const fadingBodies = submitted.filter(
    (p: any) =>
      !p.textured &&
      Math.abs(p.color[0] - 59 / 255) < 0.01 &&
      Math.abs(p.color[1] - 130 / 255) < 0.01 &&
      Math.abs(p.color[2] - 246 / 255) < 0.01 &&
      Math.abs(p.color[3] - thin.cds.presentation.barAlpha) < 0.01 &&
      Math.abs(p.bounds[1] - colorY) < 0.1 &&
      Math.abs(p.bounds[3] - p.bounds[1] - colorHeight) < 0.1
  );
  expect(
    fadingBodies.length,
    'the actual blue silhouette must fade in the same band as the cells'
  ).toBeGreaterThan(0);
  await attach(info, 'indexed-color-geometry-and-intersections', {
    actualColors,
    fadingBodies,
    intersections,
    zoom: thin.zoom,
  });
  expect(
    intersections,
    'the replacement band must stay clear of neighboring blue bodies and chips'
  ).toEqual([]);
  await attach(info, 'indexed-color-band', thin);
  await info.attach('indexed-color-band-view', {
    body: await page.screenshot(),
    contentType: 'image/png',
  });
  const lineRiseZoom = Math.round(((fullDensity * 1.3) / 8) * 100 * 5) / 5;
  await setCaptureZoom(page, lineRiseZoom);
  const raisedLine = await captureReveal(page, info, 'indexed-line-after-color-replacement');
  expect(raisedLine.receipt.cds.presentation.colorAlpha).toBe(1);
  expect(raisedLine.receipt.cds.presentation.topLineHeight).toBeGreaterThan(0);
  expect(raisedLine.receipt.cds.presentation.topLineHeight).toBeLessThan(4.5);
  expect(
    raisedLine.receipt.cds.presentation.aaHeight + raisedLine.receipt.cds.presentation.topLineHeight
  ).toBeCloseTo(14, 8);
  await info.attach('indexed-line-after-color-view', {
    body: await page.screenshot(),
    contentType: 'image/png',
  });

  await setCaptureZoom(page, 32);
  const beforeLetters = await submittedInsN(page, 270400);
  expect(beforeLetters.cds.presentation.colorAlpha).toBe(1);
  expect(beforeLetters.cds.presentation.residueAlpha).toBe(0);
  await attach(info, 'indexed-cells-before-letters', beforeLetters);
  await setCaptureZoom(page, 34);
  await expect
    .poll(() =>
      page.evaluate(() => (window as unknown as DesktopTestWindow).__canvasContentReport.zoomLevel)
    )
    .toBe(34);

  const buttonStart = await submittedInsN(page, 270400);
  await attach(info, 'indexed-toolbar-button-start', buttonStart);
  const steppedOut = Math.round((buttonStart.zoom / 1.1) * 10) / 10;
  const steppedIn = Math.round(steppedOut * 1.1 * 10) / 10;
  await page.getByTestId('toolbar-zoom-out').focus();
  await page.keyboard.press('Enter');
  await expect
    .poll(() =>
      page.evaluate(() => (window as unknown as DesktopTestWindow).__canvasContentReport.zoomLevel)
    )
    .toBe(steppedOut);
  await page.getByTestId('toolbar-zoom-in').focus();
  await page.keyboard.press('Enter');
  await expect
    .poll(() =>
      page.evaluate(() => (window as unknown as DesktopTestWindow).__canvasContentReport.zoomLevel)
    )
    .toBe(steppedIn);
  const letters = await captureReveal(page, info, 'indexed-residue-width-handoff');
  const middle = letters.receipt;
  expect(middle.config.showNucleotideLetters).toBe(false);
  expect(middle.cds.presentation.progress).toBe(1);
  expect(middle.cds.presentation.residueAlpha).toBe(1);
  const letterFrame = letters.frame,
    letterDpr = letterFrame.canvas.width / letterFrame.canvas.rect.width,
    letterTop = (middle.cds.presentation.aaY - letterFrame.dom.scrollTop) * letterDpr,
    letterBottom = letterTop + middle.cds.presentation.aaHeight * letterDpr;
  const actualLetters = letterFrame.batches
    .flatMap((b: any) => b.primitives ?? [])
    .filter(
      (p: any) =>
        p.textured &&
        Math.abs(p.color[3] - 0.85) < 0.02 &&
        (p.bounds[1] + p.bounds[3]) / 2 >= letterTop &&
        (p.bounds[1] + p.bounds[3]) / 2 <= letterBottom
    );
  expect(actualLetters.length, 'indexed-width residue glyphs must be submitted').toBeGreaterThan(0);
  await attach(info, 'indexed-letter-geometry', { actualLetters, zoom: middle.zoom });
  await info.attach('indexed-residue-view', {
    body: await page.screenshot(),
    contentType: 'image/png',
  });
  const aminoRect = await page.getByTestId('sequence-canvas-interactive').boundingBox();
  if (!aminoRect) throw Error('Missing interactive amino-acid canvas');
  const residuePoint = {
    x:
      aminoRect.x +
      (middle.row.xOffset ?? 0) +
      middle.config.marginLeft +
      (270400 - middle.row.startPos + 0.5) * middle.config.charWidth,
    y:
      aminoRect.y +
      middle.cds.presentation.aaY +
      middle.cds.presentation.aaHeight / 2 -
      middle.anchor.scrollTop,
  };
  await page.keyboard.down('ControlOrMeta');
  await page.mouse.click(residuePoint.x, residuePoint.y);
  await page.keyboard.up('ControlOrMeta');
  await expect
    .poll(() =>
      page.evaluate(
        () => (window as unknown as DesktopTestWindow).__test.residueSelectionPointerDebug
      )
    )
    .toMatchObject({
      stage: 'toggle',
      result: true,
      snapshotLength: 1,
      codon: { start: 270400, end: 270402, strand: 1 },
    });
  await page.keyboard.down('ControlOrMeta');
  await page.mouse.click(residuePoint.x, residuePoint.y);
  await page.keyboard.up('ControlOrMeta');
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          (window as unknown as DesktopTestWindow).__test.residueSelectionPointerDebug
            ?.snapshotLength
      )
    )
    .toBe(0);

  const gap = await submittedInsN(page, 271000);
  expect(gap.cds.namePills).toHaveLength(1);
  expect(gap.cds.intronPills).toHaveLength(0);
  expect(gap.cds.exonPills).toHaveLength(0);
  const name = gap.cds.namePills[0];
  expect(name.y).toBe(gap.cds.presentation.labelY);
  const gapViewportWidth = await page
    .getByTestId('sequence-scroll-container')
    .evaluate((scrollport) => scrollport.clientWidth);
  expect((gap.row.xOffset ?? 0) + name.x + name.w / 2).toBeCloseTo(
    (gap.config.marginLeft + gapViewportWidth) / 2,
    1
  );
  const neighbor = gap.row.cds.find((cds: any) => cds.name === 'insI1');
  expect(neighbor.presentation.labelY).toBeGreaterThanOrEqual(
    gap.cds.presentation.aaY + gap.cds.presentation.aaHeight
  );
  expect(gap.connections).toHaveLength(1);
  expect(gap.connections[0].source).toBe('amino-acid');
  await hoverRegion(page, gap, 271000, 'Intron 1');
  await attach(info, 'intron-without-region-pill', gap);
  await info.attach('intron-hover-tooltip', {
    body: await page.screenshot(),
    contentType: 'image/png',
  });

  const compactCutoffZoom = (fullDensity / 8) * 100;
  await setCaptureZoom(page, Math.ceil(compactCutoffZoom * 5) / 5);
  const close = await submittedInsN(page, 270400);
  expect(close.cds.presentation.residueAlpha).toBeLessThan(0.001);
  await setCaptureZoom(page, Math.floor(compactCutoffZoom * 5) / 5 - 0.2);
  await expect
    .poll(() => page.getByTestId('sequence-pane-zoom-slider').inputValue().then(Number))
    .toBeLessThan(compactCutoffZoom);
  const compact = await submittedInsN(page, 270400);
  expect(compact.config.lodLevel).toBe('feature');
  expect(compact.cds.presentation.barHeight + compact.cds.presentation.topLineHeight).toBeCloseTo(
    14,
    8
  );
  expect(compact.cds.presentation.colorAlpha).toBe(0);
  await attach(info, 'compact-CDS-presentation', compact);
  await info.attach('compact-CDS-view', {
    body: await page.screenshot(),
    contentType: 'image/png',
  });
  await setCaptureZoom(page, Math.ceil(compactCutoffZoom * 5) / 5 + 0.2);
  await expect
    .poll(() => page.getByTestId('sequence-pane-zoom-slider').inputValue().then(Number))
    .toBeGreaterThan(compactCutoffZoom);
  const back = await submittedInsN(page, 270400);
  expect(back.cds.presentation.progress).toBeGreaterThan(0);
  await attach(info, 'return-above-compact-cutoff', back);
  const before = back.anchor.centerBp;
  await page.getByTestId('sequence-scroll-container').evaluate((element) => {
    element.scrollTop += 120;
    element.dispatchEvent(new Event('scroll'));
  });
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          (window as unknown as DesktopTestWindow).__sequenceViewerDiagnostics.viewportAnchor()
            .centerBp
      )
    )
    .not.toBe(before);
  await expect(page.getByTestId('sequence-render-error')).toHaveCount(0);
  expect(errors).toEqual([]);
});

function assertSnapshotCloseTo(actual: number, expected: number, precision: number) {
  assert.ok(
    Math.abs(actual - expected) < Math.pow(10, -precision) / 2,
    `Captured value ${actual} must match ${expected} to ${precision} decimal places`
  );
}
