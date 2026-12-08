import type { SequenceDisplayName } from '@waypoint/sequence-utils/sequence-file-types';
import {
  alignmentFrame,
  readFrame,
  referenceFrame,
  bindTrackSource,
  type TrackInstance,
  type TrackStack,
} from '@waypoint/genome-data';
import { sha256Hex } from '../../shared/sha256-sync';
import { getSavedTrackViewState, type TrackViewDocument } from '../../shared/track-view';
import type { VerificationSession } from '../alignment-manager/types';

export function rawReadStack(
  referenceId: string,
  label: SequenceDisplayName,
  trace: boolean,
  attachments: readonly { id: string; label: string }[]
): TrackStack {
  const frame = referenceFrame(referenceId);
  return [
    {
      kind: 'reference',
      id: 'reference',
      label,
      sourceId: referenceId,
      visible: true,
      binding: bindTrackSource('reference-sequence', frame),
    },
    ...(trace
      ? [
          {
            kind: 'sanger' as const,
            id: 'sanger-direct',
            label: 'Sanger trace',
            sourceId: referenceId,
            projection: 'read-bases' as const,
            visible: true,
            binding: bindTrackSource('sanger-trace', readFrame(referenceId, referenceId)),
          },
        ]
      : []),
    ...attachments.map((read) => ({
      kind: 'sanger' as const,
      id: 'sanger-attached-' + read.id,
      label: read.label,
      sourceId: read.id,
      projection: 'reference-bases' as const,
      visible: true,
      binding: bindTrackSource('sanger-trace', frame),
    })),
  ];
}

export function sequenceAlignmentRevision(referenceId: string, session: VerificationSession) {
  const rows = [...session.tracks].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  return sha256Hex(
    JSON.stringify([
      referenceId,
      session.id,
      rows.map((row) => [
        row.id,
        row.testedReference?.sequenceRevision,
        row.testedReference?.topology,
        row.alignment.referenceOffset,
        row.alignment.alignedReference,
        row.alignment.alignedQuery,
        row.sample?.id,
      ]),
    ])
  );
}
export function alignmentReadKind(read: Pick<VerificationSession['tracks'][number], 'queryPath'>) {
  return /\.(ab1|abi)$/i.test(read.queryPath) ? 'sanger' : 'alignment-row';
}

export function sequenceAlignmentSources(session: VerificationSession) {
  return session.tracks.map((read) => ({
    id: read.id,
    kind: alignmentReadKind(read),
    ...(read.sample && { sampleId: read.sample.id }),
  }));
}
export function sequenceTrackStack(
  document: TrackViewDocument,
  session?: VerificationSession | null
): TrackStack {
  const baseline = getSavedTrackViewState(document).stack;
  if (
    document.state ||
    !session ||
    session.id !== document.sequenceView?.alignment?.sessionId
  )
    return baseline;
  const alignment = document.sequenceView?.alignment;
  if (!alignment) return baseline;
  const frame = alignmentFrame(
    document.reference.assemblyId,
    sequenceAlignmentRevision(document.reference.assemblyId, session)
  );
  const bySource = new Map(session.tracks.map((read) => [read.id, read]));
  function resolved(
    track: TrackInstance,
    read: VerificationSession['tracks'][number]
  ): TrackInstance {
    const common = {
      id: track.id,
      label: read.label,
      sourceId: read.id,
      visible: track.visible,
      groupId: track.groupId,
      heightPx: track.heightPx,
    };
    const gain=track.kind==='sanger' ? track.gain : document.sequenceView?.layout.tracks[track.id]?.settings?.gain;
    if (alignmentReadKind(read) === 'sanger')
      return {
        ...common,
        kind: 'sanger',
        projection: 'alignment-columns',
        binding: bindTrackSource('sanger-trace', frame),
        ...(typeof gain==='number' && gain>=1 && gain<=8 && {gain}),
      };
    return { ...common, kind: 'alignment-row', binding: bindTrackSource('aligned-read', frame) };
  }
  const result: TrackInstance[] = baseline.map((track) => {
    if (track.kind !== 'alignment-row' && track.kind !== 'sanger') return track;
    const read = bySource.get(track.sourceId);
    return read ? resolved(track, read) : track;
  });
  if (!alignment.trackIds)
    for (const read of session.tracks) {
      if (result.some((track) => 'sourceId' in track && track.sourceId === read.id)) continue;
      const row: TrackInstance = {
        id: 'alignment-query-' + read.id,
        sourceId: read.id,
        label: read.label,
        kind: 'alignment-row',
        binding: bindTrackSource('aligned-read', frame),
        visible:
          alignment.alignmentVisible !== false &&
          !alignment.hiddenTrackIds.includes(read.id) &&
          (alignment.viewMode !== 'single' ||
            (alignment.selectedTrackId ?? session.tracks[0]?.id) === read.id),
      };
      result.push(resolved(row, read));
    }
  for (const sampleId of new Set(
    session.tracks.flatMap((read) => (read.sample ? [read.sample.id] : []))
  )) {
    if (result.some((track) => track.kind === 'consensus' && track.sourceId === sampleId)) continue;
    const members = session.tracks.filter((read) => read.sample?.id === sampleId);
    if (members.length < 2) continue;
    const ids = new Set(members.map((read) => read.id));
    const children = result.filter((track) => 'sourceId' in track && ids.has(track.sourceId));
    if (!children.length || children.some((track) => track.groupId)) continue;
    const groupId = 'alignment-sample:' + sampleId;
    const consensusTrackId = 'alignment-consensus-' + sampleId;
    const label = members[0].sample!.label;
    const index = result.indexOf(children[0]);
    for (const child of children) result.splice(result.indexOf(child), 1);
    result.splice(
      index,
      0,
      { kind: 'group', groupType: 'sample', id: groupId, label, visible: true, consensusTrackId },
      {
        binding: bindTrackSource('sample-consensus', frame),
        kind: 'consensus',
        id: consensusTrackId,
        sourceId: sampleId,
        groupId,
        label,
        visible: true,
      },
      ...children.map((track) => ({ ...track, groupId }))
    );
  }
  return result;
}
