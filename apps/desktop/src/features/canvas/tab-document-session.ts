import type { SavedTrackView, TrackViewDocument } from '../../shared/track-view';
import type { IndexedGenomeTabState } from '../../shared/indexed-genome';
import type { Tab, TabType } from './types';
import type { SequenceDocumentRef } from '@waypoint/scientific-artifacts/shared/managed-sequence-document';

export type TabDocumentSession =
  | { kind: 'sequence'; editor: 'sequence' | 'indexed'; document?: SequenceDocumentRef }
  | { kind: 'sequence-assembly'; designId: string }
  | { kind: 'design'; designId: string }
  | { kind: Exclude<TabType, 'sequence' | 'design'> };

type SessionInput = Pick<
  Tab,
  | 'type'
  | 'entityId'
  | 'sequenceDocument'
  | 'assemblyEditDesignId'
  | 'indexedGenome'
  | 'loadStatus'
  | 'trackView'
>;

export function classifyTabSession(tab: SessionInput): TabDocumentSession {
  if (tab.type === 'sequence') {
    if (tab.assemblyEditDesignId)
      return { kind: 'sequence-assembly', designId: tab.assemblyEditDesignId };
    if (tab.trackView?.document.sequenceView)
      return {
        kind: 'sequence',
        editor: 'sequence',
        document: tab.trackView.document.sequenceView.reference,
      };
    const indexed = Boolean(
      tab.trackView ||
      tab.indexedGenome ||
      tab.sequenceDocument?.kind === 'indexed-sequence' ||
      tab.loadStatus === 'indexed-pending' ||
      tab.loadStatus === 'indexed' ||
      tab.loadStatus === 'indexed-error'
    );
    return {
      kind: 'sequence',
      editor: indexed ? 'indexed' : 'sequence',
      document: tab.sequenceDocument,
    };
  }
  if (tab.type === 'design') return { kind: 'design', designId: tab.entityId };
  return { kind: tab.type };
}

export type IndexedViewerTab = Tab & {
  type: 'sequence';
  indexedGenome: IndexedGenomeTabState;
  trackView?: SavedTrackView & { document: TrackViewDocument & { sequenceView?: never } };
};

export function isIndexedViewerTab(tab: Tab): tab is IndexedViewerTab {
  return (
    tab.type === 'sequence' &&
    !tab.assemblyEditDesignId &&
    !tab.trackView?.document.sequenceView &&
    !!tab.indexedGenome?.sourcePath
  );
}

export function indexedViewerMountKey(tab: IndexedViewerTab): string {
  return JSON.stringify([
    tab.id,
    tab.entityId,
    tab.indexedGenome.assembly?.assemblyId ?? tab.indexedGenome.sourcePath,
    tab.trackView?.path,
  ]);
}
