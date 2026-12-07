import type { HitDetectionConfig } from '../hit-detection';
import type { Layout2DRow } from '../types';

export const DEFAULT_CONFIG: HitDetectionConfig = {
  showAnnotations: true,
  showTranslation: true,
  showPrimers: false,
  marginLeft: 18,
  charWidth: 12,
  rowHeight: 20,
};

export function createLine(overrides: Partial<Layout2DRow> = {}): Layout2DRow {
  return {
    lineIndex: 0,
    startPos: 0,
    endPos: 100,
    sequence: 'A'.repeat(100),
    complementSequence: 'T'.repeat(100),
    y: 0,
    annotations: [],
    annotationLaneCount: 0,
    translationLaneCount: 0,
    ...overrides,
  };
}
