import { describe, expect, it } from 'vitest';
import { IndexedAnnotationOverlay } from './annotation-overlay';
import { AnnotationInteractionOutlineController } from './indexed-annotation-interaction-outline-controller';

describe('AnnotationInteractionOutlineController', () => {
  it('holds outline command counts on the controller', () => {
    const outlines = new AnnotationInteractionOutlineController();
    outlines.lastInteractionOutlineCommandCount = 4;
    expect(outlines.lastInteractionOutlineCommandCount).toBe(4);
  });
});
