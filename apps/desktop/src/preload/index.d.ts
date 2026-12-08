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
  GenomeAnnotationCompactGlyphPayloadBase,
  GenomeAnnotationCompactGlyphPayloadItem,
  GenomeAnnotationFeatureModel,
  GenomeAnnotationGlyphPayload,
  GenomeAnnotationGlyphPayloadItem,
  GenomeAnnotationTileRequest,
  GenomeCancelRequestResult,
  GenomeDataInitResult,
  GenomeDebugBudgets,
  GenomeDebugOpenTimings,
  GenomeDebugQueues,
  GenomeDebugRequestKind,
  GenomeDebugRequestStatus,
  GenomeDebugRequestTrace,
  GenomeDebugSnapshot,
  GenomeDebugSourceIndexes,
  GenomeFeature,
  GenomeFeatureDetails,
  GenomeFeatureDetailsRequest,
  GenomeOpenIntent,
  GenomeOpenSource,
  GenomeSearchHit,
  GenomeSearchOptions,
  GenomeSequenceTilePayload,
  GenomeSequenceWindow,
  GenomeSequenceWindowRequest,
  GenomeSessionShell,
  GenomeTileCacheState,
  GenomeTileFidelity,
  GenomeTileRequest,
  GenomeTileState,
  GenomeTrackDescriptor,
  GenomeTrackState,
  GenomeTrackTile,
  GenomeTrackTilePayload,
  GenomeValidationState,
  IndexedGenomeManifest,
} from '../shared/indexed-genome';

export type GenomeAssemblyCapabilityReadiness = 'pending' | 'ready';

import type { entityNavigationContract } from '../shared/ipc/entity-navigation.contract';
import type { SaveAllResult } from '../shared/save-all-result';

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

  genome: ReturnType<typeof import('./indexed-genome-ipc').createIndexedGenomeIpc>;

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
