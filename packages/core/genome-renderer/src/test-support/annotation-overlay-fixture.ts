import type { Genome, RenderState } from '../types';
import { getStadiumDimensions } from '../geometry/stadium';
import { StadiumPathMapper, type PathMapper } from '../renderers/pixi/shared/path-mapper';
import type { UnifiedLayout } from '../renderers/pixi/shared/track-layout';
import { idleRenderInteraction } from './idle-render-interaction';

export function createState(): RenderState {
  return {
    morph: 0,
    viewOffset: 0,
    zoom: 1,
    width: 800,
    height: 400,
    ...idleRenderInteraction({ viewportRange: null }),
  };
}

export function createAnnotationLayout(
  sequenceVisible: boolean,
  sequenceRevealProgress = sequenceVisible ? 1 : 0
): UnifiedLayout {
  return {
    compactScale: 1,
    sequenceVisible,
    sequenceRevealProgress,
    annotationOffset: 0,
    annotationStep: 16,
    cdsBarOffset: -20,
    cdsLaneStep: 30,
  } as UnifiedLayout;
}

export function createStadiumPath(state: RenderState, genome: Genome) {
  const dims = getStadiumDimensions(state.width, state.height, state.morph, 80);
  const pixelsPerBp = (dims.totalLength * state.zoom) / genome.length;
  return new StadiumPathMapper({
    genomeLength: genome.length,
    viewOffset: state.viewOffset,
    zoom: state.zoom,
    dims,
    ox: 80,
    oy: 80,
    stagePosX: 0,
    stagePosY: 0,
    bpPerPixel: 1 / pixelsPerBp,
    hasSequence: !!genome.sequence,
    viewportWidth: state.width,
    viewportHeight: state.height,
  });
}

export function createLinearPath(pixelsPerBp = 10, viewStartBp = 0): PathMapper {
  const y = 100;
  const bpLeftX = (bp: number) => (bp - viewStartBp) * pixelsPerBp;
  const bpCenterX = (bp: number) => bpLeftX(bp) + pixelsPerBp / 2;
  const center = (bp: number, offset: number) => ({ x: bpCenterX(bp), y: y + offset, angle: 0 });
  const boundary = (bp: number, offset = 0) => ({ x: bpLeftX(bp), y: y + offset });
  const rectangle = (startBp: number, endBp: number, offset: number, halfHeight = 7) => {
    const left = bpLeftX(startBp);
    const right = bpLeftX(endBp);
    const top = y + offset - halfHeight;
    const bottom = y + offset + halfHeight;
    return [left, top, right, top, right, bottom, left, bottom];
  };
  return {
    isArcMode: false,
    pixelsPerBp,
    viewStartBp,
    viewEndBp: viewStartBp + 100,
    sequenceVisible: false,
    sequenceOpacity: 0,
    rowHeight: 12,
    sequenceFontSize: 10,
    fwdStrandTop: y,
    fwdStrandBottom: y + 12,
    revStrandTop: y + 18,
    revStrandBottom: y + 30,
    cutLineTopY: y,
    cutLineBottomY: y + 30,
    cutLabelY: y + 40,
    scaleStroke: (baseWidth: number) => baseWidth,
    bpLeftX,
    bpCenterX,
    featureLabelPosAt: center,
    featurePolygonAt: rectangle,
    featureQuadAt: (start, end, offset, halfHeight = 7) => rectangle(start, end, offset, halfHeight),
    isFeatureVisible: () => true,
    backboneAt: (bp) => center(bp, 0),
    fwdStrandAt: (bp) => center(bp, 0),
    revStrandAt: (bp) => center(bp, 18),
    cutLineTopAt: (bp) => boundary(bp),
    cutLineConnectorAt: (bp) => boundary(bp, 15),
    cutLineBottomAt: (bp) => boundary(bp, 30),
    translationAt: (bp) => center(bp, 0),
    annotationAt: (bp) => center(bp, 0),
    rulerAt: (bp) => center(bp, 0),
    boundaryAt: (bp) => boundary(bp),
    cutLabelAt: (bp) => boundary(bp, 40),
  };
}
