import {
  Buffer as PixiBuffer,
  BufferUsage,
  Container,
  Geometry,
  GlProgram,
  Mesh,
  Shader,
  State,
} from 'pixi.js';

import type { PileupRecord } from '@waypoint/genome-data';

import {
  LINEAR_SEQUENCE_GLYPH_CONTRACT,
  LINEAR_SEQUENCE_GLYPH_RASTER_SIZE,
} from '../shared/linear-sequence-glyph';
import {
  BP_COORDINATE_CHUNK_SIZE,
  bpCoordinateChunk,
  bpCoordinateDelta,
} from '../overview/bp-coordinate-packing';
import {
  isBinaryPileupRecord,
  resolveBinaryMismatchLength,
} from '../../../engine/sources/alignment-tile-binary';
import { destroyLayerShader } from '../shared/pixi-shader-lifecycle';
import {
  advancePileupReadDifferenceMarksJob,
  beginPileupReadDifferenceMarksJob,
  finishPileupReadDifferenceMarksJob,
  pileupDifferenceColor,
  type PileupReadDifferenceMark,
} from './pileup-read-glyphs';
import type { TrackPaintArgs } from './types';

const CORNERS = new Float32Array([0, 0, 0, 1, 1, 1, 0, 0, 1, 1, 1, 0]);
const INSTANCE_FLOATS = 12;
const INV_BP_COORDINATE_CHUNK_SIZE = 1 / BP_COORDINATE_CHUNK_SIZE;
const CUSTOM_CLOCK_BUDGET_CHECK_ITEMS = 4;
const DEFAULT_CLOCK_BUDGET_CHECK_ITEMS = 128;
const monotonicNow = (): number => performance.now();

export const PILEUP_DIFFERENCE_VERTEX_SHADER = `
precision highp float;
attribute vec2 aCorner;
attribute float aBpChunk;
attribute float aBpDelta;
attribute float aBpLength;
attribute float aTopPx;
attribute float aHeightPx;
attribute float aMinWidthPx;
attribute float aCenterAtStart;
attribute vec4 aColor;
uniform float uXScale;
uniform float uXOrigin;
uniform float uBpOriginChunk;
uniform float uBpOriginDelta;
uniform vec2 uViewportSize;
uniform float uScreenYOrigin;
uniform float uLayerAlpha;
varying vec4 vColor;
const float BP_CHUNK_SIZE = ${BP_COORDINATE_CHUNK_SIZE}.0;
void main() {
  float bpRel =
    (aBpChunk - uBpOriginChunk) * BP_CHUNK_SIZE +
    (aBpDelta - uBpOriginDelta);
  float rawX1 = uXScale * bpRel + uXOrigin;
  float rawX2 = rawX1 + uXScale * aBpLength;
  float rawCenter = mix((rawX1 + rawX2) * 0.5, rawX1, aCenterAtStart);
  float widthPx = max(abs(rawX2 - rawX1), aMinWidthPx);
  float x1 = rawCenter - widthPx * 0.5;
  float x2 = rawCenter + widthPx * 0.5;
  float screenX = mix(x1, x2, aCorner.x);
  float screenY = uScreenYOrigin + aTopPx + aCorner.y * aHeightPx;
  vec2 viewport = max(uViewportSize, vec2(1.0));
  gl_Position = vec4(
    (screenX / viewport.x) * 2.0 - 1.0,
    1.0 - (screenY / viewport.y) * 2.0,
    0.0,
    1.0
  );
  vColor = aColor;
}
`;

export const PILEUP_DIFFERENCE_FRAGMENT_SHADER = `
precision highp float;
varying vec4 vColor;
uniform float uLayerAlpha;
uniform vec3 uDifferenceColor;
void main() {
  float alpha = vColor.a * uLayerAlpha;
  gl_FragColor = vec4(uDifferenceColor * alpha, alpha);
}
`;

function pileupReadDifferenceGlProgram(): GlProgram {
  return GlProgram.from({
    name: 'pileup-instanced-read-differences',
    vertex: PILEUP_DIFFERENCE_VERTEX_SHADER,
    fragment: PILEUP_DIFFERENCE_FRAGMENT_SHADER,
  });
}

interface DifferenceUniforms {
  uXScale: number;
  uXOrigin: number;
  uBpOriginChunk: number;
  uBpOriginDelta: number;
  uViewportSize: Float32Array;
  uScreenYOrigin: number;
  uLayerAlpha: number;
  uDifferenceColor: Float32Array;
}

export interface PileupReadDifferenceLayerPaint {
  readonly records: ReadonlyArray<PileupRecord> | null;
  readonly rows: Int32Array | null;
  readonly rowHeightPx: number;
  readonly readRowsTopPx: number;
  readonly exactRowsVisible: boolean;
  readonly layerAlpha: number;
  readonly args: TrackPaintArgs;
}

interface DifferenceInstancePool {
  data: Float32Array;
  capacity: number;
  revision: number;
}

export interface PileupReadDifferencePreparation {
  readonly records: ReadonlyArray<PileupRecord>;
  readonly rows: Int32Array;
  readonly rowHeightPx: number;
  readonly marksJob: { complete: boolean };
  readonly pool: DifferenceInstancePool;
  readonly revision: number;
  recordCursor: number;
  eventCursor: number;
  instanceCount: number;
  complete: boolean;
  committed: boolean;
}

export interface PileupReadDifferenceLayerDiagnostics {
  readonly glyphContract: typeof LINEAR_SEQUENCE_GLYPH_CONTRACT;
  readonly glyphRasterSize: typeof LINEAR_SEQUENCE_GLYPH_RASTER_SIZE;
  readonly glyphCount: 0;
  readonly markCount: number;
  readonly instanceCount: number;
  readonly bufferCapacity: number;
  readonly bufferGrowCount: number;
  readonly buildCount: number;
  readonly hitTestCandidateCount: number;
  readonly visible: boolean;
  readonly alpha: number;
  readonly screenTopPx: number;
}

function nextCapacity(required: number): number {
  let capacity = 64;
  while (capacity < required) capacity *= 2;
  return capacity;
}

export function pileupReadBodyVerticalGeometry(
  rowTopPx: number,
  rowPitchPx: number
): { topPx: number; heightPx: number } {
  const heightPx = Math.max(0, rowPitchPx - 1);
  return {
    topPx: rowTopPx + (rowPitchPx - heightPx) * 0.5,
    heightPx,
  };
}

export class PileupReadDifferenceLayer {
  private readonly container: Container;
  private readonly cornerBuffer: PixiBuffer;
  private readonly instanceBuffer: PixiBuffer;
  private readonly geometry: Geometry;
  private readonly shader: Shader;
  private readonly mesh: Mesh<Geometry, Shader>;
  private capacity = 0;
  private instanceData: Float32Array = new Float32Array(0);
  private markCount = 0;
  private residentMarks: PileupReadDifferenceMark[] | null = null;
  private rowMarkIndices: Map<number, number[]> | null = null;
  private backPool: DifferenceInstancePool = {
    data: new Float32Array(0),
    capacity: 0,
    revision: 0,
  };
  private recordsRef: ReadonlyArray<PileupRecord> | null = null;
  private rowsRef: Int32Array | null = null;
  private rowHeightPx = 0;
  private readRowsTopPx = 0;
  private bufferGrowCount = 0;
  private buildCount = 0;
  private lastHitTestCandidateCount = 0;
  private lastAlpha = 0;
  private lastScreenTopPx = 0;

  static gpuProgram(): GlProgram {
    return pileupReadDifferenceGlProgram();
  }

  constructor(container: Container) {
    this.container = container;
    this.cornerBuffer = new PixiBuffer({
      data: CORNERS,
      usage: BufferUsage.VERTEX,
      label: 'pileup-read-difference-corners',
      shrinkToFit: false,
    });
    this.instanceBuffer = new PixiBuffer({
      data: this.instanceData,
      usage: BufferUsage.VERTEX | BufferUsage.COPY_DST,
      label: 'pileup-read-difference-instances',
      shrinkToFit: false,
    });
    const instance = (floatOffset: number, format: 'float32' | 'float32x4') => ({
      buffer: this.instanceBuffer,
      format,
      stride: INSTANCE_FLOATS * Float32Array.BYTES_PER_ELEMENT,
      offset: floatOffset * Float32Array.BYTES_PER_ELEMENT,
      instance: true,
    });
    this.geometry = new Geometry({
      attributes: {
        aCorner: { buffer: this.cornerBuffer, format: 'float32x2' },
        aBpChunk: instance(0, 'float32'),
        aBpDelta: instance(1, 'float32'),
        aBpLength: instance(2, 'float32'),
        aTopPx: instance(3, 'float32'),
        aHeightPx: instance(4, 'float32'),
        aMinWidthPx: instance(5, 'float32'),
        aCenterAtStart: instance(6, 'float32'),
        aColor: instance(7, 'float32x4'),
      },
      topology: 'triangle-list',
      instanceCount: 0,
    });
    this.shader = new Shader({
      glProgram: pileupReadDifferenceGlProgram(),
      resources: {
        pileupDifferenceUniforms: {
          uXScale: { value: 1, type: 'f32' },
          uXOrigin: { value: 0, type: 'f32' },
          uBpOriginChunk: { value: 0, type: 'f32' },
          uBpOriginDelta: { value: 0, type: 'f32' },
          uViewportSize: { value: new Float32Array([1, 1]), type: 'vec2<f32>' },
          uScreenYOrigin: { value: 0, type: 'f32' },
          uLayerAlpha: { value: 0, type: 'f32' },
          uDifferenceColor: { value: new Float32Array(3), type: 'vec3<f32>' },
        },
      },
    });
    this.mesh = new Mesh<Geometry, Shader>({
      geometry: this.geometry,
      shader: this.shader,
      state: State.for2d(),
    });
    this.mesh.label = 'pileup-instanced-read-differences';
    this.mesh.eventMode = 'none';
    this.mesh.visible = false;
  }

  beginPreparation(input: {
    readonly records: ReadonlyArray<PileupRecord>;
    readonly rows: Int32Array;
    readonly rowHeightPx: number;
  }): PileupReadDifferencePreparation {
    if (!(Number.isFinite(input.rowHeightPx) && input.rowHeightPx > 0)) {
      throw new TypeError('pileup read-difference row height must be finite and positive');
    }
    const empty = input.records.length === 0 || input.rows.length !== input.records.length;
    return {
      ...input,
      marksJob: { complete: empty },
      pool: this.backPool,
      revision: ++this.backPool.revision,
      recordCursor: 0,
      eventCursor: 0,
      instanceCount: 0,
      complete: empty,
      committed: false,
    };
  }

  advancePreparation(
    preparation: PileupReadDifferencePreparation,
    maxItems: number,
    options?: { workBudgetMs?: number; now?: () => number }
  ): number {
    this.assertCurrentPreparation(preparation);
    const workBudgetMs = options?.workBudgetMs;
    if (workBudgetMs !== undefined && (!Number.isFinite(workBudgetMs) || workBudgetMs <= 0)) {
      throw new TypeError('pileup read-difference work budget must be finite and positive');
    }
    if (preparation.complete || maxItems <= 0) return 0;
    const limit = Math.max(0, Math.floor(maxItems));
    const customClock = options?.now !== undefined;
    const now = options?.now ?? monotonicNow;
    const startedAt = workBudgetMs === undefined ? 0 : now();
    const { records, rows, rowHeightPx, pool } = preparation;
    const totalRecords = records.length;
    const bodyHeight = Math.max(0, rowHeightPx - 1);
    const bodyTopOffset = (rowHeightPx - bodyHeight) * 0.5;
    const delTopOffset = Math.max(0, (rowHeightPx - 1) * 0.5);
    let recordCursor = preparation.recordCursor;
    let eventCursor = preparation.eventCursor;
    let instanceCount = preparation.instanceCount;
    let consumed = 0;
    let nextBudgetCheck =
      workBudgetMs === undefined
        ? 0
        : customClock
          ? CUSTOM_CLOCK_BUDGET_CHECK_ITEMS
          : Math.max(
              CUSTOM_CLOCK_BUDGET_CHECK_ITEMS,
              Math.min(DEFAULT_CLOCK_BUDGET_CHECK_ITEMS, Math.floor(workBudgetMs * 16))
            );

    while (recordCursor < totalRecords && consumed < limit) {
      if (workBudgetMs !== undefined && consumed >= nextBudgetCheck) {
        const elapsed = now() - startedAt;
        if (elapsed >= workBudgetMs) break;
        if (customClock) {
          nextBudgetCheck = consumed + CUSTOM_CLOCK_BUDGET_CHECK_ITEMS;
        } else {
          const remaining = workBudgetMs - elapsed;
          const step =
            elapsed > 0 && consumed > 0
              ? Math.max(
                  CUSTOM_CLOCK_BUDGET_CHECK_ITEMS,
                  Math.min(
                    DEFAULT_CLOCK_BUDGET_CHECK_ITEMS,
                    Math.floor((remaining * 0.5) / (elapsed / consumed))
                  )
                )
              : DEFAULT_CLOCK_BUDGET_CHECK_ITEMS;
          nextBudgetCheck = consumed + step;
        }
      }
      const row = rows[recordCursor]!;
      if (row < 0) {
        recordCursor += 1;
        eventCursor = 0;
        consumed += 1;
        continue;
      }
      const record = records[recordCursor]!;
      if (isBinaryPileupRecord(record) && record._mismatches === null) {
        const payload = record.binaryPayload;
        const mmOffsets = payload.mmOffsets;
        if (!mmOffsets) {
          recordCursor += 1;
          eventCursor = 0;
          consumed += 1;
          continue;
        }
        const bi = record.binaryIndex;
        const mmStart = mmOffsets[bi]!;
        const mmEnd = mmOffsets[bi + 1]!;
        const mmCount = mmEnd - mmStart;
        if (mmCount <= 0) {
          recordCursor += 1;
          eventCursor = 0;
          consumed += 1;
          continue;
        }
        const mmPos = payload.mmPos!;
        const mmPacked = payload.mmPacked!;
        const globalOffset = record.binaryOffset;
        const hasBlockRange = '_localBlockStart' in record;
        const blockStart = hasBlockRange ? record._localBlockStart : 0;
        const blockEnd = hasBlockRange ? record._localBlockEnd : 0;
        const rowTop = row * rowHeightPx;
        while (eventCursor < mmCount && consumed < limit) {
          const m = mmStart + eventCursor;
          eventCursor += 1;
          consumed += 1;
          const localPos = mmPos[m]!;
          if (hasBlockRange && (localPos < blockStart || localPos >= blockEnd)) {
            continue;
          }
          const packed = mmPacked[m]!;
          const kindCode = packed & 0x3;
          const bp = localPos + globalOffset;
          const length = kindCode === 2 ? resolveBinaryMismatchLength(payload, m, packed) : 1;
          this.writePreparedInstanceFields(
            pool,
            instanceCount,
            bp,
            kindCode,
            length,
            rowTop,
            bodyTopOffset,
            bodyHeight,
            delTopOffset
          );
          instanceCount += 1;
        }
        if (eventCursor >= mmCount) {
          recordCursor += 1;
          eventCursor = 0;
        }
        continue;
      }

      const events = record.mismatches;
      if (!events || events.length === 0) {
        recordCursor += 1;
        eventCursor = 0;
        consumed += 1;
        continue;
      }
      const event = events[eventCursor]!;
      const kindCode = event.kind === 'ins' ? 1 : event.kind === 'del' ? 2 : 0;
      const length = Math.max(1, event.length ?? 1);
      this.writePreparedInstanceFields(
        pool,
        instanceCount,
        event.pos,
        kindCode,
        length,
        row * rowHeightPx,
        bodyTopOffset,
        bodyHeight,
        delTopOffset
      );
      instanceCount += 1;
      eventCursor += 1;
      consumed += 1;
      if (eventCursor >= events.length) {
        recordCursor += 1;
        eventCursor = 0;
      }
    }

    preparation.recordCursor = recordCursor;
    preparation.eventCursor = eventCursor;
    preparation.instanceCount = instanceCount;
    const complete = recordCursor >= totalRecords;
    preparation.complete = complete;
    preparation.marksJob.complete = complete;
    return consumed;
  }

  isPreparationComplete(preparation: PileupReadDifferencePreparation): boolean {
    return preparation.complete;
  }

  matches(records: ReadonlyArray<PileupRecord>, rows: Int32Array, rowHeightPx: number): boolean {
    return this.recordsRef === records && this.rowsRef === rows && this.rowHeightPx === rowHeightPx;
  }

  commitPreparation(preparation: PileupReadDifferencePreparation): void {
    this.assertCurrentPreparation(preparation);
    if (!preparation.complete) {
      throw new Error('Cannot finish incomplete pileup read-difference marks');
    }
    const markCount = preparation.instanceCount;
    this.backPool = { data: this.instanceData, capacity: this.capacity, revision: 0 };
    this.instanceData = preparation.pool.data;
    this.capacity = preparation.pool.capacity;
    this.markCount = markCount;
    this.residentMarks = null;
    this.rowMarkIndices = null;
    this.geometry.instanceCount = markCount;
    this.instanceBuffer.setDataWithSize(
      this.instanceData,
      markCount * INSTANCE_FLOATS,
      markCount > 0
    );
    this.recordsRef = preparation.records;
    this.rowsRef = preparation.rows;
    this.rowHeightPx = preparation.rowHeightPx;
    this.lastHitTestCandidateCount = 0;
    preparation.committed = true;
    this.buildCount += 1;
  }

  clear(): void {
    this.backPool.revision += 1;
    if (this.recordsRef !== null || this.rowsRef !== null) {
      this.residentMarks = null;
      this.rowMarkIndices = null;
      this.recordsRef = null;
      this.rowsRef = null;
    }
    this.markCount = 0;
    this.rowHeightPx = 0;
    this.geometry.instanceCount = 0;
    this.mesh.visible = false;
    this.lastAlpha = 0;
    this.lastHitTestCandidateCount = 0;
  }

  paint(input: PileupReadDifferenceLayerPaint): void {
    const { args, records, rows } = input;
    if (
      !input.exactRowsVisible ||
      !records ||
      !rows ||
      rows.length !== records.length ||
      records.length === 0 ||
      input.layerAlpha <= 0 ||
      records !== this.recordsRef ||
      rows !== this.rowsRef
    ) {
      this.mesh.visible = false;
      this.lastAlpha = 0;
      return;
    }

    const viewStart = args.viewportBpRange.start;
    const uniforms = (
      this.shader.resources.pileupDifferenceUniforms as {
        uniforms: DifferenceUniforms;
      }
    ).uniforms;
    uniforms.uXScale = args.pathMapper.pixelsPerBp;
    uniforms.uXOrigin = args.pathMapper.bpLeftX(viewStart);
    uniforms.uBpOriginChunk = bpCoordinateChunk(viewStart);
    uniforms.uBpOriginDelta = bpCoordinateDelta(viewStart);
    uniforms.uViewportSize[0] = args.viewportWidthPx;
    uniforms.uViewportSize[1] = args.viewportHeightPx;
    uniforms.uScreenYOrigin = args.containerTopPx + input.readRowsTopPx;
    uniforms.uDifferenceColor.set(pileupDifferenceColor(args.theme.mode));
    this.readRowsTopPx = input.readRowsTopPx;
    uniforms.uLayerAlpha = Math.min(1, Math.max(0, input.layerAlpha));
    this.lastAlpha = uniforms.uLayerAlpha;
    this.lastScreenTopPx = args.containerTopPx + input.readRowsTopPx;

    this.mesh.visible = this.geometry.instanceCount > 0;
    if (
      this.mesh.visible &&
      this.container.children[this.container.children.length - 1] !== this.mesh
    ) {
      this.container.addChild(this.mesh);
    }
  }

  private ensureHitTestIndex(): void {
    if (this.residentMarks !== null && this.rowMarkIndices !== null) return;
    if (!this.recordsRef || !this.rowsRef || this.markCount === 0) {
      this.residentMarks = [];
      this.rowMarkIndices = new Map();
      return;
    }
    const job = beginPileupReadDifferenceMarksJob({
      records: this.recordsRef,
      rows: this.rowsRef,
    });
    advancePileupReadDifferenceMarksJob(job, Number.POSITIVE_INFINITY);
    this.residentMarks = finishPileupReadDifferenceMarksJob(job);
    this.rowMarkIndices = job.rowMarkIndices;
  }

  hitTest(input: {
    readonly localX: number;
    readonly localY: number;
    readonly pathMapper: TrackPaintArgs['pathMapper'];
  }): PileupReadDifferenceMark | null {
    this.lastHitTestCandidateCount = 0;
    if (!this.mesh.visible || input.pathMapper.pixelsPerBp <= 0) return null;
    const row = Math.floor((input.localY - this.readRowsTopPx) / this.rowHeightPx);
    if (row < 0) return null;
    this.ensureHitTestIndex();
    const indices = this.rowMarkIndices!.get(row);
    if (!indices) return null;
    const residentMarks = this.residentMarks!;
    this.lastHitTestCandidateCount = indices.length;
    let selected: PileupReadDifferenceMark | null = null;
    let selectedIndex = -1;
    for (let index = indices.length - 1; index >= 0; index -= 1) {
      const markIndex = indices[index]!;
      const mark = residentMarks[markIndex]!;
      const x = input.pathMapper.bpLeftX(mark.bp);
      const hit =
        mark.event.kind === 'ins'
          ? Math.abs(input.localX - x) <= 3
          : input.localX >= x &&
            input.localX <= x + Math.max(1, input.pathMapper.pixelsPerBp * mark.length);
      if (
        hit &&
        (selected === null ||
          mark.bp > selected.bp ||
          (mark.bp === selected.bp &&
            (mark.recordIndex > selected.recordIndex ||
              (mark.recordIndex === selected.recordIndex && markIndex > selectedIndex))))
      ) {
        selected = mark;
        selectedIndex = markIndex;
      }
    }
    return selected;
  }

  diagnostics(): PileupReadDifferenceLayerDiagnostics {
    return {
      glyphContract: LINEAR_SEQUENCE_GLYPH_CONTRACT,
      glyphRasterSize: LINEAR_SEQUENCE_GLYPH_RASTER_SIZE,
      glyphCount: 0,
      markCount: this.markCount,
      instanceCount: this.geometry.instanceCount,
      bufferCapacity: this.capacity,
      bufferGrowCount: this.bufferGrowCount,
      buildCount: this.buildCount,
      hitTestCandidateCount: this.lastHitTestCandidateCount,
      visible: this.mesh.visible,
      alpha: this.lastAlpha,
      screenTopPx: this.lastScreenTopPx,
    };
  }

  destroy(): void {
    this.clear();
    if (this.mesh.parent) this.mesh.parent.removeChild(this.mesh);
    this.mesh.destroy();
    this.geometry.destroy(true);
    destroyLayerShader(this.shader);
  }

  private assertCurrentPreparation(preparation: PileupReadDifferencePreparation): void {
    if (
      preparation.committed ||
      preparation.pool !== this.backPool ||
      preparation.revision !== this.backPool.revision
    ) {
      throw new Error('Cannot use an obsolete pileup read-difference preparation');
    }
  }

  private writePreparedInstanceFields(
    pool: DifferenceInstancePool,
    instanceIndex: number,
    bp: number,
    kindCode: number,
    length: number,
    rowTop: number,
    bodyTopOffset: number,
    bodyHeight: number,
    delTopOffset: number
  ): void {
    if (instanceIndex >= pool.capacity) {
      const capacity = nextCapacity(instanceIndex + 1);
      const data = new Float32Array(capacity * INSTANCE_FLOATS);
      data.set(pool.data.subarray(0, instanceIndex * INSTANCE_FLOATS));
      pool.data = data;
      pool.capacity = capacity;
      this.bufferGrowCount += 1;
    }
    const offset = instanceIndex * INSTANCE_FLOATS;
    let bpLength: number;
    let topPx: number;
    let heightPx: number;
    let minWidthPx: number;
    let centerAtStart: number;
    if (kindCode === 1) {
      bpLength = 0;
      topPx = rowTop + bodyTopOffset;
      heightPx = bodyHeight;
      minWidthPx = 2;
      centerAtStart = 1;
    } else if (kindCode === 2) {
      bpLength = length;
      topPx = rowTop + delTopOffset;
      heightPx = 1;
      minWidthPx = 1;
      centerAtStart = 0;
    } else {
      bpLength = 1;
      topPx = rowTop + bodyTopOffset;
      heightPx = bodyHeight;
      minWidthPx = 1;
      centerAtStart = 0;
    }
    const chunk = Math.floor(bp * INV_BP_COORDINATE_CHUNK_SIZE);
    const data = pool.data;
    data[offset] = chunk;
    data[offset + 1] = bp - chunk * BP_COORDINATE_CHUNK_SIZE;
    data[offset + 2] = bpLength;
    data[offset + 3] = topPx;
    data[offset + 4] = heightPx;
    data[offset + 5] = minWidthPx;
    data[offset + 6] = centerAtStart;
    data[offset + 7] = 1;
    data[offset + 8] = 1;
    data[offset + 9] = 1;
    data[offset + 10] = 1;
    data[offset + 11] = 0;
  }
}
