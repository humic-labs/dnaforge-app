import { useLayoutEffect, useCallback, useRef } from 'react';
import { startSlidingTabRow } from './sliding-tab-row';
import { useDragStore } from '../dragStore';
import { useCanvasStore } from '../store';
import {
  createBiologyFileIconElement,
  createSpreadsheetFileIconElement,
  createTabTypeIconElement,
} from '../../../components/icons';

export type DropZone = 'center' | 'top' | 'bottom' | 'left' | 'right' | null;

const EDGE_SIZE = 80;

function calculateInsertIndex(
  mouseX: number,
  tabBarElement: HTMLElement,
  dragTabId: string
): number {
  const tabs = tabBarElement.querySelectorAll<HTMLElement>('[role="tab"]');
  for (const [index, tab] of tabs.entries()) {
    if (tab.dataset.tabId === dragTabId) continue;
    const rect = tab.getBoundingClientRect();
    if (rect.width > 0 && mouseX < rect.left + rect.width / 2) return index;
  }
  return tabs.length;
}

export function useTabDrag() {
  const isDragging = useDragStore((s) => s.isDragging);
  const dragTabId = useDragStore((s) => s.dragTabId);
  const dragFromPanelId = useDragStore((s) => s.dragFromPanelId);
  const dragTabLabel = useDragStore((s) => s.dragTabLabel);
  const dragTabType = useDragStore((s) => s.dragTabType);
  const grab = useDragStore((s) => s.grab);
  const setDropTarget = useDragStore((s) => s.setDropTarget);
  const endDrag = useDragStore((s) => s.endDrag);

  const moveTabAtIndex = useCanvasStore((s) => s.moveTabAtIndex);
  const splitAndMoveTab = useCanvasStore((s) => s.splitAndMoveTab);

  const zoneIndicatorRef = useRef<HTMLDivElement | null>(null);
  const tabPreviewRef = useRef<HTMLDivElement | null>(null);
  const slidingRow = useRef<ReturnType<typeof startSlidingTabRow>>(null);

  const calculateZone = useCallback(
    (e: Pick<MouseEvent, 'clientX' | 'clientY'>, rect: DOMRect): DropZone => {
      const x = e.clientX - rect.left;
      const y = e.clientY - rect.top;
      const w = rect.width;
      const h = rect.height;

      if (y < EDGE_SIZE) return 'top';
      if (y > h - EDGE_SIZE) return 'bottom';
      if (x < EDGE_SIZE) return 'left';
      if (x > w - EDGE_SIZE) return 'right';
      return 'center';
    },
    []
  );

  const createTabPreview = useCallback((label: string, type: string) => {
    const preview = document.createElement('div');

    preview.dataset.floatingTabPreview = '';
    preview.dataset.analyticsBlock = 'true';
    preview.classList.add('ph-no-capture');
    preview.style.position = 'fixed';
    preview.style.pointerEvents = 'none';
    preview.style.zIndex = '10000';
    preview.style.display = 'flex';
    preview.style.alignItems = 'center';
    preview.style.gap = '6px';
    preview.style.padding = '6px 12px';
    preview.style.backgroundColor = 'var(--color-bg, #1f2937)';
    preview.style.border = '1px solid var(--color-border, #374151)';
    preview.style.borderRadius = '6px';
    preview.style.boxShadow = '0 4px 12px rgba(0,0,0,0.3)';
    preview.style.fontSize = '13px';
    preview.style.color = 'var(--color-fg, #f9fafb)';
    preview.style.fontFamily = 'inherit';
    preview.style.whiteSpace = 'nowrap';
    preview.style.transform = 'translate(-50%, -100%)';
    preview.style.marginTop = '-8px';

    const icon = document.createElement('span');
    icon.style.display = 'inline-flex';
    icon.style.alignItems = 'center';
    icon.style.color = 'currentColor';
    if (type === 'sequence') {
      icon.appendChild(createBiologyFileIconElement(14));
    } else if (type === 'table') {
      icon.appendChild(createSpreadsheetFileIconElement(14));
    } else {
      const iconEl = createTabTypeIconElement(type, 14) ?? createTabTypeIconElement('file', 14);
      if (iconEl) icon.appendChild(iconEl);
    }

    const text = document.createElement('span');
    text.textContent = label;
    text.style.maxWidth = '150px';
    text.style.overflow = 'hidden';
    text.style.textOverflow = 'ellipsis';

    preview.appendChild(icon);
    preview.appendChild(text);

    document.body.appendChild(preview);
    return preview;
  }, []);

  const leaveSourceRow = useCallback(
    (point: Pick<MouseEvent, 'clientX' | 'clientY'>) => {
      slidingRow.current?.clear();
      slidingRow.current = null;
      if (!dragTabLabel || !dragTabType) return;
      const preview = (tabPreviewRef.current ??= createTabPreview(dragTabLabel, dragTabType));
      preview.style.left = `${point.clientX}px`;
      preview.style.top = `${point.clientY}px`;
    },
    [createTabPreview, dragTabLabel, dragTabType]
  );

  const updateOverlay = useCallback((panelElement: HTMLElement | null, zone: DropZone) => {
    if (zoneIndicatorRef.current) {
      zoneIndicatorRef.current.remove();
      zoneIndicatorRef.current = null;
    }

    if (!panelElement || !zone) return;

    const rect = panelElement.getBoundingClientRect();

    const indicator = document.createElement('div');
    indicator.style.position = 'fixed';
    indicator.style.pointerEvents = 'none';
    indicator.style.zIndex = '9999';
    indicator.style.backgroundColor = 'rgba(59, 130, 246, 0.3)';
    indicator.style.border = '2px solid rgb(59, 130, 246)';
    indicator.style.borderRadius = '4px';
    indicator.style.transition = 'all 0.1s ease';

    const side = zone === 'left' || zone === 'right';
    const stacked = zone === 'top' || zone === 'bottom';
    indicator.style.left = `${rect.left + (zone === 'right' ? rect.width / 2 : 0) + 4}px`;
    indicator.style.top = `${rect.top + (zone === 'bottom' ? rect.height / 2 : 0) + 4}px`;
    indicator.style.width = `${(side ? rect.width / 2 : rect.width) - 8}px`;
    indicator.style.height = `${(stacked ? rect.height / 2 : rect.height) - 8}px`;
    if (zone === 'center') {
      indicator.style.borderStyle = 'dashed';
      indicator.style.backgroundColor = 'rgba(59, 130, 246, 0.15)';
    }

    document.body.appendChild(indicator);
    zoneIndicatorRef.current = indicator;
  }, []);

  const handleMouseMove = useCallback(
    (e: Pick<MouseEvent, 'clientX' | 'clientY'>) => {
      if (!isDragging || !dragTabId || !dragFromPanelId) return;

      const containsPointer = (element: Element) => {
        const rect = element.getBoundingClientRect();
        return (
          e.clientX >= rect.left &&
          e.clientX <= rect.right &&
          e.clientY >= rect.top &&
          e.clientY <= rect.bottom
        );
      };
      const tabBars = document.querySelectorAll<HTMLElement>('[data-tab-bar]');
      for (const tabBar of tabBars) {
        if (containsPointer(tabBar)) {
          const targetPanelId = tabBar.getAttribute('data-tab-bar');
          if (targetPanelId) {
            if (targetPanelId === dragFromPanelId && grab) {
              slidingRow.current ??= startSlidingTabRow(tabBar, dragTabId, grab.offsetX);
              tabPreviewRef.current?.remove();
              tabPreviewRef.current = null;
            } else {
              leaveSourceRow(e);
            }
            const insertIndex =
              slidingRow.current?.move(e.clientX) ??
              calculateInsertIndex(e.clientX, tabBar, dragTabId);

            setDropTarget(targetPanelId, insertIndex);

            updateOverlay(null, null);
            return { zone: 'center' as const, panelId: targetPanelId, insertIndex };
          }
        }
      }

      leaveSourceRow(e);
      setDropTarget(null, null);

      let targetPanel: HTMLElement | undefined;
      for (const panel of document.querySelectorAll<HTMLElement>('[data-panel-content]')) {
        if (containsPointer(panel)) {
          targetPanel = panel;
          break;
        }
      }
      const targetPanelId = targetPanel?.getAttribute('data-panel-content');

      if (targetPanel && targetPanelId) {
        const rect = targetPanel.getBoundingClientRect();
        const zone = calculateZone(e, rect);

        const tabCount = parseInt(targetPanel.getAttribute('data-tab-count') || '0', 10);
        const isSamePanel = dragFromPanelId === targetPanelId;
        const isOnlyTab = tabCount === 1;

        if (isSamePanel && isOnlyTab && zone !== 'center') {
          updateOverlay(null, null);
          return;
        }

        updateOverlay(targetPanel, zone);
        return { zone, panelId: targetPanelId, insertIndex: null };
      } else {
        updateOverlay(null, null);
      }
    },
    [
      isDragging,
      dragTabId,
      dragFromPanelId,
      calculateZone,
      updateOverlay,
      grab,
      leaveSourceRow,
      setDropTarget,
    ]
  );

  const handleMouseUp = useCallback(
    (e: MouseEvent) => {
      if (!isDragging || !dragTabId || !dragFromPanelId) {
        endDrag();
        return;
      }

      const activeZone = handleMouseMove(e);
      slidingRow.current?.clear();
      slidingRow.current = null;

      if (zoneIndicatorRef.current) {
        zoneIndicatorRef.current.remove();
        zoneIndicatorRef.current = null;
      }
      if (tabPreviewRef.current) {
        tabPreviewRef.current.remove();
        tabPreviewRef.current = null;
      }

      if (activeZone?.zone) {
        const { zone, panelId: targetPanelId, insertIndex } = activeZone;

        console.log('[useTabDrag] Dropping:', {
          zone,
          targetPanelId,
          dragFromPanelId,
          dragTabId,
          insertIndex,
        });

        if (zone === 'center') {
          let destination = insertIndex;
          if (dragFromPanelId === targetPanelId && destination !== null) {
            const sourcePanel = useCanvasStore.getState().panels[dragFromPanelId];
            const sourceIndex = sourcePanel?.tabs.findIndex((tab) => tab.id === dragTabId) ?? -1;
            if (sourceIndex >= 0 && sourceIndex < destination) destination--;
          }
          moveTabAtIndex(dragFromPanelId, targetPanelId, dragTabId, destination);
        } else {
          const directionMap = {
            top: 'up',
            bottom: 'down',
            left: 'left',
            right: 'right',
          } as const;
          splitAndMoveTab(targetPanelId, directionMap[zone], dragFromPanelId, dragTabId);
        }
      }

      endDrag();
    },
    [
      isDragging,
      dragTabId,
      dragFromPanelId,
      endDrag,
      moveTabAtIndex,
      splitAndMoveTab,
      handleMouseMove,
    ]
  );

  useLayoutEffect(() => {
    if (isDragging && dragTabLabel && dragTabType) {
      if (grab) handleMouseMove(grab);

      document.addEventListener('mousemove', handleMouseMove);
      document.addEventListener('mouseup', handleMouseUp);
      window.addEventListener('blur', endDrag);

      document.body.style.cursor = 'grabbing';
      document.body.style.userSelect = 'none';
      document.body.classList.add('dragging-tab');

      return () => {
        document.removeEventListener('mousemove', handleMouseMove);
        document.removeEventListener('mouseup', handleMouseUp);
        window.removeEventListener('blur', endDrag);
        slidingRow.current?.clear();
        slidingRow.current = null;
        document.body.style.cursor = '';
        document.body.style.userSelect = '';
        document.body.classList.remove('dragging-tab');

        if (zoneIndicatorRef.current) {
          zoneIndicatorRef.current.remove();
          zoneIndicatorRef.current = null;
        }
        if (tabPreviewRef.current) {
          tabPreviewRef.current.remove();
          tabPreviewRef.current = null;
        }
      };
    }
  }, [isDragging, dragTabLabel, dragTabType, handleMouseMove, handleMouseUp, grab, endDrag]);

  return { isDragging };
}
