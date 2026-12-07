import type * as ipc from '../shared/ipc/contracts';
import { entityDiscoveryContract } from '../shared/ipc/entity-discovery.contract';
import { primerArtifactContract } from '../shared/ipc/primer-artifact.contract';
import { sequenceAlignmentHistoryContract } from '../shared/ipc/sequence-alignment-history.contract';
import { originalProjectContract } from '../shared/ipc/original-project.contract';
import { organizationRegistryContract } from '../shared/ipc/organization-registry.contract';
import type { molecularDataContract } from '../shared/ipc/molecular-data.contract';
import type { ScientificRecoveryPort } from '../shared/ipc/scientific-recovery.contract';
import type { LooseSequenceFilesPort } from '../shared/ipc/loose-sequence-files.contract';
import type { FeedbackPort } from '../shared/ipc/feedback.contract';
import type { HostedAllowancePort } from '../shared/ipc/hosted-allowance.contract';
import type { ClientOf } from '../shared/ipc/contract';
import type { RemoteHostsPort } from '../shared/remote-hosts';
import type { RemoteGenomicsRuntimeStatusEventV1 } from '../shared/remote-genomics-ipc';
import type { GenericMainSendChannel, MainSendArguments } from '../shared/ipc-contract';
import type { WorkspaceRendererMutationEvents } from '../shared/workspace-renderer-mutation';
import type { ThirdPartyNoticesPort } from '../shared/ipc/third-party-notices.contract';
import type { HtmlViewerDocumentsPort } from '../shared/ipc/html-viewer-documents.contract';
import type { UpdateSimulationArguments } from '../shared/update-ipc';
import type { ProteinExperimentWorkersApi } from '../shared/protein-experiment-workers';
import type {
  RendererResourceReadResponseShape,
  RendererToolCallResponseShape,
} from '../shared/agent-tools-ipc';
import type {
  AgentUserInputResponse,
  DestructiveFileConfirmResponse,
} from '../shared/agent-confirm-types';
import type { LargeFileImportDialogResponse } from '../shared/large-file-import-dialog';
import type { RuntimeProfile } from '../shared/runtime-profile';
import type {
  AssemblyAnnotationRasterReadRequestV2,
  AssemblyAnnotationRasterReadResultV2,
  AssemblyCompiledBroadRasterCellsRequestV1,
  AssemblyCompiledBroadRasterCellsResultV1,
  AssemblyCompiledBroadRasterManifestRequestV1,
  AssemblyCompiledBroadRasterManifestResultV1,
  AssemblyCompiledBroadInteractionWireHitResultV1,
  AssemblyOverviewRequest,
  AssemblyOverviewResult,
  AssemblyOverviewTextureReadResult,
  AssemblyTextureReadRequest,
  AssemblyTextureWriteRequest,
  AssemblyTextureWriteResult,
  AssemblyAnnotationProductSetInventoryReadRequestV1,
  AssemblyAnnotationProductSetInventoryReadResultV1,
  AssemblyAnnotationSceneDetailReadRequestV1,
  AssemblyAnnotationSceneDetailWireReadResultV1,
  AssemblyAnnotationSceneReadRequest,
  AssemblyAnnotationSceneWireReadResult,
  AssemblyAnnotationSearchCancelRequestV1,
  AssemblyAnnotationSearchQueryRequestV1,
  AssemblyAnnotationSearchQueryResultV1,
  AssemblyProteinSearchCancelRequestV1,
  AssemblyProteinSearchQueryRequestV1,
  AssemblyProteinSearchQueryResultV1,
  AssemblySequenceSearchRequestV1,
  AssemblySequenceSearchResultV1,
  GenomeSearchRequestIdentityV1,
  AssemblyAnnotationSceneWriteRequest,
  AssemblyAnnotationSceneWriteResult,
  AssemblyFeaturesReadRequest,
  AssemblyOverviewFeaturesReadResult,
  AssemblyFeaturesWriteRequest,
  AssemblyFeaturesWriteResult,
} from '../shared/indexed-genome';
import type {
  WorkspaceBinaryFileAtomicWriteInput,
  WorkspaceTextFileAtomicWriteInput,
  WorkspaceTextFileAtomicWriteResult,
} from '../shared/workspace-file-atomic';
import type {
  WorkspaceSyncReplicaLifecycleEvent,
  WorkspaceSyncStatusEvent,
} from '../shared/workspace-sync-ipc';
import type {
  BenchlingMigrationProgressEvent,
  BenchlingMigrationProgressSubscriptionStatus,
} from '../shared/benchling-migration-ipc';
import type {
  MigrationRenderValidationRequest,
  MigrationRenderValidationResponse,
} from '../shared/benchling-migration-render-validation';

export type {
  GenomeAnnotationCompactGlyphGeometryPayloadItem,
  GenomeAnnotationFeatureModel,
  GenomeAnnotationGlyphPayloadItem,
  GenomeCancelRequestResult,
  GenomeDataInitResult,
  GenomeDebugBudgets,
  GenomeDebugOpenTimings,
  GenomeDebugQueues,
  GenomeDebugRequestKind,
  GenomeDebugRequestStatus,
  GenomeDebugRequestTrace,
  GenomeDebugSourceIndexes,
  GenomeFeature,
  GenomeFeatureDetails,
  GenomeFeatureDetailsRequest,
  GenomeSearchHit,
  GenomeSearchOptions,
  GenomeSequenceTilePayload,
  GenomeSequenceWindow,
  GenomeSequenceWindowRequest,
  GenomeTileCacheState,
  GenomeTileFidelity,
  GenomeTileState,
  GenomeTrackState,
  GenomeValidationState,
  IndexedGenomeManifest,
} from '../shared/indexed-genome';

export type GenomeAssemblyCapabilityReadiness = 'pending' | 'ready';

import type {
  GenomeAnnotationCompactGlyphGeometryPayloadItem,
  GenomeAnnotationFeatureModel,
  GenomeAnnotationGlyphPayloadItem,
  GenomeCancelRequestResult,
  GenomeDataInitResult,
  GenomeDebugBudgets,
  GenomeDebugOpenTimings,
  GenomeDebugQueues,
  GenomeDebugRequestTrace,
  GenomeDebugSourceIndexes,
  GenomeFeature,
  GenomeFeatureDetails,
  GenomeFeatureDetailsRequest,
  GenomeSearchHit,
  GenomeSearchOptions,
  GenomeSequenceTilePayload,
  GenomeSequenceWindow,
  GenomeSequenceWindowRequest,
  GenomeTileCacheState,
  GenomeTileFidelity,
  GenomeTileState,
  GenomeValidationState,
  IndexedGenomeManifest,
  GenomeOpenIntent,
  GenomeOpenSource,
  GenomeSessionShell,
  GenomeTrackDescriptor,
} from '../shared/indexed-genome';
import type { entityNavigationContract } from '../shared/ipc/entity-navigation.contract';
import type { SaveAllResult } from '../shared/save-all-result';
export type { GenomeOpenIntent, GenomeOpenSource, GenomeSessionShell, GenomeTrackDescriptor };

export interface GenomeTileRequest {
  trackId: string;
  chrom: string;
  start: number;
  end: number;
  lod: number;
  generation: number;
  fidelity: GenomeTileFidelity;
  byteBudget?: number;
}

export type GenomeAnnotationTileRequest = GenomeTileRequest & {
  trackId: string;
};

export type GenomeAnnotationCompactGlyphPayloadBase = [
  id: string,
  type: string,
  label: string,
  startBp: number,
  endBp: number,
  strand: '+' | '-' | '.',
  lane: number,
];

export type GenomeAnnotationCompactGlyphPayloadItem =
  | GenomeAnnotationCompactGlyphPayloadBase
  | [...GenomeAnnotationCompactGlyphPayloadBase, trackId: string]
  | [...GenomeAnnotationCompactGlyphPayloadBase, trackId: string, trackLane: number]
  | [
      ...GenomeAnnotationCompactGlyphPayloadBase,
      trackId: string,
      trackLane: number,
      trackLaneCapacity: number,
    ];

export interface GenomeAnnotationGlyphPayload {
  type: 'annotation-glyphs';
  featureModel: GenomeAnnotationFeatureModel;
  glyphs: GenomeAnnotationGlyphPayloadItem[];
  compactGlyphs?: GenomeAnnotationCompactGlyphPayloadItem[];
  compactGeometry?: GenomeAnnotationCompactGlyphGeometryPayloadItem[];
  styleByType?: Record<string, { color: number }>;
  laneBounds?: {
    maxAnnotationLane: number;
    maxCdsLane: number;
  };
  droppedCount: number;
  typeFilteredCount: number;
}

export type GenomeTrackTilePayload = GenomeSequenceTilePayload | GenomeAnnotationGlyphPayload;

export interface GenomeTrackTile {
  sessionId: string;
  requestId: string;
  trackId: string;
  chrom: string;
  start: number;
  end: number;
  generation: number;
  state: GenomeTileState;
  fidelity: GenomeTileFidelity;
  validationState: GenomeValidationState;
  byteCount: number;
  recordCount: number;
  sourceRecordCount?: number;
  layerTypes?: string[];
  featureModel?: GenomeAnnotationFeatureModel;
  cacheState?: GenomeTileCacheState;
  payload?: GenomeTrackTilePayload;
  features?: GenomeFeature[];
  message?: string;
}

export interface GenomeDebugSnapshot {
  sessionId: string;
  sourceFingerprint: string;
  sourcePath: string;
  sourcePathRedacted: string;
  chrom: string;
  coordinateReady: boolean;
  validationState: GenomeValidationState;
  openedAt: number;
  trackStates: Array<Pick<GenomeTrackDescriptor, 'id' | 'kind' | 'state' | 'userState'>>;
  sourceIndexes?: GenomeDebugSourceIndexes;
  open: GenomeDebugOpenTimings;
  budgets: GenomeDebugBudgets;
  queues: GenomeDebugQueues;
  recentRequests: GenomeDebugRequestTrace[];
}

export interface ElectronAPI {
  administration: ClientOf<typeof ipc.administrationContract>;
  importReview: ClientOf<typeof ipc.importReviewContract>;
  entityDiscovery: ClientOf<typeof entityDiscoveryContract>;
  entityReconcile: ClientOf<typeof ipc.entityReconcileContract>;
  notebook: ClientOf<typeof ipc.notebookContract>;
  terminal: import('../shared/terminal-port').TerminalPort;
  startup: ClientOf<typeof ipc.startupContract>;
  platform: NodeJS.Platform;
  sequenceWheel: import('../shared/sequence-wheel-ownership').SequenceWheelBridge;
  runtime: ClientOf<typeof ipc.runtimeContract> &
    ClientOf<typeof ipc.runtimeMemoryPressureOverrideContract> &
    ClientOf<typeof ipc.runtimeProvenanceContract> & {
      getProfile(): RuntimeProfile;
    };
  molecularCatalog: ClientOf<typeof ipc.molecularCatalogContract>;
  molecularData: ClientOf<typeof molecularDataContract>;
  scientificDocuments: ClientOf<typeof ipc.scientificDocumentsContract>;
  entityNavigation: ClientOf<typeof entityNavigationContract>;
  workTasks: ClientOf<typeof import('../shared/ipc/work-tasks.contract').workTasksContract>;
  scientificObjects: ClientOf<
    typeof import('../shared/ipc/scientific-objects.contract').scientificObjectsContract
  >;
  fileAssociations: ClientOf<typeof ipc.fileAssociationsContract>;

  db: ClientOf<typeof ipc.dbContract>;

  lims: ClientOf<typeof ipc.limsContract> & ClientOf<typeof primerArtifactContract>;

  fs: ClientOf<typeof sequenceAlignmentHistoryContract> &
    ClientOf<typeof ipc.fsContract> &
    ClientOf<typeof ipc.fsInlineReferenceTargetContract> &
    ClientOf<typeof ipc.fsPackagesContract> & {
      writeWorkspaceBinaryFileAtomic(
        input: WorkspaceBinaryFileAtomicWriteInput
      ): Promise<WorkspaceTextFileAtomicWriteResult>;
      writeWorkspaceTextFileAtomic(
        input: WorkspaceTextFileAtomicWriteInput
      ): Promise<WorkspaceTextFileAtomicWriteResult>;
    };

  pdf: ClientOf<typeof ipc.pdfContract>;

  dialog: ClientOf<typeof ipc.dialogContract>;

  remoteHosts: RemoteHostsPort;
  feedback: FeedbackPort &
    ClientOf<typeof import('../shared/ipc/agent-feedback.contract').agentFeedbackContract>;
  looseSequenceFiles: LooseSequenceFilesPort;
  remoteGenomics: ClientOf<typeof ipc.remoteGenomicsContract> & {
    subscribeStatus(callback: (event: RemoteGenomicsRuntimeStatusEventV1) => void): () => void;
  };

  path: ClientOf<typeof ipc.pathContract>;

  trackViewCommands: ClientOf<
    typeof import('../shared/ipc/track-view-commands.contract').trackViewCommandsContract
  >;
  trackViews: ClientOf<typeof ipc.trackViewsContract>;
  comparisonSources: ClientOf<typeof ipc.comparisonSourcesContract>;
  contactSources: ClientOf<typeof ipc.contactSourcesContract>;
  sequenceDataLayers: ClientOf<
    typeof import('../shared/ipc/sequence-data-layers.contract').sequenceDataLayersContract
  >;
  molecularDocuments: ClientOf<typeof ipc.molecularDocumentsContract>;
  trackStore: ClientOf<typeof ipc.trackStoreContract>;
  referenceAssets: ClientOf<typeof ipc.referenceAssetsContract>;

  workspace: ClientOf<typeof originalProjectContract> &
    ClientOf<typeof ipc.workspaceBrowserContract> &
    ClientOf<typeof ipc.workspaceRelocateContract> &
    ClientOf<typeof ipc.workspaceSamplesContract> &
    ClientOf<typeof ipc.workspaceContract> &
    ClientOf<typeof ipc.workspaceNativeDocumentsContract> & {
      getPathForFile(file: File): string;
    };

  thirdPartyNotices: ThirdPartyNoticesPort;
  htmlViewerDocuments: HtmlViewerDocumentsPort;

  tracing: ClientOf<typeof ipc.tracingContract>;

  shell: ClientOf<typeof ipc.shellContract>;

  clipboard: ClientOf<typeof ipc.clipboardContract>;
  googleSheets: ClientOf<typeof ipc.googleSheetsContract>;

  genome: {
    open(source: GenomeOpenSource): Promise<GenomeSessionShell>;
    closeSession(
      sessionId: string
    ): Promise<import('../shared/indexed-genome').GenomeSessionReleaseResult>;
    upgradeSessionCapabilities(
      sessionId: string,
      source: GenomeOpenSource
    ): Promise<GenomeSessionShell>;
    getAssemblyOverview(request: AssemblyOverviewRequest): Promise<AssemblyOverviewResult>;
    readAssemblyOverviewTexture(
      request: AssemblyTextureReadRequest
    ): Promise<AssemblyOverviewTextureReadResult | null>;
    readAssemblyAnnotationRasterV2(
      request: AssemblyAnnotationRasterReadRequestV2
    ): Promise<AssemblyAnnotationRasterReadResultV2 | null>;
    prepareAssemblyAnnotationAppearanceV1(
      request: import('../shared/indexed-genome').AssemblyAnnotationAppearancePrepareRequestV1
    ): Promise<import('../shared/indexed-genome').AssemblyAnnotationAppearancePrepareResultV1>;
    readAssemblyCompiledBroadRasterManifestV1(
      request: AssemblyCompiledBroadRasterManifestRequestV1
    ): Promise<AssemblyCompiledBroadRasterManifestResultV1 | null>;
    readAssemblyCompiledBroadRasterCellsV1(
      request: AssemblyCompiledBroadRasterCellsRequestV1
    ): Promise<AssemblyCompiledBroadRasterCellsResultV1>;
    writeAssemblyOverviewTexture(
      request: AssemblyTextureWriteRequest
    ): Promise<AssemblyTextureWriteResult | null>;
    readAssemblyAnnotationScene(
      request: AssemblyAnnotationSceneReadRequest
    ): Promise<AssemblyAnnotationSceneWireReadResult | null>;
    readAssemblyAnnotationSceneDetailV1(
      request: AssemblyAnnotationSceneDetailReadRequestV1
    ): Promise<AssemblyAnnotationSceneDetailWireReadResultV1 | null>;
    readAssemblyCompiledBroadInteractionV1(
      request: AssemblyAnnotationSceneReadRequest
    ): Promise<AssemblyCompiledBroadInteractionWireHitResultV1 | null>;
    queryAssemblyAnnotationSearch(
      request: AssemblyAnnotationSearchQueryRequestV1
    ): Promise<AssemblyAnnotationSearchQueryResultV1 | null>;
    cancelAssemblyAnnotationSearch(
      request: AssemblyAnnotationSearchCancelRequestV1
    ): Promise<boolean>;
    queryAssemblyProteinSearch(
      request: AssemblyProteinSearchQueryRequestV1
    ): Promise<AssemblyProteinSearchQueryResultV1 | null>;
    cancelAssemblyProteinSearch(request: AssemblyProteinSearchCancelRequestV1): Promise<boolean>;
    readAssemblyAnnotationProductSetInventoryV1(
      request: AssemblyAnnotationProductSetInventoryReadRequestV1
    ): Promise<AssemblyAnnotationProductSetInventoryReadResultV1>;
    writeAssemblyAnnotationScene(
      request: AssemblyAnnotationSceneWriteRequest
    ): Promise<AssemblyAnnotationSceneWriteResult | null>;
    readAssemblyOverviewFeatures(
      request: AssemblyFeaturesReadRequest
    ): Promise<AssemblyOverviewFeaturesReadResult | null>;
    writeAssemblyOverviewFeatures(
      request: AssemblyFeaturesWriteRequest
    ): Promise<AssemblyFeaturesWriteResult | null>;
    init(manifest: IndexedGenomeManifest): Promise<GenomeDataInitResult>;
    getTrackTile(
      sessionId: string,
      request: GenomeTileRequest,
      requestId?: string
    ): Promise<GenomeTrackTile>;
    getAnnotationTile(
      sessionId: string,
      request: GenomeAnnotationTileRequest,
      requestId?: string
    ): Promise<GenomeTrackTile>;
    getDebugSnapshot(sessionId: string): Promise<GenomeDebugSnapshot>;
    getSession(sessionId: string): Promise<GenomeSessionShell>;
    cancelRequest(sessionId: string, requestId: string): Promise<GenomeCancelRequestResult>;
    getFeatureDetails(
      sessionId: string,
      request: GenomeFeatureDetailsRequest,
      requestId?: string
    ): Promise<GenomeFeatureDetails>;
    getFeatureDetailsByManifest(
      manifest: IndexedGenomeManifest,
      request: GenomeFeatureDetailsRequest
    ): Promise<GenomeFeatureDetails>;
    getSequenceWindow(
      sessionId: string,
      request: GenomeSequenceWindowRequest,
      requestId?: string
    ): Promise<GenomeSequenceWindow>;
    getSequence(
      manifest: IndexedGenomeManifest,
      chrom: string,
      start: number,
      end: number
    ): Promise<string>;
    getFeatures(
      manifest: IndexedGenomeManifest,
      chrom: string,
      start: number,
      end: number,
      zoomLevel: number
    ): Promise<GenomeFeature[]>;
    searchSequence(
      manifest: IndexedGenomeManifest,
      chrom: string,
      motif: string,
      opts: GenomeSearchOptions | undefined,
      control: GenomeSearchRequestIdentityV1
    ): Promise<GenomeSearchHit[]>;
    searchAssemblySequence(
      request: AssemblySequenceSearchRequestV1
    ): Promise<AssemblySequenceSearchResultV1>;
    cancelSequenceSearch(request: GenomeSearchRequestIdentityV1): Promise<boolean>;
  };

  window: ClientOf<typeof ipc.windowContract>;

  on<C extends GenericMainSendChannel>(
    channel: C,
    callback: (...args: MainSendArguments<C>) => void
  ): () => void;

  proteinExperimentWorkers: ProteinExperimentWorkersApi;

  agentTools: ClientOf<typeof ipc.agentToolsContract> & {
    respond(requestId: string, response: RendererToolCallResponseShape): void;
    respondResource(requestId: string, response: RendererResourceReadResponseShape): void;
  };

  agentConfirm: ClientOf<typeof ipc.agentConfirmContract> & {
    respond(requestId: string, response: DestructiveFileConfirmResponse): void;
    respondUserInput(requestId: string, response: AgentUserInputResponse): void;
  };

  largeFileImportDialog: ClientOf<typeof ipc.largeFileImportDialogContract> & {
    respond(requestId: string, response: LargeFileImportDialogResponse): void;
  };

  app: ClientOf<typeof ipc.appDirtyStateContract> & {
    saveAllDone(requestId: string, result?: SaveAllResult): void;
  };

  keyring: ClientOf<typeof ipc.keyringContract>;

  genomeCredentials: ClientOf<typeof ipc.genomeCredentialsContract>;

  compute: ClientOf<typeof ipc.computeContract>;

  auth: ClientOf<typeof ipc.authContract>;

  hostedAi: HostedAllowancePort & ClientOf<typeof ipc.hostedAiGatewayContract>;

  hostedCodex: ClientOf<typeof ipc.hostedCodexContract>;

  workspaceMutations: WorkspaceRendererMutationEvents;
  cloudSync: ClientOf<typeof organizationRegistryContract> &
    ScientificRecoveryPort &
    ClientOf<typeof ipc.cloudSyncBackupContract> &
    ClientOf<typeof ipc.cloudSyncDeepShareContract> &
    ClientOf<typeof ipc.cloudSyncContract> & {
      subscribeStatus(
        workspaceUuid: string,
        callback: (event: WorkspaceSyncStatusEvent) => void
      ): () => void;
      onReplicaLifecycle(
        callback: (event: WorkspaceSyncReplicaLifecycleEvent) => void | Promise<void>
      ): () => void;
    };

  benchlingMigration: ClientOf<typeof ipc.benchlingMigrationContract> & {
    subscribeProgress(
      runId: string,
      callback: (event: BenchlingMigrationProgressEvent) => void,
      onStatus?: (status: BenchlingMigrationProgressSubscriptionStatus) => void
    ): () => void;
    onRenderValidationRequest(
      callback: (request: MigrationRenderValidationRequest) => void
    ): () => void;
    respondRenderValidation(requestId: string, response: MigrationRenderValidationResponse): void;
  };

  agentCapabilities: ClientOf<typeof ipc.agentCapabilitiesContract>;

  agentAttachments: ClientOf<typeof ipc.agentAttachmentsContract>;

  agentSdk: ClientOf<typeof ipc.agentSdkContract> &
    ClientOf<typeof ipc.agentSdkMcpHttpListenerContract>;

  agentSession: ClientOf<typeof ipc.agentSessionContract>;

  conversationLedger: ClientOf<typeof ipc.conversationLedgerContract>;

  update: ClientOf<typeof ipc.updateContract> & {
    simulate?(...args: UpdateSimulationArguments): Promise<void>;
  };

  config: ClientOf<typeof ipc.configContract>;

  analytics: ClientOf<typeof ipc.analyticsContract>;

  reportRendererError(payload: {
    errorClass: string;
    source: 'error' | 'unhandledrejection';
  }): void;

  sendBreadcrumbs(lines: string[]): void;

  convertFileSrc(filePath: string): Promise<string>;

  internalFixtures: ClientOf<typeof ipc.internalFixturesContract>;

  getPathForFile(file: File): string;
}

declare global {
  interface Window {
    electronAPI: ElectronAPI;
  }
}
