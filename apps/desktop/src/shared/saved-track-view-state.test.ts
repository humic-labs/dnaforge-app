// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { applyTrackInstanceCommand } from '@waypoint/genome-data';
import { trackViewFixture } from './track-view-fixture';
import {
  getSavedTrackViewState,
  parseTrackViewDocument,
  withSavedTrackViewState,
} from './track-view';
import { captureIndexedTrackView, projectSavedTrackView } from './saved-track-view-state';

function indexed() {
  return parseTrackViewDocument(
    JSON.stringify({
      ...trackViewFixture(),
      bamTracks: ['a', 'b'].map((id) => ({
        trackId: id,
        label: id,
        visible: true,
        coverageCutoffDepth: 80,
        source: { bamPath: '/reads/' + id + '.bam', indexPath: '/reads/' + id + '.bai' },
      })),
    })
  );
}

describe('saved track membership', () => {
  it('removes a member in one view, retains its read source and preserves removal through save and reopen', () => {
    const original = indexed();
    const legacy = getSavedTrackViewState(original);
    const state = {
      ...legacy,
      stack: applyTrackInstanceCommand(legacy.stack, { type: 'remove', id: 'a' }),
    };
    const view = withSavedTrackViewState(original, state);
    const presented = projectSavedTrackView(view);
    expect(presented.bamTracks.map((row) => row.trackId)).toEqual(['b']);
    expect(original.bamTracks.map((row) => row.trackId)).toEqual(['a', 'b']);
    const renamed = presented.bamTracks.map((row) => ({ ...row, label: 'Renamed read' }));
    const saved = captureIndexedTrackView({ ...presented, bamTracks: renamed }, view);
    const reopened = parseTrackViewDocument(JSON.stringify(saved));
    expect(reopened.bamTracks.map((row) => row.trackId).sort()).toEqual(['a', 'b']);
    expect(
      projectSavedTrackView(reopened).bamTracks.map((row) => [row.trackId, row.label])
    ).toEqual([['b', 'Renamed read']]);
  });
  it('reads held-format sequence views without publishing an incomplete alignment stack', () => {
    const data = indexed();
    const saved = parseTrackViewDocument(
      JSON.stringify({
        ...data,
        bamTracks: [],
        reference: { ...data.reference, assemblyId: 'reference-id' },
        sequenceView: {
          reference: {
            kind: 'managed-sequence',
            packageId: 'reference-id',
            packageRoot: '/project/reference.dnaforge',
          },
          attachments: [],
          alignment: {
            sessionId: 'result-id',
            selectedTrackId: 'forward',
            viewMode: 'single',
            hiddenTrackIds: ['reverse'],
            trackIds: ['forward', 'reverse'],
          },
          layout: { version: 1, rows: [], tracks: {} },
        },
      })
    );
    const state = getSavedTrackViewState(saved);
    expect(state.stack.map((row) => [row.id, row.visible])).toEqual([
      ['lane:reference', true],
      ['alignment-query-forward', true],
      ['alignment-query-reverse', false],
    ]);
    expect(() => withSavedTrackViewState(saved, state)).toThrow(/alignment/);
    expect(() => withSavedTrackViewState(saved, state, 'result-id')).toThrow(/revision/);
  });
  it('rejects mismatched reference frames and retained read identities', () => {
    const original = indexed();
    const state = getSavedTrackViewState(original);
    const row = state.stack.find((track) => track.kind === 'pileup')!;
    expect(() =>
      withSavedTrackViewState(original, { ...state, stack: [{ ...row, sourceId: 'missing' }] })
    ).toThrow(/source/);
    const binding = { ...row.binding, frame: { ...row.binding.frame, referenceId: 'different' } };
    expect(() =>
      withSavedTrackViewState(original, { ...state, stack: [{ ...row, binding }] })
    ).toThrow(/reference/);
  });
});
