import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  assignFeatureLanes,
  assignFeatureLanesByType,
  featuresOverlap,
  LANE_OFFSET_BASE,
  LANE_OFFSET_STEP,
  laneOffset,
} from './lane-assignment';

const linearFeatureArb = (seqLength: number) =>
  fc
    .tuple(fc.integer({ min: 0, max: seqLength - 1 }), fc.integer({ min: 1, max: seqLength }))
    .filter(([start, end]) => end >= start + 1)
    .map(([start, end]) => ({ start, end }));

const wrappingFeatureArb = (seqLength: number) =>
  fc
    .tuple(fc.integer({ min: 1, max: seqLength - 1 }), fc.integer({ min: 1, max: seqLength - 1 }))
    .filter(([start, end]) => end < start + 1)
    .map(([start, end]) => ({ start, end }));

function coveredBases(feature: { start: number; end: number }, seqLength: number): Set<number> {
  const s = feature.start + 1;
  const e = feature.end;
  const set = new Set<number>();
  if (e >= s) {
    for (let p = s; p <= e; p += 1) set.add(p);
  } else {
    for (let p = s; p <= seqLength; p += 1) set.add(p);
    for (let p = 1; p <= e; p += 1) set.add(p);
  }
  return set;
}

describe('lane-assignment properties', () => {
  it('matches circular set intersection and symmetry in featuresOverlap', () => {
    const pairArb = fc.integer({ min: 6, max: 40 }).chain((seqLength) => {
      const fArb = fc.oneof(linearFeatureArb(seqLength), wrappingFeatureArb(seqLength));
      return fc.record({
        seqLength: fc.constant(seqLength),
        a: fArb,
        b: fArb,
      });
    });

    fc.assert(
      fc.property(pairArb, ({ seqLength, a, b }) => {
        const ab = featuresOverlap(a, b, seqLength);
        const ba = featuresOverlap(b, a, seqLength);
        expect(ab).toBe(ba);

        const setA = coveredBases(a, seqLength);
        const setB = coveredBases(b, seqLength);
        const intersects = [...setA].some((bp) => setB.has(bp));
        expect(ab).toBe(intersects);
      })
    );
  });

  it('produces conflict-free greedy-optimal lane packing with exact dropped conservation', () => {
    const scenarioArb = fc.integer({ min: 10, max: 80 }).chain((seqLength) => {
      const fArb = fc.oneof(
        { weight: 3, arbitrary: linearFeatureArb(seqLength) },
        { weight: 1, arbitrary: wrappingFeatureArb(seqLength) }
      );
      return fc.record({
        seqLength: fc.constant(seqLength),
        features: fc.array(fArb, { maxLength: 30 }),
        maxLanes: fc.option(fc.integer({ min: 0, max: 8 }), { nil: undefined }),
      });
    });

    fc.assert(
      fc.property(scenarioArb, ({ seqLength, features, maxLanes }) => {
        const { laneAssignments, numLanes, droppedCount } = assignFeatureLanes(
          features,
          seqLength,
          maxLanes === undefined ? {} : { maxLanes }
        );

        expect(laneAssignments.size + droppedCount).toBe(features.length);
        if (maxLanes !== undefined) {
          expect(numLanes).toBeLessThanOrEqual(maxLanes);
        }

        const byLane: Array<Array<{ index: number; feature: { start: number; end: number } }>> =
          Array.from({ length: numLanes }, () => []);

        for (let i = 0; i < features.length; i += 1) {
          const lane = laneAssignments.get(i);
          if (lane === undefined) {
            expect(maxLanes).toBeDefined();
            expect(numLanes).toBe(maxLanes);
            for (let l = 0; l < numLanes; l += 1) {
              expect(
                byLane[l].some((prior) => featuresOverlap(features[i], prior.feature, seqLength))
              ).toBe(true);
            }
            continue;
          }
          expect(lane).toBeGreaterThanOrEqual(0);
          expect(lane).toBeLessThan(numLanes);
          for (let earlierLane = 0; earlierLane < lane; earlierLane += 1) {
            expect(
              byLane[earlierLane].some((prior) =>
                featuresOverlap(features[i], prior.feature, seqLength)
              )
            ).toBe(true);
          }
          for (const existing of byLane[lane]) {
            expect(featuresOverlap(features[i], existing.feature, seqLength)).toBe(false);
          }
          byLane[lane].push({ index: i, feature: features[i] });
        }

        for (let l = 0; l < numLanes; l += 1) {
          expect(laneOffset(l)).toBe(LANE_OFFSET_BASE - l * LANE_OFFSET_STEP);
          if (l > 0) expect(laneOffset(l)).toBeLessThan(laneOffset(l - 1));
        }
      })
    );
  });

  it('matches the general packer identically on the sorted-linear fast path', () => {
    const sortedLinearArb = fc.integer({ min: 10, max: 100 }).chain((seqLength) =>
      fc.record({
        seqLength: fc.constant(seqLength),
        features: fc
          .array(linearFeatureArb(seqLength), { minLength: 1, maxLength: 25 })
          .map((list) => [...list].sort((a, b) => a.start - b.start || a.end - b.end)),
        maxLanes: fc.option(fc.integer({ min: 1, max: 6 }), { nil: undefined }),
      })
    );

    fc.assert(
      fc.property(sortedLinearArb, ({ seqLength, features, maxLanes }) => {
        const opts = maxLanes === undefined ? {} : { maxLanes };
        const fast = assignFeatureLanes(features, seqLength, opts);

        const lanes: Array<Array<{ start: number; end: number }>> = [];
        const expected = new Map<number, number>();
        let dropped = 0;
        const cap = maxLanes ?? Number.POSITIVE_INFINITY;
        for (let i = 0; i < features.length; i += 1) {
          let placed = -1;
          for (let l = 0; l < lanes.length; l += 1) {
            if (!lanes[l].some((e) => featuresOverlap(features[i], e, seqLength))) {
              placed = l;
              break;
            }
          }
          if (placed === -1) {
            if (lanes.length >= cap) {
              dropped += 1;
              continue;
            }
            placed = lanes.length;
            lanes.push([]);
          }
          lanes[placed].push(features[i]);
          expected.set(i, placed);
        }

        expect(fast.numLanes).toBe(lanes.length);
        expect(fast.droppedCount).toBe(dropped);
        expect(fast.laneAssignments).toEqual(expected);
      })
    );
  });

  it('keeps type bands strictly disjoint with exact spacer separation and zero intra-lane overlaps in assignFeatureLanesByType', () => {
    const typedScenario = fc.integer({ min: 10, max: 80 }).chain((seqLength) =>
      fc.record({
        seqLength: fc.constant(seqLength),
        features: fc.array(
          linearFeatureArb(seqLength).chain((range) =>
            fc
              .constantFrom('CDS', 'gene', 'promoter', 'terminator')
              .map((type) => ({ ...range, type }))
          ),
          { maxLength: 25 }
        ),
        spacerLanes: fc.integer({ min: 0, max: 3 }),
        maxLanes: fc.option(fc.integer({ min: 1, max: 5 }), { nil: undefined }),
      })
    );

    fc.assert(
      fc.property(typedScenario, ({ seqLength, features, spacerLanes, maxLanes }) => {
        const result = assignFeatureLanesByType(features, seqLength, {
          spacerLanes,
          ...(maxLanes !== undefined ? { maxLanes } : {}),
        });

        expect(result.laneAssignments.size + result.droppedCount).toBe(features.length);
        expect(result.localLaneAssignments.size).toBe(result.laneAssignments.size);

        const bandByType = new Map(result.byType.map((b) => [b.type, b]));
        for (let i = 1; i < result.byType.length; i += 1) {
          const prev = result.byType[i - 1];
          const curr = result.byType[i];
          const expectedStart =
            prev.laneStart + prev.laneCapacity + (prev.laneCapacity > 0 ? spacerLanes : 0);
          expect(curr.laneStart).toBe(expectedStart);
        }

        const globalLanes = new Map<number, Array<{ start: number; end: number; type: string }>>();
        for (let i = 0; i < features.length; i += 1) {
          const globalLane = result.laneAssignments.get(i);
          const localLane = result.localLaneAssignments.get(i);
          if (globalLane === undefined) {
            expect(localLane).toBeUndefined();
            continue;
          }
          const band = bandByType.get(features[i].type)!;
          expect(localLane).toBeDefined();
          expect(globalLane).toBe(band.laneStart + localLane!);
          expect(globalLane).toBeLessThan(result.numLanes);
          const bucket = globalLanes.get(globalLane) ?? [];
          for (const existing of bucket) {
            expect(existing.type).toBe(features[i].type);
            expect(featuresOverlap(features[i], existing, seqLength)).toBe(false);
          }
          bucket.push(features[i]);
          globalLanes.set(globalLane, bucket);
        }
      })
    );
  });
});
