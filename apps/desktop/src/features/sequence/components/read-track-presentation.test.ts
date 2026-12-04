import { describe, expect, it } from 'vitest';
import {
  CHROMATOGRAM_TYPE,
  createTrackInstance,
  resolveTrackSettings,
} from '@waypoint/genome-renderer';
import {
  createReadTrackBindingFactory,
  editReadTrackLayout as edit,
  resolveReadTrackLayout as resolve,
} from './read-track-presentation';
import { createGroupHeaderBindings } from './track-group-bands';
import type { SharedSequenceReadLane } from './shared-sequence-read-model';
import {
  normalizeSequenceViewStatePatch,
  modelPatchToTabViewState,
  tabViewStateToModelPatch,
} from '../view-state/sequence-view-state';

const lane = (id: string): SharedSequenceReadLane => ({
  id,
  label: id,
  kind: 'sanger',
  sequence: 'A',
  trace: {
    channels: { A: [0, 1], C: [0, 0], G: [0, 0], T: [0, 0] },
    maxValue: 1,
    peakPositions: [1],
    baseOrder: 'ACGT',
  },
  baseToColumn: [0],
  mutationColumns: [],
  deletionColumns: [],
});

describe('read tracks in one ordered view', () => {
  it('moves a whole group and its read settings through save, partial loading and restore', () => {
    const [a, b, c] = [lane('sanger-direct-tab-1'), lane('b'), lane('c')];
    let layout = resolve([a, b, c], undefined, { 'sanger-direct': 4 });
    layout = edit(layout, {
      type: 'create-group',
      id: 'group-1',
      label: 'Pair',
      trackIds: ['sanger-direct', 'b'],
    });
    layout = edit(layout, { type: 'move', id: 'group-1' });
    layout = edit(layout, { type: 'visibility', id: 'b', visible: false });
    layout = edit(layout, { type: 'resize', id: 'b', heightPx: 167 });
    const partial = resolve([c], layout);
    const restored = normalizeSequenceViewStatePatch(
      tabViewStateToModelPatch(modelPatchToTabViewState({ readTrackLayout: partial }))
    ).readTrackLayout;
    const factory = createReadTrackBindingFactory();
    const direct = lane('sanger-direct-reopened');
    const tracks = factory([direct, b, c], 'ref', resolve([direct, b, c], restored));
    expect(tracks.map((t) => t.key)).toEqual(['c', 'sanger-direct', 'b']);
    expect(tracks[1].data.gain).toBe(4);
    expect(tracks[2].track).toMatchObject({ visible: false, sizing: { pixels: 167 } });
    layout = edit(layout, { type: 'move', id: 'c', groupId: 'group-1', beforeId: 'b' });
    layout = edit(layout, { type: 'move', id: 'b', beforeId: 'group-1' });
    layout = edit(layout, { type: 'ungroup', id: 'group-1' });
    expect(layout.rows).toEqual(['b', 'sanger-direct', 'c'].map((id) => ({ kind: 'track', id })));
  });
  it('keeps each sample consensus ahead of its reads through a saved reorder and regrouping', () => {
    const sample = { id: 'clone', label: 'Clone 10' };
    const consensus = {
      id: 'alignment-consensus-clone',
      label: 'Consensus',
      kind: 'alignment' as const,
      alignedReference: 'A',
      alignedQuery: 'A',
      isConsensus: true as const,
      sample,
    };
    const first = { ...lane('f'), sample };
    const second = { ...lane('r'), sample };
    const independent = lane('independent');
    const lanes = [consensus, first, independent, second];
    const group = {
      kind: 'group',
      id: 'alignment-sample:clone',
      label: 'Clone 10',
      trackIds: [consensus.id, 'f', 'r'],
    };
    const initial = resolve(lanes);
    expect(initial.rows).toEqual([group, { kind: 'track', id: 'independent' }]);
    const headers = createGroupHeaderBindings();
    expect(headers(initial, 'ref')).toEqual([]);
    const hidden = edit(initial, { type: 'visibility', id: consensus.id, visible: false });
    expect(headers(hidden, 'ref').map(({ track }) => track.id)).toEqual([group.id]);
    const reordered = edit(initial, { type: 'move', id: 'r', groupId: group.id, beforeId: 'f' });
    expect(resolve(lanes, reordered).rows[0]).toEqual({
      ...group,
      trackIds: [consensus.id, 'r', 'f'],
    });
    expect(resolve([first, second, independent], initial).rows).toEqual(
      ['f', 'r', 'independent'].map((id) => ({ kind: 'track', id }))
    );
  });
  it('reclaims the canvas caption space when the gutter labels the read', () => {
    const lanes: SharedSequenceReadLane[] = [
      lane('trace'),
      {
        kind: 'alignment',
        id: 'aligned',
        label: 'Aligned',
        alignedReference: 'A',
        alignedQuery: 'A',
      },
    ];
    const layout = resolve(lanes);
    const heights = (where: 'gutter' | 'canvas') =>
      createReadTrackBindingFactory(where)(lanes, 'ref', layout).map(({ track }) => track.sizing);
    expect(heights('gutter')).toMatchObject([{ pixels: 126 }, { pixels: 32 }]);
    expect(heights('canvas')).toMatchObject([{ pixels: 138 }, { pixels: 42 }]);
  });
  it('ignores invalid drops and retains track identity through gain changes', () => {
    const a = lane('a'),
      b = lane('b');
    let layout = resolve([a, b]);
    const initial = layout;
    expect(edit(layout, { type: 'move', id: 'a', groupId: 'missing' })).toBe(initial);
    expect(edit(layout, { type: 'move', id: 'a', beforeId: 'lane:reference' })).toBe(initial);
    const factory = createReadTrackBindingFactory();
    const before = factory([a, b], 'ref', layout);
    layout = edit(layout, { type: 'setting', id: 'a', key: 'gain', value: 8 });
    const after = factory([a, b], 'ref', layout);
    expect(after[0].track).toBe(before[0].track);
    expect(after[0].data.gain).toBe(8);
    expect(after[1].settings.gain).toBe(1);
    expect(after[0].controls[0].key).toBe('gain');
  });
  it('keeps group headers and reads in the same physical order while gain changes', () => {
    const a = lane('a');
    const b = lane('b');
    let layout = edit(resolve([a, b]), {
      type: 'create-group',
      id: 'pair',
      label: 'Pair',
      trackIds: ['b'],
    });
    layout = edit(layout, { type: 'create-group', id: 'empty', label: 'Next', trackIds: [] });
    const headers = createGroupHeaderBindings();
    const reads = createReadTrackBindingFactory();
    const before = headers(layout, 'ref');
    const tracks = [...before, ...reads([a, b], 'ref', layout)].map((binding) => binding.track);
    expect(tracks.sort((x, y) => x.order - y.order).map((track) => track.id)).toEqual([
      'a',
      'pair',
      'b',
      'empty',
    ]);
    const adjusted = edit(layout, { type: 'setting', id: 'b', key: 'gain', value: 2 });
    expect(headers(adjusted, 'ref')[0].track).toBe(before[0].track);
  });
  it('applies versioned per-type settings and preserves unrecognized keys', () => {
    const next = {
      ...CHROMATOGRAM_TYPE.settings,
      version: 2,
      migrations: {
        1: (v: Readonly<Record<string, unknown>>) => ({ ...v, gain: v.amplification }),
      },
    };
    expect(
      resolveTrackSettings(next, { version: 1, settings: { amplification: 4, channel: 'A' } })
    ).toMatchObject({ gain: 4, channel: 'A' });
    expect(
      createTrackInstance(CHROMATOGRAM_TYPE, { id: 'a', assemblyId: 'ref', order: 0 })
    ).toMatchObject({
      type: 'chromatogram',
      visible: true,
      sizing: CHROMATOGRAM_TYPE.defaultSizing,
    });
  });
});
