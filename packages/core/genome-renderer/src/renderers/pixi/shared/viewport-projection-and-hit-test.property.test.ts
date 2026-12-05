import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { assignFeatureLanes } from '../../../geometry/lane-assignment';
import {
  clickToSeqPos,
  closestSeqPosOnBackbone,
  getStadiumDimensions,
  seqPosToPointNorm,
} from '../../../geometry/stadium';
import { hitTestIntervalTrack } from '../linear-tracks/interval-hit-test';
import type { TrackHoverArgs } from '../linear-tracks/types';
import {
  bpCenterX,
  bpLeftX,
  bpRightX,
  computeLayoutModel,
} from './layout-model';
import {
  clampLinearViewOffset,
  linearEdgeOverscrollOffset,
  linearGenomeXOffset,
  linearMaxViewOffset,
} from './linear-viewport';
import { LinearPathMapper } from './path-mapper';
import { solveStadiumCamera } from './stadium-camera';

const mod = (value: number, n: number) => ((value % n) + n) % n;

describe('viewport projection, camera, and interval hit-test properties', () => {
  it('maintains a strictly monotonic affine bijection between bp and screen X in LinearPathMapper', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 200, max: 3200 }),
        fc.integer({ min: 120, max: 1200 }),
        fc.double({ min: 0.02, max: 500, noNaN: true }),
        fc.double({ min: 0, max: 1_000_000, noNaN: true }),
        fc.double({ min: -500, max: 5000, noNaN: true }),
        fc.double({ min: 0.001, max: 5000, noNaN: true }),
        (viewportWidth, viewportHeight, bpPerPixel, viewStartBp, deltaBp, stepBp) => {
          const viewEndBp = viewStartBp + viewportWidth * bpPerPixel;
          const model = computeLayoutModel({
            viewportWidth,
            viewportHeight,
            bpPerPixel,
            viewStartBp,
            viewEndBp,
            annotationLanes: 3,
            translationLanes: 1,
            hasSequence: true,
          });
          const mapper = LinearPathMapper.fromModel(model);
          const bp1 = viewStartBp + deltaBp;
          const bp2 = bp1 + stepBp;

          const x1 = mapper.bpLeftX(bp1);
          const x2 = mapper.bpLeftX(bp2);
          expect(x2).toBeGreaterThan(x1);

          const inverted = viewStartBp + (x1 - mapper.bpLeftX(viewStartBp)) / mapper.pixelsPerBp;
          expect(Math.abs(inverted - bp1)).toBeLessThanOrEqual(1e-6 * Math.max(1, Math.abs(bp1)));

          expect(Math.abs(bpCenterX(model, bp1) - (bpLeftX(model, bp1) + bpRightX(model, bp1)) / 2)).toBeLessThanOrEqual(
            1e-6 * Math.max(1, Math.abs(x1))
          );

          const poly = mapper.featurePolygonAt(bp1, bp2, -20, 8);
          expect(poly).toHaveLength(8);
          expect(poly[0]).toBeCloseTo(x1, 6);
          expect(poly[2]).toBeCloseTo(x2, 6);
          expect(poly[5] - poly[1]).toBeCloseTo(16, 6);
        }
      )
    );
  });

  it('clamps linear viewport pan offsets idempotently within overscroll bounds and centers sub-1x zoom', () => {
    fc.assert(
      fc.property(
        fc.double({ min: 0.05, max: 1000, noNaN: true }),
        fc.double({ min: -50, max: 50, noNaN: true }),
        fc.integer({ min: 100, max: 4000 }),
        (zoom, rawOffset, viewportWidth) => {
          const clamped = clampLinearViewOffset(rawOffset, zoom);
          const overscroll = linearEdgeOverscrollOffset(zoom);
          const maxOffset = linearMaxViewOffset(zoom);

          expect(clamped).toBeGreaterThanOrEqual(-overscroll - 1e-12);
          expect(clamped).toBeLessThanOrEqual(maxOffset + overscroll + 1e-12);
          expect(clampLinearViewOffset(clamped, zoom)).toBe(clamped);

          const xOffset = linearGenomeXOffset(viewportWidth, zoom);
          if (zoom < 1) {
            expect(xOffset).toBeCloseTo((viewportWidth - viewportWidth * zoom) / 2, 6);
          } else {
            expect(xOffset).toBe(0);
          }
        }
      )
    );
  });

  it('round-trips stadium backbone projection and preserves camera stage anchoring across morph, zoom, and viewOffset', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 240, max: 1400 }),
        fc.integer({ min: 160, max: 900 }),
        fc.double({ min: 0, max: 1, noNaN: true }),
        fc.integer({ min: 0, max: 30 }),
        fc.integer({ min: 60, max: 5000 }),
        fc.double({ min: 0, max: 1, noNaN: true, maxExcluded: true }),
        fc.integer({ min: 0, max: 4999 }),
        fc.double({ min: 0.5, max: 12, noNaN: true }),
        (width, height, morph, padding, seqLength, viewOffset, rawBp, zoom) => {
          const bp = rawBp % seqLength;
          const dims = getStadiumDimensions(width, height, morph, padding);
          const pt = seqPosToPointNorm(bp, seqLength, viewOffset, dims, padding);
          const recoveredClosest = closestSeqPosOnBackbone(
            pt.x,
            pt.y,
            dims,
            padding,
            seqLength,
            viewOffset
          );
          const circularDist = (a: number, b: number) => {
            const d = mod(a - b, seqLength);
            return Math.min(d, seqLength - d);
          };
          expect(circularDist(recoveredClosest, bp)).toBeLessThanOrEqual(1);

          const clicked = clickToSeqPos(pt.x, pt.y, dims, padding, seqLength, viewOffset, 15);
          expect(clicked).not.toBeNull();
          expect(circularDist(clicked!, bp)).toBeLessThanOrEqual(1);

          const cam = solveStadiumCamera({
            viewportWidth: width,
            viewportHeight: height,
            dims,
            ox: padding,
            oy: padding,
            zoom,
            laneStackBounds: {
              id: 'prop-stack',
              minOffset: -40,
              maxOffset: 30,
              outwardExtent: 40,
              inwardExtent: 30,
            },
          });
          expect(Number.isFinite(cam.stagePosX)).toBe(true);
          expect(Number.isFinite(cam.stagePosY)).toBe(true);
          expect(cam.topWorldX * zoom + cam.stagePosX).toBeCloseTo(width / 2, 6);
          expect(cam.topWorldY * zoom + cam.stagePosY).toBeCloseTo(cam.backboneTargetY, 6);
          if (cam.debug.canHonorHardVisibility) {
            expect(cam.backboneTargetY).toBeGreaterThanOrEqual(
              cam.debug.hardTopVisibleBackboneTargetMin - 1e-6
            );
            expect(cam.backboneTargetY).toBeLessThanOrEqual(
              cam.debug.hardBottomVisibleBackboneTargetMax + 1e-6
            );
          }
        }
      )
    );
  });

  it('agrees between hitTestIntervalTrack and rendered lane geometry bounds for every packed interval and empty gap', () => {
    const scenarioArb = fc
      .record({
        viewStartBp: fc.integer({ min: 0, max: 500 }),
        viewSpanBp: fc.integer({ min: 40, max: 400 }),
        viewportWidth: fc.integer({ min: 200, max: 1200 }),
        rowHeightPx: fc.integer({ min: 8, max: 24 }),
      })
      .chain(({ viewStartBp, viewSpanBp, viewportWidth, rowHeightPx }) =>
        fc.record({
          viewStartBp: fc.constant(viewStartBp),
          viewSpanBp: fc.constant(viewSpanBp),
          viewportWidth: fc.constant(viewportWidth),
          rowHeightPx: fc.constant(rowHeightPx),
          records: fc
            .array(
              fc.record({
                offset: fc.integer({ min: 0, max: viewSpanBp - 4 }),
                width: fc.integer({ min: 2, max: Math.max(2, Math.floor(viewSpanBp / 3)) }),
              }),
              { minLength: 1, maxLength: 20 }
            )
            .map((items) =>
              items.map(({ offset, width }, idx) => ({
                start: viewStartBp + offset,
                end: Math.min(viewStartBp + viewSpanBp, viewStartBp + offset + width),
                name: `rec-${idx}`,
              }))
            ),
        })
      );

    fc.assert(
      fc.property(scenarioArb, ({ viewStartBp, viewSpanBp, viewportWidth, rowHeightPx, records }) => {
        const viewEndBp = viewStartBp + viewSpanBp;
        const bpPerPixel = viewSpanBp / viewportWidth;
        const mapper = new LinearPathMapper({
          viewportWidth,
          viewportHeight: 400,
          bpPerPixel,
          viewStartBp,
          viewEndBp,
          annotationLanes: 1,
          translationLanes: 0,
          hasSequence: false,
        });

        const packed = assignFeatureLanes(records, viewEndBp + 10);
        const lanes = Int16Array.from(records, (_, i) => packed.laneAssignments.get(i) ?? 0);
        const assignment = { lanes, numLanes: packed.numLanes, droppedCount: packed.droppedCount };
        const trackHeight = Math.max(rowHeightPx, packed.numLanes * rowHeightPx);

        const hoverAt = (localX: number, localY: number): TrackHoverArgs => ({
          localX,
          localY,
          viewportWidthPx: viewportWidth,
          pathMapper: mapper,
          viewportBpRange: { start: viewStartBp, end: viewEndBp },
          chromosome: { id: 'chr1', name: 'chr1', length: viewEndBp + 10 },
          layoutEntry: {
            id: 'track-1',
            kind: 'annotation',
            y: 0,
            height: trackHeight,
            visible: true,
          },
        } as unknown as TrackHoverArgs);

        for (let i = 0; i < records.length; i += 1) {
          const rec = records[i];
          const lane = lanes[i];
          const midBp = (rec.start + rec.end) / 2;
          const x = mapper.bpLeftX(midBp);
          const y = (lane + 0.5) * rowHeightPx;
          const hit = hitTestIntervalTrack({
            pointer: hoverAt(x, y),
            records,
            assignment,
            rowHeightPx,
            nameOf: (r) => r.name,
          });
          expect(hit).toEqual({
            kind: 'select-bp-range',
            startBp: rec.start,
            endBp: rec.end,
            chromosomeId: 'chr1',
            name: rec.name,
          });
        }

        expect(
          hitTestIntervalTrack({
            pointer: hoverAt(-1, rowHeightPx / 2),
            records,
            assignment,
            rowHeightPx,
          })
        ).toBeNull();
        expect(
          hitTestIntervalTrack({
            pointer: hoverAt(viewportWidth + 1, rowHeightPx / 2),
            records,
            assignment,
            rowHeightPx,
          })
        ).toBeNull();
        expect(
          hitTestIntervalTrack({
            pointer: hoverAt(viewportWidth / 2, trackHeight + 1),
            records,
            assignment,
            rowHeightPx,
          })
        ).toBeNull();

        const lane0Records = records.filter((_, i) => lanes[i] === 0);
        for (let sample = 0; sample < 8; sample += 1) {
          const bp = viewStartBp + ((sample + 0.5) / 8) * viewSpanBp;
          const insideAny = lane0Records.some((r) => bp >= r.start && bp < r.end);
          const hit = hitTestIntervalTrack({
            pointer: hoverAt(mapper.bpLeftX(bp), 0.5 * rowHeightPx),
            records,
            assignment,
            rowHeightPx,
          });
          expect(hit !== null).toBe(insideAny);
        }
      })
    );
  });

  it('selects the narrowest covering interval when multiple records share a lane', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 0, max: 200 }),
        fc.integer({ min: 10, max: 100 }),
        fc.integer({ min: 2, max: 8 }),
        (base, outerSpan, innerSpan) => {
          const innerStart = base + Math.floor((outerSpan - innerSpan) / 2);
          const innerEnd = innerStart + innerSpan;
          const records = [
            { start: base, end: base + outerSpan, name: 'outer' },
            { start: innerStart, end: innerEnd, name: 'inner' },
          ];
          const viewSpan = outerSpan + 20;
          const viewStart = base;
          const mapper = new LinearPathMapper({
            viewportWidth: 400,
            viewportHeight: 200,
            bpPerPixel: viewSpan / 400,
            viewStartBp: viewStart,
            viewEndBp: viewStart + viewSpan,
            annotationLanes: 1,
            translationLanes: 0,
            hasSequence: false,
          });
          const midX = mapper.bpLeftX((innerStart + innerEnd) / 2);
          const hit = hitTestIntervalTrack({
            pointer: {
              localX: midX,
              localY: 8,
              viewportWidthPx: 400,
              pathMapper: mapper,
              viewportBpRange: { start: viewStart, end: viewStart + viewSpan },
              chromosome: { id: 'chr1', name: 'chr1', length: viewStart + viewSpan },
              layoutEntry: { id: 't', kind: 'annotation', y: 0, height: 16, visible: true },
            } as unknown as TrackHoverArgs,
            records,
            assignment: { lanes: Int16Array.from([0, 0]), numLanes: 1, droppedCount: 0 },
            rowHeightPx: 16,
            nameOf: (r) => r.name,
          });
          expect(hit).toMatchObject({
            kind: 'select-bp-range',
            startBp: innerStart,
            endBp: innerEnd,
            name: 'inner',
          });
        }
      )
    );
  });
});
