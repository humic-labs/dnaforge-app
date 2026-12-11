import { useShallow } from 'zustand/react/shallow';
import { useVerificationStore } from '../store';
import { prefsKey } from '../utils/helpers';

const EMPTY_STALE_IDS: string[] = [];
const EMPTY_PENDING_SET: ReadonlySet<string> = new Set();

export function useAlignmentManagerState(documentId: string) {
  return useVerificationStore(
    useShallow((state) => {
      const activeSession = state.getActiveSession(documentId);
      const sessionId = state.verificationState[documentId]?.activeSessionId;
      return {
        verificationState: state.getVerificationState(documentId),
        activeSession,
        preferences: activeSession
          ? state.sessionViewPreferences[prefsKey(documentId, activeSession.id)]
          : undefined,
        isStale: state.staleReferences[documentId] ?? false,
        staleSessionIds: state.staleSessionIds[documentId] ?? EMPTY_STALE_IDS,
        pendingTrackIds:
          (sessionId && state.pendingTrackIds[prefsKey(documentId, sessionId)]) ||
          EMPTY_PENDING_SET,
        registerReferenceSource: state.registerReferenceSource,
        setActiveSession: state.setActiveSession,
        removeSession: state.removeSession,
        setSessionViewPreferences: state.setSessionViewPreferences,
        createSession: state.createSession,
        runSessionAlignments: state.runSessionAlignments,
        clearFocusedPosition: state.clearFocusedPosition,
        getTrackMutations: state.getTrackMutations,
        enrichSessionMutations: state.enrichSessionMutations,
        loadSidecar: state.loadSidecar,
        setAlignmentPanelOpen: state.setAlignmentPanelOpen,
        renameSession: state.renameSession,
        toggleAlignmentVisibility: state.toggleAlignmentVisibility,
        toggleTrackVisibility: state.toggleTrackVisibility,
        overrideTrackStatus: state.overrideTrackStatus,
        archiveSession: state.archiveSession,
        unarchiveSession: state.unarchiveSession,
        removeTrack: state.removeTrack,
        checkStaleness: state.checkStaleness,
        applyCheckedMutations: state.applyCheckedMutations,
      };
    })
  );
}
