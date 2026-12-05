import type { PinTrackViewFileRequest, PinnedTrackViewFile } from '../track-view-reference';
import type { SavedTrackView, SaveTrackViewRequest, TrackViewList } from '../track-view';
import { defineGroup, invoke } from './contract';

export const trackViewsContract = defineGroup('trackViews', {
  pinFile: invoke<[request: PinTrackViewFileRequest], PinnedTrackViewFile>(),
  locations: invoke<[], { defaultDirectory: string; homeDirectory: string }>(),
  list: invoke<[scope?: { workspaceRoot: string | null }], TrackViewList>(),
  read: invoke<[id: string], SavedTrackView>(),
  save: invoke<[request: SaveTrackViewRequest], SavedTrackView>(),
});
