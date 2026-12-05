import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  buildPaintInfo,
  createProbeContext,
  type SequenceExtraLanePaintInfo,
} from '@waypoint/workspace-editor';
import { gcContentLane } from '../lane-plugins';

const HIGH_COLOR = 'rgba(220, 38, 38, 0.85)';
const LOW_COLOR = 'rgba(8, 145, 178, 0.85)';

interface CapturedPolygon {
  fillStyle: string;
  points: { x: number; y: number }[];
}

function drawAndCapture(values: Float32Array, windowSize: number, info: SequenceExtraLanePaintInfo) {
  const lane = gcContentLane({ values, windowSize, height: info.laneHeight });
  const probe = createProbeContext(info.viewportWidth);
  const polygons: CapturedPolygon[] = [];
  let path: { x: number; y: number }[] = [];
  const orig = {
    beginPath: probe.ctx.beginPath.bind(probe.ctx),
    moveTo: probe.ctx.moveTo.bind(probe.ctx),
    lineTo: probe.ctx.lineTo.bind(probe.ctx),
    fill: probe.ctx.fill.bind(probe.ctx),
  };
  probe.ctx.beginPath = () => ((path = []), orig.beginPath());
  probe.ctx.moveTo = (x, y) => (path.push({ x, y }), orig.moveTo(x, y));
  probe.ctx.lineTo = (x, y) => (path.push({ x, y }), orig.lineTo(x, y));
  probe.ctx.fill = () => (polygons.push({ fillStyle: String(probe.ctx.fillStyle), points: [...path] }), orig.fill());
  probe.ctx.save();
  probe.ctx.translate(-info.scrollLeft, 0);
  lane.draw(probe.ctx, info);
  probe.ctx.restore();
  return { probe, polygons };
}

function bandMetrics(laneY: number, laneHeight: number) {
  const padding = Math.min(6, Math.floor(laneHeight / 4));
  const innerY = laneY + padding;
  const innerH = Math.max(2, laneHeight - padding * 2);
  return { innerY, innerH, baselineY: innerY + innerH / 2 };
}

function polygonArea(points: { x: number; y: number }[]): number {
  let acc = 0;
  for (let i = 0; i < points.length; i++) {
    const a = points[i];
    const b = points[(i + 1) % points.length];
    acc += a.x * b.y - b.x * a.y;
  }
  return Math.abs(acc) / 2;
}

const unitValuesArb = fc
  .array(fc.double({ min: 0, max: 1, noNaN: true, noDefaultInfinity: true }), { minLength: 2, maxLength: 200 })
  .map((arr) => new Float32Array(arr));

describe('gcContentLane property invariants', () => {
  it('maintains background, axis, finite bounded coordinates, and monotonic x', () => {
    fc.assert(
      fc.property(
        unitValuesArb,
        fc.double({ min: 0.05, max: 32, noNaN: true, noDefaultInfinity: true }),
        fc.integer({ min: 0, max: 5_000 }),
        fc.integer({ min: 8, max: 1_600 }),
        fc.integer({ min: 0, max: 1_000 }),
        fc.integer({ min: 16, max: 160 }),
        fc.boolean(),
        fc.integer({ min: 1, max: 500 }),
        (values, pxPerBase, scrollLeft, viewportWidth, laneY, laneHeight, isCircular, windowSize) => {
          const info = buildPaintInfo({
            columnCount: values.length, pxPerBase, scrollLeft, viewportWidth, laneY, laneHeight, isCircular,
            ...(isCircular ? { visibleEnd: Math.ceil((scrollLeft + viewportWidth) / pxPerBase) + 1 } : {}),
          });
          const { innerY, innerH, baselineY } = bandMetrics(laneY, laneHeight);
          const { probe, polygons } = drawAndCapture(values, windowSize, info);

          expect(probe.log.find((op) => op.op === 'fillRect')).toEqual({
            op: 'fillRect', x: scrollLeft, y: laneY, w: viewportWidth, h: laneHeight,
          });
          const strokeIdx = probe.log.findIndex((op) => op.op === 'stroke');
          expect(probe.log[strokeIdx - 2]).toEqual({ op: 'moveTo', x: scrollLeft, y: baselineY + 0.5 });
          expect(probe.log[strokeIdx - 1]).toEqual({ op: 'lineTo', x: scrollLeft + viewportWidth, y: baselineY + 0.5 });

          const invalidVertex = probe.log.find(
            (op) =>
              (op.op === 'moveTo' || op.op === 'lineTo') &&
              (!Number.isFinite(op.x) || !Number.isFinite(op.y) ||
                op.x < scrollLeft || op.x > scrollLeft + viewportWidth ||
                op.y < innerY - 1e-6 || op.y > innerY + innerH + 1e-6)
          );
          expect(invalidVertex).toBeUndefined();
          expect(polygons.every((p) => p.points.every((pt, i) => i === 0 || pt.x >= p.points[i - 1].x))).toBe(true);
        }
      ),
      { numRuns: 100 }
    );
  });

  it('separates high-GC and low-GC polygons across the baseline and mirrors extremes', () => {
    fc.assert(
      fc.property(
        unitValuesArb,
        fc.integer({ min: 16, max: 400 }),
        fc.integer({ min: 0, max: 500 }),
        fc.integer({ min: 16, max: 120 }),
        (values, viewportWidth, laneY, laneHeight) => {
          const info = buildPaintInfo({
            columnCount: values.length, pxPerBase: Math.max(1, viewportWidth / values.length),
            scrollLeft: 0, visibleStart: 0, visibleEnd: values.length, viewportWidth, laneY, laneHeight,
          });
          const { baselineY } = bandMetrics(laneY, laneHeight);
          const { polygons } = drawAndCapture(values, 50, info);
          expect(polygons.map((p) => p.fillStyle)).toEqual([HIGH_COLOR, LOW_COLOR]);
          expect(polygons[0].points.every((p) => p.y <= baselineY + 1e-9)).toBe(true);
          expect(polygons[1].points.every((p) => p.y >= baselineY - 1e-9)).toBe(true);

          const ones = drawAndCapture(new Float32Array(values.length).fill(1), 50, info).polygons;
          const zeros = drawAndCapture(new Float32Array(values.length).fill(0), 50, info).polygons;
          const halves = drawAndCapture(new Float32Array(values.length).fill(0.5), 50, info).polygons;
          expect(polygonArea(ones[0].points)).toBeGreaterThan(0);
          expect(polygonArea(ones[1].points)).toBe(0);
          expect(polygonArea(zeros[0].points)).toBe(0);
          expect(polygonArea(zeros[1].points)).toBeGreaterThan(0);
          expect(ones[0].points.every((p, i) => Math.abs((zeros[1].points[i].y - baselineY) - (baselineY - p.y)) < 1e-9)).toBe(true);
          expect(halves.every((poly) => polygonArea(poly.points) === 0 && poly.points.every((p) => Math.abs(p.y - baselineY) < 1e-9))).toBe(true);
        }
      ),
      { numRuns: 60 }
    );
  });

  it('wraps circular views cleanly and guards degenerate inputs while still drawing the label', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 4, max: 120 }),
        fc.integer({ min: 1, max: 500 }),
        fc.integer({ min: 2, max: 200 }),
        fc.integer({ min: 10, max: 300 }),
        (length, windowSize, extraWrap, viewportWidth) => {
          const values = Float32Array.from({ length }, (_, i) => (i % 5) / 4);
          const { innerY, innerH } = bandMetrics(120, 56);
          const circular = drawAndCapture(values, windowSize, buildPaintInfo({
            columnCount: length, pxPerBase: 2, scrollLeft: length * 2,
            visibleStart: length, visibleEnd: length + extraWrap, viewportWidth, laneY: 120, laneHeight: 56, isCircular: true,
          }));
          expect(circular.polygons.every((poly) => poly.points.every((p) =>
            Number.isFinite(p.x) && Number.isFinite(p.y) && p.y >= innerY - 1e-6 && p.y <= innerY + innerH + 1e-6
          ))).toBe(true);

          const label = `GC content · ${windowSize}-bp window`;
          for (const run of [
            drawAndCapture(new Float32Array(0), windowSize, buildPaintInfo({ columnCount: 0, viewportWidth })),
            drawAndCapture(new Float32Array(0), windowSize, buildPaintInfo({ columnCount: length, visibleStart: 0, visibleEnd: length, viewportWidth, isCircular: true })),
            drawAndCapture(values, windowSize, buildPaintInfo({ columnCount: length, visibleStart: 10, visibleEnd: 10, viewportWidth })),
            drawAndCapture(values, windowSize, buildPaintInfo({ columnCount: length, pxPerBase: 0.01, visibleStart: 0, visibleEnd: 1, viewportWidth })),
          ]) {
            expect(run.polygons).toHaveLength(0);
            expect(run.probe.log.some((op) => op.op === 'fillText' && op.text === label)).toBe(true);
          }
        }
      ),
      { numRuns: 50 }
    );
  });

  it('is deterministic and translation-invariant under scrollLeft offsets', () => {
    fc.assert(
      fc.property(
        unitValuesArb,
        fc.double({ min: 0.25, max: 16, noNaN: true, noDefaultInfinity: true }),
        fc.integer({ min: 16, max: 600 }),
        fc.integer({ min: 0, max: 5_000 }),
        fc.integer({ min: 1, max: 10_000 }),
        (values, pxPerBase, viewportWidth, scrollLeft, delta) => {
          const baseInfo = buildPaintInfo({
            columnCount: values.length, pxPerBase, scrollLeft,
            visibleStart: 0, visibleEnd: values.length, viewportWidth, laneY: 200, laneHeight: 56,
          });
          const first = drawAndCapture(values, 100, baseInfo);
          expect(drawAndCapture(values, 100, baseInfo).probe.log).toEqual(first.probe.log);

          const shifted = drawAndCapture(values, 100, { ...baseInfo, scrollLeft: scrollLeft + delta });
          expect(shifted.probe.log).toHaveLength(first.probe.log.length);
          const mismatch = first.probe.log.findIndex((a, i) => {
            const b = shifted.probe.log[i];
            if (b.op !== a.op) return true;
            if ('x' in a && 'x' in b && a.op !== 'translate' && Math.abs((b.x - a.x) - delta) > 1e-9) return true;
            return 'y' in a && 'y' in b && Math.abs(b.y - a.y) > 1e-9;
          });
          expect(mismatch).toBe(-1);
        }
      ),
      { numRuns: 60 }
    );
  });
});
