import type { ImmediateDrawHost } from './indexed-annotation-draw-host';
import { describe, expect, it } from 'vitest';
import type { Feature } from '../../../types';
import { renderImmediateFeature } from './indexed-annotation-draw-immediate';
import { shouldSplitLinearWrappedFeature } from './annotation-immediate-geometry';

function feature(overrides: Partial<Feature> = {}): Feature {
  return {
    id: 1,
    type: 'gene',
    start: 10,
    end: 40,
    direction: 'forward',
    color: 0x3366ff,
    lane: 0,
    displayName: 'gene',
    ...overrides,
  };
}

function host(overrides: Partial<ImmediateDrawHost> = {}): ImmediateDrawHost {
  return {
    genomeLength: 1000,
    genomeCircular: false,
    graphics: {} as never,
    hitCache: [],
    outlineCache: new Map(),
    lastDrawnFeatureCount: 0,
    lastImmediateDrawnLayerTypes: new Set(),
    lastImmediateTranscriptDrawnCount: 0,
    featureOffset: () => 0,
    scaledBarHeight: () => 8,
    setFeatureOutline() {},
    strokeDraftOutlineCommands() {},
    drawTranscriptGlyph() {},
    drawStandard() {},
    cdsDetailProgress: () => 0,
    featureLevelLabelCenterBp: () => 25,
    drawFeatureLevelTransitionShape() {},
    drawCDSLabelStrip() {},
    cdsTransitionHalfHeight: () => 1,
    ...overrides,
  };
}

describe('indexed immediate-draw presenter', () => {
  it('skips wrapped circular split on a linear host', () => {
    expect(
      shouldSplitLinearWrappedFeature(host(), feature({ start: 900, end: 20 }), {
        isArcMode: false,
      } as never)
    ).toBe(false);
    expect(
      shouldSplitLinearWrappedFeature(
        host({ genomeCircular: true }),
        feature({ start: 900, end: 20 }),
        { isArcMode: false } as never
      )
    ).toBe(true);
  });

  it('skips subpixel features unless forced', () => {
    const path = {
      isArcMode: false,
      pixelsPerBp: 0.001,
      isFeatureVisible: () => true,
      featurePolygonAt: () => [0, 0, 1, 0, 1, 1, 0, 1],
    } as never;
    expect(
      renderImmediateFeature(
        host(),
        {} as never,
        feature(),
        path,
        { themeMode: 'dark' } as never,
        false
      )
    ).toBe('skipped-subpixel');
  });
});
