import { sequenceDisplayName } from '@waypoint/sequence-utils/sequence-file-types';
import { z } from 'zod';
import { measurementPresentationSchema } from './measurement-presentation';
import {
  alignmentFrameSchema,
  readFrameSchema,
  referenceFrameSchema,
  sourceBindingSchema,
} from './track-source-binding';
import {
  MAX_QUANTITATIVE_SMOOTHING_SIGMA_BINS,
  normalizeQuantitativeTrackPresentation,
  QUANTITATIVE_COLOR_PALETTE_IDS,
} from './quantitative-track-presentation';

const id = z.string().min(1);
const label = z.string().min(1);
const color = z.number().int().min(0).max(0xffffff);
const height = z.number().int().positive();
const gain = z.number().finite().min(1).max(8);
const cutoff = z.number().int().min(0).max(1_000_000_000);
const quantitative = z
  .object({
    version: z.literal(1),
    graph: z.enum(['bar', 'band', 'points']),
    palette: z.enum(QUANTITATIVE_COLOR_PALETTE_IDS).optional(),
    showRange: z.boolean(),
    smoothingSigmaBins: z
      .number()
      .finite()
      .min(0)
      .max(MAX_QUANTITATIVE_SMOOTHING_SIGMA_BINS)
      .optional(),
    smoothing: z.enum(['none', 'gaussian-subtle']).optional(),
    scale: z
      .object({
        mode: z.enum(['robust-global', 'full-global', 'visible-window', 'fixed']),
        transform: z.enum(['linear', 'log1p']),
        min: z.number().finite().optional(),
        max: z.number().finite().optional(),
        groupId: id.optional(),
      })
      .strict(),
  })
  .strict()
  .superRefine((value, context) => {
    try {
      normalizeQuantitativeTrackPresentation(value);
    } catch (error) {
      context.addIssue({ code: 'custom', message: String(error) });
    }
  });

const base = z
  .object({
    id,
    label,
    visible: z.boolean(),
    heightPx: height.optional(),
    groupId: id.optional(),
    color: color.optional(),
    rowHeightPx: height.optional(),
    maxRows: height.optional(),
  })
  .strict();
const leaf = base.extend({ sourceId: id });
const readStyle = {
  color: z.never().optional(),
  rowHeightPx: z.never().optional(),
  maxRows: z.never().optional(),
};
const read = leaf.extend(readStyle);
const group = base.extend(readStyle);
const signal = leaf.extend({ quantitative: quantitative.optional() });
const composite = base.extend({
  kind: z.literal('signal-read-pileup'),
  binding: sourceBindingSchema('signal-and-reads', referenceFrameSchema),
  readsTrackId: id,
  coverageCutoffDepth: cutoff.optional(),
});
export const trackInstanceSchema = z.union([
  read.extend({
    kind: z.literal('sanger'),
    projection: z.literal('read-bases'),
    binding: sourceBindingSchema('sanger-trace', readFrameSchema),
    gain: gain.optional(),
  }),
  read.extend({
    kind: z.literal('sanger'),
    projection: z.literal('alignment-columns'),
    binding: sourceBindingSchema('sanger-trace', alignmentFrameSchema),
    gain: gain.optional(),
  }),
  read.extend({
    kind: z.literal('sanger'),
    projection: z.literal('reference-bases'),
    binding: sourceBindingSchema('sanger-trace', referenceFrameSchema),
    gain: gain.optional(),
  }),
  read.extend({
    kind: z.literal('alignment-row'),
    binding: sourceBindingSchema('aligned-read', alignmentFrameSchema),
  }),
  read.extend({
    kind: z.literal('consensus'),
    binding: sourceBindingSchema('sample-consensus', alignmentFrameSchema),
  }),
  read.extend({
    kind: z.literal('reference'),
    label: label.transform(sequenceDisplayName),
    binding: sourceBindingSchema('reference-sequence', referenceFrameSchema),
  }),
  read.extend({
    kind: z.literal('measurement'),
    measurement: measurementPresentationSchema.optional(),
    binding: sourceBindingSchema('base-measurements', referenceFrameSchema),
  }),
  leaf.extend({
    kind: z.literal('cytoband'),
    binding: sourceBindingSchema('cytobands', referenceFrameSchema),
  }),
  leaf.extend({
    kind: z.literal('variant'),
    binding: sourceBindingSchema('variants', referenceFrameSchema),
  }),
  leaf.extend({
    kind: z.literal('annotation'),
    binding: sourceBindingSchema('features', referenceFrameSchema),
    featureType: id,
  }),
  signal.extend({
    kind: z.literal('quantitative'),
    binding: sourceBindingSchema('quantitative-signal', referenceFrameSchema),
  }),
  signal.extend({
    kind: z.literal('quantitative'),
    projection: z
      .object({ contig: id, referenceBasesSha256: z.string().regex(/^[a-f0-9]{64}$/) })
      .strict(),
    binding: sourceBindingSchema('quantitative-signal', alignmentFrameSchema),
  }),
  signal.extend({
    kind: z.literal('peak'),
    binding: sourceBindingSchema('peaks', referenceFrameSchema),
  }),
  leaf.extend({
    kind: z.literal('pileup'),
    binding: sourceBindingSchema('aligned-reads', referenceFrameSchema),
    coverageCutoffDepth: cutoff.optional(),
  }),
  composite.extend({ signalTrackId: id }),
  composite.extend({ signalSourceId: id }),
  group.extend({ kind: z.literal('group'), groupType: z.literal('sample'), consensusTrackId: id }),
  group.extend({ kind: z.literal('group'), groupType: z.literal('user') }),
]);
export type TrackInstance = z.infer<typeof trackInstanceSchema>;
export type TrackStack = readonly TrackInstance[];

type ReferenceTrack = Extract<TrackInstance, { kind: 'reference' }>;
type SampleGroup = Extract<TrackInstance, { kind: 'group'; groupType: 'sample' }>;
type ConsensusTrack = Extract<TrackInstance, { kind: 'consensus' }>;

function ownedConsensus(sample: SampleGroup, candidate: TrackInstance | undefined): ConsensusTrack {
  if (
    candidate?.kind !== 'consensus' ||
    candidate.groupId !== sample.id ||
    candidate.id !== sample.consensusTrackId
  )
    throw new Error('A sample header must refer to its own consensus.');
  return candidate;
}

function validateGraph(stack: TrackStack): void {
  const byId = new Map(stack.map((track) => [track.id, track]));
  if (byId.size !== stack.length) throw new Error('Track instance IDs must be unique.');
  let group: string | undefined;
  let referenceId: string | undefined;
  let axisRevision: string | undefined;
  let hasUnprojectedSignal = false;
  for (const track of stack) {
    if (track.kind === 'group' && track.heightPx !== undefined)
      throw new Error('Group headers do not have a height setting.');
    if (track.kind !== 'group') {
      const frame = track.binding.frame;
      if (
        (track.kind === 'quantitative' && frame.kind === 'reference-bases') ||
        track.kind === 'signal-read-pileup' ||
        track.kind === 'pileup' ||
        track.kind === 'peak' ||
        track.kind === 'variant' ||
        track.kind === 'cytoband' ||
        track.kind === 'measurement'
      )
        hasUnprojectedSignal = true;
      referenceId ??= frame.referenceId;
      if (
        referenceId !== frame.referenceId ||
        (track.kind === 'reference' && track.sourceId !== referenceId)
      )
        throw new Error('Tracks must use the same reference identity.');
      if (frame.kind === 'alignment-columns') {
        axisRevision ??= frame.axisRevision;
        if (frame.axisRevision !== axisRevision)
          throw new Error('Aligned rows must use the same alignment column revision.');
      }
      if (
        frame.kind === 'read-bases' &&
        (!('sourceId' in track) || frame.readId !== track.sourceId)
      )
        throw new Error('A direct read must use its own base-call coordinates.');
    }
    if (track.kind === 'reference' && track !== stack[0])
      throw new Error('The reference must be the first track.');
    if (track.groupId !== undefined) {
      if (track.groupId !== group || track.kind === 'group' || track.kind === 'reference')
        throw new Error('Group members must follow their group in one contiguous block.');
    } else {
      group = track.kind === 'group' ? track.id : undefined;
    }
    if (track.kind === 'group' && track.groupType === 'sample') {
      ownedConsensus(track, byId.get(track.consensusTrackId));
    }
    if (
      track.kind === 'signal-read-pileup' &&
      (byId.get(track.readsTrackId)?.kind !== 'pileup' ||
        ('signalTrackId' in track && byId.get(track.signalTrackId)?.kind !== 'quantitative'))
    )
      throw new Error('A combined signal and reads track requires compatible source tracks.');
  }
  if (axisRevision && hasUnprojectedSignal)
    throw new Error(
      'Reference-coordinate data requires an explicit projection onto alignment columns.'
    );
}

export const trackStackSchema = z.array(trackInstanceSchema).superRefine((stack, ctx) => {
  try {
    validateGraph(stack);
  } catch (error) {
    ctx.addIssue({ code: 'custom', message: String(error) });
  }
});
export function parseTrackStack(value: unknown): TrackInstance[] {
  return trackStackSchema.parse(value);
}

const presentationPatch = z
  .object({
    label: z.string().trim().min(1).max(200).optional(),
    color: color.optional(),
    heightPx: z.number().finite().min(32).max(2048).transform(Math.round).optional(),
    rowHeightPx: z.number().finite().min(1).max(128).transform(Math.round).optional(),
    maxRows: z.number().finite().min(1).max(1000).transform(Math.round).optional(),
    coverageCutoffDepth: cutoff.optional(),
    quantitative: quantitative.optional(),
    measurement: measurementPresentationSchema.optional(),
  })
  .strict()
  .refine((value) => Object.values(value).some((v) => v !== undefined), 'Choose a track setting.');
const cmd = z.object({ id }).strict();
const name = z.string().trim().min(1).max(200);
export const trackInstanceCommandSchema = z.discriminatedUnion('type', [
  cmd.extend({ type: z.literal('move'), groupId: id.optional(), beforeId: id.optional() }),
  cmd.extend({ type: z.literal('create-group'), label: name, trackIds: z.array(id) }),
  cmd.extend({ type: z.literal('rename-group'), label: name }),
  cmd.extend({ type: z.literal('ungroup') }),
  cmd.extend({ type: z.literal('visibility'), visible: z.boolean() }),
  cmd.extend({ type: z.literal('resize'), heightPx: z.number().int().min(32).max(2048) }),
  cmd.extend({ type: z.literal('gain'), gain }),
  cmd.extend({ type: z.literal('label'), label: name }),
  cmd.extend({ type: z.literal('remove') }),
  cmd.extend({ type: z.literal('presentation'), patch: presentationPatch }),
]);
export type TrackInstanceCommand = z.infer<typeof trackInstanceCommandSchema>;

export type TrackInstancePresentationPatch = z.infer<typeof presentationPatch>;

export function applyTrackInstancePresentation(
  track: TrackInstance,
  input: TrackInstancePresentationPatch
): TrackInstance {
  const patch = presentationPatch.parse(input);
  if (track.kind === 'group' || track.kind === 'reference')
    throw new Error('This row has no data presentation.');
  if (
    patch.coverageCutoffDepth !== undefined &&
    track.kind !== 'pileup' &&
    track.kind !== 'signal-read-pileup'
  )
    throw new Error('Coverage cutoff is only valid for BAM/CRAM pileup tracks.');
  if (patch.quantitative !== undefined && track.kind !== 'quantitative' && track.kind !== 'peak')
    throw new Error('Quantitative scale settings require a quantitative or peak track.');
  return trackInstanceSchema.parse({ ...track, ...patch });
}

export function reorderTrackStack(stack: TrackStack, orderedIds: readonly string[]): TrackStack {
  const byId = new Map(stack.map((t) => [t.id, t]));
  if (orderedIds.length !== byId.size || new Set(orderedIds).size !== byId.size)
    throw new Error('Track order must include every track exactly once.');
  const next = orderedIds.map((id) => {
    const track = byId.get(id);
    if (!track) throw new Error('Track order includes a missing row.');
    return track;
  });
  validateGraph(next);
  return next;
}

function ungroupMember(track: TrackInstance): TrackInstance {
  const { groupId: _group, ...member } = track;
  return member;
}

export function trackInstanceDependsOn(row: TrackInstance, trackId: string): boolean {
  return (
    row.kind === 'signal-read-pileup' &&
    (row.readsTrackId === trackId || ('signalTrackId' in row && row.signalTrackId === trackId))
  );
}

export function visibleTrackIds(stack: TrackStack): ReadonlySet<string> {
  const visible = new Set<string>();
  for (const track of stack) {
    if (track.visible && (!track.groupId || visible.has(track.groupId))) visible.add(track.id);
  }
  return visible;
}

export interface TrackVisibilityControl {
  readonly checked: boolean;
  readonly setChecked: (checked: boolean) => void;
}

export function bindTrackVisibility<Owner extends { readonly visible: boolean }>(
  owner: Owner,
  write: (owner: Owner, checked: boolean) => void
): TrackVisibilityControl {
  return { checked: owner.visible, setChecked: (next) => write(owner, next) };
}

type VisibilityCommand = Extract<TrackInstanceCommand, { type: 'visibility' }>;
export type TrackRowEdit = Exclude<TrackInstanceCommand, VisibilityCommand>;

export type TrackControlRow =
  | { readonly track: ReferenceTrack; readonly visibility: null; readonly consensus?: never }
  | {
      readonly track: SampleGroup;
      readonly visibility: TrackVisibilityControl;
      readonly consensus: {
        readonly track: ConsensusTrack;
        readonly checked: boolean;
        readonly setConsensusChecked: (checked: boolean) => void;
      };
    }
  | {
      readonly track: Exclude<TrackInstance, ReferenceTrack | SampleGroup>;
      readonly visibility: TrackVisibilityControl;
      readonly consensus?: never;
    };

export function bindTrackControlRows(
  stack: TrackStack,
  dispatch: (command: VisibilityCommand) => void
): TrackControlRow[] {
  const consensusById = new Map<string, ConsensusTrack>();
  const headerIds = new Set<string>();
  for (const track of stack) {
    if (track.kind === 'consensus') consensusById.set(track.id, track);
    if (track.kind === 'group' && track.groupType === 'sample')
      headerIds.add(track.consensusTrackId);
  }
  const visible = visibleTrackIds(stack);
  const write = (owner: TrackInstance, checked: boolean) =>
    dispatch({ type: 'visibility', id: owner.id, visible: checked });

  return stack.flatMap((track): TrackControlRow[] => {
    if (headerIds.has(track.id) || (track.groupId && !visible.has(track.groupId))) return [];
    if (!canSetTrackVisibility(track)) return [{ track, visibility: null }];
    const visibility = bindTrackVisibility(track, write);
    if (track.kind !== 'group' || track.groupType !== 'sample') return [{ track, visibility }];
    const consensus = ownedConsensus(track, consensusById.get(track.consensusTrackId));
    const control = bindTrackVisibility(consensus, write);
    return [
      {
        track,
        visibility,
        consensus: {
          track: consensus,
          checked: control.checked,
          setConsensusChecked: control.setChecked,
        },
      },
    ];
  });
}

function canSetTrackVisibility(
  track: TrackInstance
): track is Exclude<TrackInstance, ReferenceTrack> {
  return track.kind !== 'reference';
}

export function trackInstanceActions(
  stack: TrackStack,
  track: TrackInstance,
  removal: 'track-only' | 'with-dependent-tracks' = 'track-only'
) {
  const isGroup = track.kind === 'group';
  const isReference = track.kind === 'reference';
  const isConsensusHeader =
    track.kind === 'consensus' &&
    stack.some(
      (owner) =>
        owner.kind === 'group' &&
        owner.groupType === 'sample' &&
        owner.consensusTrackId === track.id
    );
  const ownsTracks =
    isGroup && (track.groupType === 'sample' || stack.some((child) => child.groupId === track.id));
  const hasDependents =
    removal === 'track-only' && stack.some((row) => trackInstanceDependsOn(row, track.id));
  return {
    visibility: canSetTrackVisibility(track),
    resize: !isReference && !isGroup,
    move: !isReference && !isConsensusHeader,
    remove: !isReference && !isConsensusHeader && !ownsTracks && !hasDependents,
    gain: track.kind === 'sanger',
    ungroup: isGroup && track.groupType === 'user',
  };
}

export function applyTrackInstanceCommand(
  stack: TrackStack,
  input: TrackInstanceCommand
): TrackStack {
  const command = trackInstanceCommandSchema.parse(input);
  const track = stack.find((t) => t.id === command.id);
  const byId = new Map(stack.map((t) => [t.id, t]));
  const lookup = (key: string | undefined) => (key ? byId.get(key) : undefined);
  const sample = (key: string | undefined) => {
    const target = lookup(key);
    return target?.kind === 'group' && target.groupType === 'sample';
  };
  let next: TrackInstance[];
  if (command.type === 'create-group') {
    if (track) throw new Error('Track instance ID is already in use.');
    const ids = new Set(command.trackIds);
    const members = stack.filter((t) => ids.has(t.id));
    if (
      members.length !== command.trackIds.length ||
      members.some((t) => t.kind === 'group' || t.kind === 'reference' || sample(t.groupId))
    )
      throw new Error('Choose distinct movable tracks to group.');
    const block: TrackInstance[] = [
      { id: command.id, kind: 'group', groupType: 'user', label: command.label, visible: true },
      ...members.map((t) => ({ ...t, groupId: command.id })),
    ];
    next = stack.filter((t) => !ids.has(t.id));
    const first = members.find((t) => !t.groupId);
    next.splice(
      first
        ? stack.slice(0, stack.indexOf(first)).filter((t) => !ids.has(t.id)).length
        : next.length,
      0,
      ...block
    );
  } else {
    if (!track) throw new Error('Track instance is missing.');
    const group = track.kind === 'group';
    const allowed = trackInstanceActions(stack, track);
    const replace = (updated: TrackInstance) => stack.map((t) => (t === track ? updated : t));
    switch (command.type) {
      case 'visibility':
        if (!allowed.visibility) throw new Error('This row has no visibility control.');
        next = replace({ ...track, visible: command.visible });
        break;
      case 'resize':
        if (!allowed.resize) throw new Error('This row has no height control.');
        next = replace({ ...track, heightPx: command.heightPx });
        break;
      case 'gain': {
        if (!allowed.gain) throw new Error('Only a Sanger read has a gain control.');
        const updated = { ...track, gain: command.gain };
        next = replace(updated);
        break;
      }
      case 'label':
      case 'rename-group':
        if ((command.type === 'rename-group' && !group) || (group && track.groupType === 'sample'))
          throw new Error('Only a user group can be renamed here.');
        next = replace(
          track.kind === 'reference'
            ? { ...track, label: sequenceDisplayName(command.label) }
            : { ...track, label: command.label }
        );
        break;
      case 'presentation':
        next = replace(applyTrackInstancePresentation(track, command.patch));
        break;
      case 'ungroup':
        if (!allowed.ungroup) throw new Error('Only a user group can be dissolved.');
        next = stack
          .filter((t) => t !== track)
          .map((t) => (t.groupId === track.id ? ungroupMember(t) : t));
        break;
      case 'remove':
        if (!allowed.remove) throw new Error('This row owns other tracks or anchors the view.');
        next = stack.filter((t) => t !== track);
        break;
      case 'move': {
        if (!allowed.move || (group && command.groupId))
          throw new Error('This row cannot move to the requested position.');
        if (command.groupId !== track.groupId && (sample(command.groupId) || sample(track.groupId)))
          throw new Error('Sample membership is fixed by its alignment.');
        const parent = lookup(command.groupId);
        if (command.groupId && parent?.kind !== 'group')
          throw new Error('Destination group is missing.');
        if (command.beforeId === track.id && command.groupId === track.groupId) return stack;
        const block = stack.filter((t) => t === track || t.groupId === track.id);
        next = stack.filter((t) => t !== track && t.groupId !== track.id);
        let index = next.length;
        if (command.beforeId) {
          index = next.findIndex(
            (t) =>
              t.id === command.beforeId && t.groupId === command.groupId && t.kind !== 'reference'
          );
          if (index < 0) throw new Error('Destination is outside the target group.');
        } else if (parent) {
          index = next.findIndex((t) => t === parent) + 1;
          while (next[index]?.groupId === parent.id) index++;
        }
        block[0] = command.groupId ? { ...track, groupId: command.groupId } : ungroupMember(track);
        next.splice(index, 0, ...block);
        break;
      }
    }
  }
  validateGraph(next);
  return next;
}
