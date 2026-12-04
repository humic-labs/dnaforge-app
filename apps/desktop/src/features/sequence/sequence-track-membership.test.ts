import { describe, expect, it } from 'vitest';
import { applyTrackInstanceCommand } from '@waypoint/genome-data';
import {
  getSavedTrackViewState,
  parseTrackViewDocument,
  serializeTrackViewDocument,
  validateTrackViewDocument,
  withSavedTrackViewState,
} from '../../shared/track-view';
import { trackViewFixture } from '../../shared/track-view-fixture';
import type { VerificationSession, VerificationTrack } from '../alignment-manager/types';
import {
  sequenceAlignmentSources,
  sequenceAlignmentRevision,
  sequenceTrackStack,
} from './sequence-track-membership';

const source = 'ref-1';
const reads: VerificationTrack[] = ['a', 'b', 'c'].map((id) => ({
  id,
  queryPath: id + '.ab1',
  label: id,
  status: 'pass',
  alignedAt: '2026-10-01T00:00:00Z',
  alignment: {
    alignedReference: 'AC',
    alignedQuery: 'AC',
    identity: 1,
    algorithm: 'pairwise',
    coverageStart: 0,
    coverageEnd: 2,
  },
  mutations: [],
  ...(id !== 'c' && { sample: { id: 'clone-1', label: 'Clone 1' } }),
}));
const session: VerificationSession = {
  id: 'session-1',
  name: 'Clone check',
  createdAt: '2026-10-01T00:00:00Z',
  mode: 'multi-per-clone',
  tracks: reads,
};
function oldView(id: string, trackIds?: string[]) {
  return validateTrackViewDocument({
    ...trackViewFixture(id),
    reference: {
      name: 'ref',
      assemblyId: source,
      chromosomes: [{ chrom: source, length: 2 }],
      sourceFingerprint: null,
      inventoryFingerprint: null,
      bundleFingerprint: null,
    },
    viewport: { start0: 0, end0: 2 },
    sequenceView: {
      reference: { kind: 'catalog-sequence', entityId: source },
      attachments: [],
      layout: { version: 1, rows: [], tracks: {} },
      alignment: {
        sessionId: session.id,
        trackIds,
        viewMode: 'stacked',
        selectedTrackId: null,
        hiddenTrackIds: [],
        axisRevision: sequenceAlignmentRevision(source, session),
        sources: sequenceAlignmentSources(session),
      },
    },
  });
}
describe('per-view aligned read membership', () => {
  it('reopens an independently edited view of one recorded alignment', () => {
    const original = JSON.stringify(session);
    const save = (id: string, remove: boolean) => {
      const legacy = oldView(id);
      const state = getSavedTrackViewState(legacy, sequenceTrackStack(legacy, session));
      const stack = remove
        ? applyTrackInstanceCommand(state.stack, { type: 'remove', id: 'alignment-query-a' })
        : state.stack;
      const published = withSavedTrackViewState(
        legacy,
        { ...state, stack: [...stack] },
        session.id
      );
      return parseTrackViewDocument(serializeTrackViewDocument(published));
    };
    const a = sequenceTrackStack(save('track-view-first000', true), session);
    const b = sequenceTrackStack(save('track-view-second00', false), session);
    expect(a.filter((t) => t.kind === 'sanger').map((t) => t.sourceId)).toEqual(['b', 'c']);
    expect(b.filter((t) => t.kind === 'sanger').map((t) => t.sourceId)).toEqual(['a', 'b', 'c']);
    expect(a.find((t) => t.kind === 'consensus')).toEqual(b.find((t) => t.kind === 'consensus'));
    expect(JSON.stringify(session)).toEqual(original);
  });
  it('preserves an explicitly empty membership when reading history', () => {
    expect(
      sequenceTrackStack(oldView('track-view-empty000', []), session).map((t) => t.kind)
    ).toEqual(['reference']);
  });
});
