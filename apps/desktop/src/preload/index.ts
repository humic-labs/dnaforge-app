import { directDesktopPorts } from '../shared/direct-desktop-ports';
import type { ElectronAPI } from './index.d';
import type { SaveAllResult } from '../shared/save-all-result';
import { primerArtifactContract } from '../shared/ipc/primer-artifact.contract';
import { sequenceAlignmentHistoryContract } from '../shared/ipc/sequence-alignment-history.contract';
import { originalProjectContract } from '../shared/ipc/original-project.contract';
import { organizationRegistryContract } from '../shared/ipc/organization-registry.contract';

import { analyticsContract } from '../shared/ipc/analytics.contract';
import { scientificRecoveryContract } from '../shared/ipc/scientific-recovery.contract';
import { feedbackContract } from '../shared/ipc/feedback.contract';
import { updateContract } from '../shared/ipc/update.contract';
import { limsContract } from '../shared/ipc/lims.contract';
import { terminalContract } from '../shared/ipc/terminal.contract';
import { agentFeedbackContract } from '../shared/ipc/agent-feedback.contract';
import type {
  RemoteGenomicsRuntimeStatusEventV1,
  RemoteGenomicsRuntimeStatusV1,
  RemoteGenomicsStatusDeliveryV1,
  RemoteGenomicsStatusSubscriptionV1,
} from '../shared/remote-genomics-ipc';
import {
  createWorkspaceMutationEvents,
  subscribeCloudReplicaLifecycle,
} from './workspace-mutation-events';
import {
  createClient,
  rendererIpc,
  type GenericMainSendChannel,
  type MainSendArguments,
} from '../shared/ipc-contract';
import { contextBridge, webUtils } from 'electron';
import { isGenericMainSendChannel } from '../shared/generic-renderer-events';
import { externalFormatForPath } from '../shared/external-preview';
import { hostedAllowanceContract } from '../shared/ipc/hosted-allowance.contract';
import type { RuntimeProfile, RuntimeProvenance } from '../shared/runtime-profile';
import { createElectronRuntimeProfile } from '../shared/scenario-mutation';
import type { AgentHelperLifecycleSnapshot } from '../shared/agent-helper-lifecycle';
import type { ExternalMcpRegistrationSnapshot } from '../shared/external-mcp-registration';
import type {
  AgentAuthOptionsShape,
  AgentAuthResultShape,
  AgentCancelQueryResultShape,
  AgentCliPathOverridesShape,
  AgentMcpServerLaunchShape,
  AgentProviderProbeShape,
  AgentQueryOptionsShape,
  AgentQueryResultShape,
  AgentSdkDetectionShape,
  AgentTransport,
} from '../shared/agent-runtime-ipc';
import type {
  RendererResourceReadResponseShape,
  RendererToolCallResponseShape,
} from '../shared/agent-tools-ipc';
import type { PackageScratchLeaseSet } from '../shared/package-scratch-capability';
import {
  agentConfirmResponseChannel,
  agentUserInputResponseChannel,
  type AgentUserInputResponse,
  type DestructiveFileConfirmResponse,
} from '../shared/agent-confirm-types';
import {
  largeFileImportDialogResponseChannel,
  type LargeFileImportDialogResponse,
} from '../shared/large-file-import-dialog';
import {
  HOSTED_AI_GATEWAY_GET_ROUTE_AVAILABILITY_CHANNEL,
  HOSTED_AI_GATEWAY_REQUEST_RAW_TRACE_DELETION_CHANNEL,
  HOSTED_AI_GATEWAY_PREPARE_CONTRIBUTION_CHANNEL,
  type HostedAiRawTraceDeletionResult,
  type HostedAiRouteAvailabilityResult,
  type HostedAiContributionGateRequest,
  type HostedAiContributionGateResult,
} from '../shared/hosted-ai-gateway-ipc';
import type { SqliteIpcValue } from '../shared/sqlite-ipc';
import type { UpdateSimulationArguments } from '../shared/update-ipc';
import { createIndexedGenomeIpc } from './indexed-genome-ipc';
import { trackStorePreloadBridge } from './track-store';
import { trackViewsPreloadBridge } from './track-views';
import { referenceAssetsPreloadBridge } from './reference-assets';
import type {
  CommitChatTurnTerminalStateRequest,
  CommitChatTurnTerminalStateResult,
  CreateChatTurnWithUserMessageRequest,
} from '../shared/chat-turn-ipc';
import type {
  WorkspaceBinaryFileAtomicWriteInput,
  WorkspaceTextFileAtomicWriteInput,
  WorkspaceTextFileAtomicWriteResult,
  WorkspaceTextFileAtomicWriteResponse,
} from '../shared/workspace-file-atomic';
import { unwrapWorkspaceTextFileAtomicWriteResponse } from '../shared/workspace-file-atomic';
import type {
  MigrateNotebookPackageAtPathInput,
  PrepareNotebookPackageRenameInput,
  PublishNotebookPackageResult,
  RecoverNotebookPackageRenameInput,
  SerializablePublishNotebookPackageInput,
} from '../shared/notebook-package-ipc';
import type {
  WorkspaceSyncHistoryOptions,
  WorkspaceSyncStatusEvent,
} from '../shared/workspace-sync-ipc';
import {
  BENCHLING_MIGRATION_SUBSCRIBE_PROGRESS_CHANNEL,
  BENCHLING_MIGRATION_UNSUBSCRIBE_PROGRESS_CHANNEL,
  BENCHLING_MIGRATION_PROGRESS_CHANGED_CHANNEL,
  type BenchlingMigrationProgressEvent,
  type BenchlingMigrationProgressSubscriptionStatus,
} from '../shared/benchling-migration-ipc';
import {
  BENCHLING_MIGRATION_RENDER_VALIDATION_REQUEST_CHANNEL,
  migrationRenderValidationResponseChannel,
  BENCHLING_MIGRATION_RENDER_VALIDATION_READY_CHANNEL,
  type MigrationRenderValidationRequest,
  type MigrationRenderValidationResponse,
} from '../shared/benchling-migration-render-validation';
import { remoteGenomicsContract } from '../shared/ipc/remote-genomics.contract';
import { agentSessionContract } from '../shared/ipc/agent-session.contract';
import { cloudSyncBackupContract } from '../shared/ipc/cloud-sync-backup.contract';
import { cloudSyncContract } from '../shared/ipc/cloud-sync.contract';
import { cloudSyncDeepShareContract } from '../shared/ipc/cloud-sync-deep-share.contract';
import { fsContract } from '../shared/ipc/fs.contract';
import { fsInlineReferenceTargetContract } from '../shared/ipc/fs-inline-reference-target.contract';
import { workspaceSamplesContract } from '../shared/ipc/workspace-samples.contract';
import { workspaceContract } from '../shared/ipc/workspace.contract';
import { workspaceRelocateContract } from '../shared/ipc/workspace-relocate.contract';
import { workspaceBrowserContract } from '../shared/ipc/workspace-browser.contract';
import { authContract } from '../shared/ipc/auth.contract';
import { tracingContract } from '../shared/ipc/tracing.contract';
import { proteinExperimentWorkersContract } from '../shared/ipc/protein-experiment-workers.contract';
import { agentToolsContract } from '../shared/ipc/agent-tools.contract';
import { agentSdkContract } from '../shared/ipc/agent-sdk.contract';
import { runtimeContract } from '../shared/ipc/runtime.contract';
import { appDirtyStateContract } from '../shared/ipc/app-dirty-state.contract';
import { runtimeMemoryPressureOverrideContract } from '../shared/ipc/runtime-memory-pressure-override.contract';
import { sequenceWheelContract } from '../shared/ipc/sequence-wheel.contract';
import { benchlingMigrationContract } from '../shared/ipc/benchling-migration.contract';
import { agentConfirmContract } from '../shared/ipc/agent-confirm.contract';
import { largeFileImportDialogContract } from '../shared/ipc/large-file-import-dialog.contract';
import { hostedCodexContract } from '../shared/ipc/hosted-codex.contract';
import { directApiTurnContract } from '../shared/ipc/direct-api-turn.contract';
import { molecularDocumentsContract } from '../shared/ipc/molecular-documents.contract';
import { workspaceNativeDocumentsContract } from '../shared/ipc/workspace-native-documents.contract';
import { agentSdkMcpHttpListenerContract } from '../shared/ipc/agent-sdk-mcp-http-listener.contract';
import { hostedAiGatewayContract } from '../shared/ipc/hosted-ai-gateway.contract';
import { fsPackagesContract } from '../shared/ipc/fs-packages.contract';
import { convertFileSrcContract } from '../shared/ipc/convert-file-src.contract';
import { runtimeProvenanceContract } from '../shared/ipc/runtime-provenance.contract';
import { diagnosticsContract } from '../shared/ipc/diagnostics.contract';

const runtimeProfile: RuntimeProfile = Object.freeze(
  createElectronRuntimeProfile(process.argv, process.env)
);
const hasDisposableE2eScenarioProfile =
  runtimeProfile.isE2e && runtimeProfile.scenarioMutationAllowed;

let workspaceSyncSubscriptionSeq = 0;
let benchlingMigrationSubscriptionSeq = 0;
let remoteGenomicsSubscriptionSeq = 0;

function nextWorkspaceSyncSubscriptionId(): string {
  workspaceSyncSubscriptionSeq += 1;
  return `workspace-sync-sub-${Date.now()}-${workspaceSyncSubscriptionSeq}`;
}

function nextBenchlingMigrationSubscriptionId(): string {
  benchlingMigrationSubscriptionSeq += 1;
  return `benchling-migration-sub-${Date.now()}-${benchlingMigrationSubscriptionSeq}`;
}

function nextRemoteGenomicsSubscriptionId(): string {
  remoteGenomicsSubscriptionSeq += 1;
  const randomId = globalThis.crypto?.randomUUID?.();
  return `remote-genomics-sub-${randomId ?? `${Date.now()}-${remoteGenomicsSubscriptionSeq}`}`;
}

function initialRemoteStatusEvent(
  status: RemoteGenomicsRuntimeStatusV1
): RemoteGenomicsRuntimeStatusEventV1 {
  return {
    sequence: 0,
    reason:
      status.state === 'online'
        ? 'connected'
        : status.state === 'blocked'
          ? 'blocked'
          : status.state === 'retrying' || status.state === 'needs-authentication'
            ? 'retrying'
            : 'created',
    status,
  };
}

function unsubscribeRemoteGenomicsStatus(subscriptionId: string): Promise<void> {
  return rendererIpc.invoke('remoteGenomics:unsubscribeStatus', subscriptionId);
}

function getPathForNativeFile(file: File): string {
  const path = webUtils.getPathForFile(file);
  if (path && externalFormatForPath(path)) rendererIpc.send('file-association:native-drop', path);
  return path;
}

const nativeWheelMetadata = process.argv.includes('--dnaforge-native-wheel-metadata=1');

const api = {
  ...directDesktopPorts((contract, _target, ...options) => createClient(contract, ...options)),
  terminal: {
    ...createClient(terminalContract),
    paste: (id: string, warnMultiline: boolean): Promise<string> => {
      const navigator: unknown = Reflect.get(globalThis, 'navigator');
      const activation =
        typeof navigator === 'object' && navigator !== null && 'userActivation' in navigator
          ? navigator.userActivation
          : null;
      if (
        typeof activation !== 'object' ||
        activation === null ||
        !('isActive' in activation) ||
        activation.isActive !== true
      )
        return Promise.reject(new Error('Terminal paste requires a user gesture.'));
      return rendererIpc.invoke('terminal:paste', id, warnMultiline);
    },
  },
  sequenceWheel: {
    ...createClient(sequenceWheelContract),
    nativeWheelMetadata,
  },
  platform: process.platform,
  runtime: {
    ...createClient(runtimeContract),
    ...createClient(runtimeMemoryPressureOverrideContract),
    ...createClient(runtimeProvenanceContract),
    getProfile: (): RuntimeProfile => runtimeProfile,
  },

  ...createClient(diagnosticsContract),

  lims: { ...createClient(limsContract), ...createClient(primerArtifactContract) },

  fs: {
    ...createClient(sequenceAlignmentHistoryContract),
    ...createClient(fsContract),
    ...createClient(fsInlineReferenceTargetContract),
    ...createClient(fsPackagesContract),
    writeWorkspaceBinaryFileAtomic: (
      input: WorkspaceBinaryFileAtomicWriteInput
    ): Promise<WorkspaceTextFileAtomicWriteResult> =>
      rendererIpc
        .invoke('fs:writeWorkspaceBinaryFileAtomic', input)
        .then((response: WorkspaceTextFileAtomicWriteResponse) =>
          unwrapWorkspaceTextFileAtomicWriteResponse(response)
        ),
    writeWorkspaceTextFileAtomic: (
      input: WorkspaceTextFileAtomicWriteInput
    ): Promise<WorkspaceTextFileAtomicWriteResult> =>
      rendererIpc
        .invoke('fs:writeWorkspaceTextFileAtomic', input)
        .then((response: WorkspaceTextFileAtomicWriteResponse) =>
          unwrapWorkspaceTextFileAtomicWriteResponse(response)
        ),
  },

  remoteGenomics: {
    ...createClient(remoteGenomicsContract),
    subscribeStatus: (
      callback: (event: RemoteGenomicsRuntimeStatusEventV1) => void
    ): (() => void) => {
      const subscriptionId = nextRemoteGenomicsSubscriptionId();
      let initialized = false;
      let active = true;
      const pending: RemoteGenomicsRuntimeStatusEventV1[] = [];
      const subscription = (
        _event: Electron.IpcRendererEvent,
        delivery: RemoteGenomicsStatusDeliveryV1
      ) => {
        if (delivery.subscriptionId !== subscriptionId) return;
        if (!initialized) pending.push(delivery.event);
        else callback(delivery.event);
      };
      rendererIpc.on('remoteGenomics:statusChanged', subscription);
      void rendererIpc
        .invoke('remoteGenomics:subscribeStatus', subscriptionId)
        .then((result: RemoteGenomicsStatusSubscriptionV1) => {
          if (!active) {
            void unsubscribeRemoteGenomicsStatus(subscriptionId);
            return;
          }
          for (const status of result.statuses) callback(initialRemoteStatusEvent(status));
          initialized = true;
          for (const event of pending.splice(0)) callback(event);
        })
        .catch((error) => {
          console.error('[remoteGenomics] status subscription failed:', error);
          rendererIpc.removeListener('remoteGenomics:statusChanged', subscription);
        });
      return () => {
        active = false;
        rendererIpc.removeListener('remoteGenomics:statusChanged', subscription);
        void unsubscribeRemoteGenomicsStatus(subscriptionId);
      };
    },
  },

  trackViews: trackViewsPreloadBridge,
  molecularDocuments: createClient(molecularDocumentsContract),
  trackStore: trackStorePreloadBridge,
  referenceAssets: referenceAssetsPreloadBridge,

  workspace: {
    ...createClient(originalProjectContract),
    ...createClient(workspaceNativeDocumentsContract),
    ...createClient(workspaceSamplesContract),
    ...createClient(workspaceContract),
    ...createClient(workspaceRelocateContract),
    ...createClient(workspaceBrowserContract),
    getPathForFile: getPathForNativeFile,
  },

  tracing: createClient(tracingContract),

  genome: createIndexedGenomeIpc(),

  on: <C extends GenericMainSendChannel>(
    channel: C,
    callback: (...args: MainSendArguments<C>) => void
  ) => {
    if (!isGenericMainSendChannel(channel)) {
      throw new Error(`IPC channel not allowed: ${channel}`);
    }
    const subscription = (_event: Electron.IpcRendererEvent, ...args: MainSendArguments<C>) =>
      callback(...args);
    rendererIpc.on(channel, subscription);
    if (channel === 'workspace:set-path') {
      rendererIpc.send('workspace:set-path-listener-ready');
    }
    return () => rendererIpc.removeListener(channel, subscription);
  },

  proteinExperimentWorkers: {
    ...createClient(proteinExperimentWorkersContract),
  },

  agentTools: {
    ...createClient(agentToolsContract),
    respond: (requestId: string, response: RendererToolCallResponseShape): void => {
      rendererIpc.send(`agent-tools:response:${requestId}`, response);
    },
    respondResource: (requestId: string, response: RendererResourceReadResponseShape): void => {
      rendererIpc.send(`agent-tools:resource-response:${requestId}`, response);
    },
  },

  agentConfirm: {
    ...createClient(agentConfirmContract),
    respond: (requestId: string, response: DestructiveFileConfirmResponse): void => {
      rendererIpc.send(agentConfirmResponseChannel(requestId), response);
    },
    respondUserInput: (requestId: string, response: AgentUserInputResponse): void => {
      rendererIpc.send(agentUserInputResponseChannel(requestId), response);
    },
  },

  largeFileImportDialog: {
    ...createClient(largeFileImportDialogContract),
    respond: (requestId: string, response: LargeFileImportDialogResponse): void => {
      rendererIpc.send(largeFileImportDialogResponseChannel(requestId), response);
    },
  },

  app: {
    ...createClient(appDirtyStateContract),
    saveAllDone: (requestId: string, result?: SaveAllResult): void => {
      rendererIpc.send('app:saveAllDone', requestId, result);
    },
  },

  agentSdk: {
    ...createClient(agentSdkMcpHttpListenerContract),
    ...createClient(agentSdkContract, {
      include: { getMcpBridgeLaunchForTest: hasDisposableE2eScenarioProfile },
    }),
  },

  agentSession: createClient(agentSessionContract),

  auth: createClient(authContract),

  hostedAi: {
    ...createClient(hostedAllowanceContract),
    ...createClient(hostedAiGatewayContract),
  },

  hostedCodex: createClient(hostedCodexContract),

  directApiTurn: createClient(directApiTurnContract),

  workspaceMutations: createWorkspaceMutationEvents(),
  cloudSync: {
    ...createClient(organizationRegistryContract),
    ...createClient(scientificRecoveryContract),
    ...createClient(cloudSyncBackupContract),
    ...createClient(cloudSyncContract),
    ...createClient(cloudSyncDeepShareContract),
    subscribeStatus: (
      workspaceUuid: string,
      callback: (event: WorkspaceSyncStatusEvent) => void
    ): (() => void) => {
      const subscriptionId = nextWorkspaceSyncSubscriptionId();
      const subscription = (
        _event: Electron.IpcRendererEvent,
        payload: WorkspaceSyncStatusEvent
      ) => {
        if (payload.workspaceUuid === workspaceUuid) callback(payload);
      };
      rendererIpc.on('cloudSync:statusChanged', subscription);
      void rendererIpc
        .invoke('cloudSync:subscribeStatus', { workspaceUuid, subscriptionId })
        .catch((error) => {
          console.error('[cloudSync] status subscription failed:', error);
          rendererIpc.removeListener('cloudSync:statusChanged', subscription);
        });
      return () => {
        rendererIpc.removeListener('cloudSync:statusChanged', subscription);
        void rendererIpc.invoke('cloudSync:unsubscribeStatus', subscriptionId);
      };
    },
    onReplicaLifecycle: subscribeCloudReplicaLifecycle,
  },

  benchlingMigration: {
    ...createClient(benchlingMigrationContract),
    subscribeProgress: (
      runId: string,
      callback: (event: BenchlingMigrationProgressEvent) => void,
      onStatus?: (status: BenchlingMigrationProgressSubscriptionStatus) => void
    ): (() => void) => {
      const subscriptionId = nextBenchlingMigrationSubscriptionId();
      let active = true;
      const subscription = (
        _event: Electron.IpcRendererEvent,
        payload: BenchlingMigrationProgressEvent
      ) => {
        if (payload.runId === runId) callback(payload);
      };
      rendererIpc.on(BENCHLING_MIGRATION_PROGRESS_CHANGED_CHANNEL, subscription);
      void rendererIpc
        .invoke(BENCHLING_MIGRATION_SUBSCRIBE_PROGRESS_CHANNEL, {
          runId,
          subscriptionId,
        })
        .then((_registration: { ok: true; subscriptionId: string }) => {
          if (active) {
            onStatus?.('ready');
            return;
          }
          void rendererIpc
            .invoke(BENCHLING_MIGRATION_UNSUBSCRIBE_PROGRESS_CHANNEL, subscriptionId)
            .then((_result: { ok: true }) => undefined);
        })
        .catch((error) => {
          console.error('[benchlingMigration] progress subscription failed:', error);
          rendererIpc.removeListener(BENCHLING_MIGRATION_PROGRESS_CHANGED_CHANNEL, subscription);
          if (active) onStatus?.('failed');
        });
      return () => {
        active = false;
        rendererIpc.removeListener(BENCHLING_MIGRATION_PROGRESS_CHANGED_CHANNEL, subscription);
        void rendererIpc
          .invoke(BENCHLING_MIGRATION_UNSUBSCRIBE_PROGRESS_CHANNEL, subscriptionId)
          .then((_result: { ok: true }) => undefined);
      };
    },
    onRenderValidationRequest: (
      callback: (request: MigrationRenderValidationRequest) => void
    ): (() => void) => {
      const subscription = (
        _event: Electron.IpcRendererEvent,
        request: MigrationRenderValidationRequest
      ) => callback(request);
      rendererIpc.on(BENCHLING_MIGRATION_RENDER_VALIDATION_REQUEST_CHANNEL, subscription);
      rendererIpc.send(BENCHLING_MIGRATION_RENDER_VALIDATION_READY_CHANNEL, true);
      return () => {
        rendererIpc.send(BENCHLING_MIGRATION_RENDER_VALIDATION_READY_CHANNEL, false);
        rendererIpc.removeListener(
          BENCHLING_MIGRATION_RENDER_VALIDATION_REQUEST_CHANNEL,
          subscription
        );
      };
    },
    respondRenderValidation: (
      requestId: string,
      response: MigrationRenderValidationResponse
    ): void => {
      rendererIpc.send(migrationRenderValidationResponseChannel(requestId), response);
    },
  },

  update: {
    ...createClient(updateContract),

    simulate: (...args: UpdateSimulationArguments): Promise<void> =>
      rendererIpc.invoke('update:simulate', ...args),
  },

  feedback: {
    ...createClient(feedbackContract),
    ...createClient(agentFeedbackContract),
  },

  analytics: {
    ...createClient(analyticsContract),
  },

  ...createClient(convertFileSrcContract),

  getPathForFile: getPathForNativeFile,
} satisfies Record<keyof ElectronAPI, unknown>;

export type PreloadElectronApi = typeof api;

contextBridge.exposeInMainWorld('electronAPI', api);
