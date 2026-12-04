import { platform } from '../../platform';
import {
  TRACK_VIEW_SCHEMA,
  TRACK_VIEW_SUFFIX,
  type SequenceTrackViewState,
} from '../../shared/track-view';
import { openTrackView, openSavedTrackView } from '../sequence/public/open-track-view';
import { saveTrackView, sequenceTrackViewSnapshot } from '../sequence/public/track-view-library';
import type { VerificationSession } from './types';
import { readSequenceFile } from './utils/alignment-api';

export async function openSessionTrackView({
  reference,
  referencePath,
  workspaceRoot,
  session,
  cloneCheckKey,
}: {
  reference: SequenceTrackViewState['reference'];
  referencePath: string;
  workspaceRoot?: string;
  session: VerificationSession;
  cloneCheckKey?: string;
}) {
  if (session.alignmentOperation?.status !== 'succeeded' || !session.tracks.length)
    throw new Error(
      session.alignmentOperation?.attachmentError ?? 'The alignment produced no tracks to open.'
    );
  const key = cloneCheckKey ?? session.id;
  const documentId = 'track-view-' + key;
  const existing = (await platform().trackViews.list()).views.find(
    (saved) =>
      saved.document.id === documentId && (!workspaceRoot || saved.workspaceRoot === workspaceRoot)
  );
  if (existing)
    return {
      view: { documentId, path: existing.path, tabId: await openTrackView(existing.path) },
      warning: undefined,
    };
  let tabId: string | undefined;

  const name = referencePath.split(/[\\/]/).pop() ?? 'Reference';
  const state: SequenceTrackViewState = {
    reference,
    attachments: [],
    layout: { version: 1, rows: [], tracks: {} },
    alignment: {
      sessionId: session.id,
      viewMode: 'stacked',
      selectedTrackId: session.tracks[0].id,
      hiddenTrackIds: [],
      trackIds: session.tracks.map((track) => track.id),
      alignmentVisible: true,
    },
  };
  const saved = await saveTrackView(
    {
      expectedRevision: null,
      ...(workspaceRoot
        ? {
            destination: {
              workspaceRoot,
              path:
                workspaceRoot +
                '/' +
                (cloneCheckKey ? 'Clone check ' + key.slice(0, 16) : 'Alignment ' + key) +
                TRACK_VIEW_SUFFIX,
            },
          }
        : { createDated: {} }),
      document: {
        ...sequenceTrackViewSnapshot(state, name, (await readSequenceFile(referencePath)).length),
        id: documentId,
        kind: 'track-view',
        schema: TRACK_VIEW_SCHEMA,
        name: session.name,
        createdAt: session.createdAt,
        updatedAt: session.createdAt,
      },
    },
    async (result) => {
      tabId = await openSavedTrackView(result, {});
    }
  );
  return {
    view: {
      documentId,
      path: saved.saved.path,
      tabId: tabId ?? (await openTrackView(saved.saved.path)),
    },
    warning: saved.warning,
  };
}
