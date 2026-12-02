import { sequenceDocumentKey } from '@waypoint/scientific-artifacts/shared/managed-sequence-document';
import { normalizePathForBoundary } from '@waypoint/scientific-artifacts/shared/path-boundary';
import type { CanvasState, Tab } from './types';

type CanvasProjection = Pick<CanvasState, 'panels' | 'focusedPanelId'>;

async function authorizedProjectTabs(
  tabs: readonly Tab[],
  approvedRoots: ReadonlySet<string>
): Promise<Tab[]> {
  if (approvedRoots.size === 0) return [];

  const {
    getCatalogEntity,
    getCatalogEntityForFilePath,
    getCurrentSequenceFileForDocumentId,
    getWorkspaceRootById,
  } = await import('../../db/workspace-catalog');
  const rootsByWorkspace = new Map<number, Promise<string | null>>();
  const ownsWorkspace = async (workspaceId: number | null | undefined) => {
    if (workspaceId == null) return false;
    let root = rootsByWorkspace.get(workspaceId);
    if (!root) {
      root = getWorkspaceRootById(workspaceId);
      rootsByWorkspace.set(workspaceId, root);
    }
    const resolved = await root;
    return resolved !== null && approvedRoots.has(normalizePathForBoundary(resolved));
  };

  const permitted = await Promise.all(
    tabs.map(async (tab) => {
      const entity =
        (await getCatalogEntity(tab.entityId)) ?? (await getCatalogEntityForFilePath(tab.entityId));
      if (entity) return ownsWorkspace(entity.workspace_id);
      if (tab.type === 'sequence') {
        const documentId = tab.sequenceDocument
          ? sequenceDocumentKey(tab.sequenceDocument)
          : tab.entityId;
        const binding = await getCurrentSequenceFileForDocumentId(documentId);
        return ownsWorkspace(binding?.workspace_id);
      }
      if (tab.trackView?.path) {
        const view = await getCatalogEntityForFilePath(tab.trackView.path);
        return ownsWorkspace(view?.workspace_id);
      }
      return false;
    })
  );
  return tabs.filter((_tab, index) => permitted[index]);
}

export async function projectAuthorizedCanvas(
  canvas: CanvasProjection,
  approvedRoots: ReadonlySet<string>
): Promise<CanvasProjection> {
  const tabs = Object.values(canvas.panels).flatMap((panel) => panel.tabs);
  const allowed = new Set(await authorizedProjectTabs(tabs, approvedRoots));
  const panels: CanvasProjection['panels'] = {};
  for (const panel of Object.values(canvas.panels)) {
    const tabs = panel.tabs.filter((tab) => allowed.has(tab));
    if (tabs.length === 0) continue;
    panels[panel.id] = {
      ...panel,
      tabs,
      activeTabId: tabs.some((tab) => tab.id === panel.activeTabId) ? panel.activeTabId : null,
    };
  }
  return {
    panels,
    focusedPanelId:
      canvas.focusedPanelId && panels[canvas.focusedPanelId] ? canvas.focusedPanelId : null,
  };
}
