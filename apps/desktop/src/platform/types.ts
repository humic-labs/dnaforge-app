import type { ElectronAPI } from '../preload/index.d';
import type { workspaceContract } from '../shared/ipc/workspace.contract';
import type { shellContract } from '../shared/ipc/shell.contract';
import type {
  AppendProjectMemoryEventInput,
  ProjectMemorySnapshot,
} from '../db/project-memory-owner';
import type { SqliteIpcValue } from '../shared/sqlite-ipc';
import type { ArtifactFiles, ArtifactDatabase, ArtifactRegistryIO } from '../shared/artifact-io';
import type {
  IndexedFastaSourcePositionRequest,
  SequenceTextRangeRequest,
  SequenceTextRangeResult,
} from '../shared/sequence-text-range';
import type { EntityNavigationTarget } from '../shared/entity-navigation';
import type { fsContract } from '../shared/ipc/fs.contract';
import type { fsInlineReferenceTargetContract } from '../shared/ipc/fs-inline-reference-target.contract';
import type { fsPackagesContract } from '../shared/ipc/fs-packages.contract';
import type { limsContract } from '../shared/ipc/lims.contract';
import type { primerArtifactContract } from '../shared/ipc/primer-artifact.contract';
import type { sequenceAlignmentHistoryContract } from '../shared/ipc/sequence-alignment-history.contract';
import type { AnyContractGroup, ClientOf } from '../shared/ipc/contract';
import type { entityNavigationContract } from '../shared/ipc/entity-navigation.contract';
import type { ScientificRecoveryPort } from '../shared/ipc/scientific-recovery.contract';
import type { AgentFeedbackInput, AgentFeedbackResult } from '../shared/agent-feedback';
import type { RemoteHostsPort } from '../shared/remote-hosts';
import type { OriginalProjectPort } from '../shared/ipc/original-project.contract';
import type { ShellReadinessBridge } from '../shared/shell-readiness';
import type { NativeDocumentWorkspaceRootsRequest } from '../shared/native-document-workspaces';
import type { WorkspaceRendererMutationEvents } from '../shared/workspace-renderer-mutation';
import type {
  GenericMainSendChannel,
  IndexedGenomePort,
  MainSendArguments,
} from '../shared/ipc-contract';
import type { PrepackedAnnotationSceneLoadInput } from '@waypoint/genome-renderer';
import type { UnpackedPartitionedTranscriptSceneBinaryV4 } from '@waypoint/genome-renderer/pure';
import type {
  AssemblyCompiledBroadInteractionHitResultV1,
  AssemblyAnnotationSceneDetailReadResultV1,
  AssemblyAnnotationSceneDetailReadRequestV1,
  AssemblyAnnotationSceneReadRequest,
  AssemblyAnnotationSceneReadResult,
  AssemblyReferenceAssetGenerationV1,
  AssemblyAnnotationSearchQueryRequestV1,
  AssemblyAnnotationSearchQueryResultV1,
  AssemblyProteinSearchQueryRequestV1,
  AssemblyProteinSearchQueryResultV1,
  AssemblySequenceSearchRequestV1,
  AssemblySequenceSearchResultV1,
  GenomeSearchHit,
  GenomeSearchOptions,
  GenomeSearchRequestIdentityV1,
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

export type * from '../shared/agent-runtime-ipc';
export type * from '../shared/agent-capability-controls';

type PlatformMethod<Method> = Method extends (...args: infer Args) => infer Result
  ? { call(...args: Args): Result }['call']
  : Method;

type PlatformMethods<Port> = {
  -readonly [Name in keyof Port]: PlatformMethod<Port[Name]>;
};

type PlatformPort<Group extends AnyContractGroup> = PlatformMethods<ClientOf<Group>>;
type NativePort<Name extends keyof ElectronAPI> = PlatformMethods<ElectronAPI[Name]>;
type OptionalMethods<Port, Names extends keyof Port> = Omit<Port, Names> &
  Partial<Pick<Port, Names>>;

export interface PlatformBridge {
  entityDiscovery: ElectronAPI['entityDiscovery'];
  entityReconcile?: ElectronAPI['entityReconcile'];
  notebook: OptionalMethods<
    NativePort<'notebook'>,
    | 'resolveResourceReference'
    | 'inspectConflict'
    | 'resolveConflict'
    | 'onMarkdownAdoptionFailed'
    | 'adoptMarkdown'
    | 'onMarkdownAdopted'
  >;
  administration: NativePort<'administration'>;
  hostedAi: import('../shared/ipc/hosted-allowance.contract').HostedAllowancePort;
  terminal?: import('../shared/terminal-port').TerminalPort;
  startup: ShellReadinessBridge;
  sequenceWheel?: import('../shared/sequence-wheel-ownership').SequenceWheelBridge;
  runtime: NativePort<'runtime'>;
  molecularCatalog: import('../shared/molecular-catalog').MolecularCatalogAPI;
  molecularData: import('../shared/molecular-data-ipc').MolecularDataAPI;
  scientificDocuments: NativePort<'scientificDocuments'>;
  entityNavigation: ClientOf<typeof entityNavigationContract> & {
    onOpen(callback: (targets: EntityNavigationTarget[]) => void): () => void;
  };
  workTasks: ElectronAPI['workTasks'];
  scientificObjects: ElectronAPI['scientificObjects'];
  fileAssociations: ElectronAPI['fileAssociations'];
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
  importReview: NativePort<'importReview'>;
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
  pdf?: NativePort<'pdf'>;
  dialog: NativePort<'dialog'>;
  remoteHosts?: RemoteHostsPort;
  looseSequenceFiles?: import('../shared/ipc/loose-sequence-files.contract').LooseSequenceFilesPort;
  thirdPartyNotices?: import('../shared/ipc/third-party-notices.contract').ThirdPartyNoticesPort;
  htmlViewerDocuments?: import('../shared/ipc/html-viewer-documents.contract').HtmlViewerDocumentsPort;
  tabularFiles?: import('../shared/ipc/tabular-files.contract').TabularFilesPort;
  remoteGenomics?: NativePort<'remoteGenomics'>;
  path: NativePort<'path'>;
  trackViewCommands: ElectronAPI['trackViewCommands'];
  trackViews: TrackViewsBridge & {
    command(
      request: import('@waypoint/domain-services').TrackViewCommand
    ): Promise<import('@waypoint/domain-services').TrackViewCommandResult>;
  };
  molecularDocuments: MolecularDocumentsBridge;
  comparisonSources: ElectronAPI['comparisonSources'];
  contactSources: ElectronAPI['contactSources'];
  sequenceDataLayers: ElectronAPI['sequenceDataLayers'];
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
  clipboard: NativePort<'clipboard'>;
  genome: Pick<
    IndexedGenomePort,
    | 'open'
    | 'closeSession'
    | 'upgradeSessionCapabilities'
    | 'getAssemblyOverview'
    | 'readAssemblyOverviewTexture'
    | 'readAssemblyAnnotationRasterV2'
    | 'prepareAssemblyAnnotationAppearanceV1'
    | 'readAssemblyCompiledBroadRasterManifestV1'
    | 'readAssemblyCompiledBroadRasterCellsV1'
    | 'writeAssemblyOverviewTexture'
    | 'cancelAssemblyAnnotationSearch'
    | 'cancelAssemblyProteinSearch'
    | 'readAssemblyAnnotationProductSetInventoryV1'
    | 'writeAssemblyAnnotationScene'
    | 'readAssemblyOverviewFeatures'
    | 'writeAssemblyOverviewFeatures'
    | 'init'
    | 'getTrackTile'
    | 'getAnnotationTile'
    | 'getDebugSnapshot'
    | 'getSession'
    | 'cancelRequest'
    | 'getFeatureDetails'
    | 'getFeatureDetailsByManifest'
    | 'getSequenceWindow'
    | 'getSequence'
    | 'getFeatures'
    | 'cancelSequenceSearch'
  > & {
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
    queryAssemblyProteinSearch(
      request: AssemblyProteinSearchQueryRequestV1,
      options?: { signal?: AbortSignal }
    ): Promise<AssemblyProteinSearchQueryResultV1 | null>;
    getTrustedAssemblyAnnotationScene(
      result: AssemblyAnnotationSceneReadResult
    ): TrustedAssemblyAnnotationSceneV4 | null;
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
  };
  window: NativePort<'window'>;
  on<C extends GenericMainSendChannel>(
    channel: C,
    callback: (...args: MainSendArguments<C>) => void
  ): () => void;
  agentTools: Pick<NativePort<'agentTools'>, 'onCall' | 'onCancel' | 'respond'>;
  agentConfirm: NativePort<'agentConfirm'>;
  largeFileImportDialog: NativePort<'largeFileImportDialog'>;
  app: NativePort<'app'>;
  update: NativePort<'update'>;
  keyring: NativePort<'keyring'>;
  genomeCredentials: NativePort<'genomeCredentials'>;
  workspaceMutations: WorkspaceRendererMutationEvents;
  compute: NativePort<'compute'>;
  cloudSync: ScientificRecoveryPort &
    Omit<NativePort<'cloudSync'>, keyof ScientificRecoveryPort | 'listWorkspaceHistory'>;
  benchlingMigration: NativePort<'benchlingMigration'>;
  agentCapabilities: NativePort<'agentCapabilities'>;

  agentAttachments: NativePort<'agentAttachments'>;

  agentSdk: Omit<NativePort<'agentSdk'>, 'getMcpBridgeLaunchForTest'>;
  agentSession: NativePort<'agentSession'>;
  conversationLedger: NativePort<'conversationLedger'>;
  config: NativePort<'config'>;
  feedback: import('../shared/ipc/feedback.contract').FeedbackPort & {
    report(input: AgentFeedbackInput): Promise<AgentFeedbackResult>;
  };
  internalFixtures: NativePort<'internalFixtures'>;
  analytics: OptionalMethods<
    Pick<
      NativePort<'analytics'>,
      | 'getRuntimeConfig'
      | 'getOptIn'
      | 'persistConsent'
      | 'syncContext'
      | 'enqueueWorkflowEvent'
      | 'writeTableNotebookReceipt'
      | 'setConsent'
    >,
    'enqueueWorkflowEvent' | 'writeTableNotebookReceipt'
  >;
  convertFileSrc(filePath: string): Promise<string>;
}
