import type { RenderState } from '../types';

export function idleRenderInteraction(viewport: Pick<RenderState, 'viewportRange'> = {}) {
  return {
    selectedIds: new Set<number>(),
    hoveredId: null,
    ...viewport,
    highlightRange: null,
    cursorPosition: null,
    hoveredCutSiteId: null,
    perfPanelVisible: false,
  };
}
