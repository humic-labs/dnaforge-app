import type { VerificationTrack } from '../../alignment-manager/types';
import type { SavedTrackView } from '../../../shared/track-view';

import { alignmentReadKind } from '../sequence-track-membership';

const count = (n: number, noun: string) => n + ' ' + noun + (n === 1 ? '' : 's');

function readCounts(traces: number, aligned: number, unknown = 0): string[] {
  const labels: string[] = [];
  if (traces) labels.push(count(traces, 'Sanger trace'));
  if (aligned) labels.push(count(aligned, 'aligned read'));
  if (unknown) labels.push(count(unknown, 'read'));
  return labels;
}

export function describeRecordedReads(tracks: readonly VerificationTrack[]): string {
  const traces = tracks.filter((t) => alignmentReadKind(t) === 'sanger').length;
  return readCounts(traces, tracks.length - traces).join(' · ') || 'No aligned reads';
}

export function describeSavedView(
  { document }: SavedTrackView,
  recorded?: readonly VerificationTrack[]
): string {
  const stack = document.state?.stack ?? [];
  const alignment = document.sequenceView?.alignment;
  const reads = stack.filter((t) => t.kind === 'sanger' || t.kind === 'alignment-row');
  const included = alignment?.trackIds && new Set(alignment.trackIds);
  const sources =
    alignment?.sources ??
    recorded?.map((track) => ({
      id: track.id,
      kind: alignmentReadKind(track),
      sampleId: track.sample?.id,
    }));
  const members = sources?.filter((source) => !included || included.has(source.id));
  const samples = document.state
    ? stack.filter((t) => t.kind === 'group' && t.groupType === 'sample').length
    : new Set(members?.flatMap((source) => (source.sampleId ? [source.sampleId] : []))).size;
  const signals = stack.filter(
    (t) => t.kind === 'quantitative' || t.kind === 'signal-read-pileup'
  ).length;
  const annotations = stack.filter((t) => t.kind === 'annotation').length;
  const readRows = document.state ? reads : members ?? [];
  const traceCount = readRows.filter((row) => row.kind === 'sanger').length;
  const total = document.state ? reads.length : alignment?.trackIds?.length ?? members?.length;
  const details = readCounts(
    traceCount,
    readRows.length - traceCount,
    Math.max(0, (total ?? 0) - readRows.length)
  );
  if (alignment && total === 0) details.push('No aligned reads');
  if (samples > 1) details.push(count(samples, 'sample'));
  if (signals) details.push(count(signals, 'signal track'));
  if (annotations) details.push(count(annotations, 'annotation track'));
  if (!details.length) {
    const otherTracks = stack.filter((t) => t.kind !== 'reference' && t.kind !== 'group').length;
    if (otherTracks) details.push(count(otherTracks, 'track'));
  }
  return details.join(' · ');
}
