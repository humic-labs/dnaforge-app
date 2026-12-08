import { sequenceDisplayName } from '@waypoint/sequence-utils/sequence-file-types';
import { describe, expect, it } from 'vitest';
import {
  applyTrackInstanceCommand as edit,
  bindTrackControlRows,
  type TrackInstanceCommand,
  parseTrackStack,
  trackInstanceActions,
  type TrackStack,
  visibleTrackIds,
} from './track-instance';

import { alignmentFrame, bindTrackSource, readFrame, referenceFrame } from './track-source-binding';
const ref = referenceFrame('sequence:1');
const axis = alignmentFrame(ref.referenceId, 'axis:1');
const stack: TrackStack = [
  {
    kind: 'reference',
    binding: bindTrackSource('reference-sequence', ref),
    id: 'ref',
    sourceId: 'sequence:1',
    label: sequenceDisplayName('Reference'),
    visible: true,
  },
  {
    kind: 'group',
    id: 'sample',
    groupType: 'sample',
    consensusTrackId: 'head',
    label: 'Clone',
    visible: true,
  },
  {
    kind: 'sanger',
    id: 'f',
    sourceId: 'read:1',
    projection: 'alignment-columns',
    binding: bindTrackSource('sanger-trace', axis),
    groupId: 'sample',
    label: 'Forward',
    visible: true,
  },
  {
    kind: 'consensus',
    binding: bindTrackSource('sample-consensus', axis),
    id: 'head',
    sourceId: 'consensus:1',
    groupId: 'sample',
    label: 'Clone',
    visible: true,
  },
  {
    kind: 'sanger',
    id: 'copy',
    sourceId: 'read:1',
    projection: 'read-bases',
    binding: bindTrackSource('sanger-trace', readFrame(ref.referenceId, 'read:1')),
    label: 'Raw',
    visible: true,
  },
];
it('admits and edits reference labels as sequence names without renaming read or group rows', () => {
  const fromFile = parseTrackStack(stack.map(t => t.kind === 'reference' ? { ...t, label: 'amer1.gb' } : t));
  expect(fromFile[0]).toMatchObject({ label: 'amer1', sourceId: 'sequence:1' });
  const changed = edit(fromFile, { type: 'label', id: 'ref', label: 'assembly.v1.fasta.gz' });
  expect(changed[0].label).toBe('assembly.v1');
  expect(edit(changed, { type: 'label', id: 'f', label: 'original.ab1' })[2].label).toBe('original.ab1');
});

const indexed: TrackStack = [
  {
    kind: 'quantitative',
    binding: bindTrackSource('quantitative-signal', ref),
    id: 'bw',
    sourceId: 'data:1',
    label: 'Signal',
    visible: true,
  },
  {
    kind: 'pileup',
    binding: bindTrackSource('aligned-reads', ref),
    id: 'bam',
    sourceId: 'data:2',
    label: 'Reads',
    visible: true,
  },
  {
    kind: 'signal-read-pileup',
    binding: bindTrackSource('signal-and-reads', ref),
    id: 'combined',
    signalTrackId: 'bw',
    readsTrackId: 'bam',
    label: 'Combined',
    visible: true,
  },
];

describe('track instances', () => {
  it('advertises only row actions accepted by the command handler', () => {
    for (const tracks of [stack, indexed]) {
      for (const track of tracks) {
        const actions = trackInstanceActions(tracks, track);
        for (const command of [
          { type: 'visibility' as const, id: track.id, visible: !track.visible },
          { type: 'resize' as const, id: track.id, heightPx: 80 },
          { type: 'remove' as const, id: track.id },
          { type: 'gain' as const, id: track.id, gain: 2 },
        ]) {
          const apply = () => edit(tracks, command);
          if (actions[command.type]) expect(apply, track.label).not.toThrow();
          else expect(apply, track.label).toThrow();
        }
      }
    }
    expect(trackInstanceActions(indexed, indexed[0], 'with-dependent-tracks').remove).toBe(true);
    expect(trackInstanceActions(stack, stack[1])).toMatchObject({ move: true, visibility: true });
    expect(trackInstanceActions(stack, stack[3])).toMatchObject({ move: false, visibility: true });
  });
  it('binds each checkbox to the owning instance, including the two controls on a sample header', () => {
    let current: TrackStack = stack;
    const write = (command: TrackInstanceCommand) => {
      current = edit(current, command);
    };
    const rows = () => bindTrackControlRows(current, write);
    const sample = rows().find((row) => row.track.id === 'sample')!;
    expect(rows().map((row) => row.track.id)).toEqual(['ref', 'sample', 'f', 'copy']);
    expect(rows()[0].visibility).toBeNull();
    sample.consensus!.setConsensusChecked(false);
    const header = rows().find((row) => row.track.id === 'sample')!;
    expect(header.visibility?.checked).toBe(true);
    expect(header.consensus?.checked).toBe(false);
    header.visibility!.setChecked(false);
    expect(rows().map((row) => row.track.id)).toEqual(['ref', 'sample', 'copy']);
    rows()[1].visibility!.setChecked(true);
    rows()
      .find((row) => row.track.id === 'f')!
      .visibility!.setChecked(false);
    expect(rows().find((row) => row.track.id === 'copy')!.visibility?.checked).toBe(true);
    expect(rows()[1].consensus?.checked).toBe(false);
    current = indexed;
    rows()[0].visibility!.setChecked(false);
    expect(rows().map((row) => row.visibility?.checked)).toEqual([false, true, true]);
  });

  it('hides a whole sample and preserves each member visibility through save and restore', () => {
    const mixed = edit(stack, { type: 'visibility', id: 'f', visible: false });
    const hidden = edit(mixed, { type: 'visibility', id: 'sample', visible: false });
    expect([...visibleTrackIds(hidden)]).toEqual(['ref', 'copy']);
    const reopened = parseTrackStack(JSON.parse(JSON.stringify(hidden)));
    const shown = edit(reopened, { type: 'visibility', id: 'sample', visible: true });
    expect(shown).toEqual(mixed);
    expect([...visibleTrackIds(shown)]).toEqual(['ref', 'sample', 'head', 'copy']);
  });

  it('uses instance identity and an explicit group header when two views share one read', () => {
    const parsed = parseTrackStack(JSON.parse(JSON.stringify(stack)));
    const result = edit(parsed, { type: 'gain', id: 'f', gain: 4 });
    expect(result[2]).toMatchObject({ id: 'f', gain: 4 });
    expect(result[4]).not.toHaveProperty('gain');
    expect(edit(result, { type: 'move', id: 'sample' }).map((t) => t.id)).toEqual([
      'ref',
      'copy',
      'sample',
      'f',
      'head',
    ]);
    expect(() => edit(stack, { type: 'remove', id: 'head' })).toThrow();
    expect(() => edit(stack, { type: 'move', id: 'f' })).toThrow();
  });

  it('rejects mixed payload and presentation kinds and orphaned source roles', () => {
    expect(() => parseTrackStack([{ ...stack[2], quantitative: {} }])).toThrow();
    expect(() => edit(indexed, { type: 'gain', id: 'bw', gain: 4 })).toThrow();
    expect(() => edit(indexed, { type: 'remove', id: 'bw' })).toThrow();
    expect(() => parseTrackStack([indexed[1], { ...indexed[2], signalTrackId: 'bam' }])).toThrow();
    expect(
      parseTrackStack([
        indexed[1],
        {
          kind: 'signal-read-pileup',
          binding: bindTrackSource('signal-and-reads', ref),
          id: 'combined',
          signalSourceId: 'ssh:bigwig',
          readsTrackId: 'bam',
          label: 'Combined',
          visible: true,
        },
      ])
    ).toHaveLength(2);
  });

  it('rejects incompatible coordinates, source roles, reference identities and stale alignment revisions', () => {
    const [reference, group, read, consensus] = stack;
    expect(() => parseTrackStack([...stack, indexed[0]])).toThrow(/projection/);
    expect(() => edit(stack, { type: 'presentation', id: 'f', patch: { maxRows: 2 } })).toThrow();
    for (const binding of [
      bindTrackSource('aligned-read', axis),
      bindTrackSource('sanger-trace', ref),
      bindTrackSource('sanger-trace', alignmentFrame(ref.referenceId, 'axis:old')),
      bindTrackSource('sanger-trace', alignmentFrame('other', axis.axisRevision)),
    ])
      expect(() => parseTrackStack([reference, group, { ...read, binding }, consensus])).toThrow();
    expect(() =>
      parseTrackStack([
        {
          ...stack[4],
          binding: bindTrackSource('sanger-trace', readFrame(ref.referenceId, 'other-read')),
        },
      ])
    ).toThrow();
    // @ts-expect-error Quantitative bins can only use reference intervals.
    const invalid = bindTrackSource('quantitative-signal', axis);
    expect(() => parseTrackStack([{ ...indexed[0], binding: invalid }])).toThrow();
  });

  it('moves contiguous groups and forbids an unresolved or nested destination', () => {
    const grouped = edit(stack, {
      type: 'create-group',
      id: 'g',
      label: 'Chosen',
      trackIds: ['copy'],
    });
    expect(grouped[grouped.length - 1]).toMatchObject({ id: 'copy', groupId: 'g' });
    expect(() => edit(grouped, { type: 'move', id: 'sample', groupId: 'g' })).toThrow();
    expect(edit(grouped, { type: 'ungroup', id: 'g' })).toEqual(stack);
    expect(() => parseTrackStack([stack[1], stack[2], stack[4], stack[3]])).toThrow();
  });
});
