import { create } from 'zustand';
import { toUserMessage } from '@waypoint/user-messages';
import { useToastStore } from '../../stores/toast-store';
import { sequenceDocumentKey } from '../../shared/managed-sequence-document';
import type { ReadTrackLayout } from '../../shared/read-track-layout';
import type {
  SavedTrackView,
  SaveTrackViewRequest,
  SequenceTrackViewState,
} from '../../shared/track-view';
import { useCanvasStore } from '../canvas/public/store';
import { createTrackViewAutosave } from './track-view-autosave';
import { saveTrackView } from './track-view-library';
import { sequenceTrackViewSnapshot } from './sequence-track-view';

export function findReadViewTab(tabId: string) {
  for (const panel of Object.values(useCanvasStore.getState().panels)) {
    const tab = panel.tabs.find((candidate) => candidate.id === tabId);
    if (tab) return { panel, tab };
  }
}

type ReadViewEdit = {
  state: SequenceTrackViewState;
  referenceName: string;
  length: number;
  workspaceRoot?: string;
  updatedAt: string;
};

const sessions = new Map<string, ReturnType<typeof newSession>>();
export const useReadViewSaveErrors = create<Record<string, string | undefined>>(() => ({}));

function newSession(tabId: string, saved?: SavedTrackView) {
  const id = saved?.document.id ?? `track-view-${crypto.randomUUID()}`;
  const createdAt = saved?.document.createdAt ?? new Date().toISOString();
  let requestedName: string | undefined;
  let lastEdit: ReadViewEdit | undefined;
  let firstRequest: { request: SaveTrackViewRequest; edit: ReadViewEdit } | undefined;
  const queue = createTrackViewAutosave<ReadViewEdit>(
    async (edit) => {
      const boundId = saved?.document.id;
      if (!saved && firstRequest && firstRequest.edit !== edit) {
        saved = (await saveTrackView(firstRequest.request)).saved;
        firstRequest = undefined;
      }
      const previous = saved;
      const name = requestedName ?? previous?.document.name ?? 'Track view';
      const document = {
        ...previous?.document,
        ...sequenceTrackViewSnapshot(edit.state, edit.referenceName, edit.length),
        schema: 'dnaforge.track-view.v3',
        kind: 'track-view',
        id: previous?.document.id ?? id,
        name,
        createdAt,
        updatedAt: edit.updatedAt,
      };
      const request: SaveTrackViewRequest = {
        document,
        expectedRevision: previous?.revision ?? null,
        ...(previous
          ? {
              baseDocument: previous.document,
              destination: {
                path: previous.path,
                workspaceRoot: previous.workspaceRoot ?? previous.path.replace(/[\\/][^\\/]+$/, ''),
              },
            }
          : { createDated: { workspaceRoot: edit.workspaceRoot } }),
      };
      if (!previous && !firstRequest) firstRequest = { request, edit };
      const result = await saveTrackView(firstRequest?.request ?? request);
      firstRequest = undefined;
      saved = result.saved;
      if (requestedName === name) requestedName = undefined;
      useReadViewSaveErrors.setState({ [tabId]: result.warning });
      const owner = findReadViewTab(tabId);
      if (
        owner?.tab.sequenceDocument &&
        sequenceDocumentKey(owner.tab.sequenceDocument) ===
          sequenceDocumentKey(edit.state.reference) &&
        (!owner.tab.trackView || owner.tab.trackView.document.id === boundId)
      )
        useCanvasStore
          .getState()
          .retargetTab(
            owner.panel.id,
            tabId,
            { type: 'sequence', sequenceDocument: edit.state.reference },
            { label: saved.document.name, trackView: saved }
          );
    },
    (error) =>
      useReadViewSaveErrors.setState({
        [tabId]: error instanceof Error ? error.message : String(error),
      })
  );
  return {
    rename(name: string) {
      const document = saved?.document;
      if (!document?.sequenceView) return;
      const edit = lastEdit ?? {
        state: document.sequenceView,
        referenceName: document.reference.name,
        length: document.reference.chromosomes[0].length,
      };
      requestedName = name;
      queue.commit({ ...edit, updatedAt: new Date().toISOString() });
    },
    commit(edit: ReadViewEdit) {
      lastEdit = edit;
      queue.commit(edit);
    },
    flush: queue.flush,
  };
}

function readViewSession(tabId: string) {
  const owner = findReadViewTab(tabId);
  if (!owner) return;
  let session = sessions.get(tabId);
  if (!session) {
    session = newSession(tabId, owner.tab.trackView);
    sessions.set(tabId, session);
    const allocated = session;
    const unsubscribe = useCanvasStore.subscribe((state, previous) => {
      if (state.panels === previous.panels || findReadViewTab(tabId)) return;
      unsubscribe();
      const finish = async () => {
        if (!(await allocated.flush())) {
          const error = useReadViewSaveErrors.getState()[tabId];
          useToastStore.getState().addRichToast({
            definition: 'track-view-failed',
            message: toUserMessage(
              error || 'The closed Track view could not be saved.',
              'operation.failed'
            ),
            actions: [{ label: 'Retry saving Track view', onClick: finish }],
          });
        }
        if (sessions.get(tabId) === allocated) sessions.delete(tabId);
        useReadViewSaveErrors.setState((state) => {
          const { [tabId]: _discarded, ...rest } = state;
          return rest;
        }, true);
      };
      void finish();
    });
  }
  return session;
}

export function renameReadTrackView(tabId: string, name: string) {
  readViewSession(tabId)?.rename(name);
}

export function commitReadTrackView(tabId: string, edit: Omit<ReadViewEdit, 'updatedAt'>) {
  readViewSession(tabId)?.commit({ ...edit, updatedAt: new Date().toISOString() });
}

export function flushReadTrackView(tabId: string) {
  return sessions.get(tabId)?.flush();
}

export function updateReadViewLayout(tabId: string, layout: ReadTrackLayout) {
  const owner = findReadViewTab(tabId);
  if (owner)
    useCanvasStore
      .getState()
      .setTabViewState(owner.panel.id, tabId, { sequenceReadTrackLayout: layout });
}
