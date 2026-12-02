import { createClient } from '../shared/ipc-contract';
import { referenceAssetsContract } from '../shared/ipc/reference-assets.contract';
import type { ReferenceAssetsBridge } from '../shared/reference-assets-bridge';
export type { ReferenceAssetsBridge } from '../shared/reference-assets-bridge';

export const referenceAssetsPreloadBridge: ReferenceAssetsBridge = createClient(
  referenceAssetsContract
);
