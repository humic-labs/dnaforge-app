import { useMemo } from 'react';
import { useCanvasStore } from './store';
import { resolveTabEditor } from './tab-editor';
import { classifyTabSession } from './tab-document-session';
import { isTabDirty } from './artifact-document-lifecycle';
import type { PanelState, Tab, TabType } from './types';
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

export interface PanelMenuPresentation {
  readonly tabs: readonly TabMenuPresentation[];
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

function tabLabel(tab: Tab) {
  if (tab.type !== 'sequence') return tab.label;
  return sequenceDisplayName(
    tab.trackViewSourceTab?.label ??
      tab.trackView?.document.name ??
      tab.quickLookSource?.sourceFileName ??
      tab.label
  );
}

export function projectTabStripTab(tab: Tab): TabStripPresentation {
  const editor = resolveTabEditor(tab);
  const session = classifyTabSession(tab);
  const owner = tab.trackViewSourceTab;
  const document = owner?.document ?? tab.sequenceDocument;
  const documentId = document ? sequenceDocumentKey(document) : undefined;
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
    (owner ? undefined : tab.trackView?.path) ??
    (document?.kind === 'import-source-sequence' ? document.sourcePath : undefined) ??
    (owner ? owner.sourceFileName : tab.sourceFileName) ??
    (DIRECT_FILE_TYPES.has(tab.type) ? tab.entityId : undefined);
  return {
    id: tab.id,
    type: editor.type,
    label: tabLabel(tab),
    isDirty: isTabDirty(tab),
    ...(tab.quickLookSource || tab.sourceFileView?.location === 'external'
      ? { isExternalPreview: true }
      : {}),
    iconContext: {
      kind: owner
        ? (owner.entityKind ?? 'sequence')
        : tab.trackView
          ? 'track-view'
          : (tab.entityKind ?? editor.type),
      molecule,
      path: sourcePath,
    },
    ...(molecular?.molecularDocumentId ? { isMolecularDocument: true } : {}),
    ...(molecularDocumentStatus ? { molecularDocumentStatus } : {}),
    isIndexedSequence:
      owner?.indexed ?? (session.kind === 'sequence' && session.editor === 'indexed'),
  };
}

const DIRECT_FILE_TYPES = new Set<TabType>([
  'file',
  'text',
  'image',
  'html',
  'scientific-document',
]);

function canRevealSequence(tab: Tab): boolean {
  if (tab.trackView && !tab.trackViewSourceTab) return true;
  const source = tab.trackViewSourceTab?.document ?? tab.sequenceDocument;
  return source?.kind === 'managed-sequence' || source?.kind === 'catalog-sequence';
}

export function projectTabMenuPanels(
  panels: Readonly<Record<string, PanelState>>
): Readonly<Record<string, PanelMenuPresentation>> {
  return Object.fromEntries(
    Object.entries(panels).map(([id, panel]) => [
      id,
      {
        tabs: panel.tabs.map(
          (tab): TabMenuPresentation => ({
            id: tab.id,
            type: tab.type,
            label: tabLabel(tab),
            isDirty: isTabDirty(tab),
            canRenameManagedSequence:
              tab.type === 'sequence' &&
              !tab.trackView &&
              !tab.readOnly &&
              tab.sequenceDocument?.kind === 'managed-sequence',
            canRevealInWorkspace:
              (tab.type === 'sequence' && canRevealSequence(tab)) ||
              (DIRECT_FILE_TYPES.has(tab.type) && tab.sourceFileView?.location !== 'external') ||
              tab.type === 'page' ||
              tab.type === 'design',
          })
        ),
      },
    ])
  );
}

export function useTabMenuPanels(): Readonly<Record<string, PanelMenuPresentation>> {
  const panels = useCanvasStore((state) => state.panels);
  return useMemo(() => projectTabMenuPanels(panels), [panels]);
}

export async function resolveTabWorkspacePath(
  panelId: string,
  tabId: string
): Promise<string | null> {
  const tab: Tab | undefined = useCanvasStore
    .getState()
    .panels[panelId]?.tabs.find((candidate) => candidate.id === tabId);
  if (!tab) return null;
  if (!tab.trackViewSourceTab && tab.sourceFileView)
    return tab.sourceFileView.location === 'project' ? tab.sourceFileView.path : null;
  if (!tab.trackViewSourceTab && tab.legacyMigrationRead) {
    const { revalidateLegacyMigrationFastaRead } =
      await import('../../services/legacy-migration-fasta-read');
    return (await revalidateLegacyMigrationFastaRead(tab.legacyMigrationRead)).path;
  }
  if (tab.trackView && !tab.trackViewSourceTab) return tab.trackView.path;
  if (tab.type === 'sequence') {
    const ref = tab.trackViewSourceTab?.document ?? tab.sequenceDocument;
    if (ref?.kind === 'managed-sequence') return ref.packageRoot;
    if (ref?.kind !== 'catalog-sequence') return null;
    return (await getCurrentSequenceFileForDocumentId(ref.entityId))?.path ?? null;
  }
  if (DIRECT_FILE_TYPES.has(tab.type)) return tab.entityId;
  if (tab.type !== 'page' && tab.type !== 'design') return null;
  return (await getCurrentCatalogFileForEntity(tab.entityId))?.path ?? null;
}
