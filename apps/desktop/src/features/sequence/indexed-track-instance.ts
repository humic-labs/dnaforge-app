import {
  applyTrackInstancePresentation,
  bindTrackSource,
  referenceFrame,
  assertQuantitativeTransformCompatible,
  normalizeQuantitativeTrackPresentation,
  type TrackInstance,
  type TrackInstancePresentationPatch,
} from '@waypoint/genome-data';
import type { ActiveStressDataset, Lane } from './lane-contract-store';

export function indexedTrackInstance(
  dataset: ActiveStressDataset,
  visible: boolean,
  referenceId: string,
  sourceId = dataset.trackId,
  virtualSignal = false
): TrackInstance {
  const frame = referenceFrame(referenceId);
  const common = {
    id: dataset.trackId,
    label: dataset.label,
    visible,
    heightPx: dataset.trackPx,
    color: dataset.color,
    rowHeightPx: dataset.laneHeightPx,
    maxRows: dataset.maxLanes,
  };
  const composite = dataset.experimentalHybrid;
  if (composite) {
    return {
      ...common,
      kind: 'signal-read-pileup',
      binding: bindTrackSource('signal-and-reads', frame),
      readsTrackId: composite.alignmentTrackId,
      ...(virtualSignal
        ? { signalSourceId: composite.quantitativeTrackId }
        : { signalTrackId: composite.quantitativeTrackId }),
      coverageCutoffDepth: dataset.coverageCutoffDepth,
    };
  }
  if (dataset.kind === 'pileup')
    return {
      ...common,
      sourceId,
      kind: 'pileup',
      binding: bindTrackSource('aligned-reads', frame),
      coverageCutoffDepth: dataset.coverageCutoffDepth,
    };
  if (dataset.kind === 'variant')
    return { ...common, sourceId, kind: 'variant', binding: bindTrackSource('variants', frame) };
  if (dataset.trackType === 'peak')
    return {
      ...common,
      sourceId,
      kind: 'peak',
      binding: bindTrackSource('peaks', frame),
      quantitative: dataset.quantitativePresentation,
    };
  if (dataset.trackType === 'quantitative')
    return {
      ...common,
      sourceId,
      kind: dataset.trackType,
      binding: bindTrackSource('quantitative-signal', frame),
      quantitative: dataset.quantitativePresentation,
    };
  return {
    ...common,
    sourceId,
    kind: 'annotation',
    binding: bindTrackSource('features', frame),
    featureType: dataset.trackType,
  };
}

export function indexedTrackStack(lanes: readonly Lane[]): TrackInstance[] {
  const ids = new Set(lanes.map((lane) => lane.dataset.trackId));
  return lanes.map((lane) =>
    indexedTrackInstance(
      lane.dataset,
      lane.visible,
      lane.assemblyId,
      lane.dataset.trackId,
      Boolean(
        lane.dataset.experimentalHybrid &&
        !ids.has(lane.dataset.experimentalHybrid.quantitativeTrackId)
      )
    )
  );
}

export function applyIndexedTrackPresentation(
  dataset: ActiveStressDataset,
  referenceId: string,
  input: TrackInstancePresentationPatch
): ActiveStressDataset {
  const settings = Object.fromEntries(
    Object.entries(input).filter(([, value]) => value !== undefined)
  );
  if (!Object.keys(settings).length) return dataset;
  const instance = applyTrackInstancePresentation(
    indexedTrackInstance(dataset, true, referenceId),
    settings
  );
  const next: ActiveStressDataset = { ...dataset, label: instance.label };
  if (instance.color !== undefined) next.color = instance.color;
  if (instance.heightPx !== undefined) next.trackPx = instance.heightPx;
  if (instance.rowHeightPx !== undefined) next.laneHeightPx = instance.rowHeightPx;
  if (instance.maxRows !== undefined) next.maxLanes = instance.maxRows;
  if ('coverageCutoffDepth' in instance && instance.coverageCutoffDepth !== undefined)
    next.coverageCutoffDepth = instance.coverageCutoffDepth;
  if (input.quantitative && 'quantitative' in instance && instance.quantitative) {
    const presentation = normalizeQuantitativeTrackPresentation(instance.quantitative);
    const values = {
      forEach(visit: (value: number) => void) {
        for (const record of dataset.records) {
          if ('value' in record) visit(record.value);
          else if ('signalValue' in record && typeof record.signalValue === 'number')
            visit(record.signalValue);
        }
      },
    };
    assertQuantitativeTransformCompatible(presentation, dataset.quantitativeSourceSummary, values);
    next.quantitativePresentation = presentation;
  }
  return next;
}
