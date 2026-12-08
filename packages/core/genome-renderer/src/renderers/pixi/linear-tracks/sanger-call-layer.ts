import {
  Buffer as PixiBuffer,
  BufferUsage,
  Color,
  Container,
  Geometry,
  GlProgram,
  Mesh,
  type Renderer,
  Shader,
  State,
} from 'pixi.js';
import { isAlignmentPadding, sequenceReadBaseAt } from '@waypoint/sequence-utils';
import {
  bpCoordinateChunk,
  BP_COORDINATE_CHUNK_SIZE,
  bpCoordinateDelta,
} from '../overview/bp-coordinate-packing';
import {
  alignmentPaddingDash,
  firstVariantRunAfter,
  readCallInk,
  readVariantMark,
  sangerVariants,
  type ReadVariantRun,
} from './read-variant-mark';
import { readColumnProjection } from './sequence-read-camera';
import { destroyLayerShader } from '../shared/pixi-shader-lifecycle';
import {
  createLinearNucleotideGlyphAtlas,
  type LinearNucleotideGlyphAtlas,
} from '../tracks/retained-linear-nucleotide-layer';
import type { SequenceReadTrackData } from './sequence-read-track-renderer';
import type { TrackPaintArgs } from './types';

export function firstBaseAtOrAfter(columns: ReadonlyArray<number>, column: number): number {
  let lo = 0;
  let hi = columns.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (columns[mid] < column) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

type Read = Extract<SequenceReadTrackData, { kind: 'sanger' }>;
type Alignment = Extract<SequenceReadTrackData, { kind: 'alignment' }>;
type Glyph = LinearNucleotideGlyphAtlas['glyphs'] extends ReadonlyMap<string, infer G> ? G : never;
type Metrics = {
  traceTop: number;
  traceHeight: number;
  baseline: number;
  lettersTop: number;
  letterHeight: number;
  letterOpacity: number;
};
const MUTATION = 0,
  GAP_VARIANT = 1,
  COVERAGE = 2,
  QUALITY = 3,
  DIVIDER = 4,
  LETTER = 5,
  GAPS = 6;
const PADDING_TINT = 3;
const STRIDE = 13;
const corners = new Float32Array([0, 0, 0, 1, 1, 1, 0, 0, 1, 1, 1, 0]);
const atlases = new WeakMap<Renderer, { atlas: LinearNucleotideGlyphAtlas; refs: number }>();

function themedInk(role: keyof typeof readCallInk.light) {
  const rgb = (color: number) => new Color(color).toUint8RgbArray().join(',');
  return `mix(vec3(${rgb(readCallInk.light[role])}),vec3(${rgb(readCallInk.dark[role])}),dark)`;
}

const vertex = `
precision highp float;
attribute vec2 aCorner;
attribute vec4 aCall;
attribute vec4 aGlyph;
attribute vec4 aUv;
attribute float aTint;
uniform mat3 uProjectionMatrix, uWorldTransformMatrix, uTransformMatrix;
${readColumnProjection}
uniform vec4 uMetrics;
uniform vec4 uStyle;
uniform vec4 uVariant;
varying vec4 vColor;
varying vec2 vUv;
varying vec4 vRepeat;
varying vec2 vUvRange;
varying float vLetter;
void main() {
  float scale = uCamera.x;
  float x = readColumnX(aCall.xy);
  float kind = aCall.z;
  float value = aCall.w;
  float fontScale = uStyle.x;
  float opacity = uStyle.y;
  float dark = uStyle.z;

  vec2 pos = vec2(x+aCorner.x*scale, mix(uMetrics.x,uMetrics.z+uMetrics.w,aCorner.y));
  vec3 ink = mix(vec3(51,65,85), vec3(226,232,240), dark);
  vRepeat = vec4(0.0);
  vUvRange = aUv.xz;
  vUv = mix(aUv.xy,aUv.zw,aCorner);
  vLetter = step(4.5,kind);
  if (kind < 1.5) {
    float span = value * scale;
    float padding = max(0.0, (uVariant.x - span) * 0.5);
    pos.x = x - padding + aCorner.x * (span + 2.0 * padding);
    pos.y = mix(min(uMetrics.x,uMetrics.z),uVariant.w,aCorner.y);
    vec3 color = kind < 0.5 ? vec3(239,68,68) : vec3(249,115,22);
    vColor = vec4(color/255.0,kind < 0.5 ? uVariant.y : uVariant.z);
  } else if (kind < 2.5) {
    pos = vec2(x + aCorner.x*value*scale, uMetrics.z + aCorner.y - 0.5);
    vColor = vec4(ink/255.0, 0.55 * (1.0-opacity));
  } else if (kind < 3.5) {
    pos.y = uMetrics.z - (1.0-aCorner.y)*max(1.0,(uMetrics.z-uMetrics.y)*value);
    vColor = vec4(mix(vec3(15,23,42), vec3(226,232,240), dark)/255.0,(0.05+0.13*value)*opacity);
  } else if (kind < 4.5) {
    pos = vec2(x+scale-1.0+aCorner.x,mix(uMetrics.y,uMetrics.z,aCorner.y));
    vColor = vec4(vec3(148,163,184)/255.0,0.18*opacity);
  } else {
    vec2 offset = mix(aGlyph.xy,aGlyph.zw,aCorner)*fontScale;
    pos = vec2(x+scale*0.5+offset.x, uMetrics.z+uMetrics.w*0.5+offset.y);
    if (kind > 5.5) {
      pos.x = x + aCorner.x*value*scale;
      vRepeat = vec4(aCorner.x*value, scale, aGlyph.x*fontScale, (aGlyph.z-aGlyph.x)*fontScale);
    }
    vec3 tint = aTint > 1.5 ? ${themedInk('mutation')} : (aTint > 0.5 ? ${themedInk('mixed')} : ink);
    bool padding = aTint == ${PADDING_TINT}.0;
    vColor = vec4((padding ? ${themedInk('padding')} : tint)/255.0, padding ? ${alignmentPaddingDash.opacity}*opacity : opacity);
  }
  gl_Position = vec4((uProjectionMatrix*uWorldTransformMatrix*uTransformMatrix*vec3(pos,1.0)).xy,0.0,1.0);
}
`;
const fragment = `
precision highp float;
uniform sampler2D uGlyphAtlas;
varying vec4 vColor;
varying vec2 vUv;
varying vec4 vRepeat;
varying vec2 vUvRange;
varying float vLetter;
void main() {
  float alpha = vColor.a;
  if (alpha <= 0.0) discard;
  if (vLetter > 0.5) {
    vec2 uv = vUv;
    if (vRepeat.y > 0.0) {
      float t = ((fract(vRepeat.x)-0.5)*vRepeat.y - vRepeat.z) / max(vRepeat.w,0.001);
      if (t < 0.0 || t > 1.0) discard;
      uv.x = mix(vUvRange.x,vUvRange.y,t);
    }
    alpha *= texture2D(uGlyphAtlas,uv).a;
  }
  gl_FragColor = vec4(vColor.rgb * alpha, alpha);
}
`;

interface Mark {
  column: number;
  kind: number;
  value: number;
  glyph?: Glyph;
  tint?: number;
}
function buildMarks(data: Read, atlas: LinearNucleotideGlyphAtlas) {
  const cycle = data.cycleLength;
  const normalize = (x: number) => (cycle ? ((x % cycle) + cycle) % cycle : x);
  const { mutations: mutated, deletions: deleted, runs } = sangerVariants(data);
  const changedColumns = [...mutated].sort((a, b) => a - b);
  const marks: Mark[] = [];
  const mixed: number[] = [];
  const push = (column: number, kind: number, value = 1, glyph?: Glyph, tint?: number) =>
    marks.push({ column, kind, value, glyph, tint });
  for (const run of runs) push(run.start, run.gap ? GAP_VARIANT : MUTATION, run.end - run.start);
  const hyphen = atlas.glyphs.get('-')!;
  const columns = data.baseToColumn;
  const limit = cycle ? columns[0] + cycle : Infinity;
  const padding = data.paddingColumns ?? [];
  let nextPadding = 0;
  function gap(start: number, end: number) {
    let bp = start;
    while (bp < end) {
      while (nextPadding < padding.length && padding[nextPadding] < bp) nextPadding++;
      const column = normalize(bp);
      if (padding[nextPadding] === bp) {
        const boundary = Math.min(end, bp + BP_COORDINATE_CHUNK_SIZE, cycle ? bp + cycle - column : Infinity);
        const first = bp;
        do {
          bp++;
          nextPadding++;
        } while (bp < boundary && padding[nextPadding] === bp);
        push(column, GAPS, bp - first, hyphen, PADDING_TINT);
        continue;
      }
      const run = runs[firstVariantRunAfter(runs, column)];
      const highlighted = run !== undefined && run.start <= column;
      const nextBoundary = highlighted ? run.end : (run?.start ?? Infinity);
      const length = Math.min(
        nextBoundary - column,
        Math.min(end, padding[nextPadding] ?? Infinity) - bp,
        cycle ? cycle - column : Infinity,
        BP_COORDINATE_CHUNK_SIZE
      );
      push(column, GAPS, length, hyphen, highlighted ? 2 : 0);
      bp += length;
    }
  }
  for (let i = 0; i < columns.length; i++) {
    const pos = columns[i];
    if (i && data.gapped) gap(columns[i - 1] + 1, Math.min(pos, limit));
    if (pos >= limit) break;
    const column = normalize(pos);
    const quality = Math.min(1, Math.max(0, (data.quality?.[i] ?? 0) / 40));
    if (quality) push(column, QUALITY, quality);
    push(column, DIVIDER);
    const isMixed = data.mixedCalls?.has(i);
    if (isMixed) mixed.push(column);
    const base = sequenceReadBaseAt(data, i);
    if (base && base.trim()) {
      const glyph = atlas.glyphs.get(base) ?? atlas.glyphs.get('n');
      if (glyph) push(column, LETTER, 1, glyph, mutated.has(column) ? 2 : isMixed ? 1 : 0);
    }
  }
  marks.sort((a, b) => a.kind - b.kind || a.column - b.column);
  return { marks, mixed, changedColumns, deletedColumns: [...deleted].sort((a, b) => a - b) };
}

export class SangerCallLayer {
  readonly container = new Container();
  private readonly atlas: LinearNucleotideGlyphAtlas;
  private readonly buffer = new PixiBuffer({
    data: new Float32Array(STRIDE),
    usage: BufferUsage.VERTEX | BufferUsage.COPY_DST,
  });
  private readonly geometry: Geometry;
  private readonly shader: Shader;
  private readonly mesh: Mesh<Geometry, Shader>;
  private readonly layout = new Float32Array(4);
  private readonly variant = new Float32Array(4);
  private readonly style = new Float32Array(4);
  private last?: Read;
  private alignment?: { data: Alignment; runs: readonly ReadVariantRun[]; start: number; end: number };
  private marks: Mark[] = [];
  private mixed: number[] = [];
  private changedColumns: number[] = [];
  private deletedColumns: number[] = [];
  private columnsByKind: number[][] = [];
  private offsets: number[] = [];
  private builds = 0;
  constructor(
    private readonly renderer: Renderer,
    camera: Float32Array
  ) {
    let shared = atlases.get(renderer);
    if (!shared) {
      shared = { atlas: createLinearNucleotideGlyphAtlas(renderer, true), refs: 0 };
      atlases.set(renderer, shared);
    }
    shared.refs++;
    this.atlas = shared.atlas;
    this.container.label = 'sanger-calls';
    this.container.eventMode = 'none';
    const instance = (offset: number, format: 'float32x4' | 'float32' = 'float32x4') => ({
      buffer: this.buffer,
      format,
      stride: STRIDE * 4,
      offset: offset * 4,
      instance: true,
    });
    this.geometry = new Geometry({
      attributes: {
        aCorner: {
          buffer: new PixiBuffer({ data: corners, usage: BufferUsage.VERTEX }),
          format: 'float32x2',
        },
        aCall: instance(0),
        aGlyph: instance(4),
        aUv: instance(8),
        aTint: instance(12, 'float32'),
      },
      topology: 'triangle-list',
      instanceCount: 0,
    });
    this.shader = new Shader({
      glProgram: GlProgram.from({ name: 'sanger-calls', vertex, fragment }),
      resources: {
        uGlyphAtlas: this.atlas.source,
        callUniforms: {
          uCamera: { value: camera, type: 'vec4<f32>' },
          uMetrics: { value: this.layout, type: 'vec4<f32>' },
          uVariant: { value: this.variant, type: 'vec4<f32>' },
          uStyle: { value: this.style, type: 'vec4<f32>' },
        },
      },
    });
    this.mesh = new Mesh({ geometry: this.geometry, shader: this.shader, state: State.for2d() });
    this.mesh.label = 'sanger-call-quads';
    this.container.addChild(this.mesh);
  }
  paint(args: TrackPaintArgs, data: Read, metrics: Metrics) {
    const prev = this.last;
    if (
      !prev ||
      prev.baseToColumn !== data.baseToColumn ||
      prev.sequence !== data.sequence ||
      prev.quality !== data.quality ||
      prev.mixedCalls !== data.mixedCalls ||
      prev.gapped !== data.gapped ||
      prev.paddingColumns !== data.paddingColumns ||
      prev.cycleLength !== data.cycleLength ||
      prev.mutationColumns !== data.mutationColumns ||
      prev.insertionColumns !== data.insertionColumns ||
      prev.deletionColumns !== data.deletionColumns
    )
      this.rebuild(data);
    this.last = data;
    this.layout.set([metrics.traceTop, metrics.baseline, metrics.lettersTop, metrics.letterHeight]);
    this.style.set([
      args.pathMapper.sequenceFontSize / this.atlas.glyphGeometryFontSizePx,
      metrics.letterOpacity,
      Number(args.theme.mode === 'dark'),
      0,
    ]);
    const mark = readVariantMark(args.pathMapper.pixelsPerBp, metrics.letterOpacity, 'sanger');
    this.variant.set([
      mark.width,
      mark.substitutionAlpha,
      mark.gapAlpha,
      Math.max(metrics.lettersTop + metrics.letterHeight, metrics.traceTop + metrics.traceHeight),
    ]);
    this.geometry.instanceCount =
      metrics.letterOpacity === 0 ? this.offsets[QUALITY] : this.marks.length;
    this.mesh.visible = this.geometry.instanceCount > 0;
  }
  paintAlignment(
    args: TrackPaintArgs,
    data: Alignment,
    runs: readonly ReadVariantRun[],
    baseY: number,
    opacity: number
  ) {
    const length = data.alignedQuery.length;
    const start = Math.max(0, Math.floor(args.viewportBpRange.start));
    const end = Math.min(length, Math.ceil(args.viewportBpRange.end));
    const prev = this.alignment;
    if (
      !prev ||
      prev.data.alignedQuery !== data.alignedQuery ||
      prev.data.alignedReference !== data.alignedReference ||
      prev.data.coveredColumns !== data.coveredColumns ||
      prev.runs !== runs ||
      (opacity > 0 && end > start && (start < prev.start || end > prev.end))
    ) {
      const padding = Math.max(64, end - start);
      const first = opacity > 0 ? Math.max(0, start - padding) : 0;
      const last = opacity > 0 ? Math.min(length, end + padding) : 0;
      const marks: Mark[] = runs.map((run) => ({
        column: run.start,
        kind: run.gap ? GAP_VARIANT : MUTATION,
        value: run.end - run.start,
      }));
      for (const span of data.coveredColumns ?? [{ start: 0, end: length }]) {
        marks.push({ column: span.start, kind: COVERAGE, value: span.end - span.start });
        const start = Math.max(span.start, first);
        let run = firstVariantRunAfter(runs, start);
        for (
          let column = start;
          column < Math.min(span.end, last);
          column++
        ) {
          const base = data.alignedQuery[column];
          const padding = isAlignmentPadding(data.alignedReference[column], base);
          const glyph = this.atlas.glyphs.get(base) ?? this.atlas.glyphs.get('n');
          while (run < runs.length && runs[run].end <= column) run++;
          const changed = run < runs.length && runs[run].start <= column;
          if (glyph) {
            const tint = padding ? PADDING_TINT : changed ? 2 : 0;
            marks.push({ column, kind: LETTER, value: 1, glyph, tint });
          }
        }
      }
      marks.sort((a, b) => a.kind - b.kind || a.column - b.column);
      this.upload({ marks, mixed: [], changedColumns: [], deletedColumns: [] });
      this.alignment = { data, runs, start: first, end: last };
    }
    this.layout.set([baseY - 10, 0, baseY, 0]);
    this.style.set([
      (args.pathMapper.sequenceFontSize ?? 12) / this.atlas.glyphGeometryFontSizePx,
      opacity,
      Number(args.theme.mode === 'dark'),
      0,
    ]);
    const mark = readVariantMark(args.pathMapper.pixelsPerBp, opacity, 'alignment');
    this.variant.set([mark.width, mark.substitutionAlpha, mark.gapAlpha, baseY + 9]);
    this.geometry.instanceCount = opacity === 0 ? this.offsets[QUALITY] : this.marks.length;
    this.mesh.visible = this.geometry.instanceCount > 0;
  }
  private rebuild(data: Read) {
    this.upload(buildMarks(data, this.atlas));
  }
  private upload(built: ReturnType<typeof buildMarks>) {
    this.marks = built.marks;
    this.changedColumns = built.changedColumns;
    this.deletedColumns = built.deletedColumns;
    this.mixed = built.mixed.sort((a, b) => a - b);
    this.columnsByKind = Array.from({ length: GAPS + 1 }, () => []);
    for (const mark of this.marks) this.columnsByKind[mark.kind].push(mark.column);
    let offset = 0;
    this.offsets = this.columnsByKind.map((columns) => {
      const start = offset;
      offset += columns.length;
      return start;
    });
    const packed = new Float32Array(Math.max(1, this.marks.length) * STRIDE);
    const k = this.atlas.glyphCoordinateScale;
    this.marks.forEach(({ column, kind, value, glyph, tint }, i) => {
      const at = i * STRIDE;
      packed.set([bpCoordinateChunk(column), bpCoordinateDelta(column), kind, value], at);
      if (glyph) {
        const widthScale = tint === PADDING_TINT ? k * alignmentPaddingDash.widthScale : k;
        packed.set(
          [
            glyph.localLeft * widthScale,
            glyph.localTop * k,
            glyph.localRight * widthScale,
            glyph.localBottom * k,
            glyph.uvLeft,
            glyph.uvTop,
            glyph.uvRight,
            glyph.uvBottom,
            tint ?? 0,
          ],
          at + 4
        );
      }
    });
    this.buffer.data = packed;
    this.builds++;
  }
  getDiagnostics(args: TrackPaintArgs) {
    const counts = {
      qualityBars: 0,
      baseGlyphs: 0,
      mutationColumns: 0,
      deletionColumns: 0,
      mixedCalls: 0,
      geometryBuildCount: this.builds,
      bufferUploadCount: this.builds,
    };
    if (!this.mesh.visible) return counts;
    const start = Math.max(0, Math.floor(args.viewportBpRange.start)),
      end = Math.min(args.chromosome.length, Math.ceil(args.viewportBpRange.end));
    const count = (columns: number[]) =>
      firstBaseAtOrAfter(columns, end) - firstBaseAtOrAfter(columns, start);
    if (this.style[1] > 0) counts.qualityBars = count(this.columnsByKind[QUALITY]);
    counts.mutationColumns = count(this.changedColumns);
    counts.deletionColumns = count(this.deletedColumns);
    if (this.alignment) {
      for (const kind of [MUTATION, GAP_VARIANT]) {
        for (const mark of this.visibleMarks(kind, start, end)) {
          counts.mutationColumns += Math.max(
            0,
            Math.min(end, mark.column + mark.value) - Math.max(start, mark.column)
          );
        }
      }
    }
    if (this.style[1] > 0) {
      counts.baseGlyphs = count(this.columnsByKind[LETTER]);
      for (const { column, value } of this.visibleMarks(GAPS, start, end)) {
        counts.baseGlyphs += Math.max(0, Math.min(end, column + value) - Math.max(start, column));
      }
    }
    counts.mixedCalls = count(this.mixed);
    return counts;
  }
  private *visibleMarks(kind: number, start: number, end: number) {
    const columns = this.columnsByKind[kind];
    let i = firstBaseAtOrAfter(columns, start);
    if ((kind === GAPS || kind === MUTATION || kind === GAP_VARIANT) && i > 0) i--;
    const offset = this.offsets[kind];
    for (; i < columns.length && columns[i] < end; i++) yield this.marks[offset + i];
  }
  callVisibility(args: TrackPaintArgs) {
    let qualityVisible = false,
      basesVisible = false;
    const leftClip = 0,
      rightClip = args.viewportWidthPx;
    const top = Math.max(
      0,
      (args.contentClipTopPx ?? 0) - args.containerTopPx,
      -args.containerTopPx
    );
    const bottom = Math.min(args.layoutEntry.height, args.viewportHeightPx - args.containerTopPx);
    if (this.mesh.visible && top < bottom && rightClip > 0) {
      const scale = args.pathMapper.pixelsPerBp;
      const lettersTop = this.layout[2],
        center = lettersTop + this.layout[3] / 2;
      const padding = 1 + Math.ceil(args.pathMapper.sequenceFontSize / scale);
      const start = Math.floor(args.viewportBpRange.start) - padding;
      const end = Math.ceil(args.viewportBpRange.end) + padding;
      for (const type of [QUALITY, LETTER, GAPS]) {
        if (
          type === QUALITY
            ? this.style[1] <= 0 || lettersTop <= top || this.layout[1] >= bottom
            : this.style[1] <= 0 || basesVisible
        )
          continue;
        for (const { column, kind, value, glyph } of this.visibleMarks(type, start, end)) {
          const x = args.pathMapper.bpLeftX(column);
          if (kind === QUALITY) {
            if (
              x < rightClip &&
              x + scale > leftClip &&
              lettersTop > top &&
              lettersTop - Math.max(1, (lettersTop - this.layout[1]) * value) < bottom
            )
              qualityVisible = true;
          } else if (glyph && this.style[1] > 0) {
            const k = this.style[0] * this.atlas.glyphCoordinateScale;
            if (center + glyph.localBottom * k <= top || center + glyph.localTop * k >= bottom)
              continue;
            const startX = x + scale / 2 + glyph.localLeft * k;
            const endX = x + scale / 2 + glyph.localRight * k;
            const firstVisible = Math.max(0, Math.floor((leftClip - endX) / scale) + 1);
            if (
              firstVisible < (kind === GAPS ? value : 1) &&
              startX + firstVisible * scale < rightClip
            )
              basesVisible = true;
          }
          if (kind === QUALITY ? qualityVisible : basesVisible) break;
        }
      }
    }
    return { qualityVisible, basesVisible };
  }
  destroy() {
    this.mesh.destroy();
    this.geometry.destroy(true);
    destroyLayerShader(this.shader);
    this.container.destroy();
    const shared = atlases.get(this.renderer)!;
    if (--shared.refs === 0) {
      shared.atlas.dispose();
      atlases.delete(this.renderer);
    }
  }
}
