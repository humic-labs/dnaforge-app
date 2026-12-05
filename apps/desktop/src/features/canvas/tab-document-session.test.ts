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

it('retains an indexed renderer across layouts only for the same tab and verified source revision', () => {
  const { sequenceView: _unused, ...document } = trackViewFixture();
  const entry = {
    id: 'assembly',
    name: 'Example',
    organism: '',
    description: '',
    members: [],
    assetCacheKey: 'assembly-cache',
    referenceIdentity: { sequenceIdentity: 'sequence-a', annotationIdentity: 'annotation-a' },
    portableView: { generationRoot: '/data/v1', bundleFingerprint: 'bundle-a', trackTypes: [] },
  };
  const first: IndexedViewerTab = {
    type: 'sequence',
    id: 'tab',
    entityId: 'view-a',
    label: 'A',
    indexedGenome: { sourcePath: '/project/chrom.gff3.gz', sourceExt: 'gff3.gz', chrom: 'chr1' },
    trackView: {
      document,
      path: '/project/a',
      revision: 'a',
      resolvedReference: { kind: 'prepared-assembly', entry },
    },
  };
  const other = {
    ...first,
    entityId: 'view-b',
    trackView: { ...first.trackView!, path: '/project/b', revision: 'b' },
  };
  const key = indexedViewerMountKey(first);
  expect(indexedViewerMountKey(other)).toBe(key);
  expect(indexedViewerMountKey({ ...other, id: 'other-tab' })).not.toBe(key);
  expect(
    indexedViewerMountKey({
      ...other,
      trackView: {
        ...other.trackView,
        resolvedReference: {
          kind: 'prepared-assembly',
          entry: {
            ...entry,
            portableView: { ...entry.portableView, bundleFingerprint: 'bundle-b' },
          },
        },
      },
    })
  ).not.toBe(key);
  const keyForFile = (path: string, companionSha: string) =>
    indexedViewerMountKey({
      ...other,
      trackView: {
        ...other.trackView,
        path,
        resolvedReference: {
          kind: 'project-file',
          sourcePath: first.indexedGenome.sourcePath,
          binding: {
            kind: 'project-file',
            scope: 'project',
            sourceId: 'ref',
            sha256: 'gff-digest',
            extension: '.gff3.gz',
            companion: { sha256: companionSha, extension: '.fa' },
          },
        },
      },
    });
  expect(keyForFile('/a', 'fasta-a')).toBe(keyForFile('/b', 'fasta-a'));
  expect(keyForFile('/a', 'fasta-a')).not.toBe(keyForFile('/a', 'fasta-b'));
});
