import { fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it } from 'vitest';
import type { PanelState, TabType } from '../features/canvas/types';
import {
  FullChatView,
  resetFullChatViewHarness,
  useCanvasStore,
} from './FullChatView.test-harness';

function panel(id: string, type: TabType, entityId: string): PanelState {
  const tabId = `tab-${id}`;
  return { id, tabs: [{ id: tabId, type, entityId, label: id }], activeTabId: tabId };
}

function splitCanvas(rightType: TabType, focusedPanelId: 'left' | 'right'): void {
  useCanvasStore.setState({
    panels: {
      left: panel('left', 'chat', 'left-chat'),
      right: panel('right', rightType, 'right-entity'),
    },
    focusedPanelId,
  });
}

describe('one visible chat pane owns the shared history surface', () => {
  beforeEach(() => {
    resetFullChatViewHarness();
    localStorage.clear();
  });

  it('two visible chat panes show one launcher, on the focused pane, and keep the pin when focus moves', () => {
    splitCanvas('chat', 'left');
    const scene = (focused: 'left' | 'right') => (
      <>
        <div data-testid="left-pane">
          <FullChatView
            workspacePath="/workspace"
            conversationId="left-chat"
            isOpen={focused === 'left'}
            isVisible
          />
        </div>
        <div data-testid="right-pane">
          <FullChatView
            workspacePath="/workspace"
            conversationId="right-entity"
            isOpen={focused === 'right'}
            isVisible
          />
        </div>
      </>
    );
    const view = render(scene('left'));
    expect(screen.getAllByTestId('ai-history-launcher')).toHaveLength(1);
    fireEvent.click(screen.getByTestId('ai-history-button'));
    expect(screen.getAllByTestId('ai-history-panel')).toHaveLength(1);
    expect(document.querySelectorAll('[data-history-pinned="true"]')).toHaveLength(1);
    expect(
      screen.getByTestId('left-pane').querySelector('[data-history-pinned="true"]')
    ).not.toBeNull();

    splitCanvas('chat', 'right');
    view.rerender(scene('right'));
    expect(screen.getAllByTestId('ai-history-launcher')).toHaveLength(1);
    expect(screen.getByTestId('ai-history-panel')).toHaveAttribute('data-history-mode', 'pinned');
    expect(document.querySelectorAll('[data-history-pinned="true"]')).toHaveLength(1);
    expect(
      screen.getByTestId('right-pane').querySelector('[data-history-pinned="true"]')
    ).not.toBeNull();
  });

  it('a visible chat keeps its launcher and pin while a non-chat pane has focus', () => {
    splitCanvas('sequence', 'left');
    const scene = (isOpen: boolean) => (
      <FullChatView
        workspacePath="/workspace"
        conversationId="left-chat"
        isOpen={isOpen}
        isVisible
      />
    );
    const view = render(scene(true));
    fireEvent.click(screen.getByTestId('ai-history-button'));
    expect(screen.getByTestId('ai-history-panel')).toHaveAttribute('data-history-mode', 'pinned');
    splitCanvas('sequence', 'right');
    view.rerender(scene(false));
    expect(screen.getAllByTestId('ai-history-launcher')).toHaveLength(1);
    expect(screen.getByTestId('ai-history-panel')).toHaveAttribute('data-history-mode', 'pinned');
    expect(document.querySelectorAll('[data-history-pinned="true"]')).toHaveLength(1);
  });
});
