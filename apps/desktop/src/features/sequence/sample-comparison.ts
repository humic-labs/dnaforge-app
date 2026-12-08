import {
  bindTrackSource,
  equalTrackFrames,
  type AlignmentFrame,
  type TrackInstance,
  type TrackStack,
} from '@waypoint/genome-data';
import type { VerificationSession } from '../alignment-manager/types';

export function sessionForComparison(
  session: VerificationSession,
  sampleId?: string
): VerificationSession {
  return sampleId
    ? { ...session, tracks: session.tracks.filter((track) => track.sample?.id === sampleId) }
    : session;
}

export function comparisonSamples(
  stack: TrackStack,
  frame: AlignmentFrame
): ReadonlyMap<string, string> {
  const owners = new Map(
    stack.flatMap((row) =>
      row.kind === 'consensus' && equalTrackFrames(row.binding.frame, frame)
        ? [[row.id, row] as const]
        : []
    )
  );
  const groups = new Map<string, string>();
  for (const row of stack) {
    if (row.kind !== 'group' || row.groupType !== 'sample') continue;
    const owner = owners.get(row.consensusTrackId);
    if (owner?.groupId === row.id) groups.set(row.id, owner.sourceId);
  }
  return groups;
}

export function sampleComparisonStack(
  stack: TrackStack,
  groupId: string,
  original: AlignmentFrame,
  projected: AlignmentFrame,
  reads: VerificationSession['tracks']
): TrackStack {
  const sources = new Set(reads.map((read) => read.id));
  const result: TrackInstance[] = [];
  let ownerId: string | undefined;
  for (const row of stack) {
    if (row.kind === 'reference') {
      result.push({ ...row, visible: true });
    } else if (row.kind === 'group' && row.groupType === 'sample' && row.id === groupId) {
      ownerId = row.consensusTrackId;
      result.push({ ...row, visible: true });
    } else if (
      row.groupId === groupId &&
      'binding' in row &&
      equalTrackFrames(row.binding.frame, original)
    ) {
      if (row.kind === 'consensus' && row.id === ownerId)
        result.push({ ...row, binding: bindTrackSource('sample-consensus', projected) });
      else if (
        row.kind === 'sanger' &&
        row.projection === 'alignment-columns' &&
        sources.has(row.sourceId)
      )
        result.push({ ...row, binding: bindTrackSource('sanger-trace', projected) });
      else if (row.kind === 'alignment-row' && sources.has(row.sourceId))
        result.push({ ...row, binding: bindTrackSource('aligned-read', projected) });
    }
  }
  return result;
}
