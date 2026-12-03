import { useEffect, useMemo, useRef, useState, type RefObject } from 'react';
import { Button, Select, TextField, VerticalRangeField } from '../../../components/ui';
import type { IndexedGenomeTileNativeMapHandle } from './IndexedGenomeTileNativeMap';
import {
  GUTTER_UNBANDED_ROW_HEIGHT_PX,
  TrackGutter,
  type TrackGutterProps,
  type TrackMovePlacement,
} from './TrackGutter';
import { buildLaneGutterRows, type GutterRow } from './track-gutter-rows';
import { isSampleGroup, sampleHeaderTrack } from './read-track-presentation';
import type {
  ReadTrackBinding,
  ReadTrackCommand,
  ReadTrackLayout,
  ReadTrackRow,
} from './read-track-presentation';
import { useLaneScreenBands } from './useLaneScreenBands';
import { useTrackGutterScroll } from './useTrackGutterScroll';
import { useTrackGutterLayoutStore } from './track-gutter-layout-store';

interface Props extends Pick<
  TrackGutterProps,
  | 'annotationTrackRegistry'
  | 'visibleTypes'
  | 'onToggleVisibleType'
  | 'onSetVisibleTypes'
  | 'referenceControls'
> {
  mapRef: RefObject<IndexedGenomeTileNativeMapHandle | null>;
  rendererEpoch: number;
  referenceLabel: string;
  bindings: readonly ReadTrackBinding[];
  layout: ReadTrackLayout;
  onCommand: (command: ReadTrackCommand) => void;
  onPreviewCommand?: (command: ReadTrackCommand | null) => void;
}
type Group = Extract<ReadTrackRow, { kind: 'group' }>;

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
  onCommand: Props['onCommand'];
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

function TrackParameters({
  binding,
  label,
  onCommand,
  onPreviewCommand,
}: {
  binding: ReadTrackBinding;
  label: string;
  onCommand: Props['onCommand'];
  onPreviewCommand: Props['onPreviewCommand'];
}) {
  const dragging = useRef(false);
  const pending = useRef<ReadTrackCommand | null>(null);
  const endDrag = (commit: boolean) => {
    if (!dragging.current) return;
    dragging.current = false;
    const command = pending.current;
    pending.current = null;
    onPreviewCommand?.(null);
    if (commit && command) onCommand(command);
  };
  return binding.controls.map((control) => {
    const setting = binding.settings[control.key];
    const value = typeof setting === 'number' ? setting : control.defaultValue;
    const logarithmic = control.scale === 'log2';
    const axis = logarithmic ? Math.log2 : (v: number) => v;
    const display = `${Number(value.toFixed(2))}${control.unit}`;
    const change = (value: number) =>
      onCommand({ type: 'setting', id: binding.key, key: control.key, value });
    return (
      <div
        key={control.key}
        className="flex min-h-0 shrink items-center gap-2 pl-1 text-xs text-fg-muted"
      >
        <VerticalRangeField
          aria-label={`${control.label} for ${label}`}
          aria-valuetext={display}
          min={axis(control.min)}
          max={axis(control.max)}
          step={control.step}
          value={axis(value)}
          onPointerDown={(e) => {
            dragging.current = true;
            e.currentTarget.setPointerCapture?.(e.pointerId);
          }}
          onPointerUp={() => endDrag(true)}
          onLostPointerCapture={() => endDrag(true)}
          onPointerCancel={() => endDrag(false)}
          onChange={(e) => {
            const axisValue = e.currentTarget.valueAsNumber;
            const next = logarithmic ? 2 ** axisValue : axisValue;
            if (!dragging.current) return change(next);
            pending.current = { type: 'setting', id: binding.key, key: control.key, value: next };
            onPreviewCommand?.(pending.current);
          }}
        />
        <span data-track-parameter-label>{control.label}</span>
        <Button
          variant="link"
          aria-label={`Reset ${control.key} for ${label}`}
          onClick={() => change(control.defaultValue)}
        >
          {display}
        </Button>
      </div>
    );
  });
}

export function ReadTrackGutter({
  mapRef,
  rendererEpoch,
  bindings,
  layout,
  referenceLabel,
  onCommand,
  onPreviewCommand,
  ...reference
}: Props) {
  const trackLayoutKey = useMemo(
    () =>
      JSON.stringify([
        layout.rows.filter((row) => row.kind === 'group').map((row) => row.id),
        bindings.map(({ track }) => [track.id, track.order, track.visible, track.sizing]),
      ]),
    [bindings, layout.rows]
  );
  const bands = useLaneScreenBands(mapRef, rendererEpoch, trackLayoutKey);
  const scrollLayerRef = useTrackGutterScroll(mapRef, rendererEpoch);
  const width = useTrackGutterLayoutStore((s) => s.width);
  const resize = useTrackGutterLayoutStore((s) => s.setWidth);
  const { rows, groups, order, lookup, headerTracks } = useMemo(() => {
    const groups = layout.rows.filter((r): r is Group => r.kind === 'group');
    const headerTracks = new Map<string, string>();
    const lookup = new Map(bindings.map((binding) => [binding.key, binding]));
    const parsed = buildLaneGutterRows({
      bands,
      referenceLabel,
      annotationVisibleCount: reference.visibleTypes?.size ?? 1,
      dataLanes: bindings.map(({ track }) => ({
        dataset: {
          trackId: track.id,
          label: track.label ?? track.id,
          trackPx: track.sizing?.kind === 'fixed' ? track.sizing.pixels : undefined,
        },
        visible: track.visible,
        bucket: 'read',
        removable: false,
        reorderable: true,
      })),
    });
    const byId = new Map(parsed.map((row) => [row.trackId, row]));
    const referenceRow = parsed.find((row) => row.kind === 'reference')!;
    const rows: GutterRow[] = [{ ...referenceRow, visible: true, togglable: false }];
    const order: string[] = [];
    const append = (key: string, groupId?: string) => {
      const binding = lookup.get(key);
      if (!binding) return;
      const row = byId.get(binding.track.id);
      if (row) {
        rows.push({
          ...row,
          trackId: key,
          groupId,
          reorderable: !(binding.data.kind === 'alignment' && binding.data.isConsensus),
          reorderScope: isSampleGroup(groupId) ? groupId : undefined,
        });
        order.push(key);
      }
    };
    for (const node of layout.rows) {
      if (node.kind === 'group') {
        const consensus = sampleHeaderTrack(node);
        const binding = consensus && lookup.get(consensus);
        if (binding) headerTracks.set(node.id, binding.key);
        const showBases = binding && binding.track.visible;
        rows.push({
          id: node.id,
          trackId: node.id,
          kind: 'group',
          label: node.label,
          visible: true,
          removable: false,
          togglable: Boolean(binding),
          reorderable: true,
          requestedHeightPx: showBases ? byId.get(binding.track.id)?.requestedHeightPx : undefined,
          band: bands.dataBounds[showBases ? binding.track.id : node.id],
        });
        order.push(node.id);
        for (const key of node.trackIds) if (key !== consensus) append(key, node.id);
      } else append(node.id);
    }
    return { rows, order, groups, lookup, headerTracks };
  }, [bindings, layout, bands, referenceLabel, reference.visibleTypes]);
  const endReserve = rows.filter((row) => !row.band).length * GUTTER_UNBANDED_ROW_HEIGHT_PX;
  useEffect(() => {
    mapRef.current?.setTrackStackEndReserve?.(endReserve);
  }, [endReserve, rendererEpoch, mapRef]);

  const settingsKey = (id: string) => headerTracks.get(id) ?? id;

  function move(id: string, target: string, side: TrackMovePlacement): ReadTrackCommand {
    const parent = groups.find((g) => g.trackIds.includes(target));
    const sourceIsGroup = groups.some((g) => g.id === id);
    const destination = sourceIsGroup && parent ? parent.id : target;
    const insertInto =
      !sourceIsGroup && side === 'after'
        ? groups.find((g) => g.id === destination && !isSampleGroup(g.id))
        : undefined;
    if (insertInto)
      return { type: 'move', id, groupId: insertInto.id, beforeId: insertInto.trackIds[0] };
    const siblings = (
      !sourceIsGroup && parent ? parent.trackIds : layout.rows.map((r) => r.id)
    ).filter((key) => key !== id);
    return {
      type: 'move',
      id,
      groupId: sourceIsGroup ? undefined : parent?.id,
      beforeId: side === 'before' ? destination : siblings[siblings.indexOf(destination) + 1],
    };
  }
  return (
    <TrackGutter
      {...reference}
      readLayout
      rows={rows}
      width={width}
      onResize={resize}
      scrollLayerRef={scrollLayerRef}
      onVerticalScroll={(delta) => mapRef.current?.scrollTracksBy(delta)}
      dataRowOrder={order}
      onToggleVisible={(row) =>
        row.trackId && onCommand({ type: 'visibility', id: row.trackId, visible: !row.visible })
      }
      onMoveDataRow={(id, target, side) => onCommand(move(id, target, side))}
      onPreviewMoveDataRow={(id, target, side) => onPreviewCommand?.(move(id, target, side))}
      onPreviewDataRowDrag={(preview) => {
        const rendererId = (id: string) => {
          const binding = lookup.get(settingsKey(id));
          return binding?.track.visible ? binding.track.id : id;
        };
        mapRef.current?.setTrackPresentationDrag(
          preview && {
            ...preview,
            trackId: rendererId(preview.trackId),
            memberOffsets:
              preview.memberOffsets &&
              new Map(
                Array.from(preview.memberOffsets, ([id, offset]) => [rendererId(id), offset])
              ),
          }
        );
      }}
      onCancelDataRowOrder={() => onPreviewCommand?.(null)}
      onPreviewDataRowHeight={(row, heightPx) =>
        row.trackId &&
        onPreviewCommand?.({ type: 'resize', id: settingsKey(row.trackId), heightPx })
      }
      onCommitDataRowHeight={(row, _start, heightPx) =>
        row.trackId && onCommand({ type: 'resize', id: settingsKey(row.trackId), heightPx })
      }
      onCancelDataRowHeight={() => onPreviewCommand?.(null)}
      hasDataSettings={(row) => row.togglable || !isSampleGroup(row.trackId)}
      renderDataControls={(row, expanded) => {
        const id = row.trackId;
        if (!expanded || !id) return null;
        const binding = lookup.get(settingsKey(id));
        const shown = binding?.track.visible ?? row.visible;
        return (
          <div className="flex flex-col gap-2">
            {row.togglable && (
              <label className="flex items-center gap-2 text-xs text-fg">
                <input
                  type="checkbox"
                  aria-label={
                    isSampleGroup(id) ? `Show consensus for ${row.label}` : `Show ${row.label}`
                  }
                  checked={shown}
                  onChange={() =>
                    onCommand({ type: 'visibility', id: settingsKey(id), visible: !shown })
                  }
                />
                {isSampleGroup(id) ? 'Show consensus' : 'Show track'}
              </label>
            )}
            {binding && (
              <TrackParameters
                binding={binding}
                label={row.label}
                onCommand={onCommand}
                onPreviewCommand={onPreviewCommand}
              />
            )}
            {!isSampleGroup(row.groupId) && !isSampleGroup(row.trackId) && (
              <TrackGroupSettings
                key={row.id}
                id={row.trackId}
                label={row.label}
                group={row.groupId}
                groups={groups.filter((g) => !isSampleGroup(g.id))}
                isGroup={row.kind === 'group'}
                onCommand={onCommand}
              />
            )}
          </div>
        );
      }}
      onRemove={() => {}}
    />
  );
}
