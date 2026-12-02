import type { SavedTrackView, SaveTrackViewRequest, TrackViewList } from '../track-view';
import { defineGroup, invoke } from './contract';

export const trackViewsContract = defineGroup('trackViews', {
  locations: invoke<[], { defaultDirectory: string; homeDirectory: string }>(),
  list: invoke<[], TrackViewList>(),
  read: invoke<[id: string], SavedTrackView>(),
  save: invoke<[request: SaveTrackViewRequest], SavedTrackView>(),
});
