import type { ElectronAPI } from '../shared/electron-api';

export type { ElectronAPI } from '../shared/electron-api';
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

declare global {
  interface Window {
    electronAPI: ElectronAPI;
  }
}
