import type { PreloadElectronApi } from './index';
import type * as ipc from '../shared/ipc/contracts';
import type { ClientOf } from '../shared/ipc/contract';
import type { GenericMainSendChannel, MainSendArguments } from '../shared/ipc-contract';
import type { UpdateSimulationArguments } from '../shared/update-ipc';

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

type RendererGroup<
  Name extends keyof PreloadElectronApi,
  Writable extends keyof PreloadElectronApi[Name],
> = Readonly<Omit<PreloadElectronApi[Name], Writable>> & {
  [Method in Writable]: PreloadElectronApi[Name][Method] extends (
    ...args: infer Args
  ) => infer Result
    ? { call(...args: Args): Result }['call']
    : PreloadElectronApi[Name][Method];
};

interface RendererOverrides {
  scientificDocuments: Readonly<PreloadElectronApi['scientificDocuments']>;
  lims: Readonly<PreloadElectronApi['lims']>;
  feedback: Readonly<PreloadElectronApi['feedback']>;
  trackViews: Readonly<PreloadElectronApi['trackViews']>;
  trackStore: Readonly<PreloadElectronApi['trackStore']>;
  keyring: Readonly<PreloadElectronApi['keyring']>;
  hostedAi: Readonly<PreloadElectronApi['hostedAi']>;
  agentSdk: Readonly<PreloadElectronApi['agentSdk']>;
  config: Readonly<PreloadElectronApi['config']>;
  analytics: Readonly<PreloadElectronApi['analytics']>;
  terminal: RendererGroup<'terminal', 'paste' | 'subscribe'>;
  runtime: RendererGroup<'runtime', 'getProfile'>;
  fs: RendererGroup<'fs', 'writeWorkspaceBinaryFileAtomic' | 'writeWorkspaceTextFileAtomic'>;
  remoteGenomics: RendererGroup<'remoteGenomics', 'subscribeStatus'>;
  workspace: RendererGroup<'workspace', 'getPathForFile'>;
  agentTools: RendererGroup<'agentTools', 'respond' | 'respondResource'>;
  agentConfirm: RendererGroup<'agentConfirm', 'respond' | 'respondUserInput'>;
  largeFileImportDialog: RendererGroup<'largeFileImportDialog', 'respond'>;
  app: RendererGroup<'app', 'saveAllDone'>;
  cloudSync: RendererGroup<'cloudSync', 'onReplicaLifecycle' | 'subscribeStatus'>;
  benchlingMigration: RendererGroup<
    'benchlingMigration',
    'onRenderValidationRequest' | 'respondRenderValidation' | 'subscribeProgress'
  >;

  referenceAssets: ClientOf<typeof ipc.referenceAssetsContract>;
  update: ClientOf<typeof ipc.updateContract> & {
    simulate?(...args: UpdateSimulationArguments): Promise<void>;
  };
  on<C extends GenericMainSendChannel>(
    channel: C,
    callback: (...args: MainSendArguments<C>) => void
  ): () => void;
  reportRendererError(payload: {
    errorClass: string;
    source: 'error' | 'unhandledrejection';
  }): void;
  sendBreadcrumbs(lines: string[]): void;
  convertFileSrc(filePath: string): Promise<string>;
  getPathForFile(file: File): string;
}

export interface ElectronAPI
  extends Omit<PreloadElectronApi, keyof RendererOverrides>, RendererOverrides {}

declare global {
  interface Window {
    electronAPI: ElectronAPI;
  }
}
