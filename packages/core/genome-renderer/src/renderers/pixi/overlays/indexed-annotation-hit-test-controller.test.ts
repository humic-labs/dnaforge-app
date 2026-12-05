import { describe, expect, it } from 'vitest';
import { IndexedAnnotationOverlay } from './annotation-overlay';
import { AnnotationHitTestController } from './indexed-annotation-hit-test-controller';

describe('AnnotationHitTestController', () => {
  it('records interaction telemetry on the controller', () => {
    const hits = new AnnotationHitTestController();
    hits.recordPrepackedAnnotationInteraction(3, 2, 4.5);
    expect(hits.prepackedAnnotationInteractionQueries).toBe(1);
    expect(hits.prepackedAnnotationInteractionLastVisitedNodes).toBe(3);
    expect(hits.prepackedAnnotationInteractionP99Ms()).toBe(4.5);
    expect(hits.hitCache).toEqual([]);
  });
});
