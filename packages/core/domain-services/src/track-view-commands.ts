export type ReferenceContigNamingStyle = 'ucsc' | 'ensembl' | 'refseq' | 'mixed' | 'other';

export interface ReferenceChromosomeAliases {
  refseq?: string;
  genbank?: string;
  ucsc?: string;
  ensembl?: string;
}

export interface TrackViewSourceInput {
  source: { kind: 'path'; path: string } | { kind: 'url'; url: string };
  format: 'bigwig' | 'bigbed' | 'bam' | 'cram';
  indexPath?: string;
  referencePath?: string;
  label?: string;
  color?: string;
  heightPx?: number;
  rowHeightPx?: number;
  maxRows?: number;
  coverageCutoffDepth?: number;
  visible?: boolean;
  range?: { min: number; max: number };
  scaleMode?: 'robust-global' | 'full-global' | 'visible-window' | 'symmetric-zero' | 'fixed';
  palette?:
    | 'ocean'
    | 'viridis'
    | 'cividis'
    | 'blueGrayRed'
    | 'blueCharcoalRed'
    | 'tealGrayCoral'
    | 'purpleGrayGreen'
    | 'balance';
  colorByValue?: boolean;
  zeroBaseline?: boolean;
  scaleGroupId?: string;
}

export interface DifferentialSignalConditionInput {
  id?: string;
  label: string;
  color?: string;
  signalTrackIndex?: number;
  sampleTrackIndices: number[];
}

export interface DifferentialSignalViewInput {
  id?: string;
  label: string;
  signalTrackIndex: number;
  metric?: string;
  conditionA: DifferentialSignalConditionInput;
  conditionB: DifferentialSignalConditionInput;
  rawReadsExpanded?: boolean;
  groupSignalsExpanded?: boolean;
}

export type TrackViewCommand =
  | { operation: 'references' }
  | { operation: 'inspect'; project: string; path: string }
  | {
      operation: 'create';
      project: string;
      referenceId: string;
      requestId: string;
      name: string;
      path: string;
      viewport?: { chrom: string; start0: number; end0: number };
      showReferenceAnnotations?: boolean;
      tracks: TrackViewSourceInput[];
      differentialViews?: DifferentialSignalViewInput[];
    };

export type TrackViewCommandResult =
  | {
      ok: true;
      operation: 'references';
      references: Array<{
        id: string;
        name: string;
        organism: string;
        assembly?: string;
        preparedLocally?: boolean;
        hasAnnotations?: boolean;
        contigNaming?: ReferenceContigNamingStyle;
        chromosomes: Array<{
          chrom: string;
          length: number;
          aliases?: ReferenceChromosomeAliases;
        }>;
        sequenceDataLayerTargets?: Array<{ chrom: string; targetDocumentId: string }>;
      }>;
    }
  | {
      ok: true;
      operation: 'create' | 'inspect';
      documentId: string;
      name: string;
      path: string;
      revision: string;
      referenceId: string;
      viewport: { start0: number; end0: number };
      tracks: Array<{
        trackId: string;
        label: string;
        visible: boolean;
        color: string;
        heightPx: number;
        family?: 'data' | 'reads';
      }>;
      warning?: string;
    };
