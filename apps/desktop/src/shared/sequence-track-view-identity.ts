import type { SavedTrackView } from './track-view';
import { sha256Hex } from './sha256-sync';

export function savedSequenceViewTabId(saved: SavedTrackView) {
  return 'sequence-view-' + sha256Hex(saved.workspaceRoot ?? '', '\0', saved.document.id);
}
