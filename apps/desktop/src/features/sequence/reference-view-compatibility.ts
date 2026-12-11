import type { ReferenceContentIdentity } from '../../shared/reference-content-identity';
import { defaultVisibleAnnotationTypes } from './components/indexed-genome-viewer-controls';

export { savedReferenceContentIdentity } from '../../shared/reference-content-identity';

export function restoredReferenceAnnotationVisibility(
  overrides: Readonly<Record<string, boolean>>,
  trackIds: readonly string[]
): string[] {
  const defaults = defaultVisibleAnnotationTypes(trackIds);
  return trackIds.filter((id) => overrides[id] ?? defaults.has(id));
}

export function referenceViewCompatibility(
  saved: ReferenceContentIdentity,
  current: ReferenceContentIdentity
): Readonly<{ compatible: boolean; annotationsUpdated: boolean }> {
  const compatible = saved.sequenceIdentity === current.sequenceIdentity;
  return {
    compatible,
    annotationsUpdated: compatible && saved.annotationIdentity !== current.annotationIdentity,
  };
}

export const REFERENCE_ANNOTATION_UPDATE_NOTICE =
  "This reference's annotations were updated since this view was saved";

export function reconcileReferenceAnnotationTracks(
  saved: Readonly<{
    orderedTrackIds: readonly string[];
    visibilityByTrackId: Readonly<Record<string, boolean>>;
  }>,
  currentTrackIds: readonly string[]
) {
  const current = new Set(currentTrackIds);
  const savedIds = [
    ...new Set([...saved.orderedTrackIds, ...Object.keys(saved.visibilityByTrackId)]),
  ];
  const removedTrackIds = savedIds.filter((id) => !current.has(id));
  const orderedTrackIds = [
    ...new Set([...saved.orderedTrackIds.filter((id) => current.has(id)), ...currentTrackIds]),
  ];
  const visibilityByTrackId = Object.fromEntries(
    Object.entries(saved.visibilityByTrackId).filter(([id]) => current.has(id))
  );
  return {
    orderedTrackIds,
    visibilityByTrackId,
    removedTrackIds,
    notice: `${REFERENCE_ANNOTATION_UPDATE_NOTICE}.${removedTrackIds.length > 0 ? ` Removed tracks: ${removedTrackIds.join(', ')}.` : ''}`,
  };
}
