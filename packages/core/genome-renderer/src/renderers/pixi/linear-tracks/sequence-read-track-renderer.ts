import { Container, Graphics, RendererType, Sprite, Text, Texture, type Renderer } from 'pixi.js';
import { readTrackDetailProgress } from '@waypoint/sequence-utils/rendering';
import { alignmentPaddingDash, firstVariantRunAfter, readCallInk, readVariantMark, readVariantRuns, sangerVariants, type ReadVariantRun } from './read-variant-mark';
import { updateReadCamera } from './sequence-read-camera';
import { SangerWaveformMesh, sangerStroke } from './sanger-waveform-mesh';
import { firstBaseAtOrAfter, SangerCallLayer } from './sanger-call-layer';
import {
  configureLinearSequenceGlyph,
  createLinearSequenceGlyph,
  createLinearSequenceGlyphStyles,
} from '../shared/linear-sequence-glyph';
import type { BUILTIN_TRACK_TYPES } from '../../../tracks/builtins';
import { IUPAC_EXPANSION, isAlignmentPadding, sequenceReadBaseAt, type TraceData } from '@waypoint/sequence-utils';
import type {
  PixiLinearTrackRenderer,
  TrackHitResult,
  TrackHoverArgs,
  TrackMountArgs,
  TrackPaintArgs,
} from './types';

import {
  SampleAnnotationLayer,
  measureSampleAnnotationLayout,
  type SampleAnnotationPresentation,
} from './sample-annotation-band';

export const SEQUENCE_READ_TRACK_TYPE = 'sequence-read';

export type SequenceReadTrackData = SampleAnnotationPresentation &
  (
    | {
        readonly kind: 'alignment';
        readonly isConsensus?: boolean;
        readonly label: string;
        readonly alignedReference: string;
        readonly alignedQuery: string;
        readonly uncertainLengthColumns?: ReadonlySet<number>;
        readonly variantCoveredColumns?: readonly { start: number; end: number }[];
        readonly coveredColumns?: readonly { start: number; end: number }[];
      }
    | {
        readonly kind: 'sanger';
        readonly gapped?: boolean;
        readonly label: string;
        readonly trace: TraceData;
        readonly gain?: number;
        readonly mixedCalls?: ReadonlyMap<number, string>;
        readonly sequence: string;
        readonly quality?: ReadonlyArray<number>;
        readonly baseToColumn: ReadonlyArray<number>;
        readonly mutationColumns: ReadonlyArray<number>;
        readonly insertionColumns?: ReadonlyArray<number>;
        readonly paddingColumns?: ReadonlyArray<number>;
        readonly deletionColumns: ReadonlyArray<number>;
        readonly cycleLength?: number;
      }
  );

export interface SequenceReadPaintReceipt {
  readonly paintCount: number;
  readonly traceVisible: boolean;
  readonly qualityVisible: boolean;
  readonly basesVisible: boolean;
}

interface ReadTrackDiagnostics {
  readonly kind: 'alignment' | 'sanger' | null;
  readonly paintCount: number;
  readonly gain: number;
  readonly mixedCalls: number;
  readonly channelStrokes: number;
  readonly curveSegments: number;
  readonly qualityBars: number;
  readonly baseGlyphs: number;
  readonly mutationColumns: number;
  readonly deletionColumns: number;
  readonly visibleStart: number;
  readonly visibleEnd: number;
}

interface MountedState {
  readonly container: Container;
  readonly background: Graphics;
  readonly marks: Graphics;
  readonly curves: Graphics;
  annotations?: SampleAnnotationLayer;
  consensusWash?: Sprite;
  readonly label: Text | null;
  readonly glyphStyle: Text['style'];
  readonly glyphs: Map<string, { texts: Text[]; used: number }>;
  gpu?: {
    renderer: Renderer;
    camera: Float32Array;
    calls: SangerCallLayer;
    waveform: SangerWaveformMesh;
    frame?: TrackPaintArgs<SequenceReadTrackData>;
  };
  alignmentGpu?: {
    renderer: Renderer;
    camera: Float32Array;
    calls: SangerCallLayer;
    frame: TrackPaintArgs;
  };
  backgroundKey?: {
    width: number;
    height: number;
    dark: boolean;
    alignment: boolean;
    baseline: number;
  };
  diagnostics: ReadTrackDiagnostics;
  painted: {
    readonly data: Extract<SequenceReadTrackData, { kind: 'sanger' }>;
    readonly receipt: SequenceReadPaintReceipt;
  } | null;
}

interface ReadPaintVisibility {
  traceVisible: boolean;
  qualityVisible: boolean;
  basesVisible: boolean;
}

const CHANNELS = ['A', 'C', 'G', 'T'] as const;
const CHANNEL_COLORS = { A: 0x22c55e, C: 0x3b82f6, G: 0x0f172a, T: 0xef4444 };

function visibleColumns(args: TrackPaintArgs, length: number): { start: number; end: number } {
  return {
    start: Math.max(0, Math.floor(args.viewportBpRange.start)),
    end: Math.min(length, Math.ceil(args.viewportBpRange.end)),
  };
}

function virtualColumn(
  column: number,
  columns: ReadonlyArray<number>,
  cycleLength?: number
): number | null {
  if (columns.length === 0) return null;
  const first = columns[0];
  const last = columns[columns.length - 1];
  if (!cycleLength) return column >= first && column <= last ? column : null;
  const turn = Math.ceil((first - column) / cycleLength);
  const candidate = column + turn * cycleLength;
  return candidate <= last ? candidate : null;
}

function calledBaseIndex(columns: ReadonlyArray<number>, column: number): number {
  const index = firstBaseAtOrAfter(columns, column);
  return columns[index] === column ? index : -1;
}

function sampleAmplitude(samples: ReadonlyArray<number>, index: number): number {
  const left = Math.max(0, Math.min(samples.length - 1, Math.floor(index)));
  const right = Math.min(samples.length - 1, left + 1);
  const fraction = Math.max(0, Math.min(1, index - left));
  return Math.abs(samples[left] ?? 0) * (1 - fraction) + Math.abs(samples[right] ?? 0) * fraction;
}

function readLetterOpacity(args: TrackPaintArgs): number {
  if (args.pathMapper.sequenceVisible === false) return 0;
  return (
    args.pathMapper.sequenceOpacity ??
    readTrackDetailProgress(args.pathMapper.pixelsPerBp, args.viewportWidthPx)
  );
}

type Alignment = Extract<SequenceReadTrackData, { kind: 'alignment' }>;
const alignmentChanges = new WeakMap<Alignment, ReadVariantRun[]>();
function changedAlignmentRuns(data: Alignment) {
  const cached = alignmentChanges.get(data);
  if (cached) return cached;
  const changes: number[] = [];
  const gaps: number[] = [];
  const reference = data.alignedReference.toUpperCase();
  const query = data.alignedQuery.toUpperCase();
  const length = Math.min(reference.length, query.length);
  for (const span of data.variantCoveredColumns ?? data.coveredColumns ?? [{ start: 0, end: length }]) {
    let start = Math.max(span.start, 0);
    let end = Math.min(span.end, length);
    if (!data.variantCoveredColumns) {
      while (start < end && (reference[start] === '-' || query[start] === '-')) start++;
      while (end > start && (reference[end - 1] === '-' || query[end - 1] === '-')) end--;
    }
    for (let col = start; col < end; col++) {
      const base = query[col];
      const ref = reference[col];
      if (base === ref || data.uncertainLengthColumns?.has(col)) continue;
      if (base !== '-' && ref !== '-') {
        const called = IUPAC_EXPANSION[base];
        const expected = IUPAC_EXPANSION[ref];
        if (!called || !expected || Array.from(called).some((symbol) => expected.includes(symbol)))
          continue;
      }
      if (base === '-' || ref === '-') gaps.push(col);
      else changes.push(col);
    }
  }
  const runs = readVariantRuns(changes, gaps);
  alignmentChanges.set(data, runs);
  return runs;
}

function paintVariantRuns(
  graphics: Graphics,
  runs: readonly ReadVariantRun[],
  args: TrackPaintArgs,
  bounds: { start: number; end: number },
  top: number,
  bottom: number,
  mark: ReturnType<typeof readVariantMark>
) {
  const low = firstVariantRunAfter(runs, bounds.start);
  const scale = args.pathMapper.pixelsPerBp;
  let count = 0;
  for (let i = low; i < runs.length && runs[i].start < bounds.end; i++) {
    const run = runs[i];
    const start = Math.max(run.start, bounds.start);
    const end = Math.min(run.end, bounds.end);
    const width = (end - start) * scale;
    const minPadding = Math.max(0, (mark.width - (run.end - run.start) * scale) / 2);
    const leftPadding = start === run.start ? minPadding : 0;
    const rightPadding = end === run.end ? minPadding : 0;
    graphics
      .rect(
        args.pathMapper.bpLeftX(start) - leftPadding,
        top,
        width + leftPadding + rightPadding,
        bottom - top
      )
      .fill({
        color: run.gap ? 0xf97316 : 0xef4444,
        alpha: run.gap ? mark.gapAlpha : mark.substitutionAlpha,
      });
    count += end - start;
  }
  return count;
}

function drawBase(
  state: MountedState,
  args: TrackPaintArgs,
  value: string,
  x: number,
  y: number,
  tint: number,
  opacity: number,
  padding = false
): Text {
  let pool = state.glyphs.get(value);
  if (!pool) {
    pool = { texts: [], used: 0 };
    state.glyphs.set(value, pool);
  }
  const index = pool.used++;
  const glyph = (pool.texts[index] ??= createLinearSequenceGlyph(
    state.glyphStyle,
    state.container
  ));
  configureLinearSequenceGlyph(glyph, {
    text: value,
    style: state.glyphStyle,
    tint: padding ? readCallInk[args.theme.mode].padding : tint,
    displayFontSize: args.pathMapper.sequenceFontSize ?? 12,
    preserveCase: true,
    x,
    y,
  });
  if (padding) glyph.scale.x *= alignmentPaddingDash.widthScale;
  glyph.alpha = padding ? opacity * alignmentPaddingDash.opacity : opacity;
  return glyph;
}

function primitiveIntersectsViewport(
  args: TrackPaintArgs,
  x: number,
  y: number,
  width: number,
  height: number
): boolean {
  const top = Math.max(0, args.contentClipTopPx ?? 0, args.containerTopPx);
  const bottom = Math.min(args.viewportHeightPx, args.containerTopPx + args.layoutEntry.height);
  const absoluteY = args.containerTopPx + y;
  return (
    width > 0 &&
    height > 0 &&
    x < args.viewportWidthPx &&
    x + width > 0 &&
    absoluteY < bottom &&
    absoluteY + height > top
  );
}

function sangerLayout(args: TrackPaintArgs, hasCaption: boolean) {
  const height = args.layoutEntry.height;
  const letterHeight = Math.max(14, args.pathMapper.rowHeight ?? 14);
  if (hasCaption) {
    const traceTop = 58;
    return {
      traceTop,
      letterHeight,
      qualityHeight: 22,
      lettersTop: 30,
      baseline: 8,
      traceHeight: Math.max(0, height - traceTop - 8),
    };
  }
  const traceTop = 2;
  const qualityHeight = 22 * readLetterOpacity(args);
  const lettersTop = height - Math.min(4, Math.floor(height * 0.03)) - letterHeight;
  const baseline = lettersTop - qualityHeight;
  const traceHeight = Math.max(0, baseline - traceTop - 1);
  return { traceTop, letterHeight, qualityHeight, lettersTop, baseline, traceHeight };
}

function removeGpuRead(state: MountedState) {
  if (!state.gpu) return;
  state.gpu.waveform.destroy();
  state.gpu.calls.destroy();
  state.gpu = undefined;
}

export class PixiSequenceReadTrackRenderer implements PixiLinearTrackRenderer<SequenceReadTrackData> {
  readonly selectsNucleotides = true;
  readonly measureSampleAnnotationLayout = measureSampleAnnotationLayout;

  constructor(
    readonly type:
      | typeof SEQUENCE_READ_TRACK_TYPE
      | typeof BUILTIN_TRACK_TYPES.chromatogram = SEQUENCE_READ_TRACK_TYPE,
    private readonly labelPlacement: 'canvas' | 'gutter' = 'canvas'
  ) {}
  private readonly states = new WeakMap<Container, MountedState>();

  mount(_args: TrackMountArgs): Container {
    const container = new Container();
    const background = new Graphics();
    const marks = new Graphics();
    const curves = new Graphics();
    const label =
      this.labelPlacement === 'canvas'
        ? new Text({
            text: '',
            style: { fontFamily: 'ui-monospace, Menlo, monospace', fontSize: 11, fill: 0xffffff },
          })
        : null;
    container.addChild(background, marks, curves);
    if (label) {
      label.position.set(8, 3);
      container.addChild(label);
    }
    this.states.set(container, {
      container,
      background,
      marks,
      curves,
      label,
      glyphStyle: createLinearSequenceGlyphStyles().primary,
      glyphs: new Map(),
      painted: null,
      diagnostics: {
        kind: null,
        gain: 1,
        mixedCalls: 0,
        paintCount: 0,
        channelStrokes: 0,
        curveSegments: 0,
        qualityBars: 0,
        baseGlyphs: 0,
        mutationColumns: 0,
        deletionColumns: 0,
        visibleStart: 0,
        visibleEnd: 0,
      },
    });
    return container;
  }

  paint(args: TrackPaintArgs<SequenceReadTrackData>): void {
    const state = this.states.get(args.container);
    if (!state) return;
    state.painted = null;
    if (state.annotations) state.annotations.container.visible = false;
    const { background, marks, curves } = state;
    const data = args.data;
    const mutedConsensus =
      data?.kind === 'alignment' && data.isConsensus && args.presentation?.consensusEmphasis === 'muted';
    if (!mutedConsensus && state.consensusWash) state.consensusWash.visible = false;
    if (state.alignmentGpu && (data?.kind !== 'alignment' || state.alignmentGpu.renderer !== args.renderer)) {
      state.alignmentGpu.calls.destroy();
      state.alignmentGpu = undefined;
    }
    const useGpu = data?.kind === 'sanger' && args.renderer?.type === RendererType.WEBGL;
    if (!useGpu || state.gpu?.renderer !== args.renderer) removeGpuRead(state);
    if (!useGpu || !state.gpu) {
      marks.clear();
      curves.clear();
      for (const pool of state.glyphs.values()) {
        pool.used = 0;
        if (useGpu) for (const text of pool.texts) text.visible = false;
      }
    }
    if (state.label)
      state.label.visible = Boolean(data) && !(data?.kind === 'alignment' && data.isConsensus);
    if (!data) {
      background.clear();
      state.backgroundKey = undefined;
      for (const pool of state.glyphs.values())
        for (const label of pool.texts) label.visible = false;
      return;
    }

    const width = args.viewportWidthPx;
    const height = args.layoutEntry.height;
    const annotationFrame = args.sampleAnnotationFrame;
    if (annotationFrame) {
      const bodyHeight = Math.max(0, height - annotationFrame.height);
      state.annotations ??= new SampleAnnotationLayer(state.container);
      state.annotations.paint(args, data, bodyHeight, annotationFrame);
      args = { ...args, layoutEntry: { ...args.layoutEntry, height: bodyHeight } };
    }
    const dark = args.theme.mode === 'dark';
    const alignmentBackground = dark ? 0x17212f : 0xf8fafc;
    const ink = dark ? 0xe2e8f0 : 0x334155;
    const muted = dark ? 0x94a3b8 : 0x64748b;
    const bounds = visibleColumns(
      args,
      data.kind === 'alignment' ? data.alignedQuery.length : args.chromosome.length
    );
    const metrics = useGpu ? sangerLayout(args, Boolean(state.label)) : undefined;
    const baseline = metrics && metrics.traceHeight > 0 ? metrics.baseline : -1;
    const alignment = data.kind === 'alignment';
    const key = state.backgroundKey;
    if (
      args.selectionSegments?.length ||
      !key ||
      key.dark !== dark ||
      key.width !== width ||
      key.height !== height ||
      key.alignment !== alignment ||
      key.baseline !== baseline
    ) {
      background.clear();
      if (data.kind === 'alignment') {
        background.rect(0, 0, width, height).fill({ color: alignmentBackground });
      }
      for (const [start, end] of args.selectionSegments ?? []) {
        const left = Math.max(0, args.pathMapper.bpLeftX(start));
        const right = Math.min(width, args.pathMapper.bpLeftX(end));
        if (right > left)
          background.rect(left, 0, right - left, height).fill(
            args.selectionPreview
              ? args.theme.selectionPreviewFill
              : {
                  color: args.theme.selectionFill,
                  alpha: args.theme.selectionFillAlpha,
                }
          );
      }
      background.rect(0, height - 1, width, 1).fill({ color: dark ? 0x334155 : 0xe2e8f0 });
      if (baseline >= 0)
        background.rect(0, baseline, width, 1).fill({ color: 0x64748b, alpha: 0.25 });
      state.backgroundKey = args.selectionSegments?.length
        ? undefined
        : { width, height, dark, alignment, baseline };
    }
    if (state.label) {
      state.label.text = data.label;
      state.label.tint = muted;
    }

    if (useGpu && metrics && data.kind === 'sanger') {
      if (!state.gpu) {
        const camera = new Float32Array(4);
        const calls = new SangerCallLayer(args.renderer, camera);
        const waveform = new SangerWaveformMesh(camera);
        state.container.addChildAt(calls.container, 1);
        state.container.addChildAt(waveform.container, 2);
        state.gpu = { calls, waveform, camera, renderer: args.renderer };
      }
      const gpu = state.gpu;
      gpu.frame = undefined;
      updateReadCamera(gpu.camera, args);
      gpu.calls.paint(args, data, { ...metrics, letterOpacity: readLetterOpacity(args) });
      gpu.waveform.update(data, args, metrics.traceTop, metrics.traceHeight);
      state.diagnostics = {
        ...state.diagnostics,
        kind: 'sanger',
        gain: data.gain ?? 1,
        visibleStart: bounds.start,
        visibleEnd: bounds.end,
        paintCount: state.diagnostics.paintCount + 1,
      };
      if (
        state.container.visible &&
        !args.layoutEntry.hidden &&
        width > 0 &&
        height > 0 &&
        args.containerTopPx < args.viewportHeightPx &&
        args.containerTopPx + height > 0
      )
        gpu.frame = args;
      return;
    }
    const counts = {
      gain: data.kind === 'sanger' ? (data.gain ?? 1) : 1,
      mixedCalls: 0,
      channelStrokes: 0,
      curveSegments: 0,
      qualityBars: 0,
      baseGlyphs: 0,
      mutationColumns: 0,
      deletionColumns: 0,
    };
    const visibility: ReadPaintVisibility = {
      traceVisible: false,
      qualityVisible: false,
      basesVisible: false,
    };
    if (data.kind === 'alignment') {
      this.paintAlignment(args, state, data, bounds, ink, counts);
      if (mutedConsensus) {
        if (!state.consensusWash) {
          state.consensusWash = new Sprite({
            texture: Texture.WHITE,
            label: 'muted-consensus',
            eventMode: 'none',
            alpha: 0.55,
          });
        }
        const wash = state.consensusWash;
        wash.tint = alignmentBackground;
        wash.width = width;
        wash.height = height;
        wash.visible = true;
        if (state.container.children.at(-1) !== wash) state.container.addChild(wash);
      }
    } else {
      this.paintSanger(args, state, data, bounds, ink, counts, visibility);
    }
    for (const pool of state.glyphs.values()) {
      for (let i = pool.used; i < pool.texts.length; i++) pool.texts[i].visible = false;
    }
    state.diagnostics = {
      kind: data.kind,
      paintCount: state.diagnostics.paintCount + 1,
      ...counts,
      visibleStart: bounds.start,
      visibleEnd: bounds.end,
    };
    if (
      data.kind === 'sanger' &&
      args.container.visible &&
      !args.layoutEntry.hidden &&
      width > 0 &&
      height > 0 &&
      args.containerTopPx < args.viewportHeightPx &&
      args.containerTopPx + height > 0
    ) {
      state.painted = {
        data,
        receipt: {
          paintCount: state.diagnostics.paintCount,
          ...visibility,
        },
      };
    }
  }

  private paintAlignment(
    args: TrackPaintArgs<SequenceReadTrackData>,
    state: MountedState,
    data: Extract<SequenceReadTrackData, { kind: 'alignment' }>,
    bounds: { start: number; end: number },
    ink: number,
    counts: { baseGlyphs: number; mutationColumns: number }
  ): void {
    const pixelsPerBase = args.pathMapper.pixelsPerBp;
    const baseY = state.label?.visible ? 29 : args.layoutEntry.height / 2;
    const letterOpacity = readLetterOpacity(args);
    if (args.renderer?.type === RendererType.WEBGL) {
      if (!state.alignmentGpu) {
        const camera = new Float32Array(4);
        const calls = new SangerCallLayer(args.renderer, camera);
        state.container.addChildAt(calls.container, 1);
        state.alignmentGpu = { calls, camera, renderer: args.renderer, frame: args };
      }
      const gpu = state.alignmentGpu;
      gpu.frame = args;
      updateReadCamera(gpu.camera, args);
      gpu.calls.paintAlignment(args, data, changedAlignmentRuns(data), baseY, letterOpacity);
      return;
    }
    const mark = readVariantMark(pixelsPerBase, letterOpacity, 'alignment');
    const runs = changedAlignmentRuns(data);
    counts.mutationColumns += paintVariantRuns(
      state.marks, runs, args, bounds, baseY - 10, baseY + 9, mark
    );
    const spans = data.coveredColumns ?? [bounds];
    for (const span of spans) {
      const start = Math.max(span.start, bounds.start);
      const end = Math.min(span.end, bounds.end);
      if (start >= end) continue;
      if (letterOpacity < 1) {
        const left = Math.max(0, args.pathMapper.bpLeftX(start));
        const right = Math.min(args.viewportWidthPx, args.pathMapper.bpLeftX(end));
        if (right > left)
          state.marks
            .moveTo(left, baseY)
            .lineTo(right, baseY)
            .stroke({
              color: ink,
              width: 1,
              alpha: 0.55 * (1 - letterOpacity),
            });
      }
      if (!letterOpacity) continue;
      let run = firstVariantRunAfter(runs, start);
      for (let column = start; column < end; column += 1) {
        const query = data.alignedQuery[column] ?? '-';
        while (run < runs.length && runs[run].end <= column) run++;
        const changed = run < runs.length && runs[run].start <= column;
        const x = args.pathMapper.bpLeftX(column);
        if (x > args.viewportWidthPx || x + pixelsPerBase < 0) continue;
        drawBase(
          state,
          args,
          query,
          x + pixelsPerBase / 2,
          baseY,
          changed ? readCallInk[args.theme.mode].mutation : ink,
          letterOpacity,
          isAlignmentPadding(data.alignedReference[column], query)
        );
        counts.baseGlyphs += 1;
      }
    }
  }

  private paintSanger(
    args: TrackPaintArgs<SequenceReadTrackData>,
    state: MountedState,
    data: Extract<SequenceReadTrackData, { kind: 'sanger' }>,
    bounds: { start: number; end: number },
    ink: number,
    counts: {
      gain: number;
      mixedCalls: number;
      channelStrokes: number;
      curveSegments: number;
      qualityBars: number;
      baseGlyphs: number;
      mutationColumns: number;
      deletionColumns: number;
    },
    visibility: ReadPaintVisibility
  ): void {
    const pixelsPerBase = args.pathMapper.pixelsPerBp;
    const cycle = data.cycleLength;
    const { mutations: mutationSet, deletions: deletionSet, runs } = sangerVariants(data);
    const { traceTop, letterHeight, qualityHeight, lettersTop, baseline, traceHeight } =
      sangerLayout(args, Boolean(state.label));
    const dark = args.theme.mode === 'dark';
    const letterOpacity = readLetterOpacity(args);
    const qualityOpacity = letterOpacity;
    const mark = readVariantMark(pixelsPerBase, letterOpacity, 'sanger');
    const markTop = Math.min(lettersTop, traceTop);
    const markBottom = Math.max(lettersTop + letterHeight, traceTop + traceHeight);
    paintVariantRuns(state.marks, runs, args, bounds, markTop, markBottom, mark);
    const showBases = letterOpacity > 0;
    const detailEnd = qualityOpacity > 0 || showBases ? bounds.end : bounds.start;
    for (let column = bounds.start; column < detailEnd; column += 1) {
      const virtual = virtualColumn(column, data.baseToColumn, cycle);
      const peak = virtual === null ? -1 : calledBaseIndex(data.baseToColumn, virtual);
      const x = args.pathMapper.bpLeftX(column);
      if (x > args.viewportWidthPx || x + pixelsPerBase < 0) continue;
      if (mutationSet.has(column)) counts.mutationColumns++;
      if (deletionSet.has(column)) counts.deletionColumns++;
      if (virtual === null || (peak < 0 && !data.gapped)) continue;
      const quality = peak < 0 ? 0 : Math.max(0, Math.min(1, (data.quality?.[peak] ?? 0) / 40));
      if (qualityOpacity > 0 && quality > 0) {
        const barHeight = Math.max(1, qualityHeight * quality);
        state.marks.rect(x, lettersTop - barHeight, pixelsPerBase, barHeight).fill({
          color: dark ? 0xe2e8f0 : 0x0f172a,
          alpha: (0.05 + 0.13 * quality) * qualityOpacity,
        });
        counts.qualityBars += 1;
        visibility.qualityVisible ||= primitiveIntersectsViewport(
          args,
          x,
          lettersTop - barHeight,
          pixelsPerBase,
          barHeight
        );
      }
      if (peak >= 0 && qualityOpacity > 0) {
        state.marks
          .rect(x + pixelsPerBase - 1, baseline, 1, qualityHeight)
          .fill({ color: 0x94a3b8, alpha: 0.18 * qualityOpacity });
      }
      const mixed = data.mixedCalls?.get(peak);
      if (mixed) counts.mixedCalls += 1;
      if (!showBases) continue;
      const base = peak < 0 ? '-' : sequenceReadBaseAt(data, peak);
      if (!base) continue;
      const glyph = drawBase(
        state,
        args,
        base,
        x + pixelsPerBase / 2,
        lettersTop + letterHeight / 2,
        mutationSet.has(column)
          ? readCallInk[args.theme.mode].mutation
          : mixed
            ? readCallInk[args.theme.mode].mixed
            : ink,
        letterOpacity,
        peak < 0 && !!data.paddingColumns && calledBaseIndex(data.paddingColumns, virtual) >= 0
      );
      counts.baseGlyphs += 1;
      visibility.basesVisible ||= primitiveIntersectsViewport(
        args,
        glyph.x - glyph.width / 2,
        glyph.y - glyph.height / 2,
        glyph.width,
        glyph.height
      );
    }

    if (!traceHeight) return;
    state.marks.rect(0, baseline, args.viewportWidthPx, 1).fill({ color: 0x64748b, alpha: 0.25 });
    const maxValue = Math.max(1, data.trace.maxValue);
    const amplitudeScale = counts.gain / maxValue;
    const stroke = sangerStroke(pixelsPerBase, args.renderer?.resolution || 1);
    const stepsPerHalf = Math.max(1, Math.min(8, Math.ceil(pixelsPerBase / 2)));
    const { baseToColumn, trace } = data;
    const startIndex = cycle ? 0 : firstBaseAtOrAfter(baseToColumn, bounds.start);
    for (const channel of CHANNELS) {
      const values = trace.channels[channel];
      if (!values.length) continue;
      let previousX = 0;
      let previousY = 0;
      let previousPeak = -2;
      let hasStroke = false;
      for (let peak = startIndex; peak < baseToColumn.length; peak++) {
        const virtual = baseToColumn[peak];
        const column = cycle ? ((virtual % cycle) + cycle) % cycle : virtual;
        if (!cycle && column >= bounds.end) break;
        if (column < bounds.start || column >= bounds.end) continue;
        if (cycle && virtual - baseToColumn[0] >= cycle) break;
        const center = trace.peakPositions[peak];
        const left =
          baseToColumn[peak - 1] === virtual - 1
            ? (trace.peakPositions[peak - 1] + center) / 2
            : center;
        const right =
          baseToColumn[peak + 1] === virtual + 1
            ? (trace.peakPositions[peak + 1] + center) / 2
            : center;
        const columnX = args.pathMapper.bpLeftX(column);
        const connected =
          peak === previousPeak + 1 &&
          baseToColumn[peak - 1] === virtual - 1 &&
          (!cycle || column > 0);
        for (let step = connected ? 1 : 0; step <= 2 * stepsPerHalf; step++) {
          const t = step / stepsPerHalf;
          const sample = t <= 1 ? left + (center - left) * t : center + (right - center) * (t - 1);
          const x = columnX + (t / 2) * pixelsPerBase;
          const y =
            traceTop +
            traceHeight * (1 - Math.min(1, sampleAmplitude(values, sample) * amplitudeScale));
          if (step === 0) {
            state.curves.moveTo(x, y);
          } else {
            state.curves.lineTo(x, y);
            counts.curveSegments++;
            const radius = stroke.width / 2;
            visibility.traceVisible ||= primitiveIntersectsViewport(
              args,
              previousX - radius,
              Math.min(previousY, y) - radius,
              x - previousX + 2 * radius,
              Math.abs(y - previousY) + 2 * radius
            );
          }
          previousX = x;
          previousY = y;
        }
        hasStroke = true;
        previousPeak = peak;
      }
      if (hasStroke) {
        const color = channel === 'G' && dark ? 0xcbd5e1 : CHANNEL_COLORS[channel];
        state.curves.stroke({
          color,
          ...stroke,
          join: 'round',
        });
        counts.channelStrokes += 1;
      }
    }
  }

  hitTestSampleCodon(container: Container, x: number, y: number) {
    return this.states.get(container)?.annotations?.hitTestCodon(x, y) ?? null;
  }

  hitTest(args: TrackHoverArgs): TrackHitResult | null {
    const column = Math.floor(
      args.viewportBpRange.start +
        (args.localX - args.pathMapper.bpLeftX(args.viewportBpRange.start)) /
          args.pathMapper.pixelsPerBp
    );
    if (column < 0 || column >= args.chromosome.length) return null;
    return {
      kind: 'select-bp-range',
      trackId: args.layoutEntry.id,
      startBp: column,
      endBp: column + 1,
      chromosomeId: args.chromosome.id,
    };
  }

  getDiagnostics(container: Container) {
    const state = this.states.get(container);
    if (!state) return null;
    if (state.alignmentGpu) {
      const calls = state.alignmentGpu.calls.getDiagnostics(state.alignmentGpu.frame);
      return { ...state.diagnostics, baseGlyphs: calls.baseGlyphs, mutationColumns: calls.mutationColumns,
        callGeometryBuilds: calls.geometryBuildCount, callBufferUploads: calls.bufferUploadCount };
    }
    const gpu = state.gpu;
    if (!gpu?.frame) return state.diagnostics;
    const waves = gpu.waveform.getDiagnostics();
    const calls = gpu.calls.getDiagnostics(gpu.frame);
    return {
      ...state.diagnostics,
      channelStrokes: waves.channelStrokes,
      curveSegments: waves.curveSegments,
      waveformGeometryBuilds: waves.geometryBuildCount,
      waveformBufferUploads: waves.bufferUploadCount,
      qualityBars: calls.qualityBars,
      baseGlyphs: calls.baseGlyphs,
      mixedCalls: calls.mixedCalls,
      deletionColumns: calls.deletionColumns,
      mutationColumns: calls.mutationColumns,
      callGeometryBuilds: calls.geometryBuildCount,
      callBufferUploads: calls.bufferUploadCount,
    };
  }

  getPaintReceipt(
    container: Container,
    expectedData: SequenceReadTrackData
  ): SequenceReadPaintReceipt | null {
    const state = this.states.get(container);
    if (!state) return null;
    const gpu = state.gpu;
    if (gpu) {
      if (!container.visible || !gpu.frame || gpu.frame.data !== expectedData) return null;
      return {
        paintCount: state.diagnostics.paintCount,
        traceVisible: gpu.waveform.traceVisible(gpu.frame),
        ...gpu.calls.callVisibility(gpu.frame),
      };
    }
    const painted = state.painted;
    if (!container.visible || !painted || painted.data !== expectedData) return null;
    return painted.receipt;
  }

  unmount(container: Container): void {
    const state = this.states.get(container);
    state?.alignmentGpu?.calls.destroy();
    state?.annotations?.destroy();
    if (state) removeGpuRead(state);
    this.states.delete(container);
    container.destroy({ children: true });
  }
}
