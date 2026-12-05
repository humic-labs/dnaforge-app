import type { VerificationTrack } from '../../alignment-manager/types';
import type { SavedTrackView } from '../../../shared/track-view';

const count = (n: number, noun: string) => n + ' ' + noun + (n === 1 ? '' : 's');

export function describeSavedView(
  { document }: SavedTrackView,
  recorded?: readonly VerificationTrack[]
): string {
  const stack = document.state?.stack ?? [];
  const alignment = document.sequenceView?.alignment;
  const reads = stack.filter((t) => t.kind === 'sanger' || t.kind === 'alignment-row').length;
  const included = alignment?.trackIds && new Set(alignment.trackIds);
  const sources =
    alignment?.sources ??
    recorded?.map((track) => ({
      id: track.id,
      kind: /\.(?:ab1|abi)$/i.test(track.queryPath) ? 'sanger' : 'alignment-row',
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
  const details: string[] = [];
  if (alignment) {
    details.push(
      (document.state ? stack : members)?.some((t) => t.kind === 'sanger')
        ? 'Sanger alignment'
        : 'Alignment'
    );
    const readCount = document.state ? reads : (alignment.trackIds?.length ?? members?.length);
    if (readCount !== undefined) details.push(count(readCount, 'read'));
  } else if (reads) {
    const traceCount = stack.filter((t) => t.kind === 'sanger').length;
    if (traceCount) details.push(count(traceCount, 'Sanger trace'));
    if (reads > traceCount) details.push(count(reads - traceCount, 'aligned read'));
  } else if (document.referenceBinding?.kind === 'prepared-assembly' || document.fileIndexedView) {
    details.push('Indexed genome');
  }
  if (samples) details.push(count(samples, 'sample'));
  if (signals) details.push(count(signals, 'signal track'));
  if (annotations) details.push(count(annotations, 'annotation track'));
  if (!details.length) {
    const otherTracks = stack.filter((t) => t.kind !== 'reference' && t.kind !== 'group').length;
    details.push('Sequence view');
    if (otherTracks) details.push(count(otherTracks, 'track'));
    else if (document.reference.chromosomes?.length === 1)
      details.push(document.reference.chromosomes[0].length.toLocaleString() + ' bp');
  }
  return details.join(' · ');
}
