import { useMemo } from 'react';
import { useCanvasStore } from './store';
import { resolveTabEditor } from './tab-editor';
import { classifyTabSession } from './tab-document-session';
import { isTabDirty } from './artifact-document-lifecycle';
import type { Tab, TabType } from './types';
import { sequenceDisplayName } from '../../shared/sequence-presentation';
import type { EntityColorContext } from '../../shared/entity-color-family';
import { sequenceDocumentKey } from '@waypoint/scientific-artifacts/shared/managed-sequence-document';
import { sequenceDocumentModel } from '../sequence/store';
import {
  getCurrentCatalogFileForEntity,
  getCurrentSequenceFileForDocumentId,
} from '../../db/workspace-catalog';

export interface TabMenuPresentation {
  readonly id: string;
  readonly type: TabType;
  readonly label: string;
  readonly isDirty: boolean;
  readonly canRenameManagedSequence: boolean;
  readonly canRevealInWorkspace: boolean;
}

export interface TabStripPresentation {
  readonly id: string;
  readonly type: TabType;
  readonly label: string;
  readonly isDirty: boolean;
  readonly isIndexedSequence: boolean;
  readonly isMolecularDocument?: boolean;
  readonly molecularDocumentStatus?: 'checking' | 'blocked';
  readonly isExternalPreview?: boolean;
  readonly iconContext?: EntityColorContext;
}

export function projectTabStripTab(tab: Tab): TabStripPresentation {
  const editor = resolveTabEditor(tab);
  const session = classifyTabSession(tab);
  const documentId = tab.sequenceDocument ? sequenceDocumentKey(tab.sequenceDocument) : undefined;
  const molecule =
    tab.artifactDocument?.orderType ??
    (documentId ? sequenceDocumentModel.getState().sequences[documentId]?.molecule : undefined);
  const molecular = tab.type === 'structure' ? tab.initialStructureAttrs : undefined;
  const molecularDocumentStatus =
    molecular?.molecularDocumentPath && tab.structureRenderError
      ? 'blocked'
      : molecular?.molecularDocumentPath && !molecular.molViewSpec && !molecular.sourceId
        ? 'checking'
        : undefined;
  const sourcePath =
    tab.trackView?.path ??
    (tab.sequenceDocument?.kind === 'import-source-sequence'
      ? tab.sequenceDocument.sourcePath
      : undefined) ??
    tab.sourceFileName ??
    (DIRECT_FILE_TYPES.has(tab.type) ? tab.entityId : undefined);
  return {
    id: tab.id,
    type: editor.type,
    label:
      tab.type === 'sequence'
        ? sequenceDisplayName(tab.quickLookSource?.sourceFileName ?? tab.label)
        : tab.label,
    isDirty: isTabDirty(tab),
    ...(tab.quickLookSource || tab.sourceFileView?.location === 'external'
      ? { isExternalPreview: true }
      : {}),
    iconContext: {
      kind: tab.entityKind ?? (tab.trackView ? 'track-view' : editor.type),
      molecule,
      path: sourcePath,
    },
    ...(molecular?.molecularDocumentId ? { isMolecularDocument: true } : {}),
    ...(molecularDocumentStatus ? { molecularDocumentStatus } : {}),
    isIndexedSequence: session.kind === 'sequence' && session.editor === 'indexed',
  };
}

const DIRECT_FILE_TYPES = new Set<TabType>([
  'file',
  'text',
  'image',
  'html',
  'scientific-document',
]);

function menuTabLabel(tab: Tab): string {
  return tab.type === 'sequence' ? sequenceDisplayName(tab.label) : tab.label;
}

export function projectTabMenuTab(tab: Tab): TabMenuPresentation {
  return {
    id: tab.id,
    type: tab.type,
    label: menuTabLabel(tab),
    isDirty: isTabDirty(tab),
    canRenameManagedSequence:
      tab.type === 'sequence' && !tab.readOnly && tab.sequenceDocument?.kind === 'managed-sequence',
    canRevealInWorkspace:
      Boolean(tab.trackView) ||
      (DIRECT_FILE_TYPES.has(tab.type) && tab.sourceFileView?.location !== 'external') ||
      tab.type === 'page' ||
      tab.type === 'design' ||
      (tab.type === 'sequence' &&
        (tab.sequenceDocument?.kind === 'managed-sequence' ||
          tab.sequenceDocument?.kind === 'catalog-sequence')),
  };
}

export function usePanelMenuTabs(panelId: string) {
  const panels = useCanvasStore((state) => state.panels);
  return useMemo(() => panels[panelId]?.tabs.map(projectTabMenuTab) ?? [], [panels, panelId]);
}

export function useMergePaneAction(panelId: string, label: string) {
  const panels = useCanvasStore((state) => state.panels);
  const mergePanels = useCanvasStore((state) => state.mergePanels);
  const children = Object.entries(panels)
    .filter(([id]) => id !== panelId)
    .map(([id, { tabs }]) => {
      const first = tabs[0];
      const name = first ? menuTabLabel(first) : 'Empty pane';
      return {
        id,
        label: tabs.length > 1 ? `${name} (+${tabs.length - 1})` : name,
        onSelect: () => mergePanels(panelId, id),
      };
    });
  return { id: 'merge-pane', label, disabled: children.length === 0, children };
}

export async function resolveTabWorkspacePath(
  panelId: string,
  tabId: string
): Promise<string | null> {
  const tab: Tab | undefined = useCanvasStore
    .getState()
    .panels[panelId]?.tabs.find((candidate) => candidate.id === tabId);
  if (!tab) return null;
  if (tab.sourceFileView)
    return tab.sourceFileView.location === 'project' ? tab.sourceFileView.path : null;
  if (tab.legacyMigrationRead) {
    const { revalidateLegacyMigrationFastaRead } =
      await import('../../services/legacy-migration-fasta-read');
    return (await revalidateLegacyMigrationFastaRead(tab.legacyMigrationRead)).path;
  }
  if (tab.trackView) return tab.trackView.path;
  if (tab.type === 'sequence') {
    const ref = tab.sequenceDocument;
    if (ref?.kind === 'managed-sequence') return ref.packageRoot;
    if (ref?.kind !== 'catalog-sequence') return null;
    return (await getCurrentSequenceFileForDocumentId(ref.entityId))?.path ?? null;
  }
  if (DIRECT_FILE_TYPES.has(tab.type)) return tab.entityId;
  if (tab.type !== 'page' && tab.type !== 'design') return null;
  return (await getCurrentCatalogFileForEntity(tab.entityId))?.path ?? null;
}
