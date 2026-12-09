import {
  bindTrackSource,
  equalTrackFrames,
  type AlignmentFrame,
  type TrackInstance,
  type TrackStack,
} from '@waypoint/genome-data';

export type SampleComparisonVariant = 'solo' | 'names' | 'consensus';

export interface SampleComparison {
  readonly groupId?: string;
  readonly variant: SampleComparisonVariant;
  readonly setGroup: (id: string | null) => void;
  readonly setVariant: (variant: SampleComparisonVariant) => void;
  readonly contextConsensusIds?: ReadonlySet<string>;
}

type SampleGroup = { sampleId: string; consensusId: string };

export function comparisonSamples(
  stack: TrackStack,
  original: AlignmentFrame,
  inputs: readonly { readonly sample?: { readonly id: string } }[]
) {
  const sampleIds = new Set(inputs.flatMap((input) => (input.sample ? [input.sample.id] : [])));
  const owners = new Map(
    stack.flatMap((row) =>
      row.kind === 'consensus' && equalTrackFrames(row.binding.frame, original)
        ? [[row.id, row] as const]
        : []
    )
  );
  const groups = new Map<string, SampleGroup>();
  for (const row of stack) {
    if (row.kind !== 'group' || row.groupType !== 'sample') continue;
    const owner = owners.get(row.consensusTrackId);
    if (owner?.groupId === row.id && sampleIds.has(owner.sourceId))
      groups.set(row.id, { sampleId: owner.sourceId, consensusId: owner.id });
  }
  return groups;
}

export function comparisonStack(
  stack: TrackStack,
  groups: ReadonlyMap<string, SampleGroup>,
  original: AlignmentFrame,
  focus: AlignmentFrame,
  groupId: string,
  sourceIds: ReadonlySet<string>,
  variant: SampleComparisonVariant
) {
  const rows: TrackInstance[] = [];
  const contextConsensusIds = new Set<string>();
  for (const row of stack) {
    if (row.kind === 'reference') {
      rows.push({ ...row, visible: true });
      continue;
    }
    if (row.kind === 'group') {
      if (groups.has(row.id) && (row.id === groupId || variant !== 'solo'))
        rows.push({ ...row, visible: true });
      continue;
    }
    if (!row.groupId || !equalTrackFrames(row.binding.frame, original)) continue;
    const group = groups.get(row.groupId);
    if (!group) continue;
    const focused = row.groupId === groupId;
    if (
      row.kind === 'consensus' &&
      row.id === group.consensusId &&
      (focused || variant !== 'solo')
    ) {
      rows.push({
        ...row,
        visible: focused ? row.visible : variant === 'consensus',
        binding: bindTrackSource('sample-consensus', focus),
      });
      if (!focused && variant === 'consensus') contextConsensusIds.add(row.id);
    } else if (focused && 'sourceId' in row && sourceIds.has(row.sourceId)) {
      if (row.kind === 'sanger' && row.projection === 'alignment-columns')
        rows.push({ ...row, binding: bindTrackSource('sanger-trace', focus) });
      else if (row.kind === 'alignment-row')
        rows.push({ ...row, binding: bindTrackSource('aligned-read', focus) });
    }
  }
  return { stack: rows, contextConsensusIds };
}
