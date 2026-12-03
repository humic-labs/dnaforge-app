/** @vitest-environment jsdom */

import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { MouseEvent as ReactMouseEvent, ReactNode } from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { TerminalSession } from '../../shared/terminal-ipc';
import { installPresentationInput } from '../../presentation/browser-input';
import { PresentationBoundary } from '../../presentation/PresentationSurface';

const h = vi.hoisted(() => ({
  list: vi.fn(),
  selectAll: vi.fn(),
  setFixedDimensions: vi.fn(),
}));

vi.mock('../../platform', () => ({
  platform: () => ({
    terminal: {
      subscribe: () => () => {},
      list: h.list,
      profiles: async () => [{ id: 'zsh', name: 'zsh', path: '/bin/zsh' }],
      profileConfiguration: async () => ({ defaultProfileId: 'zsh' }),
      runtimePolicy: async () => ({ startupVisibility: 'hidden' }),
      create: vi.fn(),
      closeStatus: vi.fn(),
      close: vi.fn(),
      setFixedDimensions: h.setFixedDimensions,
    },
  }),
}));

vi.mock('./terminal-opening', () => ({
  registerTerminalViewOpener: () => () => {},
  registerTerminalTabCloser: () => () => {},
  TerminalOpeningError: class TerminalOpeningError extends Error {},
}));

vi.mock('./TerminalPane', () => ({
  TerminalPane: ({
    id,
    onReady,
    onContextMenu,
  }: {
    id: string;
    onReady(id: string, handle: unknown): void;
    onContextMenu(id: string, event: ReactMouseEvent<HTMLElement>): void;
  }) => (
    <div
      data-testid={`terminal-pane-${id}`}
      ref={(element) => {
        if (element)
          onReady(id, {
            terminal: {
              element,
              textarea: document.createElement('textarea'),
              hasSelection: () => false,
              selectAll: h.selectAll,
            },
          });
      }}
      onContextMenu={(event) => {
        event.preventDefault();
        onContextMenu(id, event);
      }}
    />
  ),
}));

vi.mock('./TerminalSplitGroup', () => ({
  TerminalSplitGroup: ({
    sessions,
    children,
  }: {
    sessions: string[];
    children: (id: string) => ReactNode;
  }) => <div>{sessions.map((id) => children(id))}</div>,
}));

vi.mock('./terminal-settings-store', () => ({
  useTerminalPreferences: () => ({ bellDuration: 0 }),
  subscribeTerminalProfilesChanged: () => () => {},
}));

vi.mock('../../commands', () => ({
  COMMAND_IDS: { terminalToggle: 'terminal.toggle', terminalNew: 'terminal.new' },
  useCommandHandler: () => {},
  useCommandRegistry: () => ({ dispatchCommand: vi.fn() }),
}));

vi.mock('../../stores/toast-store', () => ({
  useToastStore: { getState: () => ({ addToast: vi.fn(), addRichToast: vi.fn() }) },
}));

vi.mock('../canvas/store', () => {
  const getState = () => ({
    focusedPanelId: 'main',
    panels: { main: { id: 'main', activeTabId: 'tab-s-1', tabs: [] } },
    findTab: () => ({ panelId: 'main', tabId: 'tab-s-1' }),
    openInFocusedPanel: vi.fn(),
    setActiveTab: vi.fn(),
    focusPanel: vi.fn(),
  });
  return {
    useCanvasStore: Object.assign(
      (selector: (state: ReturnType<typeof getState>) => unknown) => selector(getState()),
      { getState }
    ),
  };
});

import { TerminalDock } from './TerminalDock';
import { TerminalEditorTab } from './TerminalEditorTab';

let disposeInput: () => void = () => undefined;

beforeEach(() => {
  localStorage.clear();
  h.selectAll.mockReset();
  h.setFixedDimensions.mockReset().mockResolvedValue(undefined);
  h.list.mockResolvedValue([
    {
      id: 's-1',
      title: 'Shell',
      cwd: '/workspace',
      shellPath: '/bin/zsh',
      pid: 1000,
      status: 'running',
      exitCode: null,
    } as TerminalSession,
  ]);
  disposeInput = installPresentationInput(document);
});

afterEach(() => {
  cleanup();
  disposeInput();
});

async function rightClickTabTerminal() {
  render(
    <>
      <PresentationBoundary id="panel-main" layout="fill">
        <TerminalEditorTab groupId="s-1" active visible onFocus={() => {}} />
      </PresentationBoundary>
      <TerminalDock />
    </>
  );
  const pane = await screen.findByTestId('terminal-pane-s-1');
  expect(screen.getByTestId('terminal-editor').contains(pane)).toBe(true);
  fireEvent.pointerDown(pane, { button: 2 });
  fireEvent.contextMenu(pane, { clientX: 40, clientY: 60 });
  return screen.findByRole('menu', { name: 'Terminal actions' });
}

it('opens the terminal context menu from a right-click inside a terminal workspace tab', async () => {
  const menu = await rightClickTabTerminal();

  expect(within(menu).getByRole('menuitem', { name: 'Paste into terminal' })).toBeVisible();
  fireEvent.click(within(menu).getByRole('menuitem', { name: 'Select all terminal text' }));
  expect(h.selectAll).toHaveBeenCalledOnce();
  await waitFor(() => expect(screen.queryByRole('menu')).toBeNull());
});

it('sets fixed dimensions for a terminal workspace tab from its context menu', async () => {
  const menu = await rightClickTabTerminal();

  fireEvent.click(within(menu).getByRole('menuitem', { name: 'Set fixed terminal dimensions' }));
  const dialog = await screen.findByRole('dialog', { name: 'Fixed terminal dimensions' });
  fireEvent.change(within(dialog).getByRole('spinbutton', { name: 'Fixed terminal columns' }), {
    target: { value: '240' },
  });
  fireEvent.change(within(dialog).getByRole('spinbutton', { name: 'Fixed terminal rows' }), {
    target: { value: '40' },
  });
  fireEvent.click(within(dialog).getByRole('button', { name: 'Apply terminal dimensions' }));

  await waitFor(() =>
    expect(h.setFixedDimensions).toHaveBeenCalledWith('s-1', { cols: 240, rows: 40 })
  );
});
