import type * as ipc from './ipc/contracts';
import type { LooseSequenceFilesPort } from './ipc/loose-sequence-files.contract';
import type { HostedAllowancePort } from './ipc/hosted-allowance.contract';
import type { ClientOf } from './ipc/contract';
import type { RemoteGenomicsRuntimeStatusEventV1 } from './remote-genomics-ipc';
import type { GenericMainSendChannel, IndexedGenomePort, MainSendArguments } from './ipc-contract';
import type { WorkspaceRendererMutationEvents } from './workspace-renderer-mutation';
import type { HtmlViewerDocumentsPort } from './ipc/html-viewer-documents.contract';
import type { TabularFilesPort } from './ipc/tabular-files.contract';
import type { UpdateSimulationArguments } from './update-ipc';
import type { ProteinExperimentWorkersApi } from './protein-experiment-workers';
import type {
  RendererResourceReadResponseShape,
  RendererToolCallResponseShape,
} from './agent-tools-ipc';
import type { AgentUserInputResponse, DestructiveFileConfirmResponse } from './agent-confirm-types';
import type { LargeFileImportDialogResponse } from './large-file-import-dialog';
import type { RuntimeProfile } from './runtime-profile';
import type {
  WorkspaceBinaryFileAtomicWriteInput,
  WorkspaceTextFileAtomicWriteInput,
  WorkspaceTextFileAtomicWriteResult,
} from './workspace-file-atomic';
import type {
  WorkspaceSyncReplicaLifecycleEvent,
  WorkspaceSyncStatusEvent,
} from './workspace-sync-ipc';
import type {
  BenchlingMigrationProgressEvent,
  BenchlingMigrationProgressSubscriptionStatus,
} from './benchling-migration-ipc';
import type {
  MigrationRenderValidationRequest,
  MigrationRenderValidationResponse,
} from './benchling-migration-render-validation';
import type { SaveAllResult } from './save-all-result';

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
  terminal: import('./terminal-port').TerminalPort;
  platform: NodeJS.Platform;
  sequenceWheel: import('./sequence-wheel-ownership').SequenceWheelBridge;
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
  tabularFiles: TabularFilesPort;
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
