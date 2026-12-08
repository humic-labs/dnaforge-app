import {
  alignmentFrame,
  bindTrackSource,
  referenceFrame,
  type TrackInstance,
  type TrackStack,
} from '@waypoint/genome-data';
import { expect, it } from 'vitest';
import { trackGroupPaints } from './track-group-appearance';

const frame = referenceFrame('ref');
const axis = alignmentFrame(frame.referenceId, 'axis');
const reference: TrackInstance = {
  kind: 'reference',
  id: 'ref',
  sourceId: frame.referenceId,
  label: 'Reference',
  visible: true,
  binding: bindTrackSource('reference-sequence', frame),
};

function trace(id: string, groupId?: string): TrackInstance {
  return {
    kind: 'sanger',
    id,
    groupId,
    sourceId: id,
    label: id,
    visible: true,
    projection: 'alignment-columns',
    binding: bindTrackSource('sanger-trace', axis),
  };
}

function sample(id: string, label: string, visible: boolean): TrackStack {
  const consensusTrackId = id + '-consensus';
  return [
    { kind: 'group', id, label, groupType: 'sample', consensusTrackId, visible: true },
    {
      kind: 'consensus',
      id: consensusTrackId,
      groupId: id,
      label,
      sourceId: consensusTrackId,
      visible,
      binding: bindTrackSource('sample-consensus', axis),
    },
    trace(id + '-trace', id),
  ];
}

it.each([false, true])(
  'preserves sample colors across rename, reorder and hidden consensus (dark=%s)',
  (dark) => {
    const groups = [
      reference,
      ...sample('a', 'Clone', true),
      ...sample('b', 'Clone', true),
      trace('single'),
    ];
    const paints = trackGroupPaints(groups, 'bands', dark);
    expect(paints.has('ref')).toBe(false);
    expect(paints.has('single')).toBe(false);
    expect(paints.get('a')?.color).not.toBe(paints.get('b')?.color);
    for (const id of ['a', 'b']) {
      const header = paints.get(id)!;
      const child = paints.get(id + '-trace')!;
      expect(paints.get(id + '-consensus')).toEqual(header);
      expect(child.color).toBe(header.color);
      expect(child.alpha).toBeLessThan(header.alpha);
    }
    const reordered = [
      reference,
      ...sample('b', 'Renamed', false),
      ...sample('a', 'Clone', true),
      trace('single'),
    ];
    expect(trackGroupPaints(reordered, 'bands', dark)).toEqual(paints);
  }
);
