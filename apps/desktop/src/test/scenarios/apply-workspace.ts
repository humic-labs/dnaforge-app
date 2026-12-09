import { useCanvasStore } from '../../features/canvas/store';
import { useWorkspaceStore } from '../../stores/workspaceStore';
import type { AppScenario } from './types';

type ScenarioCanvas = NonNullable<AppScenario['canvas']>;

function scenarioSplit(layout: ScenarioCanvas['layout']) {
  switch (layout) {
    case 'three-column':
      return {
        panelIds: ['chat', 'paper', 'protocol'],
        direction: 'vertical' as const,
        sizes: [32, 34, 34],
      };
    case 'split-vertical':
      return { panelIds: ['left', 'right'], direction: 'vertical' as const, sizes: [50, 50] };
    case 'split-horizontal':
      return { panelIds: ['top', 'bottom'], direction: 'horizontal' as const, sizes: [50, 50] };
  }
}

export function applyScenarioCanvasLayout(canvas: ScenarioCanvas): void {
  const tabs = canvas.tabs.map((tab) => ({ ...tab, id: crypto.randomUUID() }));
  const activeIndex = canvas.activeTabIndex ?? 0;
  const split = scenarioSplit(canvas.layout);
  if (!split || tabs.length < split.panelIds.length) {
    useCanvasStore.setState({
      panels: { main: { id: 'main', tabs, activeTabId: tabs[activeIndex]?.id ?? null } },
      layout: { type: 'panel', panelId: 'main' },
      focusedPanelId: 'main',
    });
    return;
  }
  const { panelIds, direction, sizes } = split;
  useCanvasStore.setState({
    panels: Object.fromEntries(
      panelIds.map((id, index) => [
        id,
        {
          id,
          tabs: index === panelIds.length - 1 ? tabs.slice(index) : [tabs[index]],
          activeTabId: tabs[index].id,
        },
      ])
    ),
    layout: {
      type: 'split',
      direction,
      children: panelIds.map((panelId) => ({ type: 'panel', panelId })),
      sizes,
    },
    focusedPanelId: panelIds.length === 2 && activeIndex !== 0 ? panelIds[1] : panelIds[0],
  });
}

export function applyScenarioWorkspace(workspace: NonNullable<AppScenario['workspace']>): void {
  useWorkspaceStore.setState({
    folders: workspace.folders.map((folder) => ({ ...folder, addedAt: Date.now() })),
    selectedPath: workspace.selectedPath ?? null,
  });
}

export function resetScenarioWorkspace(): void {
  useWorkspaceStore.setState({
    folders: [],
    activeWorkspaceFile: null,
    expandedPaths: new Set(),
    selectedPath: null,
    isLoading: false,
    error: null,
  });
}
