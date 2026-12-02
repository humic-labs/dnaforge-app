import { contentFingerprint } from './content-fingerprint';
import { serializeTrackViewDocument, type TrackViewDocument } from './track-view';

export function trackViewTrackCount(document: TrackViewDocument): number {
  if (document.sequenceView) {
    const { attachments, alignment, referenceHasTrace } = document.sequenceView;
    const reads = new Set([...attachments.map((read) => read.id), ...(alignment?.trackIds ?? [])]);
    return reads.size + (referenceHasTrace ? 1 : 0);
  }
  return document.dataTracks.length + document.bamTracks.length + (document.variantSource ? 1 : 0);
}

export function trackViewProjectionFields(document: TrackViewDocument): Record<string, unknown> {
  return {
    artifactFingerprint: contentFingerprint(serializeTrackViewDocument(document)),
    referenceAssemblyId: document.reference.assemblyId,
    referenceName: document.reference.name,
    trackCount: trackViewTrackCount(document),
  };
}
