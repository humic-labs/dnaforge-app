import type { CanvasState, Tab } from '../../features/canvas/types';

export function singlePanelCanvas(
  tabs: Tab[] = [],
  activeTabId: string | null = null
): Pick<CanvasState, 'panels' | 'layout' | 'focusedPanelId'> {
  return {
    panels: { main: { id: 'main', tabs, activeTabId } },
    layout: { type: 'panel', panelId: 'main' },
    focusedPanelId: 'main',
  };
}
