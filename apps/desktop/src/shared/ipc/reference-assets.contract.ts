import type {
  HostedReferenceCatalogEntryV1,
  OpenReferenceVersionV1,
  PreparedReferenceAssemblyEntryV1,
  ReferenceAssetGetHostedPreparationStatusRequestV1,
  ReferenceAssetGetLocalPreparationStatusRequestV1,
  ReferenceAssetHostedInstallProgressV1,
  ReferenceAssetHostedPreparationStatusV1,
  ReferenceAssetImportHubGenomeRequestV1,
  ReferenceAssetImportHubGenomeResultV1,
  ReferenceAssetImportLocalRequestV1,
  ReferenceAssetImportLocalResultV1,
  ReferenceAssetInstallHostedRequestV1,
  ReferenceAssetInstallHostedResultV1,
  ReferenceAssetLocalPreparationStatusV1,
  ReferenceAssetPreparationProgressV1,
  ReferenceAssetRetryLocalRequestV1,
  ReferenceAssetRetryLocalResultV1,
} from '../reference-assets-ipc';
import { defineGroup, event, invoke } from './contract';

export const referenceAssetsContract = defineGroup('referenceAssets', {
  importLocal: invoke<
    [request: ReferenceAssetImportLocalRequestV1],
    ReferenceAssetImportLocalResultV1
  >(),
  importHubGenome: invoke<
    [request: ReferenceAssetImportHubGenomeRequestV1],
    ReferenceAssetImportHubGenomeResultV1
  >(),
  listLocal: invoke<[], readonly PreparedReferenceAssemblyEntryV1[]>(),
  getLocalPreparationStatus: invoke<
    [request: ReferenceAssetGetLocalPreparationStatusRequestV1],
    ReferenceAssetLocalPreparationStatusV1 | null
  >(),
  retryLocal: invoke<
    [request: ReferenceAssetRetryLocalRequestV1],
    ReferenceAssetRetryLocalResultV1
  >(),
  setOpenVersions: invoke<[versions: readonly OpenReferenceVersionV1[]], void>(),
  listHosted: invoke<[], readonly HostedReferenceCatalogEntryV1[]>(),
  getHostedPreparationStatus: invoke<
    [request: ReferenceAssetGetHostedPreparationStatusRequestV1],
    ReferenceAssetHostedPreparationStatusV1 | null
  >(),
  installHosted: invoke<
    [request: ReferenceAssetInstallHostedRequestV1],
    ReferenceAssetInstallHostedResultV1
  >(),
  onPreparationProgress: event<[progress: ReferenceAssetPreparationProgressV1]>().channel(
    'referenceAssets:preparationProgress'
  ),
  onHostedInstallProgress: event<[progress: ReferenceAssetHostedInstallProgressV1]>().channel(
    'referenceAssets:hostedInstallProgress'
  ),
});
