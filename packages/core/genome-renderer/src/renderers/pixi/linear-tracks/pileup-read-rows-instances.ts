import { GlProgram } from 'pixi.js';
import type { PileupRecord } from '@waypoint/genome-data';

import { BP_COORDINATE_CHUNK_SIZE } from '../overview/bp-coordinate-packing';
import { ANNOTATION_FRAGMENT_SHADER } from './annotation-track-renderer';

export const PILEUP_READ_ROW_INSTANCE_STRIDE_FLOATS = 6;
export const PILEUP_READ_ROW_INSTANCE_STRIDE_BYTES =
  PILEUP_READ_ROW_INSTANCE_STRIDE_FLOATS * Float32Array.BYTES_PER_ELEMENT;
export const PILEUP_READ_ROW_CORNERS = new Float32Array([0, -1, 1, -1, 1, 1, 0, -1, 1, 1, 0, 1]);

const CUSTOM_CLOCK_BUDGET_CHECK_INTERVAL = 4;
const DEFAULT_CLOCK_BUDGET_CHECK_INTERVAL = 128;
const INV_BP_COORDINATE_CHUNK_SIZE = 1 / BP_COORDINATE_CHUNK_SIZE;
const monotonicNow = (): number => performance.now();

export const PILEUP_READ_ROWS_INSTANCED_VERTEX_SHADER = `
precision highp float;

attribute vec2 aCorner;
attribute vec4 aBpRange;
attribute vec2 aRowMetrics;

uniform float uXScale;
uniform float uXOrigin;
uniform float uBpOriginChunk;
uniform float uBpOriginDelta;
uniform float uY0;
uniform vec2 uViewportSize;
uniform float uSubpixelMinWidthPx;
uniform vec3 uTrackColor;
uniform float uUseTrackColor;
uniform float uYFlip;
uniform vec4 uColor;

varying vec4 vColor;
varying float vSubpixelActualWidth;
varying float vScreenX;
varying float vScreenY;

const float BP_CHUNK_SIZE = ${BP_COORDINATE_CHUNK_SIZE}.0;

void main() {
  float startRel =
    (aBpRange.x - uBpOriginChunk) * BP_CHUNK_SIZE +
    (aBpRange.y - uBpOriginDelta);
  float endRel =
    (aBpRange.z - uBpOriginChunk) * BP_CHUNK_SIZE +
    (aBpRange.w - uBpOriginDelta);
  float x1 = uXScale * startRel + uXOrigin;
  float x2 = uXScale * endRel + uXOrigin;
  float actualWidth = max(0.0, x2 - x1);
  float stableWidth = max(actualWidth, max(0.0, uSubpixelMinWidthPx));
  if (stableWidth > actualWidth) {
    float midX = (x1 + x2) * 0.5;
    x1 = midX - stableWidth * 0.5;
    x2 = midX + stableWidth * 0.5;
  }
  vec2 screen = vec2(mix(x1, x2, aCorner.x), uY0 + aRowMetrics.x + aCorner.y * aRowMetrics.y);
  vec2 viewport = max(uViewportSize, vec2(1.0, 1.0));
  vec2 clip = vec2((screen.x / viewport.x) * 2.0 - 1.0, (1.0 - (screen.y / viewport.y) * 2.0) * uYFlip);
  gl_Position = vec4(clip, 0.0, 1.0);
  vec3 tint = uColor.a > 0.0001 ? uColor.rgb / uColor.a : vec3(1.0);
  vColor = vec4(uTrackColor * tint, uColor.a);
  vSubpixelActualWidth = actualWidth;
  vScreenX = screen.x;
  vScreenY = screen.y;
}
`;

export function pileupReadRowsInstancedGlProgram(): GlProgram {
  return GlProgram.from({
    name: 'pileup-read-rows-instanced',
    vertex: PILEUP_READ_ROWS_INSTANCED_VERTEX_SHADER,
    fragment: ANNOTATION_FRAGMENT_SHADER,
  });
}

export interface PileupReadRowsInstancePool {
  data: Float32Array;
  capacityInstances: number;
}

export function createPileupReadRowsInstancePool(): PileupReadRowsInstancePool {
  return {
    data: new Float32Array(0),
    capacityInstances: 0,
  };
}

export function ensureReadRowsInstancePoolCapacity(
  pool: PileupReadRowsInstancePool,
  instanceCount: number
): boolean {
  if (instanceCount <= pool.capacityInstances) return false;
  const cap = Math.max(instanceCount, Math.ceil(pool.capacityInstances * 1.5), 1);
  pool.data = new Float32Array(cap * PILEUP_READ_ROW_INSTANCE_STRIDE_FLOATS);
  pool.capacityInstances = cap;
  return true;
}

export interface PileupReadRowsInstanceJob {
  readonly records: ReadonlyArray<PileupRecord>;
  readonly laneAssignment: Int32Array;
  readonly laneHeightPx: number;
  readonly halfHeightPx: number;
  readonly includeRecord?: (record: PileupRecord, index: number) => boolean;
  readonly data: Float32Array;
  readonly visibleRecordCount: number;
  recordCursor: number;
  instanceCursor: number;
}

export function beginPileupReadRowsInstanceJob(
  records: ReadonlyArray<PileupRecord>,
  laneAssignment: Int32Array,
  config: {
    readonly laneHeightPx: number;
    readonly includeRecord?: (record: PileupRecord, index: number) => boolean;
  },
  options: {
    readonly pool: PileupReadRowsInstancePool;
    readonly visibleRecordCount: number;
  }
): PileupReadRowsInstanceJob {
  ensureReadRowsInstancePoolCapacity(options.pool, options.visibleRecordCount);
  const laneHeightPx = config.laneHeightPx;
  return {
    records,
    laneAssignment,
    laneHeightPx,
    halfHeightPx: Math.max(0, (laneHeightPx - 1) / 2),
    includeRecord: config.includeRecord,
    data: options.pool.data,
    visibleRecordCount: options.visibleRecordCount,
    recordCursor: 0,
    instanceCursor: 0,
  };
}

export function advancePileupReadRowsInstanceJob(
  job: PileupReadRowsInstanceJob,
  maxRecords: number,
  options?: { workBudgetMs?: number; now?: () => number }
): number {
  const { records, laneAssignment, laneHeightPx, halfHeightPx, includeRecord, data } = job;
  const end = Math.min(records.length, job.recordCursor + Math.max(0, maxRecords));
  const workBudgetMs = options?.workBudgetMs;
  if (workBudgetMs !== undefined && (!Number.isFinite(workBudgetMs) || workBudgetMs <= 0)) {
    throw new TypeError('read rows instance work budget must be finite and positive');
  }
  const customClock = options?.now !== undefined;
  const now = options?.now ?? monotonicNow;
  const startedAt = workBudgetMs === undefined ? 0 : now();
  const laneHalf = laneHeightPx * 0.5;
  let instance = job.instanceCursor;
  let write = instance * PILEUP_READ_ROW_INSTANCE_STRIDE_FLOATS;
  let consumed = 0;
  let nextBudgetCheck =
    workBudgetMs === undefined
      ? 0
      : customClock
        ? CUSTOM_CLOCK_BUDGET_CHECK_INTERVAL
        : Math.max(
            CUSTOM_CLOCK_BUDGET_CHECK_INTERVAL,
            Math.min(DEFAULT_CLOCK_BUDGET_CHECK_INTERVAL, Math.floor(workBudgetMs * 16))
          );

  for (let recIdx = job.recordCursor; recIdx < end; recIdx += 1) {
    if (workBudgetMs !== undefined && consumed >= nextBudgetCheck) {
      const elapsed = now() - startedAt;
      if (elapsed >= workBudgetMs) break;
      if (customClock) {
        nextBudgetCheck = consumed + CUSTOM_CLOCK_BUDGET_CHECK_INTERVAL;
      } else {
        const remaining = workBudgetMs - elapsed;
        const step =
          elapsed > 0 && consumed > 0
            ? Math.max(
                CUSTOM_CLOCK_BUDGET_CHECK_INTERVAL,
                Math.min(
                  DEFAULT_CLOCK_BUDGET_CHECK_INTERVAL,
                  Math.floor((remaining * 0.5) / (elapsed / consumed))
                )
              )
            : DEFAULT_CLOCK_BUDGET_CHECK_INTERVAL;
        nextBudgetCheck = consumed + step;
      }
    }
    consumed += 1;
    const row = laneAssignment[recIdx]!;
    if (row < 0) continue;
    const rec = records[recIdx]!;
    if (includeRecord && !includeRecord(rec, recIdx)) continue;
    const startBp = rec.start;
    const endBp = rec.end;
    const startChunk = Math.floor(startBp * INV_BP_COORDINATE_CHUNK_SIZE);
    const endChunk = Math.floor(endBp * INV_BP_COORDINATE_CHUNK_SIZE);
    data[write++] = startChunk;
    data[write++] = startBp - startChunk * BP_COORDINATE_CHUNK_SIZE;
    data[write++] = endChunk;
    data[write++] = endBp - endChunk * BP_COORDINATE_CHUNK_SIZE;
    data[write++] = row * laneHeightPx + laneHalf;
    data[write++] = halfHeightPx;
    instance += 1;
  }

  job.recordCursor += consumed;
  job.instanceCursor = instance;
  return consumed;
}

export function isPileupReadRowsInstanceJobComplete(job: PileupReadRowsInstanceJob): boolean {
  return job.recordCursor >= job.records.length;
}

export function finishPileupReadRowsInstanceJob(job: PileupReadRowsInstanceJob): {
  visibleRecordCount: number;
  activeVertexCount: number;
} {
  if (!isPileupReadRowsInstanceJobComplete(job)) {
    throw new Error(
      `Cannot finish incomplete read rows instance job: ${job.recordCursor}/${job.records.length}`
    );
  }
  return {
    visibleRecordCount: job.instanceCursor,
    activeVertexCount: job.instanceCursor * 6,
  };
}
