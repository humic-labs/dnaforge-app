import { useEffect, useMemo, useState, type ReactNode, type RefObject } from 'react';
import {
  trackInstanceActions,
  type TrackControlRow,
  type TrackRowEdit,
  type TrackInstance,
  type TrackInstanceCommand,
  type TrackStack,
} from '@waypoint/genome-data';
import { createPortal } from 'react-dom';
import type { GroupingVariant } from './TrackGroupingSwitcher';
import { TargetIcon } from '../../../components/icons';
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
  onCommand: (command: TrackRowEdit) => void;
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

function readGutterRows(
  controls: readonly TrackControlRow[],
  stack: TrackStack,
  bands: LaneScreenBands,
  editable: boolean,
  variant?: GroupingVariant,
  membershipStack: TrackStack = stack
): GutterRow[] {
  const groupNames = new Map(
    stack.flatMap(track => track.kind === 'group' ? [[track.id, track.label] as const] : [])
  );
  const counts = new Map<string, number>();
  if (variant === 'counts') {
    for (const member of membershipStack) {
      if (member.groupId && member.kind !== 'consensus')
        counts.set(member.groupId, (counts.get(member.groupId) ?? 0) + 1);
    }
  }
  return controls.map<GutterRow>(({ track, visibility, consensus }) => {
    const group = track.kind === 'group';
    const reference = track.kind === 'reference';
    const allowed = trackInstanceActions(stack, track);
    const target = visibility?.checked && consensus?.checked ? consensus.track : track;
    const band = reference ? unionReferenceBand(bands) : bands.dataBounds[target.id];
    const canResize =
      target.visible && (target === track ? allowed : trackInstanceActions(stack, target)).resize;
    let caption: string | undefined;
    if (variant === 'counts' && group) {
      const count = counts.get(track.id) ?? 0;
      caption = count + (count === 1 ? ' member' : ' members');
    } else if (variant === 'headings' || variant === 'owners') {
      if (reference) caption = 'Reference';
      else if (consensus && target === consensus.track && band) caption = 'Consensus';
      else if (variant === 'owners' && track.groupId) caption = groupNames.get(track.groupId);
    }
    const row = {
      id: track.id,
      trackId: track.id,
      groupId: track.groupId,
      caption,
      reorderScope: track.groupId,
      visible: group || track.visible,
      visibility: editable ? visibility : null,
      removable: editable && allowed.remove,
      reorderable: editable && allowed.move,
      visibilityLabel: group ? 'Show group ' + track.label : undefined,
      requestedHeightPx: editable && canResize ? (target.heightPx ?? band?.heightPx) : undefined,
      band,
    };
    return reference
      ? { ...row, kind: 'reference', label: track.label }
      : { ...row, kind: group ? 'group' : 'data', label: track.label };
  });
}

export function readMoveCommand(
  stack: TrackStack,
  id: string,
  target: string,
  placement: TrackMovePlacement
): Extract<TrackInstanceCommand, { type: 'move' }> | undefined {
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

function PlotSectionRules({ rows, mapRef, rendererEpoch }: {
  rows: readonly GutterRow[];
  mapRef: RefObject<IndexedGenomeTileNativeMapHandle | null>;
  rendererEpoch: number;
}) {
  const scrollLayer = useTrackGutterScroll(mapRef, rendererEpoch);
  return (
    <div aria-hidden className="pointer-events-none absolute inset-0 z-[1] overflow-hidden">
      <div ref={scrollLayer} className="absolute inset-0 will-change-transform">
        {rows.map(row => row.kind === 'group' && row.band && (
          <div key={row.id} className="track-grouping-section-rule" style={{ top: row.band.topPx }} />
        ))}
      </div>
    </div>
  );
}

export function SequenceReadTrackGutter({
  groupingVariant,
  membershipStack,
  plotRef,
  installedStack,
  originalStack,
  bindRows,
  renderAnnotationSettings,
  focusedGroupId,
  onFocusGroup,
  mapRef,
  rendererEpoch,
  onCommand,
  onPreview,
}: {
  groupingVariant?: GroupingVariant;
  membershipStack?: TrackStack;
  plotRef?: RefObject<HTMLDivElement | null>;
  installedStack: RefObject<TrackStack | undefined>;
  originalStack: TrackStack;
  focusedGroupId?: string;
  onFocusGroup?: (groupId: string) => void;
  renderAnnotationSettings?: (owner: TrackInstance) => ReactNode;
  bindRows: (stack: TrackStack) => readonly TrackControlRow[];
  mapRef: RefObject<IndexedGenomeTileNativeMapHandle | null>;
  rendererEpoch: number;
  onCommand: (command: TrackRowEdit) => void;
  onPreview: (command: Extract<TrackRowEdit, { type: 'move' | 'resize' }> | null) => void;
}) {
  const { bands, stack = EMPTY_STACK } = usePresentedLaneLayout(
    mapRef,
    rendererEpoch,
    installedStack
  );
  const scrollLayerRef = useTrackGutterScroll(mapRef, rendererEpoch);
  const width = useTrackGutterLayoutStore((s) => s.width);
  const resize = useTrackGutterLayoutStore((s) => s.setWidth);
  const controls = useMemo(() => bindRows(stack), [bindRows, stack]);
  const editable = focusedGroupId === undefined;
  const rows = useMemo(
    () => readGutterRows(controls, stack, bands, editable, groupingVariant, membershipStack),
    [controls, stack, bands, editable, groupingVariant, membershipStack]
  );
  const rowById = useMemo(() => new Map(controls.map((row) => [row.track.id, row])), [controls]);
  const byId = useMemo(() => new Map(stack.map((t) => [t.id, t])), [stack]);
  const groups = stack.filter((t): t is Group => t.kind === 'group' && t.groupType === 'user');
  const resolve = (id: string) => {
    const row = rowById.get(id);
    return row?.consensus?.track ?? row?.track;
  };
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
  const reserve = rows.filter((row) => !row.band).length * GUTTER_UNBANDED_ROW_HEIGHT_PX
    + (groupingVariant === 'tabs' ? 30 : 0);
  useEffect(() => {
    mapRef.current?.setTrackStackEndReserve?.(reserve);
  }, [mapRef, rendererEpoch, reserve]);
  return (
    <>
    {groupingVariant === 'rules' && plotRef?.current && createPortal(
      <PlotSectionRules rows={rows} mapRef={mapRef} rendererEpoch={rendererEpoch} />,
      plotRef.current
    )}
    <TrackGutter
      groupingVariant={groupingVariant}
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
      onRemove={async (row) => {
        if (await confirmTrackRemoval(row.label)) onCommand({ type: 'remove', id: row.id });
      }}
      renderGroupAction={(row) => {
        const group = byId.get(row.id);
        if (!onFocusGroup || group?.kind !== 'group' || group.groupType !== 'sample') return null;
        const pressed = group.id === focusedGroupId;
        const label = pressed
          ? `Exit focus for ${group.label}`
          : `Focus ${group.label}`;
        return (
          <button
            type="button"
            data-testid={`track-gutter-focus-${group.id}`}
            aria-label={label}
            title={label}
            aria-pressed={pressed}
            onClick={() => onFocusGroup(group.id)}
            className="track-gutter-action track-gutter-focus wp-interactive flex h-6 w-6 shrink-0 items-center justify-center rounded text-fg-subtle outline-none aria-pressed:bg-fg/10 aria-pressed:text-fg focus-visible:ring-1 focus-visible:ring-accent"
          >
            <TargetIcon size={15} />
          </button>
        );
      }}
      hasDataSettings={(row) => row.kind === 'data' || row.kind === 'group'}
      renderDataControls={editable ? (row, expanded) => {
        const controlRow = rowById.get(row.id);
        const instance = controlRow?.track;
        const consensus = controlRow?.consensus;
        const target = consensus?.track ?? instance;
        if (!expanded || !target || !instance) return null;
        return (
          <div className="flex flex-col gap-2">
            {consensus && (
              <label className="flex items-center gap-2">
                <input
                  type="checkbox"
                  checked={consensus.checked}
                  aria-label={'Show consensus for ' + instance.label}
                  onChange={(event) => consensus.setConsensusChecked(event.currentTarget.checked)}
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
            {renderAnnotationSettings?.(target)}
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
      } : undefined}
    />
    </>
  );
}
