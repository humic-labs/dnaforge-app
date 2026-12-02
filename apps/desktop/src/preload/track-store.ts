import { createClient } from '../shared/ipc-contract';
import { trackStoreContract } from '../shared/ipc/track-store.contract';
import type { TrackStoreBridge } from '../shared/track-store';

export const trackStorePreloadBridge: TrackStoreBridge = createClient(trackStoreContract);
