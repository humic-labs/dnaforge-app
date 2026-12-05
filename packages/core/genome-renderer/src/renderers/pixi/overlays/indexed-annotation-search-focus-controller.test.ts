import { describe, expect, it } from 'vitest';
import { IndexedAnnotationOverlay } from './annotation-overlay';
import { AnnotationSearchFocusController } from './indexed-annotation-search-focus-controller';

describe('AnnotationSearchFocusController', () => {
  it('holds resolved focus identity on the controller itself', () => {
    const focus = new AnnotationSearchFocusController();
    focus.annotationSearchFocusResolvedTrackId = 'mRNA';
    focus.annotationSearchFocusResolvedCanonicalIdentity = 'gene:1';
    focus.annotationSearchFocusPresentationLane = 2;
    focus.annotationSearchFocusMaskDrawCount = 4;
    expect(focus.annotationSearchFocusResolvedTrackId).toBe('mRNA');
    expect(focus.annotationSearchFocusResolvedCanonicalIdentity).toBe('gene:1');
    expect(focus.annotationSearchFocusPresentationLane).toBe(2);
    expect(focus.annotationSearchFocusMaskDrawCount).toBe(4);
  });
});
