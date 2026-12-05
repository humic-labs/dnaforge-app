import type { workspaceContract } from '../shared/ipc/workspace.contract';
import type { shellContract } from '../shared/ipc/shell.contract';
import type { agentSdkContract } from '../shared/ipc/agent-sdk.contract';
import type { agentSdkMcpHttpListenerContract } from '../shared/ipc/agent-sdk-mcp-http-listener.contract';
import type { benchlingMigrationContract } from '../shared/ipc/benchling-migration.contract';
import type { cloudSyncContract } from '../shared/ipc/cloud-sync.contract';
import type { organizationRegistryContract } from '../shared/ipc/organization-registry.contract';
import type { cloudSyncBackupContract } from '../shared/ipc/cloud-sync-backup.contract';
import type { cloudSyncDeepShareContract } from '../shared/ipc/cloud-sync-deep-share.contract';
import type {
  AppendProjectMemoryEventInput,
  ProjectMemorySnapshot,
} from '../db/project-memory-owner';
import type { SaveAllResult } from '../shared/save-all-result';
import type { SqliteIpcValue } from '../shared/sqlite-ipc';
import type { ArtifactFiles, ArtifactDatabase, ArtifactRegistryIO } from '../shared/artifact-io';
import type {
  NativeNotebookRequest,
  NotebookDocumentSnapshot,
  NativeNotebookCreateRequest,
  NativeNotebookCreateResult,
} from '../shared/notebook-document';
import type {
  IndexedFastaSourcePositionRequest,
  SequenceTextRangeRequest,
  SequenceTextRangeResult,
} from '../shared/sequence-text-range';
import type { EntityNavigationTarget } from '../shared/entity-navigation';
import type { administrationContract } from '../shared/ipc/administration.contract';
import type { agentAttachmentsContract } from '../shared/ipc/agent-attachments.contract';
import type { agentCapabilitiesContract } from '../shared/ipc/agent-capabilities.contract';
import type { agentSessionContract } from '../shared/ipc/agent-session.contract';
import type { clipboardContract } from '../shared/ipc/clipboard.contract';
import type { computeContract } from '../shared/ipc/compute.contract';
import type { configContract } from '../shared/ipc/config.contract';
import type { conversationLedgerContract } from '../shared/ipc/conversation-ledger.contract';
import type { dialogContract } from '../shared/ipc/dialog.contract';
import type { fsContract } from '../shared/ipc/fs.contract';
import type { fsInlineReferenceTargetContract } from '../shared/ipc/fs-inline-reference-target.contract';
import type { fsPackagesContract } from '../shared/ipc/fs-packages.contract';
import type { genomeCredentialsContract } from '../shared/ipc/genome-credentials.contract';
import type { importReviewContract } from '../shared/ipc/import-review.contract';
import type { internalFixturesContract } from '../shared/ipc/internal-fixtures.contract';
import type { keyringContract } from '../shared/ipc/keyring.contract';
import type { limsContract } from '../shared/ipc/lims.contract';
import type { pathContract } from '../shared/ipc/path.contract';
import type { pdfContract } from '../shared/ipc/pdf.contract';
import type { primerArtifactContract } from '../shared/ipc/primer-artifact.contract';
import type { scientificDocumentsContract } from '../shared/ipc/scientific-documents.contract';
import type { sequenceAlignmentHistoryContract } from '../shared/ipc/sequence-alignment-history.contract';
import type { windowContract } from '../shared/ipc/window.contract';
import type { AnyContractGroup, ClientOf } from '../shared/ipc/contract';
import type { entityNavigationContract } from '../shared/ipc/entity-navigation.contract';
import type { ScientificRecoveryPort } from '../shared/ipc/scientific-recovery.contract';
import type { AgentFeedbackInput, AgentFeedbackResult } from '../shared/agent-feedback';
import type { RemoteHostsPort } from '../shared/remote-hosts';
import type { OriginalProjectPort } from '../shared/ipc/original-project.contract';
import type { ShellReadinessBridge } from '../shared/shell-readiness';
import type {
  RemoteAlignmentConnectRequestV1,
  RemoteAlignmentMaterializationV1,
  RemoteSignalConnectRequestV1,
  RemoteSignalMaterializationV1,
  RemoteEndpointProfileV1,
  RemoteExplorerSessionV1,
  RemoteExplorerClosedEventV1,
  RemoteDirectoryListingV1,
  RemoteSshAuthPromptV1,
  RemoteGenomicsRuntimeStatusEventV1,
  RemoteGenomicsRuntimeStatusV1,
} from '../shared/remote-genomics-ipc';
import type { NativeDocumentWorkspaceRootsRequest } from '../shared/native-document-workspaces';
import type { WorkspaceRendererMutationEvents } from '../shared/workspace-renderer-mutation';
import type { GenericMainSendChannel, MainSendArguments } from '../shared/ipc-contract';
import type { DirtyWorkState } from '../shared/dirty-work-state';
import type { UpdateInstallResult, UpdateSimulationArguments } from '../shared/update-ipc';
import type { PrepackedAnnotationSceneLoadInput } from '@waypoint/genome-renderer';
import type { UnpackedPartitionedTranscriptSceneBinaryV4 } from '@waypoint/genome-renderer/pure';
import type {
  AssemblyAnnotationRasterReadRequestV2,
  AssemblyAnnotationRasterReadResultV2,
  AssemblyCompiledBroadRasterCellsRequestV1,
  AssemblyCompiledBroadRasterCellsResultV1,
  AssemblyCompiledBroadRasterManifestRequestV1,
  AssemblyCompiledBroadRasterManifestResultV1,
  AssemblyCompiledBroadInteractionHitResultV1,
  AssemblyOverviewRequest,
  AssemblyOverviewResult,
  AssemblyOverviewTextureReadResult,
  AssemblyTextureReadRequest,
  AssemblyTextureWriteRequest,
  AssemblyTextureWriteResult,
  AssemblyAnnotationProductSetInventoryReadRequestV1,
  AssemblyAnnotationProductSetInventoryReadResultV1,
  AssemblyAnnotationSceneDetailReadResultV1,
  AssemblyAnnotationSceneDetailReadRequestV1,
  AssemblyAnnotationSceneReadRequest,
  AssemblyAnnotationSceneReadResult,
  AssemblyReferenceAssetGenerationV1,
  AssemblyAnnotationSearchCancelRequestV1,
  AssemblyAnnotationSearchQueryRequestV1,
  AssemblyAnnotationSearchQueryResultV1,
  AssemblyProteinSearchCancelRequestV1,
  AssemblyProteinSearchQueryRequestV1,
  AssemblyProteinSearchQueryResultV1,
  AssemblySequenceSearchRequestV1,
  AssemblySequenceSearchResultV1,
  AssemblyAnnotationSceneWriteRequest,
  AssemblyAnnotationSceneWriteResult,
  AssemblyFeaturesReadRequest,
  AssemblyOverviewFeaturesReadResult,
  AssemblyFeaturesWriteRequest,
  AssemblyFeaturesWriteResult,
  GenomeDataInitResult,
  GenomeAnnotationTileRequest,
  GenomeCancelRequestResult,
  GenomeDebugSnapshot,
  GenomeFeature,
  GenomeFeatureDetails,
  GenomeFeatureDetailsRequest,
  GenomeOpenSource,
  GenomeSearchHit,
  GenomeSearchOptions,
  GenomeSearchRequestIdentityV1,
  GenomeSequenceWindow,
  GenomeSequenceWindowRequest,
  GenomeSessionShell,
  GenomeSessionReleaseResult,
  GenomeTileRequest,
  GenomeTrackTile,
  IndexedGenomeManifest,
} from '../shared/indexed-genome';

export interface GenomeSearchRequestControlV1 extends GenomeSearchRequestIdentityV1 {
  signal?: AbortSignal;
}

export type TrustedAssemblyAnnotationSceneV4 = UnpackedPartitionedTranscriptSceneBinaryV4 & {
  rendererAdmissionCapability: NonNullable<
    PrepackedAnnotationSceneLoadInput['trustedRendererAdmissionV4']
  >;
  rendererAdmissionProvenance: NonNullable<
    PrepackedAnnotationSceneLoadInput['trustedRendererAdmissionProvenanceV4']
  >;
  rendererAdmissionLoadIdentity: NonNullable<
    PrepackedAnnotationSceneLoadInput['trustedRendererAdmissionLoadIdentityV4']
  >;
  colorRoles?: PrepackedAnnotationSceneLoadInput['colorRoles'];
};
import type {
  CreateSampleWorkspaceInstanceRequest,
  SampleWorkspaceInstanceResult,
} from '../shared/sample-workspace-ipc';
import type {
  IdentifyOriginalDefaultProjectRequest,
  OriginalDefaultProjectResolution,
} from '../shared/first-project';
import type {
  RelocateEntityFileInput,
  RelocateEntityFileResult,
  RetryRelocationDeliveryInput,
} from '../shared/workspace-relocate-types';
import type {
  WorkspaceListChildrenRequest,
  NativeCatalogRecordReconcileRequest,
  WorkspaceListChildrenResult,
} from '../shared/workspace-browser-types';
import type { TrackStoreBridge } from '../shared/track-store';
import type { TrackViewsBridge } from '../shared/track-view';
import type { MolecularDocumentsBridge } from '../shared/molecular-document';
import type { ReferenceAssetsBridge } from './reference-assets';
import type {
  CommitChatTurnTerminalStateRequest,
  CommitChatTurnTerminalStateResult,
  CreateChatTurnWithUserMessageRequest,
} from '../shared/chat-turn-ipc';

import type {
  AgentUserInputRequest,
  AgentUserInputResponse,
  DestructiveFileConfirmRequest,
  DestructiveFileConfirmResponse,
} from '../shared/agent-confirm-types';
import type {
  LargeFileImportDialogRequest,
  LargeFileImportDialogResponse,
} from '../shared/large-file-import-dialog';
import type { RuntimeProfile, RuntimeProvenance } from '../shared/runtime-profile';
import type { MemoryPressureLevel, MemoryPressureSnapshot } from '../shared/memory-pressure';
import type { ResourcePressureSnapshot } from '../shared/resource-pressure';
import type {
  AnalyticsIdentityContext,
  AnalyticsIdentitySyncResult,
  AnalyticsRuntimeConfig,
  RendererWorkflowTelemetryRequest,
} from '../shared/analytics-types';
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
import type {
  RendererAgentBridgeCancelPayload,
  RendererAgentBridgePayload,
  RendererToolCallResponseShape,
} from '../shared/agent-tools-ipc';

export type * from '../shared/agent-runtime-ipc';
export type * from '../shared/agent-capability-controls';

type PlatformMethod<Method> = Method extends (...args: infer Args) => infer Result
  ? { call(...args: Args): Result }['call']
  : Method;

type PlatformPort<Group extends AnyContractGroup> = {
  -readonly [Name in keyof ClientOf<Group>]: PlatformMethod<ClientOf<Group>[Name]>;
};

export interface PlatformBridge {
  entityDiscovery: import('../shared/ipc/contract').ClientOf<
    typeof import('../shared/ipc/entity-discovery.contract').entityDiscoveryContract
  >;
  entityReconcile?: import('../shared/ipc/contract').ClientOf<
    typeof import('../shared/ipc/entity-reconcile.contract').entityReconcileContract
  >;
  notebook: {
    migrateLegacyProjectFiles(request: {
      workspaceRoot: string;
    }): Promise<import('../shared/notebook-document').NotebookLegacyProjectMigrationResult>;
    resolveResourceReference?(
      request: import('../shared/project-resource-reference').ResolveNotebookResourceReferenceRequest
    ): Promise<import('../shared/project-resource-reference').ResolvedProjectResourceReference>;
    inspectConflict?(
      documentId: string
    ): Promise<import('../shared/notebook-conflict').NotebookConflictComparison>;
    resolveConflict?(
      request: import('../shared/notebook-conflict').ResolveNotebookConflictRequest
    ): Promise<import('../shared/notebook-conflict').NotebookConflictResolution>;
    onMarkdownAdoptionFailed?(
      listener: (issue: import('../shared/markdown-notebook').MarkdownNotebookAdoptionIssue) => void
    ): () => void;
    adoptMarkdown?(
      request: import('../shared/markdown-notebook').MarkdownNotebookAdoptionRequest
    ): Promise<import('../shared/markdown-notebook').MarkdownNotebookAdoption | null>;
    onMarkdownAdopted?(
      listener: (result: import('../shared/markdown-notebook').MarkdownNotebookAdoption) => void
    ): () => void;
    create(request: NativeNotebookCreateRequest): Promise<NativeNotebookCreateResult>;
    completeLegacyDraftMigration(pendingIds: readonly string[]): Promise<void>;
    execute(request: NativeNotebookRequest): Promise<NotebookDocumentSnapshot>;
    onChanged(listener: (snapshot: NotebookDocumentSnapshot) => void): () => void;
  };
  administration: PlatformPort<typeof administrationContract>;
  hostedAi: import('../shared/ipc/hosted-allowance.contract').HostedAllowancePort;
  terminal?: import('../shared/terminal-port').TerminalPort;
  startup: ShellReadinessBridge;
  sequenceWheel?: import('../shared/sequence-wheel-ownership').SequenceWheelBridge;
  runtime: {
    getProfile(): RuntimeProfile;
    getProvenance(): Promise<RuntimeProvenance>;
    sampleMemoryPressure(): Promise<MemoryPressureSnapshot>;
    sampleResourcePressure(): Promise<ResourcePressureSnapshot>;
    onMemoryPressureChanged(callback: (snapshot: MemoryPressureSnapshot) => void): () => void;
    forceMemoryPressure(level: MemoryPressureLevel | null): Promise<MemoryPressureSnapshot>;
  };
  molecularCatalog: import('../shared/molecular-catalog').MolecularCatalogAPI;
  molecularData: import('../shared/molecular-data-ipc').MolecularDataAPI;
  scientificDocuments: PlatformPort<typeof scientificDocumentsContract>;
  entityNavigation: ClientOf<typeof entityNavigationContract> & {
    onOpen(callback: (targets: EntityNavigationTarget[]) => void): () => void;
  };
  workTasks: import('../shared/ipc/contract').ClientOf<
    typeof import('../shared/ipc/work-tasks.contract').workTasksContract
  >;
  scientificObjects: import('../shared/ipc/contract').ClientOf<
    typeof import('../shared/ipc/scientific-objects.contract').scientificObjectsContract
  >;
  fileAssociations: ClientOf<
    typeof import('../shared/ipc/file-associations.contract').fileAssociationsContract
  >;
  db: ArtifactDatabase &
    import('../shared/ipc/contract').ClientOf<
      typeof import('../shared/ipc/db.contract').dbContract
    > & {
      select<T>(sql: string, params?: SqliteIpcValue[]): Promise<T>;
      readMountedCatalogSearchRows?: import('../shared/workspace-search-catalog').MountedCatalogSearchReader;
      createChatTurnWithUserMessage?(input: CreateChatTurnWithUserMessageRequest): Promise<void>;
      commitChatTurnTerminalState?(
        input: CommitChatTurnTerminalStateRequest
      ): Promise<CommitChatTurnTerminalStateResult>;
      deleteConversation?(id: string): Promise<void>;
      deleteMessage?(id: string): Promise<void>;

      allocatePrimerCatalogNumber(
        workspaceId?: number,
        workspaceRoot?: string,
        mutationToken?: string
      ): Promise<string>;
    };
  importReview: PlatformPort<typeof importReviewContract>;
  lims: ArtifactRegistryIO &
    Omit<PlatformPort<typeof limsContract>, keyof ArtifactRegistryIO> &
    PlatformPort<typeof primerArtifactContract>;
  fs: ArtifactFiles &
    Omit<
      PlatformPort<typeof fsContract>,
      | 'readTextFile'
      | 'readFile'
      | 'sha256File'
      | 'validateWorkspacePath'
      | 'readDir'
      | 'stat'
      | 'exists'
      | 'appendProjectMemoryEvent'
      | 'readSequenceTextRange'
      | 'mapIndexedFastaSourcePosition'
    > &
    Partial<PlatformPort<typeof fsPackagesContract>> &
    Omit<PlatformPort<typeof fsInlineReferenceTargetContract>, 'resolveProjectResourceReference'> &
    PlatformPort<typeof sequenceAlignmentHistoryContract> & {
      readSequenceTextRange?(input: SequenceTextRangeRequest): Promise<SequenceTextRangeResult>;
      mapIndexedFastaSourcePosition?(
        input: IndexedFastaSourcePositionRequest
      ): Promise<number | null>;
      appendProjectMemoryEvent?(
        input: AppendProjectMemoryEventInput
      ): Promise<ProjectMemorySnapshot>;
      resolveProjectResourceReference?(
        reference: string | import('../shared/project-resource-reference').ProjectResourceReference
      ): Promise<import('../shared/project-resource-reference').ResolvedProjectResourceReference>;
    };
  pdf?: PlatformPort<typeof pdfContract>;
  dialog: PlatformPort<typeof dialogContract>;
  remoteHosts?: RemoteHostsPort;
  looseSequenceFiles?: import('../shared/ipc/loose-sequence-files.contract').LooseSequenceFilesPort;
  thirdPartyNotices?: import('../shared/ipc/third-party-notices.contract').ThirdPartyNoticesPort;
  htmlViewerDocuments?: import('../shared/ipc/html-viewer-documents.contract').HtmlViewerDocumentsPort;
  remoteGenomics?: {
    listEndpoints(): Promise<RemoteEndpointProfileV1[]>;
    renameEndpoint(
      endpointId: string,
      displayName: string
    ): Promise<RemoteEndpointProfileV1 | null>;
    forgetEndpoint(endpointId: string): Promise<boolean>;
    listStatuses(): Promise<RemoteGenomicsRuntimeStatusV1[]>;
    openExplorer(request: { requestId: string; target: string }): Promise<RemoteExplorerSessionV1>;
    listRemoteDirectory(sessionId: string, path: string): Promise<RemoteDirectoryListingV1>;
    closeExplorer(sessionId: string): Promise<boolean>;
    subscribeExplorerClosed(callback: (event: RemoteExplorerClosedEventV1) => void): () => void;
    cancelExplorerOpen(requestId: string): Promise<boolean>;
    respondAuthPrompt(promptId: string, answer: string | null): Promise<boolean>;
    subscribeAuthPrompt(callback: (prompt: RemoteSshAuthPromptV1) => void): () => void;
    subscribeAuthPromptClosed(callback: (promptId: string) => void): () => void;
    connectAlignment(
      request: RemoteAlignmentConnectRequestV1
    ): Promise<RemoteAlignmentMaterializationV1>;
    connectSignal(request: RemoteSignalConnectRequestV1): Promise<RemoteSignalMaterializationV1>;
    cancelConnect(requestId: string): Promise<boolean>;
    disconnectSession(sessionId: string): Promise<void>;
    retryEndpoint(endpointIdOrTarget: string): Promise<boolean>;
    subscribeStatus(callback: (event: RemoteGenomicsRuntimeStatusEventV1) => void): () => void;
  };
  path: PlatformPort<typeof pathContract>;
  trackViewCommands: ClientOf<
    typeof import('../shared/ipc/track-view-commands.contract').trackViewCommandsContract
  >;
  trackViews: TrackViewsBridge & {
    command(
      request: import('@waypoint/domain-services').TrackViewCommand
    ): Promise<import('@waypoint/domain-services').TrackViewCommandResult>;
  };
  molecularDocuments: MolecularDocumentsBridge;
  comparisonSources: ClientOf<
    typeof import('../shared/ipc/comparison-sources.contract').comparisonSourcesContract
  >;
  contactSources: ClientOf<
    typeof import('../shared/ipc/contact-sources.contract').contactSourcesContract
  >;
  sequenceDataLayers: ClientOf<
    typeof import('../shared/ipc/sequence-data-layers.contract').sequenceDataLayersContract
  >;
  trackStore: TrackStoreBridge;
  referenceAssets: ReferenceAssetsBridge;
  workspace: OriginalProjectPort &
    Omit<
      PlatformPort<typeof workspaceContract>,
      'onMigrationCandidatesChanged' | 'migrateLegacyProjectFiles'
    > & {
      createSampleInstance(
        request: CreateSampleWorkspaceInstanceRequest
      ): Promise<SampleWorkspaceInstanceResult>;
      getOriginalDefaultProject(): Promise<OriginalDefaultProjectResolution>;
      identifyOriginalDefaultProject(
        request: IdentifyOriginalDefaultProjectRequest
      ): Promise<OriginalDefaultProjectResolution>;
      relocateEntityFile(request: RelocateEntityFileInput): Promise<RelocateEntityFileResult>;
      relinkMovedEntityFile(request: RelocateEntityFileInput): Promise<RelocateEntityFileResult>;
      retryRelocationDelivery(
        request: RetryRelocationDeliveryInput
      ): Promise<RelocateEntityFileResult>;
      getPathForFile(file: File): string;
      migrateLegacyProjectFiles?(request: {
        repoPath: string;
        mutationToken?: string;
      }): Promise<import('../shared/workspace-git-types').WorkspaceEntityMigrationResult>;
      onMigrationCandidatesChanged?(
        callback: (event: { workspaceRoot: string }) => void
      ): () => void;
      listChildren(request: WorkspaceListChildrenRequest): Promise<WorkspaceListChildrenResult>;
      checkDocument?(
        request: import('../shared/document-availability').DocumentAvailabilityRequest
      ): Promise<import('../shared/document-availability').DocumentAvailabilityProbe>;
      reconcileNativeRecords(request: NativeCatalogRecordReconcileRequest): Promise<number>;
      setDocumentCommandRoots(request: NativeDocumentWorkspaceRootsRequest): Promise<boolean>;
      resolveRegisteredProject?(
        reference: string
      ): Promise<import('../shared/agent-project-scope').AuthorizedProjectFolder | null>;
      listRegisteredProjects?(): Promise<
        import('../shared/agent-project-scope').AuthorizedProjectFolder[]
      >;
    };
  shell: Omit<PlatformPort<typeof shellContract>, 'getGitReadLifecycleSnapshot'>;
  googleSheets: import('../shared/ipc/google-sheets.contract').GoogleSheetsPort;
  clipboard: PlatformPort<typeof clipboardContract>;
  genome: {
    open(source: GenomeOpenSource): Promise<GenomeSessionShell>;
    closeSession(sessionId: string): Promise<GenomeSessionReleaseResult>;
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
      request: AssemblyAnnotationSceneReadRequest,
      options?: {
        signal?: AbortSignal;
        retainedAssetGeneration?: AssemblyReferenceAssetGenerationV1 | null;
        retainedInteractionOwnerKey?: string | null;
      }
    ): Promise<AssemblyAnnotationSceneReadResult | null>;
    readAssemblyAnnotationSceneDetailV1(
      request: AssemblyAnnotationSceneDetailReadRequestV1,
      options?: { signal?: AbortSignal }
    ): Promise<AssemblyAnnotationSceneDetailReadResultV1 | null>;
    readAssemblyCompiledBroadInteractionV1(
      request: AssemblyAnnotationSceneReadRequest,
      options?: { signal?: AbortSignal }
    ): Promise<AssemblyCompiledBroadInteractionHitResultV1 | null>;
    queryAssemblyAnnotationSearch(
      request: AssemblyAnnotationSearchQueryRequestV1,
      options?: { signal?: AbortSignal }
    ): Promise<AssemblyAnnotationSearchQueryResultV1 | null>;
    cancelAssemblyAnnotationSearch(
      request: AssemblyAnnotationSearchCancelRequestV1
    ): Promise<boolean>;
    queryAssemblyProteinSearch(
      request: AssemblyProteinSearchQueryRequestV1,
      options?: { signal?: AbortSignal }
    ): Promise<AssemblyProteinSearchQueryResultV1 | null>;
    cancelAssemblyProteinSearch(request: AssemblyProteinSearchCancelRequestV1): Promise<boolean>;
    getTrustedAssemblyAnnotationScene(
      result: AssemblyAnnotationSceneReadResult
    ): TrustedAssemblyAnnotationSceneV4 | null;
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
      control: GenomeSearchRequestControlV1
    ): Promise<GenomeSearchHit[]>;
    searchAssemblySequence(
      request: AssemblySequenceSearchRequestV1,
      options?: { signal?: AbortSignal }
    ): Promise<AssemblySequenceSearchResultV1>;
    cancelSequenceSearch(request: GenomeSearchRequestIdentityV1): Promise<boolean>;
  };
  window: PlatformPort<typeof windowContract>;
  on<C extends GenericMainSendChannel>(
    channel: C,
    callback: (...args: MainSendArguments<C>) => void
  ): () => void;
  agentTools: {
    onCall(callback: (payload: RendererAgentBridgePayload) => void): () => void;
    onCancel(callback: (payload: RendererAgentBridgeCancelPayload) => void): () => void;
    respond(requestId: string, response: RendererToolCallResponseShape): void;
  };
  agentConfirm: {
    onRequest(callback: (payload: DestructiveFileConfirmRequest) => void): () => void;
    onCancel(callback: (requestId: string) => void): () => void;
    respond(requestId: string, response: DestructiveFileConfirmResponse): void;
    onUserInputRequest(callback: (payload: AgentUserInputRequest) => void): () => void;
    onUserInputCancel(callback: (requestId: string) => void): () => void;
    respondUserInput(requestId: string, response: AgentUserInputResponse): void;
  };
  largeFileImportDialog: {
    onRequest(callback: (payload: LargeFileImportDialogRequest) => void): () => void;
    onCancel(callback: (requestId: string) => void): () => void;
    respond(requestId: string, response: LargeFileImportDialogResponse): void;
  };
  app: {
    reportDirtyState(state: DirtyWorkState): void;
    saveAllDone(requestId: string, result?: SaveAllResult): void;
  };
  update: {
    install(expectedVersion?: string): Promise<UpdateInstallResult>;
    retry(): Promise<void>;
    checkManual(): Promise<void>;
    simulate?(...args: UpdateSimulationArguments): Promise<void>;
  };
  keyring: PlatformPort<typeof keyringContract>;
  genomeCredentials: PlatformPort<typeof genomeCredentialsContract>;
  workspaceMutations: WorkspaceRendererMutationEvents;
  compute: PlatformPort<typeof computeContract>;
  cloudSync: ScientificRecoveryPort &
    Omit<PlatformPort<typeof cloudSyncContract>, 'listWorkspaceHistory'> &
    PlatformPort<typeof organizationRegistryContract> &
    PlatformPort<typeof cloudSyncBackupContract> &
    PlatformPort<typeof cloudSyncDeepShareContract> & {
      subscribeStatus(
        workspaceUuid: string,
        callback: (event: WorkspaceSyncStatusEvent) => void
      ): () => void;
      onReplicaLifecycle(
        callback: (event: WorkspaceSyncReplicaLifecycleEvent) => void | Promise<void>
      ): () => void;
    };
  benchlingMigration: PlatformPort<typeof benchlingMigrationContract> & {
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
  agentCapabilities: PlatformPort<typeof agentCapabilitiesContract>;

  agentAttachments: PlatformPort<typeof agentAttachmentsContract>;

  agentSdk: Omit<PlatformPort<typeof agentSdkContract>, 'getMcpBridgeLaunchForTest'> &
    PlatformPort<typeof agentSdkMcpHttpListenerContract>;
  agentSession: PlatformPort<typeof agentSessionContract>;
  conversationLedger: PlatformPort<typeof conversationLedgerContract>;
  config: PlatformPort<typeof configContract>;
  feedback: import('../shared/ipc/feedback.contract').FeedbackPort & {
    report(input: AgentFeedbackInput): Promise<AgentFeedbackResult>;
  };
  internalFixtures: PlatformPort<typeof internalFixturesContract>;
  analytics: {
    getRuntimeConfig(): Promise<AnalyticsRuntimeConfig | null>;
    getOptIn(): Promise<boolean>;
    persistConsent(enabled: boolean): Promise<void>;
    syncContext(context: AnalyticsIdentityContext): Promise<AnalyticsIdentitySyncResult>;
    enqueueWorkflowEvent?(request: RendererWorkflowTelemetryRequest): Promise<boolean>;
    writeTableNotebookReceipt?(
      request: import('../shared/table-notebook-observation').TableNotebookReceiptMutation
    ): Promise<boolean>;
    setConsent(enabled: boolean): Promise<void>;
  };
  convertFileSrc(filePath: string): Promise<string>;
}
