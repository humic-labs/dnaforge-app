import type { DocumentContentState, PresentedDocument } from '../document-presentation';
import type { CanvasState, Tab, TabType } from '../types';

type Panels = CanvasState['panels'];

export function canvasTabIds(panels: Panels): ReadonlySet<string> {
  const ids = new Set<string>();
  for (const panel of Object.values(panels)) {
    panel.tabs.forEach((tab) => ids.add(tab.id));
  }
  return ids;
}

export function findCanvasTab(
  panels: Panels,
  target: string | null | undefined | ((tab: Tab) => boolean)
) {
  const matches = typeof target === 'function' ? target : (tab: Tab) => tab.id === target;
  for (const panelId of Object.keys(panels)) {
    const panel = panels[panelId];
    const tab = panel.tabs.find((candidate) => candidate && matches(candidate));
    if (tab) return { panelId, panel, tab };
  }
}

export function readTabPresentation(
  panels: Panels,
  previousIds: ReadonlySet<string>,
  tabId: string,
  tabType?: TabType,
  content?: DocumentContentState
): PresentedDocument | undefined {
  const location = findCanvasTab(panels, tabId);
  if (!location) return;
  const { panel, tab } = location;
  const { loadStatus } = tab;
  return {
    status: 'presented',
    tabId,
    panelId: panel.id,
    tabType: tabType ?? tab.type,
    disposition: previousIds.has(tabId) ? 'reused' : 'created',
    content:
      content ??
      (loadStatus === 'missing'
        ? 'missing'
        : loadStatus === 'error' || loadStatus === 'indexed-error'
          ? 'error'
          : 'loading'),
  };
}
