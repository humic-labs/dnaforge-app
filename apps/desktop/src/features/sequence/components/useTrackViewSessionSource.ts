import { useLayoutEffect, useMemo, useRef } from 'react';
import type { Tab } from '../../canvas/public/types';
import { getTrackViewSession } from '../track-view-control';
import type { TrackViewSource } from '../track-view-session';
import { useLaneContractStore } from '../lane-contract-store';

export function useTrackViewSessionSource(tab: Tab, source: TrackViewSource) {
  const session = useMemo(() => getTrackViewSession(tab.id), [tab.id, tab.entityId]);
  const token = useMemo(() => Symbol(tab.id), [tab.id]);
  useLaneContractStore((state) => state.lanesByOwnerId[tab.id]);
  const history = useLaneContractStore((state) => state.laneHistoryByOwnerId[tab.id]);
  const { editRevision, selection } = source.autosave ?? {};
  const observed = useRef({ token, editRevision, history, selection });
  const pending = useRef(false);
  useLayoutEffect(() => {
    session?.attachSource(token, source);
    const previous = observed.current;
    if (previous.token !== token) pending.current = false;
    else if (
      editRevision !== previous.editRevision ||
      (history && history !== previous.history) ||
      selection !== previous.selection
    )
      pending.current = true;
    observed.current = { token, editRevision, history, selection };
    if (pending.current && source.readyForDirtyCheck) {
      pending.current = false;
      session?.commitTrackEdit();
    }
  });
  useLayoutEffect(() => () => session?.detachSource(token), [session, token]);
  return session;
}
