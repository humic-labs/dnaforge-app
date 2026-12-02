import { useVerificationStore } from '../store';
import type { SessionViewPreferences, StructuralRegion } from '../types';

const EMPTY_REGIONS: StructuralRegion[] = [];
const EMPTY_TRACK_IDS: string[] = [];

export function useAlignmentDerivedState(
  documentId: string,
  saved?: SessionViewPreferences & { sessionId: string }
) {
  const activeSessionId = useVerificationStore(
    (s) => saved?.sessionId ?? s.verificationState[documentId]?.activeSessionId ?? null
  );
  const activeSession = useVerificationStore(
    (s) =>
      s.verificationState[documentId]?.sessions.find((session) => session.id === activeSessionId) ??
      null
  );
  const preferences = useVerificationStore(
    (s) => saved ?? s.sessionViewPreferences[`${documentId}::${activeSessionId}`]
  );
  const viewMode = useVerificationStore(
    (s) =>
      saved?.viewMode ??
      (activeSessionId
        ? s.getSessionViewPreferences(documentId, activeSessionId)?.viewMode
        : undefined) ??
      'single'
  );
  const selectedTrackId = preferences?.selectedTrackId ?? null;
  const hiddenTrackIds = preferences?.hiddenTrackIds ?? EMPTY_TRACK_IDS;
  const track = selectedTrackId
    ? activeSession?.tracks.find((item) => item.id === selectedTrackId)
    : activeSession?.tracks[0];
  const trackIdsKey = activeSession?.tracks.map((item) => item.id).join(',') ?? '';
  const alignedReference = track?.alignment?.alignedReference;
  const alignedQuery = track?.alignment?.alignedQuery;
  const getTrackMutations = useVerificationStore((s) => s.getTrackMutations);
  const alignmentPanelOpen = useVerificationStore((s) => s.alignmentPanelOpen.has(documentId));
  const alignmentVisible = preferences?.alignmentVisible !== false;
  const selectedTrackHidden = selectedTrackId !== null && hiddenTrackIds.includes(selectedTrackId);
  const isStale = useVerificationStore((s) => !!s.staleReferences[documentId]);
  const isPending = useVerificationStore((s) =>
    Boolean(activeSessionId && s.pendingTrackIds[`${documentId}::${activeSessionId}`]?.size)
  );
  const structuralRegions = track?.structuralAnalysis?.structuralRegions ?? EMPTY_REGIONS;

  return {
    activeSessionId,
    activeSession,
    trackIdsKey,
    selectedTrackId,
    viewMode,
    hiddenTrackIds,
    alignedReference,
    alignedQuery,
    getTrackMutations,
    alignmentPanelOpen,
    alignmentVisible,
    selectedTrackHidden,
    isStale,
    isPending,
    structuralRegions,
  };
}
