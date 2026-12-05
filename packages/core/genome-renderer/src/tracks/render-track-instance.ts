import type { TrackInstance, QuantitativeSourceSummaryV1 } from '@waypoint/genome-data';
import type { Track, TrackSizingProfile } from './types';
import { BUILTIN_TRACK_TYPES } from './builtins';

export function trackInstanceRendererType(instance: TrackInstance): string {
  switch (instance.kind) {
    case 'reference':
      return BUILTIN_TRACK_TYPES.sequenceComposite;
    case 'group':
      return 'track-group-header';
    case 'sanger':
      return BUILTIN_TRACK_TYPES.chromatogram;
    case 'alignment-row':
    case 'consensus':
      return 'sequence-read';
    case 'measurement':
      return 'genomic-data-signal';
    case 'annotation':
      return instance.featureType;
    case 'signal-read-pileup':
      return BUILTIN_TRACK_TYPES.pileup;
    default:
      return instance.kind;
  }
}

export function renderTrackInstance(
  instance: TrackInstance,
  view: {
    assemblyId: string;
    referenceId?: string;
    order: number;
    sizing?: TrackSizingProfile;
    rowHeightPx?: number;
    pileupType?: string;
    quantitativeSourceSummary?: QuantitativeSourceSummaryV1;
    zone?: Track['zone'];
  }
): Track {
  const binding = instance.kind === 'group' ? undefined : instance.binding;
  if (binding && binding.frame.referenceId !== (view.referenceId ?? view.assemblyId))
    throw new Error('Track source refers to a different reference than the renderer.');
  return {
    binding,
    id: instance.id,
    type:
      (instance.kind === 'pileup' || instance.kind === 'signal-read-pileup') && view.pileupType
        ? view.pileupType
        : trackInstanceRendererType(instance),
    label: instance.label,
    order: view.order,
    assemblyId: view.assemblyId,
    visible: instance.visible,
    sizing:
      view.sizing ??
      (instance.heightPx === undefined ? undefined : { kind: 'fixed', pixels: instance.heightPx }),
    color:
      instance.color === undefined ? undefined : '#' + instance.color.toString(16).padStart(6, '0'),
    rowHeightPx: view.rowHeightPx ?? instance.rowHeightPx,
    maxRows: instance.maxRows,
    quantitative: 'quantitative' in instance ? instance.quantitative : undefined,
    quantitativeSourceSummary: view.quantitativeSourceSummary,
    zone: view.zone ?? 'below-legacy',
  };
}
