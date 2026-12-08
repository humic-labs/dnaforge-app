import type * as ipc from '../shared/ipc/contracts';
import type { LooseSequenceFilesPort } from '../shared/ipc/loose-sequence-files.contract';
import type { HostedAllowancePort } from '../shared/ipc/hosted-allowance.contract';
import type { ClientOf } from '../shared/ipc/contract';
import type { RemoteGenomicsRuntimeStatusEventV1 } from '../shared/remote-genomics-ipc';
import type {
  GenericMainSendChannel,
  IndexedGenomePort,
  MainSendArguments,
} from '../shared/ipc-contract';
import type { WorkspaceRendererMutationEvents } from '../shared/workspace-renderer-mutation';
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
import type { SaveAllResult } from '../shared/save-all-result';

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

type RegisteredGroup = (typeof ipc.ipcContracts)[number];
type ClientParameter<Group> = Group extends RegisteredGroup
  ? (client: ClientOf<Group>) => void
  : never;
type RegisteredPorts = {
  [Name in Exclude<RegisteredGroup['name'], 'diagnostics'>]: ClientParameter<
    Extract<RegisteredGroup, { name: Name }>
  > extends (client: infer Port) => void
    ? Port
    : never;
};

interface RendererOverrides {
  terminal: import('../shared/terminal-port').TerminalPort;
  platform: NodeJS.Platform;
  sequenceWheel: import('../shared/sequence-wheel-ownership').SequenceWheelBridge;
  runtime: RegisteredPorts['runtime'] & {
    getProfile(): RuntimeProfile;
  };
  fs: RegisteredPorts['fs'] & {
    writeWorkspaceBinaryFileAtomic(
      input: WorkspaceBinaryFileAtomicWriteInput
    ): Promise<WorkspaceTextFileAtomicWriteResult>;
    writeWorkspaceTextFileAtomic(
      input: WorkspaceTextFileAtomicWriteInput
    ): Promise<WorkspaceTextFileAtomicWriteResult>;
  };
  looseSequenceFiles: LooseSequenceFilesPort;
  remoteGenomics: RegisteredPorts['remoteGenomics'] & {
    subscribeStatus(callback: (event: RemoteGenomicsRuntimeStatusEventV1) => void): () => void;
  };
  referenceAssets: ClientOf<typeof ipc.referenceAssetsContract>;
  workspace: RegisteredPorts['workspace'] & {
    getPathForFile(file: File): string;
  };
  htmlViewerDocuments: HtmlViewerDocumentsPort;
  genome: IndexedGenomePort;
  on<C extends GenericMainSendChannel>(
    channel: C,
    callback: (...args: MainSendArguments<C>) => void
  ): () => void;
  proteinExperimentWorkers: ProteinExperimentWorkersApi;
  agentTools: RegisteredPorts['agentTools'] & {
    respond(requestId: string, response: RendererToolCallResponseShape): void;
    respondResource(requestId: string, response: RendererResourceReadResponseShape): void;
  };
  agentConfirm: RegisteredPorts['agentConfirm'] & {
    respond(requestId: string, response: DestructiveFileConfirmResponse): void;
    respondUserInput(requestId: string, response: AgentUserInputResponse): void;
  };
  largeFileImportDialog: RegisteredPorts['largeFileImportDialog'] & {
    respond(requestId: string, response: LargeFileImportDialogResponse): void;
  };
  app: RegisteredPorts['app'] & {
    saveAllDone(requestId: string, result?: SaveAllResult): void;
  };
  hostedAi: HostedAllowancePort & ClientOf<typeof ipc.hostedAiGatewayContract>;
  workspaceMutations: WorkspaceRendererMutationEvents;
  cloudSync: RegisteredPorts['cloudSync'] & {
    subscribeStatus(
      workspaceUuid: string,
      callback: (event: WorkspaceSyncStatusEvent) => void
    ): () => void;
    onReplicaLifecycle(
      callback: (event: WorkspaceSyncReplicaLifecycleEvent) => void | Promise<void>
    ): () => void;
  };
  benchlingMigration: RegisteredPorts['benchlingMigration'] & {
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
  update: RegisteredPorts['update'] & {
    simulate?(...args: UpdateSimulationArguments): Promise<void>;
  };
  reportRendererError(payload: {
    errorClass: string;
    source: 'error' | 'unhandledrejection';
  }): void;
  sendBreadcrumbs(lines: string[]): void;
  convertFileSrc(filePath: string): Promise<string>;
  getPathForFile(file: File): string;
}

export interface ElectronAPI
  extends Omit<RegisteredPorts, keyof RendererOverrides>, RendererOverrides {}

declare global {
  interface Window {
    electronAPI: ElectronAPI;
  }
}
