import { expect, expectTypeOf, it } from 'vitest';
import { validateTrackViewDocument } from '../../shared/track-view';
import { trackViewFixture } from '../../shared/track-view-fixture';
import type { IndexedViewerTab } from './tab-document-session';
import type { Tab } from './types';
import {
  classifyTabSession,
  isIndexedViewerTab,
  indexedViewerMountKey,
} from './tab-document-session';

it('opens saved sequence layouts in the sequence viewer and indexed layouts in the indexed viewer', () => {
  const indexed = validateTrackViewDocument(trackViewFixture());
  const reference = { kind: 'catalog-sequence', entityId: indexed.reference.assemblyId } as const;
  const sequence = validateTrackViewDocument({
    ...indexed,
    sequenceView: {
      reference,
      presentation: {},
      attachments: [],
      layout: { version: 1, rows: [], tracks: {} },
    },
  });
  const classify = (document: typeof indexed) =>
    classifyTabSession({
      type: 'sequence',
      entityId: 'view-local-tab-key',
      sequenceDocument: reference,
      trackView: {
        document,
        path: '/project/example.dnaforge-track-view.json',
        revision: 'a'.repeat(64),
      },
    });
  expect(classify(sequence)).toEqual({ kind: 'sequence', editor: 'sequence', document: reference });
  expect(classify(indexed)).toMatchObject({ kind: 'sequence', editor: 'indexed' });
});

it('requires an indexed source before mounting the indexed renderer', () => {
  expectTypeOf<Tab>().not.toMatchTypeOf<IndexedViewerTab>();
  const tab: Tab = { id: 'tab', entityId: 'view-local-tab-key', type: 'sequence', label: 'Layout' };
  expect(isIndexedViewerTab(tab)).toBe(false);
  const indexedGenome = {
    sourcePath: '/project/example.gb',
    sourceExt: 'gb',
    sourceSizeBytes: 12,
    chrom: 'chr1',
  };
  const indexed = { ...tab, indexedGenome };
  if (!isIndexedViewerTab(indexed)) throw new Error('Expected an indexed source.');
  expect(indexedViewerMountKey(indexed)).not.toBe(
    indexedViewerMountKey({
      ...indexed,
      indexedGenome: { ...indexedGenome, sourcePath: '/project/another.gb' },
    })
  );
});
