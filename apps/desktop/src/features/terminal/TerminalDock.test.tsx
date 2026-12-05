/** @vitest-environment jsdom */

import { act, cleanup, render, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { TerminalSession } from '../../shared/terminal-ipc';

const h = vi.hoisted(() => ({
  subscribeListeners: new Set<(event: unknown) => void>(),
  list: vi.fn(),
  profiles: vi.fn(),
  profileConfiguration: vi.fn(),
  runtimePolicy: vi.fn(),
  create: vi.fn(),
  closeStatus: vi.fn(),
  close: vi.fn(),
  paneOnReady: new Map<string, (handle: unknown) => void>(),
  registerTerminalViewOpener: vi.fn(),
  registerTerminalTabCloser: vi.fn(),
  addToast: vi.fn(),
  addRichToast: vi.fn(),
  openInFocusedPanel: vi.fn(),
  findTab: vi.fn(() => null),
  setActiveTab: vi.fn(),
  focusPanel: vi.fn(),
}));

vi.mock('../../platform', () => ({
  platform: () => ({
    terminal: {
      subscribe: (listener: (event: unknown) => void) => {
        h.subscribeListeners.add(listener);
        return () => {
          h.subscribeListeners.delete(listener);
        };
      },
      list: h.list,
      profiles: h.profiles,
      profileConfiguration: h.profileConfiguration,
      runtimePolicy: h.runtimePolicy,
      create: h.create,
      closeStatus: h.closeStatus,
      close: h.close,
    },
  }),
}));

vi.mock('./terminal-opening', () => ({
  registerTerminalViewOpener: (fn: unknown) => {
    h.registerTerminalViewOpener(fn);
    return () => {};
  },
  registerTerminalTabCloser: (fn: unknown) => {
    h.registerTerminalTabCloser(fn);
    return () => {};
  },
  TerminalOpeningError: class TerminalOpeningError extends Error {
    constructor(
      readonly code: string,
      message: string
    ) {
      super(message);
    }
  },
}));

vi.mock('./TerminalPane', () => ({
  TerminalPane: ({
    id,
    onReady,
  }: {
    id: string;
    onReady?: (id: string, handle: unknown) => void;
  }) => {
    if (onReady) {
      h.paneOnReady.set(id, (handle) => onReady(id, handle));
    }
    return <div data-testid={`mock-pane-${id}`} />;
  },
}));

vi.mock('./TerminalGroupHost', () => ({
  TerminalGroupHost: ({ children }: { children?: React.ReactNode }) => (
    <div data-testid="mock-group-host">{children}</div>
  ),
}));

vi.mock('./TerminalSplitGroup', () => ({
  TerminalSplitGroup: ({
    sessions,
    children,
  }: {
    sessions?: string[];
    children?: ((id: string) => React.ReactNode) | React.ReactNode;
  }) => (
    <div>
      {typeof children === 'function' ? (sessions ?? []).map((id) => children(id)) : children}
    </div>
  ),
}));

vi.mock('./TerminalPaneTarget', () => ({
  TerminalPaneTarget: () => <div />,
}));

vi.mock('./terminal-placement', () => ({
  useTerminalEditorTargets: () => ({}),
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
  useToastStore: {
    getState: () => ({
      addToast: h.addToast,
      addRichToast: h.addRichToast,
    }),
  },
}));

vi.mock('../canvas/store', () => {
  const getState = () => ({
    focusedPanelId: 'main',
    panels: { main: { id: 'main', activeTabId: 'tab-1', tabs: [] } },
    findTab: h.findTab,
    openInFocusedPanel: h.openInFocusedPanel,
    setActiveTab: h.setActiveTab,
    focusPanel: h.focusPanel,
  });
  const useCanvasStore = Object.assign(
    (selector: (state: ReturnType<typeof getState>) => unknown) => selector(getState()),
    { getState }
  );
  return { useCanvasStore };
});

import { TerminalDock } from './TerminalDock';
import { RUN_INTEGRATED_TERMINAL_EVENT } from './terminal-events';

function makeSession(id: string, title = `Shell ${id}`): TerminalSession {
  return {
    id,
    title,
    cwd: '/workspace',
    shellPath: '/bin/zsh',
    pid: 1000,
    status: 'running',
    exitCode: null,
  } as TerminalSession;
}

describe('TerminalDock lifecycle hardening', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    h.subscribeListeners.clear();
    h.paneOnReady.clear();
    localStorage.clear();
    h.list.mockResolvedValue([]);
    h.profiles.mockResolvedValue([{ id: 'zsh', name: 'zsh', path: '/bin/zsh' }]);
    h.profileConfiguration.mockResolvedValue({ defaultProfileId: 'zsh' });
    h.runtimePolicy.mockResolvedValue({ startupVisibility: 'hidden' });
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it('preserves startup IPC added and removed events that arrive before port.list resolves', async () => {
    const listDeferred = Promise.withResolvers<TerminalSession[]>();
    h.list.mockReturnValueOnce(listDeferred.promise);

    render(<TerminalDock />);
    expect(h.subscribeListeners.size).toBe(1);

    const s1 = makeSession('s-1', 'Existing');
    const s2 = makeSession('s-2', 'AddedDuringBoot');

    act(() => {
      for (const listener of h.subscribeListeners) {
        listener({ kind: 'added', sessions: [s2], groupId: 'group-s2' });
        listener({ kind: 'removed', ids: ['s-1'] });
      }
    });

    await act(async () => {
      listDeferred.resolve([s1]);
      await listDeferred.promise;
    });

    await waitFor(() => {
      expect(h.openInFocusedPanel).toHaveBeenCalledWith(
        'terminal',
        'group-s2',
        'Terminal: AddedDuringBoot'
      );
    });
    expect(h.openInFocusedPanel).not.toHaveBeenCalledWith('terminal', 's-1', expect.any(String));
  });

  it('keeps a split group moved into a native window together as one group', async () => {
    h.list.mockResolvedValue([makeSession('s-1'), makeSession('s-2')]);
    const { container } = render(<TerminalDock floatingGroupId="moved-group" />);

    await waitFor(() =>
      expect(container.querySelector('[data-terminal-tab-id="s-2"]')).not.toBeNull()
    );
    const groups = [...container.querySelectorAll('[data-terminal-tab-group-id]')];
    expect(groups.map((group) => group.getAttribute('data-terminal-tab-group-id'))).toEqual([
      'moved-group',
    ]);
    expect(groups[0]!.getAttribute('data-split')).toBe('true');
    expect(
      [...groups[0]!.querySelectorAll('[data-terminal-tab-id]')].map((row) =>
        row.getAttribute('data-terminal-tab-id')
      )
    ).toEqual(['s-1', 's-2']);
  });

  it('adds new native-window sessions to the saved moved group instead of a duplicate group', async () => {
    localStorage.setItem(
      'dnaforge.terminal.layout.v1:moved-group',
      JSON.stringify({
        version: 3,
        groups: [{ id: 'moved-group', sessions: ['s-1'], direction: 'vertical' }],
      })
    );
    h.list.mockResolvedValue([makeSession('s-1'), makeSession('s-2')]);
    const { container } = render(<TerminalDock floatingGroupId="moved-group" />);

    await waitFor(() =>
      expect(container.querySelector('[data-terminal-tab-id="s-2"]')).not.toBeNull()
    );
    const groups = [...container.querySelectorAll('[data-terminal-tab-group-id]')];
    expect(groups).toHaveLength(1);
    expect(groups[0]!.getAttribute('data-direction')).toBe('vertical');
    expect(
      [...groups[0]!.querySelectorAll('[data-terminal-tab-id]')].map((row) =>
        row.getAttribute('data-terminal-tab-id')
      )
    ).toEqual(['s-1', 's-2']);
  });

  it('keeps one group per unsaved session in the main window', async () => {
    h.list.mockResolvedValue([makeSession('s-1'), makeSession('s-2')]);
    const { container } = render(<TerminalDock />);

    await waitFor(() =>
      expect(container.querySelector('[data-terminal-tab-id="s-2"]')).not.toBeNull()
    );
    expect(
      [...container.querySelectorAll('[data-terminal-tab-group-id]')].map((group) =>
        group.getAttribute('data-terminal-tab-group-id')
      )
    ).toEqual(['s-1', 's-2']);
  });

  it('swallows localStorage.setItem quota errors instead of throwing during commit', async () => {
    const setItemSpy = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new DOMException('Quota exceeded', 'QuotaExceededError');
    });
    h.list.mockResolvedValueOnce([makeSession('s-1')]);

    expect(() => render(<TerminalDock />)).not.toThrow();
    await waitFor(() => expect(setItemSpy).toHaveBeenCalled());
  });

  it('keeps registerTerminalViewOpener stably registered across session updates', async () => {
    h.list.mockResolvedValueOnce([makeSession('s-1')]);
    render(<TerminalDock />);

    await waitFor(() => expect(h.registerTerminalViewOpener).toHaveBeenCalledTimes(1));

    act(() => {
      for (const listener of h.subscribeListeners) {
        listener({ kind: 'added', sessions: [makeSession('s-2')], groupId: 'group-2' });
      }
    });

    await waitFor(() => expect(h.paneOnReady.has('s-2')).toBe(true));
    expect(h.registerTerminalViewOpener).toHaveBeenCalledTimes(1);
  });

  it('resolves concurrent pane waiters for the same session without overwriting earlier waiters', async () => {
    const s1 = makeSession('s-1');
    const created = makeSession('s-new');
    h.list.mockResolvedValue([s1]);
    h.create.mockResolvedValueOnce(created);
    h.findTab.mockImplementation((_type: unknown, viewId: unknown) => ({
      panelId: 'main',
      tabId: `tab-${String(viewId)}`,
    }));

    render(<TerminalDock />);
    await waitFor(() => expect(h.paneOnReady.has('s-1')).toBe(true));

    const opener = h.registerTerminalViewOpener.mock.calls[0][0] as (req: {
      mode: 'split' | 'tab';
      cwd?: string;
    }) => Promise<{ sessionId: string }>;

    const openerPromise = opener({ mode: 'tab', cwd: '/workspace' });
    await waitFor(() => expect(h.paneOnReady.has('s-new')).toBe(true));

    h.list.mockResolvedValue([s1, created]);
    const execute = vi.fn(async () => undefined);
    window.dispatchEvent(
      new CustomEvent(RUN_INTEGRATED_TERMINAL_EVENT, {
        detail: { text: 'echo concurrent', fresh: false },
      })
    );
    await waitFor(() => expect(h.list).toHaveBeenCalledTimes(2));

    const element = document.createElement('div');
    vi.spyOn(element, 'getClientRects').mockReturnValue([
      new DOMRect(0, 0, 100, 100),
    ] as unknown as DOMRectList);

    await act(async () => {
      h.paneOnReady.get('s-new')?.({
        terminal: { textarea: document.createElement('textarea'), element },
        execute,
        output: () => '',
      });
    });

    await expect(openerPromise).resolves.toMatchObject({ sessionId: 's-new' });
    await waitFor(() => expect(execute).toHaveBeenCalledWith('echo concurrent'));
  });
});
