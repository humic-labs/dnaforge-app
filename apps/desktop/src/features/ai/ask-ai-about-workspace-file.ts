import {
  findContainingPathBoundary,
  pathRelativeToBoundary,
} from '@waypoint/scientific-artifacts/shared/path-boundary';
import { createEntityReference, type DBEntityReference } from '../../db/entity-references';
import { getFilename } from '../../shared/file-path-parts';
import { getCurrentWorkspaceScope, useWorkspaceStore } from '../../stores/workspaceStore';
import { useCanvasStore } from '../canvas/public/canvas-store';
import { useChatStore } from './hooks/useChat';

type CanvasTab = ReturnType<typeof useCanvasStore.getState>['panels'][string]['tabs'][number];

const TABULAR_FILE_PATTERN = /\.(csv|tsv|tab|xlsx|xls)$/iu;

function openTabsSnapshot(): CanvasTab[] {
  const panels = useCanvasStore.getState().panels ?? {};
  return Object.values(panels).flatMap((panel) => panel?.tabs ?? []);
}

function findCompanionViewerTab(
  tabs: readonly CanvasTab[],
  excludeEntityId?: string
): { kind: 'sequence' | 'structure'; label: string } | null {
  for (const tab of tabs) {
    if (excludeEntityId && tab.entityId === excludeEntityId) continue;
    if (tab.type === 'sequence') {
      return { kind: 'sequence', label: tab.label || getFilename(tab.entityId) };
    }
  }
  for (const tab of tabs) {
    if (excludeEntityId && tab.entityId === excludeEntityId) continue;
    if (tab.type === 'structure') {
      return { kind: 'structure', label: tab.label || getFilename(tab.entityId) };
    }
  }
  return null;
}

function findOpenTabularTab(tabs: readonly CanvasTab[], excludeEntityId?: string): string | null {
  for (const tab of tabs) {
    if (excludeEntityId && tab.entityId === excludeEntityId) continue;
    if (tab.type === 'table' || (tab.type === 'file' && TABULAR_FILE_PATTERN.test(tab.entityId))) {
      return tab.label || getFilename(tab.entityId);
    }
  }
  return null;
}

function resolveFileLocator(
  filePath: string
): { locator: string; workspaceRootPath: string } | null {
  const folders = useWorkspaceStore.getState().folders;
  const sourceRoot = findContainingPathBoundary(folders, filePath);
  const relativePath = sourceRoot ? pathRelativeToBoundary(filePath, sourceRoot.path) : null;
  if (!sourceRoot || !relativePath) return null;
  return {
    locator: `git://${sourceRoot.name}/${relativePath}`,
    workspaceRootPath: sourceRoot.path,
  };
}

export async function askAiAboutTabularFile({
  filePath,
  anchor,
}: {
  filePath: string;
  anchor?: { x: number; y: number };
}): Promise<DBEntityReference | null> {
  const fileName = getFilename(filePath);
  const companion = findCompanionViewerTab(openTabsSnapshot(), filePath);
  const seedText =
    companion?.kind === 'sequence'
      ? `Color ${companion.label} annotations from ${fileName} and build a linked interactive plot`
      : companion?.kind === 'structure'
        ? `Color ${companion.label} from ${fileName} and build a linked interactive plot`
        : `Analyze ${fileName} and build a linked interactive plot`;

  const resolved = resolveFileLocator(filePath);
  const sourcePanelId = useCanvasStore.getState().focusedPanelId ?? undefined;

  if (!resolved) {
    const { conversationId } = useCanvasStore.getState().openChatTab();
    useChatStore.getState().setPendingDraft({
      conversationId,
      references: [],
      text: seedText,
    });
    return null;
  }

  const reference = await createEntityReference({
    entityType: 'file',
    displayLabel: fileName,
    locator: resolved.locator,
    deepLinkParams: null,
    data: null,
    source: 'user',
    workspaceScope: getCurrentWorkspaceScope(),
    workspaceRootPath: resolved.workspaceRootPath,
  });

  useChatStore.getState().setPendingAskAiPicker({
    contextKind: 'table',
    reference,
    chatWorkspacePath: resolved.workspaceRootPath,
    seedText,
    anchor,
    sourcePanelId,
  });

  return reference;
}

export async function askAiToColorSequenceFromData({
  filePath,
  documentId,
  displayLabel,
  workspaceRootPath,
  anchor,
}: {
  filePath?: string | null;
  documentId?: string | null;
  displayLabel: string;
  workspaceRootPath?: string | null;
  anchor?: { x: number; y: number };
}): Promise<DBEntityReference | null> {
  const label = displayLabel.trim() || (filePath ? getFilename(filePath) : 'this sequence');
  const openTable = findOpenTabularTab(openTabsSnapshot(), filePath ?? undefined);
  const seedText = openTable
    ? `Color ${label} annotations using ${openTable} and build a linked interactive plot`
    : `Color ${label} annotations from a dataset in this project and build a linked interactive plot`;

  const resolved = filePath ? resolveFileLocator(filePath) : null;
  const sourcePanelId = useCanvasStore.getState().focusedPanelId ?? undefined;
  const locator = resolved?.locator ?? (documentId ? `entity://sequence/${documentId}` : null);
  const rootPath = resolved?.workspaceRootPath ?? workspaceRootPath ?? null;

  if (!locator) {
    const { conversationId } = useCanvasStore.getState().openChatTab();
    useChatStore.getState().setPendingDraft({
      conversationId,
      references: [],
      text: seedText,
    });
    return null;
  }

  const reference = await createEntityReference({
    entityType: 'sequence',
    displayLabel: label,
    locator,
    deepLinkParams: null,
    data: null,
    source: 'user',
    workspaceScope: getCurrentWorkspaceScope(),
    workspaceRootPath: rootPath,
  });

  useChatStore.getState().setPendingAskAiPicker({
    contextKind: 'sequence',
    reference,
    chatWorkspacePath: rootPath,
    seedText,
    anchor,
    sourcePanelId,
  });

  return reference;
}
