import { useShallow } from 'zustand/react/shallow';
import { useVerificationStore } from '../store';
import type { StructuralRegion } from '../types';
import { prefsKey } from '../utils/helpers';

const EMPTY_REGIONS: StructuralRegion[] = [];
const EMPTY_TRACK_IDS: string[] = [];

export function useAlignmentDerivedState(documentId: string) {
  return useVerificationStore(
    useShallow((state) => {
      const document = state.verificationState[documentId];
      const activeSessionId = document?.activeSessionId ?? null;
      const activeSession =
        document?.sessions.find((session) => session.id === activeSessionId) ?? null;
      const key = activeSessionId ? prefsKey(documentId, activeSessionId) : null;
      const prefs = key ? state.sessionViewPreferences[key] : undefined;

      const tracks = activeSessionId ? activeSession?.tracks : undefined;
      const selectedTrackId = prefs?.selectedTrackId ?? null;
      const track = selectedTrackId
        ? tracks?.find((candidate) => candidate.id === selectedTrackId)
        : tracks?.[0];
      const hiddenTrackIds = prefs?.hiddenTrackIds ?? EMPTY_TRACK_IDS;

      return {
        activeSessionId,
        activeSession,
        selectedTrackId,
        trackIdsKey: tracks?.map((candidate) => candidate.id).join(',') ?? '',
        alignedReference: track?.alignment?.alignedReference,
        alignedQuery: track?.alignment?.alignedQuery,
        structuralRegions: track?.structuralAnalysis?.structuralRegions ?? EMPTY_REGIONS,
        viewMode: prefs?.viewMode || ('single' as const),
        hiddenTrackIds,
        selectedTrackHidden: !!selectedTrackId && hiddenTrackIds.includes(selectedTrackId),
        alignmentVisible: prefs?.alignmentVisible !== false,
        alignmentPanelOpen: state.alignmentPanelOpen.has(documentId),
        getTrackMutations: state.getTrackMutations,
        isStale: !!state.staleReferences[documentId],
        isPending: !!(key && state.pendingTrackIds[key]?.size),
      };
    })
  );
}
