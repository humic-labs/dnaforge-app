import { createClient } from '../shared/ipc-contract';
import { trackViewsContract } from '../shared/ipc/track-views.contract';
import type { TrackViewsBridge } from '../shared/track-view';

export const trackViewsPreloadBridge: TrackViewsBridge = createClient(trackViewsContract);
