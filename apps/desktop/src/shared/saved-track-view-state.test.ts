// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { applyTrackInstanceCommand } from '@waypoint/genome-data';
import { sequenceDataLayerIndexedTargetId } from './sequence-data-layer-indexed-target';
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
  it('projects group visibility and retains individual settings after a grouped view is saved again', () => {
    const original = indexed();
    const state = getSavedTrackViewState(original);
    const grouped = applyTrackInstanceCommand(state.stack, {
      type: 'create-group', id: 'reads', label: 'Reads', trackIds: ['a', 'b'],
    });
    const mixed = applyTrackInstanceCommand(grouped, { type: 'visibility', id: 'b', visible: false });
    const hidden = applyTrackInstanceCommand(mixed, { type: 'visibility', id: 'reads', visible: false });
    const view = withSavedTrackViewState(original, { ...state, stack: hidden });
    const presented = projectSavedTrackView(view);
    expect(presented.bamTracks.map(t => t.visible)).toEqual([false, false]);
    const saved = parseTrackViewDocument(JSON.stringify(captureIndexedTrackView(presented, view)));
    const reopened = getSavedTrackViewState(saved);
    const shown = applyTrackInstanceCommand(reopened.stack, { type: 'visibility', id: 'reads', visible: true });
    const restored = projectSavedTrackView(withSavedTrackViewState(saved, { ...reopened, stack: shown }));
    expect(restored.bamTracks.map(t => t.visible)).toEqual([true, false]);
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
  it('retains independent measurements of one source and a removed cytoband on ordinary save', () => {
    const base = indexed();
    const id = 'layer-' + 'e'.repeat(64);
    const targetDocumentId = sequenceDataLayerIndexedTargetId({
      referenceId: base.reference.assemblyId,
      chrom: 'pUC19',
      sequenceIdentity: 'a'.repeat(64),
      annotationIdentity: 'b'.repeat(64),
    });
    const presentation = {
      sampleId: 'one',
      signalVisible: true,
      annotationColors: false,
      style: {
        geometry: 'points',
        colorScale: {
          kind: 'continuous',
          domain: [0, 1],
          colors: ['#000000', '#ffffff'],
          missingColor: '#cccccc',
          transform: 'linear',
        },
      },
    };
    const original = parseTrackViewDocument(
      JSON.stringify({
        ...base,
        sequenceDataLayers: {
          project: '/project',
          targetDocumentId,
          selectedLayerId: id,
          visibleLayerIds: [id],
          layers: [{ id, revision: 'e'.repeat(64), label: 'Replicate', presentation }],
        },
      })
    );
    const state = getSavedTrackViewState(original);
    const measurement = state.stack.find((track) => track.kind === 'measurement')!;
    const alternate = {
      ...measurement,
      id: 'alternate',
      label: 'Second condition',
      visible: false,
      measurement: { ...measurement.measurement!, sampleId: 'two' },
    };
    const stack = [...state.stack.filter((track) => track.kind !== 'cytoband'), alternate];
    const view = withSavedTrackViewState(original, { ...state, stack });
    const projected = projectSavedTrackView(view);
    expect(projected.sequenceDataLayers?.layers).toHaveLength(1);
    expect(projected.sequenceDataLayers?.visibleLayerIds).toEqual([id]);
    expect(projected.cytoband?.visible).toBe(false);
    const updated = captureIndexedTrackView(projected, view);
    expect(updated.state?.stack.filter((track) => track.kind === 'measurement')).toEqual([
      measurement,
      alternate,
    ]);
    expect(updated.state?.stack.some((track) => track.kind === 'cytoband')).toBe(false);
    expect(parseTrackViewDocument(JSON.stringify(updated)).state?.stack).toEqual(
      updated.state?.stack
    );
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
