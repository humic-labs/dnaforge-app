import {
  getSavedTrackViewState,
  withSavedTrackViewState,
  type SavedTrackView,
} from '../../shared/track-view';
import { resolveSavedSequenceTrackDocument } from './sequence-track-view';
import { saveTrackView } from './track-view-library';

export type SavedViewEdit =
  | { type: 'rename'; name: string }
  | { type: 'link' | 'unlink'; sequenceId: string }
  | { type: 'archive' | 'restore' };

export async function editSavedTrackView(saved: SavedTrackView, edit: SavedViewEdit) {
  const resolved = await resolveSavedSequenceTrackDocument(saved.document);
  const state = getSavedTrackViewState(resolved.document, resolved.stack);
  let next = state;
  let name = saved.document.name;
  switch (edit.type) {
    case 'rename':
      name = edit.name.trim();
      if (!name || name.length > 200) throw new Error('Enter a name between 1 and 200 characters.');
      break;
    case 'link':
      if (
        !state.associations.some((a) => a.sequenceId === edit.sequenceId && a.role === 'explicit')
      ) {
        next = {
          ...state,
          associations: [...state.associations, { sequenceId: edit.sequenceId, role: 'explicit' }],
        };
      }
      break;
    case 'unlink':
      next = {
        ...state,
        associations: state.associations.filter(
          (a) => a.sequenceId !== edit.sequenceId || a.role !== 'explicit'
        ),
      };
      break;
    case 'archive':
    case 'restore':
      next = { ...state, archived: edit.type === 'archive' };
      break;
  }
  const document = withSavedTrackViewState(
    { ...resolved.document, name, updatedAt: new Date().toISOString() },
    next,
    saved.document.sequenceView?.alignment?.sessionId
  );
  return saveTrackView({
    document,
    expectedRevision: saved.revision,
    baseDocument: saved.document,
    ...(saved.workspaceRoot
      ? { destination: { path: saved.path, workspaceRoot: saved.workspaceRoot } }
      : {}),
  });
}
