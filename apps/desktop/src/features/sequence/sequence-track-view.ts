import { sequenceDocumentKey } from '../../shared/managed-sequence-document';
import type { SequenceTrackViewState } from '../../shared/track-view';
import type { TrackViewSnapshot } from './track-view-control';

export function sequenceTrackViewSnapshot(
  state: SequenceTrackViewState,
  referenceName: string,
  length: number
): TrackViewSnapshot {
  const id = sequenceDocumentKey(state.reference);
  return {
    sequenceView: state,
    reference: {
      assemblyId: id,
      name: referenceName,
      chromosomes: [{ chrom: id, length }],
      sourceFingerprint: null,
      inventoryFingerprint: null,
      bundleFingerprint: null,
    },
    viewport: { start0: 0, end0: length },
    scope: { kind: 'all' },
    annotation: {
      policy: { isoformMode: 'canonical', laneLimit: null },
      orderedTrackIds: [],
      visibilityByTrackId: {},
    },
    dataTracks: [],
    bamTracks: [],
  };
}
