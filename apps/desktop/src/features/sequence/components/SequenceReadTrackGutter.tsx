import { useEffect, useMemo, useState, type RefObject } from 'react';
import {
  trackInstanceActions,
  visibleTrackIds,
  type TrackInstance,
  type TrackInstanceCommand,
  type TrackStack,
} from '@waypoint/genome-data';
import { Button, Select, TextField } from '../../../components/ui';
import { confirmTrackRemoval } from './confirm-track-removal';
import { NumberSetting, TrackLabelControl } from './track-presentation-inputs';
import {
  TrackGutter,
  GUTTER_UNBANDED_ROW_HEIGHT_PX,
  TRACK_HEIGHT_MIN_PX,
  TRACK_HEIGHT_MAX_PX,
  type TrackMovePlacement,
} from './TrackGutter';
import type { IndexedGenomeTileNativeMapHandle } from './IndexedGenomeTileNativeMap';
import { useTrackGutterScroll } from './useTrackGutterScroll';
import { useTrackGutterLayoutStore } from './track-gutter-layout-store';
import { usePresentedLaneLayout } from './useLaneScreenBands';
import type { LaneScreenBands } from './lane-screen-bands';
import { type GutterRow, unionReferenceBand } from './track-gutter-rows';

type Group = Extract<TrackInstance, { kind: 'group' }>;
function TrackGroupSettings({
  id,
  label,
  group,
  groups,
  isGroup,
  onCommand,
}: {
  id: string;
  label: string;
  group?: string;
  groups: readonly Group[];
  isGroup: boolean;
  onCommand: (command: TrackInstanceCommand) => void;
}) {
  const [name, setName] = useState(isGroup ? label : '');
  return (
    <div className="flex min-w-0 flex-col gap-2">
      {!isGroup && groups.length > 0 && (
        <Select
          ariaLabel={`Group for ${label}`}
          value={group ?? ''}
          options={[
            { value: '', label: 'No group' },
            ...groups.map((g) => ({ value: g.id, label: g.label })),
          ]}
          onValueChange={(value) => onCommand({ type: 'move', id, groupId: value || undefined })}
        />
      )}
      <form
        className="flex flex-col gap-1"
        onSubmit={(event) => {
          event.preventDefault();
          if (!name.trim()) return;
          onCommand(
            isGroup
              ? { type: 'rename-group', id, label: name }
              : {
                  type: 'create-group',
                  id: `group-${crypto.randomUUID()}`,
                  label: name,
                  trackIds: [id],
                }
          );
          if (!isGroup) setName('');
        }}
      >
        <TextField
          aria-label={isGroup ? 'Group name' : 'New group name'}
          placeholder={isGroup ? 'Group name' : 'New group name'}
          value={name}
          onChange={(e) => setName(e.target.value)}
        />
        <Button type="submit" disabled={!name.trim() || (isGroup && name === label)}>
          {isGroup ? 'Rename group' : 'Create group'}
        </Button>
      </form>
      {isGroup && (
        <Button onClick={() => onCommand({ type: 'ungroup', id })}>Ungroup tracks</Button>
      )}
    </div>
  );
}

function sampleConsensusId(track: TrackInstance | undefined) {
  return track?.kind === 'group' && track.groupType === 'sample'
    ? track.consensusTrackId
    : undefined;
}

export function readGutterRows(stack: TrackStack, bands: LaneScreenBands): GutterRow[] {
  const byId = new Map(stack.map((t) => [t.id, t]));
  const headerIds = new Set(stack.map(sampleConsensusId));
  const visible = visibleTrackIds(stack);
  return stack.flatMap((track): GutterRow[] => {
    if (headerIds.has(track.id) || (track.groupId && !visible.has(track.groupId))) return [];
    const group = track.kind === 'group';
    const reference = track.kind === 'reference';
    const headerId = sampleConsensusId(track);
    const header = headerId ? byId.get(headerId) : undefined;
    const allowed = trackInstanceActions(stack, track);
    const target = header && visible.has(header.id) ? header : track;
    const band = reference ? unionReferenceBand(bands) : bands.dataBounds[target.id];
    const canResize =
      target.visible && (target === track ? allowed : trackInstanceActions(stack, target)).resize;
    return [
      {
        id: track.id,
        trackId: track.id,
        label: track.label,
        kind: group ? 'group' : reference ? 'reference' : 'data',
        groupId: track.groupId,
        reorderScope: track.groupId,
        visible: group || track.visible,
        visibilityChecked: track.visible,
        removable: allowed.remove,
        togglable: allowed.visibility,
        reorderable: allowed.move,
        visibilityLabel: group ? 'Show group ' + track.label : undefined,
        requestedHeightPx: canResize ? (target.heightPx ?? band?.heightPx) : undefined,
        band,
      },
    ];
  });
}

export function readMoveCommand(
  stack: TrackStack,
  id: string,
  target: string,
  placement: TrackMovePlacement
): TrackInstanceCommand | undefined {
  const dragged = stack.find((track) => track.id === id);
  const peer = stack.find((track) => track.id === target);
  if (!dragged || !peer || id === target || dragged.groupId !== peer.groupId) return;
  const siblings = stack.filter((track) => track.id !== id && track.groupId === peer.groupId);
  const index = siblings.findIndex((track) => track.id === target);
  return {
    type: 'move',
    id,
    groupId: peer.groupId,
    beforeId: placement === 'before' ? target : siblings[index + 1]?.id,
  };
}

const EMPTY_STACK: TrackStack = [];

export function SequenceReadTrackGutter({
  installedStack,
  originalStack,
  mapRef,
  rendererEpoch,
  onCommand,
  onPreview,
}: {
  installedStack: RefObject<TrackStack | undefined>;
  originalStack: TrackStack;
  mapRef: RefObject<IndexedGenomeTileNativeMapHandle | null>;
  rendererEpoch: number;
  onCommand: (command: TrackInstanceCommand) => void;
  onPreview: (command: TrackInstanceCommand | null) => void;
}) {
  const { bands, stack = EMPTY_STACK } = usePresentedLaneLayout(
    mapRef,
    rendererEpoch,
    installedStack
  );
  const scrollLayerRef = useTrackGutterScroll(mapRef, rendererEpoch);
  const width = useTrackGutterLayoutStore((s) => s.width);
  const resize = useTrackGutterLayoutStore((s) => s.setWidth);
  const rows = useMemo(() => readGutterRows(stack, bands), [stack, bands]);
  const byId = useMemo(() => new Map(stack.map((t) => [t.id, t])), [stack]);
  const groups = stack.filter((t): t is Group => t.kind === 'group' && t.groupType === 'user');
  const resolve = (id: string) => byId.get(sampleConsensusId(byId.get(id)) ?? id);
  const canEditGroup = (track: TrackInstance) => {
    const parent = track.groupId && byId.get(track.groupId);
    return (
      !(track.kind === 'group' && track.groupType === 'sample') &&
      !(parent && parent.kind === 'group' && parent.groupType === 'sample')
    );
  };
  const renderedId = (id: string) => {
    const track = resolve(id);
    return byId.get(id)?.visible && track?.visible ? track.id : id;
  };
  const reserve = rows.filter((row) => !row.band).length * GUTTER_UNBANDED_ROW_HEIGHT_PX;
  useEffect(() => {
    mapRef.current?.setTrackStackEndReserve?.(reserve);
  }, [mapRef, rendererEpoch, reserve]);
  return (
    <TrackGutter
      maxWidth="40%"
      width={width}
      onResize={resize}
      rows={rows}
      scrollLayerRef={scrollLayerRef}
      onVerticalScroll={(delta) => mapRef.current?.scrollTracksBy(delta)}
      onMoveDataRow={(id, target, placement) => {
        const command = readMoveCommand(originalStack, id, target, placement);
        if (command) onCommand(command);
      }}
      onPreviewMoveDataRow={(id, target, placement) =>
        onPreview(readMoveCommand(originalStack, id, target, placement) ?? null)
      }
      onCancelDataRowOrder={() => onPreview(null)}
      onPreviewDataRowDrag={(preview) =>
        mapRef.current?.setTrackPresentationDrag(
          preview && {
            ...preview,
            trackId: renderedId(preview.trackId),
            memberOffsets:
              preview.memberOffsets &&
              new Map(
                Array.from(preview.memberOffsets, ([id, offset]) => [renderedId(id), offset])
              ),
          }
        )
      }
      onPreviewDataRowHeight={(row, height) => {
        const target = resolve(row.id);
        if (target && target.kind !== 'group')
          onPreview({
            type: 'resize',
            id: target.id,
            heightPx: Math.max(
              TRACK_HEIGHT_MIN_PX,
              Math.min(TRACK_HEIGHT_MAX_PX, Math.round(height))
            ),
          });
      }}
      onCancelDataRowHeight={() => onPreview(null)}
      onCommitDataRowHeight={(row, _, height) => {
        const target = resolve(row.id);
        if (target && target.kind !== 'group')
          onCommand({
            type: 'resize',
            id: target.id,
            heightPx: Math.max(
              TRACK_HEIGHT_MIN_PX,
              Math.min(TRACK_HEIGHT_MAX_PX, Math.round(height))
            ),
          });
      }}
      onToggleVisible={(row, visible) => onCommand({ type: 'visibility', id: row.id, visible })}
      onRemove={async (row) => {
        if (await confirmTrackRemoval(row.label)) onCommand({ type: 'remove', id: row.id });
      }}
      hasDataSettings={(row) => row.kind === 'data' || row.kind === 'group'}
      renderDataControls={(row, expanded) => {
        const target = resolve(row.id),
          instance = byId.get(row.id);
        if (!expanded || !target || !instance) return null;
        return (
          <div className="flex flex-col gap-2">
            {instance.kind === 'group' &&
              instance.groupType === 'sample' &&
              target.kind === 'consensus' && (
                <label className="flex items-center gap-2">
                  <input
                    type="checkbox"
                    checked={target.visible}
                    aria-label={'Show consensus for ' + instance.label}
                    onChange={(event) =>
                      onCommand({
                        type: 'visibility',
                        id: target.id,
                        visible: event.target.checked,
                      })
                    }
                  />
                  Show consensus
                </label>
              )}
            {instance.kind !== 'group' && (
              <TrackLabelControl
                trackId={instance.id}
                value={instance.label}
                onCommit={(label) => onCommand({ type: 'label', id: instance.id, label })}
              />
            )}
            {row.requestedHeightPx !== undefined && (
              <NumberSetting
                label="Track height"
                ariaLabel={'Track height for ' + row.label}
                testId={'track-height-' + row.id}
                value={row.requestedHeightPx}
                min={TRACK_HEIGHT_MIN_PX}
                max={TRACK_HEIGHT_MAX_PX}
                suffix="px"
                onCommit={(heightPx) => onCommand({ type: 'resize', id: target.id, heightPx })}
              />
            )}
            {target.kind === 'sanger' && (
              <label className="flex items-center gap-2">
                Amplitude
                <input
                  aria-label={'Amplitude for ' + row.label}
                  type="range"
                  min={1}
                  max={8}
                  step={0.1}
                  defaultValue={target.gain ?? 1}
                  onPointerUp={(event) =>
                    onCommand({
                      type: 'gain',
                      id: target.id,
                      gain: Number(event.currentTarget.value),
                    })
                  }
                  onKeyUp={(event) =>
                    onCommand({
                      type: 'gain',
                      id: target.id,
                      gain: Number(event.currentTarget.value),
                    })
                  }
                />
              </label>
            )}
            {canEditGroup(instance) && (
              <TrackGroupSettings
                key={row.id}
                id={row.id}
                label={row.label}
                group={row.groupId}
                groups={groups}
                isGroup={instance.kind === 'group'}
                onCommand={onCommand}
              />
            )}
          </div>
        );
      }}
    />
  );
}
