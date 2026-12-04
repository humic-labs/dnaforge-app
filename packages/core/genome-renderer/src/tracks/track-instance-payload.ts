import type { SupplementalLinearTrack } from '../renderers/pixi/linear-tracks/types';
import { equalTrackFrames } from '@waypoint/genome-data';
import type {
  AnnotationRecord,
  PeakRecord,
  PileupTrackData,
  QuantitativeBin,
  ResolvedGenomicMarkup,
  TrackInstance,
  VariantRecord,
} from '@waypoint/genome-data';
import type { SequenceReadTrackData } from '../renderers/pixi/linear-tracks/sequence-read-track-renderer';
import type { Genome } from '../types';
import type { Chromosome } from '../chromosome';

type TrackDataByKind = {
  reference: Genome;
  group: null;
  'alignment-row': Extract<SequenceReadTrackData, { kind: 'alignment' }>;
  consensus: Extract<SequenceReadTrackData, { kind: 'alignment' }>;
  sanger: Extract<SequenceReadTrackData, { kind: 'sanger' }>;
  quantitative: { readonly records: readonly QuantitativeBin[] };
  peak: { readonly records: readonly PeakRecord[] };
  measurement: ResolvedGenomicMarkup;
  annotation: { readonly records: readonly AnnotationRecord[] };
  cytoband: Chromosome;
  pileup: PileupTrackData;
  'signal-read-pileup': PileupTrackData;
  variant: { readonly records: readonly VariantRecord[] };
};

export type TrackInstanceData<K extends TrackInstance['kind']> = TrackDataByKind[K];

type SourcedTrack = Exclude<TrackInstance, { kind: 'group' }>;
type Binding<K extends SourcedTrack['kind']> = Extract<SourcedTrack, { kind: K }>['binding'];
export function publishTrackInstanceData<K extends SourcedTrack['kind']>(
  target: { setTrackData(id: string, data: TrackInstanceData<NoInfer<K>>): void },
  instance: { kind: K; id: string; binding: Binding<NoInfer<K>> },
  data: TrackInstanceData<NoInfer<K>>,
  payloadFrame: Binding<NoInfer<K>>['frame']
): void {
  if (!equalTrackFrames(instance.binding.frame, payloadFrame))
    throw new Error('Track payload uses a different coordinate frame.');
  target.setTrackData(instance.id, data);
}

export function publishSupplementalTrackData(
  target: { setTrackData(id: string, data: unknown): void },
  binding: SupplementalLinearTrack
): void {
  if (binding.kind === 'measurement')
    publishTrackInstanceData(target, binding.instance, binding.data, binding.frame);
  else target.setTrackData(binding.track.id, binding.data);
}
