// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { IndexedAnnotationOverlay } from './annotation-overlay';
import { AnnotationBodyFrameController } from './indexed-annotation-body-frame-controller';

describe('AnnotationBodyFrameController', () => {
  it('commits a body owner on the controller without constructing IndexedAnnotationOverlay', () => {
    const frame = new AnnotationBodyFrameController({
      maxAnnotationLane: 2,
      prepackedAnnotationRuntimePolicy: { isoformMode: 'canonical', laneLimit: null },
      currentAnnotationSourceFingerprint: 'src',
      currentAnnotationPlacementFingerprint: 'place',
      prepackedAnnotationSceneResidents: new Map(),
      annotationLayerTypesForPresentation: () => ['mRNA'],
      compiledBroadSurfaceOwnerForTrack: (trackId) =>
        trackId === 'mRNA' ? { manifest: { manifestFingerprint: 'mrna-fp' } } : null,
      compiledBroadSurfaceManifestFingerprintForTrack: (trackId) =>
        trackId === 'mRNA' ? 'mrna-fp' : null,
    });

    frame.noteAnnotationBodyFrameOwner('compiled-broad');

    expect(frame.annotationBodyFrameOwner).toBe('compiled-broad');
    expect(frame.annotationBodyFrameEligibility['compiled-broad']).toBe(true);
    expect(frame.annotationBodyPresentationCommitEpoch).toBe(1);
    expect(frame.annotationBodyPresentationGeneration?.productKind).toBe('compiled-broad');
    expect(frame.annotationBodyPresentationGeneration?.productFingerprints).toEqual(['mrna-fp']);
  });
});
