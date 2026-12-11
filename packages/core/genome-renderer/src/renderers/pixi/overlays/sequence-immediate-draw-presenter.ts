import { strokeDraftOutlineCommands } from './indexed-annotation-draft-outlines';
import { standardFeatureDrawPoints } from './indexed-annotation-draw-standard';
import { computeSplicedExonLabels } from './indexed-annotation-draw-geometry';
import { cdsConnectorCenterOffset } from '@waypoint/sequence-utils/rendering';
import { Graphics, Text } from 'pixi.js';
import type { Feature, RenderState } from '../../../types';
import type { PathMapper } from '../shared/path-mapper';
import type { CurvedLabelRenderer } from '../shared/curved-label';
import { advanceBpByScreenWidth, normalizeBp, screenWidthToBp } from '../shared/lane-path';
import { reserveLabelBounds, type LabelOccupancyRecord } from '../shared/label-occupancy';
import { computeBBox, type HitRecord } from './hit-testing';
import {
  cdsLabelStripOutlineCommand as annotationCdsLabelStripOutlineCommand,
  lanePillOutlineCommand as annotationLanePillOutlineCommand,
  type OutlineCommand,
} from './annotation-feature-geometry';
import {
  drawCdsDirectionGlyphInPill,
  drawLabelTextInPill,
  drawLanePillShell,
  drawPillSeparator,
} from './indexed-annotation-draw-pills';
import { drawLaneBandWithGaps } from './indexed-annotation-draw-lane-band';
import {
  drawTranscriptGlyph,
  type SequenceTranscriptPaint,
} from './indexed-annotation-draw-transcript';
import { drawCDSLabelStrip as drawCDSLabelStripFn } from './indexed-annotation-draw-cds';
import { shouldRenderFeatureTextAtLod } from './feature-text-lod';
import type { FeaturePrimitiveSink } from '../overview/feature-primitive-sink';

export type SequenceImmediateDrawGlue = SequenceTranscriptPaint & {
  graphics: () => Graphics;
  curvedLabels: () => CurvedLabelRenderer;
  hitCache: () => HitRecord[];
  genomeLength: () => number;
  genomeCircular: () => boolean;
  featureOffset: (feature: Feature) => number;
  scaledBarHeight: () => number;
  scaledCdsLineHeight: () => number;
  directionalArrowWidth: (pixelWidth: number, barHeight: number) => number;
  cdsDetailProgress: () => number;
  cdsExonLabelAlpha: () => number;
  overviewLabelAlpha: () => number;
  acquireLabel: () => Text;
  strokeOutlineCommands: (
    g: Graphics,
    path: PathMapper,
    commands: OutlineCommand[],
    color: number,
    alpha: number
  ) => void;
  strokeLanePill: (
    g: Graphics,
    path: PathMapper,
    startBp: number,
    widthPx: number,
    offset: number,
    halfHeight: number,
    color: number,
    alpha: number
  ) => void;
  transcriptViewportBounds: (path: PathMapper) => { visLo: number; visHi: number };
  transcriptIntronGapRanges: (
    feature: Feature,
    path: PathMapper
  ) => Array<{ startBp: number; endBp: number }>;
  transcriptIntronLineOutlineCommands: (
    feature: Feature,
    path: PathMapper,
    offset: number
  ) => OutlineCommand[];
  renderCurvedLabel: (
    labelText: string,
    centerBp: number,
    textWidth: number,
    feature: Feature,
    endBp: number,
    color: number,
    offset: number,
    path: PathMapper,
    alpha: number,
    rangeStartBp: number,
    rangeEndBp: number,
    textColor?: number
  ) => void;
};

export class SequenceImmediateDrawPresenter {
  outlineCache = new Map<number, OutlineCommand[]>();
  labelCache = new Map<number, { text: string; width: number }>();
  labelOccupancyCache: LabelOccupancyRecord[] = [];
  lastDrawnFeatureCount = 0;
  lastImmediateTranscriptDrawnCount = 0;
  readonly lastImmediateDrawnLayerTypes = new Set<string>();

  constructor(private readonly glue: SequenceImmediateDrawGlue | null = null) {}

  private requiredGlue(): SequenceImmediateDrawGlue {
    if (!this.glue) {
      throw new Error('SequenceImmediateDrawPresenter requires overlay glue');
    }
    return this.glue;
  }

  get graphics(): Graphics {
    return this.requiredGlue().graphics();
  }
  get curvedLabels(): CurvedLabelRenderer {
    return this.requiredGlue().curvedLabels();
  }
  get hitCache(): HitRecord[] {
    return this.requiredGlue().hitCache();
  }
  get genomeLength(): number {
    return this.requiredGlue().genomeLength();
  }
  get genomeCircular(): boolean {
    return this.requiredGlue().genomeCircular();
  }

  featureOffset(feature: Feature): number {
    return this.requiredGlue().featureOffset(feature);
  }
  scaledBarHeight(): number {
    return this.requiredGlue().scaledBarHeight();
  }
  standardFeatureDrawPoints(
    feature: Feature,
    endBp: number,
    pixelWidth: number,
    path: PathMapper,
    hitPts: number[],
    halfHeight = this.scaledBarHeight() / 2
  ): number[] {
    return standardFeatureDrawPoints(this, feature, endBp, pixelWidth, path, hitPts, halfHeight);
  }
  scaledCdsLineHeight(): number {
    return this.requiredGlue().scaledCdsLineHeight();
  }
  directionalArrowWidth(pixelWidth: number, barHeight: number): number {
    return this.requiredGlue().directionalArrowWidth(pixelWidth, barHeight);
  }
  cdsDetailProgress(): number {
    return this.requiredGlue().cdsDetailProgress();
  }
  cdsExonLabelAlpha(): number {
    return this.requiredGlue().cdsExonLabelAlpha();
  }
  overviewLabelAlpha(): number {
    return this.requiredGlue().overviewLabelAlpha();
  }
  acquireLabel(): Text {
    return this.requiredGlue().acquireLabel();
  }
  strokeOutlineCommands(
    g: Graphics,
    path: PathMapper,
    commands: OutlineCommand[],
    color: number,
    alpha: number
  ): void {
    this.requiredGlue().strokeOutlineCommands(g, path, commands, color, alpha);
  }
  strokeLanePill(
    g: Graphics,
    path: PathMapper,
    startBp: number,
    widthPx: number,
    offset: number,
    halfHeight: number,
    color: number,
    alpha: number
  ): void {
    this.requiredGlue().strokeLanePill(g, path, startBp, widthPx, offset, halfHeight, color, alpha);
  }
  transcriptViewportBounds(path: PathMapper): { visLo: number; visHi: number } {
    return this.requiredGlue().transcriptViewportBounds(path);
  }
  transcriptIntronGapRanges(
    feature: Feature,
    path: PathMapper
  ): Array<{ startBp: number; endBp: number }> {
    return this.requiredGlue().transcriptIntronGapRanges(feature, path);
  }
  transcriptIntronLineOutlineCommands(
    feature: Feature,
    path: PathMapper,
    offset: number
  ): OutlineCommand[] {
    return this.requiredGlue().transcriptIntronLineOutlineCommands(feature, path, offset);
  }
  renderCurvedLabel(
    labelText: string,
    centerBp: number,
    textWidth: number,
    feature: Feature,
    endBp: number,
    color: number,
    offset: number,
    path: PathMapper,
    alpha: number,
    rangeStartBp: number,
    rangeEndBp: number,
    textColor?: number
  ): void {
    this.requiredGlue().renderCurvedLabel(
      labelText,
      centerBp,
      textWidth,
      feature,
      endBp,
      color,
      offset,
      path,
      alpha,
      rangeStartBp,
      rangeEndBp,
      textColor
    );
  }

  cdsLabelStripOutlineCommand(
    path: PathMapper,
    pillStartBp: number,
    pillWidthPx: number,
    featureEndBp: number,
    offset: number,
    pillHalfHeight: number,
    connectorHalfHeight: number
  ): OutlineCommand[] {
    return annotationCdsLabelStripOutlineCommand(
      path,
      pillStartBp,
      pillWidthPx,
      featureEndBp,
      offset,
      pillHalfHeight,
      connectorHalfHeight,
      this.genomeLength,
      cdsConnectorCenterOffset(pillHalfHeight, connectorHalfHeight)
    );
  }

  lanePillOutlineCommand(
    path: PathMapper,
    startBp: number,
    widthPx: number,
    offset: number,
    halfHeight: number
  ): OutlineCommand[] {
    return annotationLanePillOutlineCommand(
      path,
      startBp,
      widthPx,
      offset,
      halfHeight,
      this.genomeLength
    );
  }

  resetImmediateDrawStats(): void {
    this.lastDrawnFeatureCount = 0;
    this.lastImmediateTranscriptDrawnCount = 0;
    this.lastImmediateDrawnLayerTypes.clear();
  }

  setFeatureOutline(featureId: number, commands: OutlineCommand[]): void {
    this.outlineCache.set(
      featureId,
      commands.filter((command) => {
        if (command.kind === 'poly') return command.pts.length >= 6;
        if (command.kind === 'polyline') return command.pts.length >= 4;
        return true;
      })
    );
  }

  addFeatureOutline(featureId: number, command: OutlineCommand): void {
    const existing = this.outlineCache.get(featureId);
    if (existing) {
      existing.push(command);
    } else {
      this.outlineCache.set(featureId, [command]);
    }
  }

  shouldRenderFeatureText(path: PathMapper): boolean {
    return shouldRenderFeatureTextAtLod({
      sequenceVisible: path.sequenceVisible,
      genomeLength: this.genomeLength,
      pixelsPerBp: path.pixelsPerBp,
      isArcMode: path.isArcMode,
    });
  }

  pillStartForTextCenter(
    path: PathMapper,
    centerBp: number,
    textCenterOffsetPx: number,
    offset: number
  ): number {
    const offsetBp = screenWidthToBp(path, centerBp, textCenterOffsetPx, offset);
    const startBp = centerBp - offsetBp;
    return this.genomeCircular ? normalizeBp(startBp, this.genomeLength) : startBp;
  }

  cdsChevronStartBp(path: PathMapper, startBp: number): number {
    return path.isArcMode ? startBp - 0.5 : startBp;
  }

  cdsChevronEndBp(path: PathMapper, endBp: number): number {
    return path.isArcMode ? endBp - 0.5 : endBp;
  }
  drawCDSLabelStrip(
    g: Graphics,
    feature: Feature,
    endBp: number,
    featureLen: number,
    color: number,
    alpha: number,
    path: PathMapper,
    state: RenderState,
    labelAlpha = 1,
    transitionFromCenterBp: number | null = null,
    drawConnector = true,
    centerCutoutHalfHeight: number | null = null
  ): void {
    drawCDSLabelStripFn(
      this,
      g,
      feature,
      endBp,
      featureLen,
      color,
      alpha,
      path,
      state,
      labelAlpha,
      transitionFromCenterBp,
      drawConnector,
      centerCutoutHalfHeight
    );
  }

  computeSplicedExonLabels(
    feature: Feature,
    path: PathMapper,
    state: RenderState,
    offset: number,
    nameBlockW: number,
    namePillStartBp: number
  ) {
    return computeSplicedExonLabels(
      feature,
      path,
      state,
      offset,
      nameBlockW,
      namePillStartBp,
      this.genomeLength
    );
  }
  drawLanePillShell = drawLanePillShell.bind(null, this);

  drawLaneBandWithGaps = drawLaneBandWithGaps.bind(null, this);

  strokeDraftOutlineCommands = strokeDraftOutlineCommands;

  drawPillSeparator = drawPillSeparator;

  cdsDirectionGlyph(feature: Feature): string | null {
    if (feature.direction === 'forward') return '»';
    if (feature.direction === 'reverse') return '«';
    return null;
  }

  drawCdsDirectionGlyphInPill = drawCdsDirectionGlyphInPill.bind(null, this);

  drawLabelTextInPill = drawLabelTextInPill.bind(null, this);

  pushPillHit(
    feature: Feature,
    startBp: number,
    widthPx: number,
    offset: number,
    halfHeight: number,
    rangeStart: number,
    rangeEnd: number,
    path: PathMapper
  ): void {
    const endBp = advanceBpByScreenWidth(path, startBp, widthPx, offset);
    const pts = path.featurePolygonAt(startBp, endBp, offset, halfHeight);
    const bbox = computeBBox(pts);
    this.hitCache.push({
      id: feature.id,
      start: normalizeBp(rangeStart, this.genomeLength),
      end: normalizeBp(rangeEnd, this.genomeLength),
      pts,
      ...bbox,
    });
  }

  reservePillBounds(
    state: RenderState,
    path: PathMapper,
    startBp: number,
    widthPx: number,
    offset: number,
    halfHeight: number,
    record: { kind: string; featureId?: number; text?: string },
    force = false
  ): boolean {
    if (widthPx <= 0) return false;
    const endBp = advanceBpByScreenWidth(path, startBp, widthPx, offset);
    const pts = path.featurePolygonAt(startBp, endBp, offset, halfHeight);
    const bounds = computeBBox(pts);
    const reserved = reserveLabelBounds(state, bounds, record, { force });
    if (reserved) {
      this.labelOccupancyCache.push({ ...bounds, ...record });
    }
    return reserved;
  }

  replayLabelOccupancy(state: RenderState): void {
    for (const { xMin, xMax, yMin, yMax, kind, featureId, text } of this.labelOccupancyCache) {
      reserveLabelBounds(
        state,
        { xMin, xMax, yMin, yMax },
        { kind, featureId, text },
        { force: true }
      );
    }
  }
  drawTranscriptGlyph(
    sink: FeaturePrimitiveSink,
    feature: Feature,
    alpha: number,
    path: PathMapper,
    state: RenderState,
    labelAlphaScale: number
  ): void {
    drawTranscriptGlyph(
      this,
      sink,
      feature,
      alpha,
      path,
      state,
      labelAlphaScale,
      this.requiredGlue()
    );
  }
}
