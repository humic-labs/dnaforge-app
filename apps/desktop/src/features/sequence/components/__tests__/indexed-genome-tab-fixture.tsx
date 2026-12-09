import { render } from '@testing-library/react';
import { useCanvasStore } from '../../../canvas/store';
import type { Tab } from '../../../canvas/types';
import { IndexedGenomeTab } from '../IndexedGenomeTab';

export function resetCanvasStore(tab: Tab): void {
  useCanvasStore.setState({
    panels: {
      main: {
        id: 'main',
        tabs: [tab],
        activeTabId: tab.id,
      },
    },
    layout: { type: 'panel', panelId: 'main' },
    focusedPanelId: 'main',
    oversizeScanComplete: true,
  });
}

export function renderIndexedTab(tab: Tab) {
  resetCanvasStore(tab);
  return render(<IndexedGenomeTab tab={tab} />);
}
