import { describe, expect, it } from 'vitest';
import { IndexedAnnotationOverlay } from './annotation-overlay';
import { AnnotationImmediateDrawController } from './indexed-annotation-immediate-draw-controller';

describe('AnnotationImmediateDrawController', () => {
  it('holds outline and label caches on the controller', () => {
    const draw = new AnnotationImmediateDrawController();
    draw.outlineCache.set(1, []);
    draw.labelCache.set(1, { text: 'lacZ', width: 12 });
    expect(draw.outlineCache.get(1)).toEqual([]);
    expect(draw.labelCache.get(1)?.text).toBe('lacZ');
  });
});
