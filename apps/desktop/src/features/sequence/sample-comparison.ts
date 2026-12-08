import { equalTrackFrames, type AlignmentFrame, type TrackStack } from '@waypoint/genome-data';
import {
  buildSharedAlignmentProjection,
  type AlignmentProjectionTrack,
} from './components/shared-alignment-projection';

export interface SampleAlignmentPreview {
  readonly reference: string;
  readonly consensus: string;
  readonly coveredColumns: ReadonlyArray<{ readonly start: number; readonly end: number }>;
  readonly label: string;
}

export interface SampleComparison {
  getPreview(groupId: string): SampleAlignmentPreview | undefined;
}

export function createSampleComparison(
  reference: string,
  stack: TrackStack,
  frame: AlignmentFrame,
  tracks: readonly AlignmentProjectionTrack[]
): SampleComparison | undefined {
  const owners = new Map(
    stack.flatMap((row) =>
      row.kind === 'consensus' && equalTrackFrames(row.binding.frame, frame)
        ? [[row.id, row] as const]
        : []
    )
  );
  const groups = new Map<string, { sampleId: string; label: string }>();
  for (const row of stack) {
    if (row.kind !== 'group' || row.groupType !== 'sample') continue;
    const owner = owners.get(row.consensusTrackId);
    if (owner?.groupId === row.id)
      groups.set(row.id, { sampleId: owner.sourceId, label: row.label });
  }
  if (groups.size < 2) return undefined;

  const previews = new Map<string, SampleAlignmentPreview | undefined>();
  return {
    getPreview(groupId) {
      const group = groups.get(groupId);
      if (!group) return undefined;
      if (!previews.has(groupId)) {
        const members = tracks.filter((track) => track.sample?.id === group.sampleId);
        const projection = buildSharedAlignmentProjection(reference, members);
        const lane = projection?.lanes.find(
          (row) => row.isConsensus && row.sample?.id === group.sampleId
        );
        previews.set(
          groupId,
          lane && {
            reference: lane.alignedReference,
            consensus: lane.alignedQuery,
            coveredColumns: lane.coveredColumns ?? [],
            label: group.label,
          }
        );
      }
      return previews.get(groupId);
    },
  };
}
