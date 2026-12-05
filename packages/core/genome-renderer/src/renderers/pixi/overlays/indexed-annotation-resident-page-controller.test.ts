// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { IndexedAnnotationOverlay } from './annotation-overlay';
import { AnnotationResidentPageController } from './indexed-annotation-resident-page-controller';

describe('AnnotationResidentPageController', () => {
  it('rejects ingest without a genome without constructing IndexedAnnotationOverlay', () => {
    const pages = new AnnotationResidentPageController();
    expect(
      pages.ingestAnnotationResidentPages({
        contract: 'annotation-resident-page-publication.v1',
        sourceIdentity: 'src',
        genomeLengthBp: 100,
        policyKey: 'pol',
        generation: 1,
        requestedLayerTypes: ['mRNA'],
        exactCoverage: [{ startBp: 0, endBp: 100 }],
        pages: [],
      })
    ).toEqual({ status: 'rejected', reason: 'no-genome' });
  });
});
