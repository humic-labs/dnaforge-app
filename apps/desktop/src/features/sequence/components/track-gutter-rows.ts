import { sequenceDisplayName, type SequenceDisplayName } from '@waypoint/sequence-utils/sequence-file-types';
import { bindTrackVisibility, type TrackVisibilityControl } from '@waypoint/genome-data';
import type { SequenceDataLayerTrackControls } from '../data-layers/useSequenceDataLayers';
import type { LaneBand, LaneScreenBands } from './lane-screen-bands';

export type GutterRow = {
  id: string;
  groupId?: string;
  caption?: string;
  visible: boolean;
  readonly visibility: TrackVisibilityControl | null;
  visibilityLabel?: string;
  removable: boolean;
  trackId?: string;
  bucket?: string;
  reorderable?: boolean;
  reorderScope?: string;
  requestedHeightPx?: number;
  band?: LaneBand;
  color?: string;
} & (
  | { kind: 'reference'; label: SequenceDisplayName }
  | { kind: 'cytoband' | 'data' | 'group'; label: string }
);

export const DATA_LAYER_BUCKET = 'sequence-data-layers';

interface BuildLaneGutterRowsInput {
  bands: LaneScreenBands;
  referenceLabel?: SequenceDisplayName;
  cytobandVisible?: boolean;
  cytobandTrack?: { id: string; label: string };
  annotationVisibleCount: number;
  setAnnotationVisible: (visible: boolean) => void;
  setCytobandVisible: (visible: boolean) => void;
  setLaneVisible: (bucket: string, trackId: string, visible: boolean) => void;
  dataLayers?: SequenceDataLayerTrackControls;
  dataLanes: ReadonlyArray<{
    dataset: { trackId: string; label: string; kind?: string; trackPx?: number; color?: number };
    visible: boolean;
    bucket: string;
    removable?: boolean;
    canSetVisibility: boolean;
    reorderable?: boolean;
  }>;
}

export function unionReferenceBand(bands: LaneScreenBands): LaneBand {
  if (bands.reference) return bands.reference;
  const parts: LaneBand[] = [];
  if (bands.annotation) parts.push(bands.annotation);
  if (bands.sequence) parts.push(bands.sequence);
  if (parts.length === 0) return { topPx: 0, heightPx: 28 };
  const topPx = Math.min(...parts.map((p) => p.topPx));
  const bottomPx = Math.max(...parts.map((p) => p.topPx + p.heightPx));
  return { topPx, heightPx: Math.max(28, bottomPx - topPx) };
}

export function buildLaneGutterRows(input: BuildLaneGutterRowsInput): GutterRow[] {
  const rows: GutterRow[] = [];
  if (input.cytobandVisible !== undefined) {
    const bandId =
      input.cytobandTrack?.id ??
      Object.keys(input.bands.dataBounds).find((id) => id.startsWith('cytoband-'));
    const band = bandId ? input.bands.dataBounds[bandId] : undefined;
    if (band || !input.cytobandVisible) {
      rows.push({
        id: 'lane:cytoband',
        kind: 'cytoband',
        label: input.cytobandTrack?.label ?? 'Chromosomes',
        visible: input.cytobandVisible,
        removable: false,
        visibility: { checked: input.cytobandVisible, setChecked: input.setCytobandVisible },
        band: input.cytobandVisible ? band : undefined,
      });
    }
  }
  const hasReferenceBand = Boolean(
    input.bands.reference || input.bands.annotation || input.bands.sequence
  );

  rows.push({
    id: 'lane:reference',
    kind: 'reference',
    label: input.referenceLabel ?? sequenceDisplayName('Reference'),
    visible: input.annotationVisibleCount > 0,
    removable: false,
    visibility: {
      checked: input.annotationVisibleCount > 0,
      setChecked: input.setAnnotationVisible,
    },
    band: hasReferenceBand ? unionReferenceBand(input.bands) : undefined,
  });

  const { setLaneVisible } = input;
  for (const lane of input.dataLanes) {
    rows.push({
      id: `${lane.bucket}:${lane.dataset.trackId}`,
      kind: 'data',
      label: lane.dataset.label,
      visible: lane.visible,
      removable: lane.removable ?? true,
      visibility: lane.canSetVisibility
        ? bindTrackVisibility(lane, (owner, checked) =>
            setLaneVisible(owner.bucket, owner.dataset.trackId, checked)
          )
        : null,
      trackId: lane.dataset.trackId,
      bucket: lane.bucket,
      reorderable: lane.reorderable ?? false,
      requestedHeightPx:
        Number.isFinite(lane.dataset.trackPx) && (lane.dataset.trackPx ?? 0) > 0
          ? lane.dataset.trackPx
          : undefined,
      band: input.bands.dataBounds[lane.dataset.trackId],
      ...(lane.dataset.color === undefined
        ? {}
        : { color: `#${lane.dataset.color.toString(16).padStart(6, '0')}` }),
    });
  }

  const layers = input.dataLayers;
  if (layers) {
    for (const layer of layers.rows) {
      const trackId = layer.trackId ?? `sequence-data-${layer.id}`;
      rows.push({
        id: `${DATA_LAYER_BUCKET}:${trackId}`,
        kind: 'data',
        label: layer.label,
        visible: layer.visible,
        visibility: bindTrackVisibility(layer, (owner, checked) =>
          layers.onVisibilityChange(owner.id, checked)
        ),
        bucket: DATA_LAYER_BUCKET,
        trackId,
        removable: false,
        reorderable: false,
        band: input.bands.dataBounds[trackId],
      });
    }
  }

  return rows
    .map((row, index) => ({ row, index }))
    .sort((a, b) => {
      const at = a.row.band?.topPx ?? Number.POSITIVE_INFINITY;
      const bt = b.row.band?.topPx ?? Number.POSITIVE_INFINITY;
      return at === bt ? a.index - b.index : at - bt;
    })
    .map((e) => e.row);
}
