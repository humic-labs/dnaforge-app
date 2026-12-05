/** @vitest-environment jsdom */

import { act, cleanup, render, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { TerminalPort } from '../../shared/terminal-port';
import { PresentationBoundary } from '../../presentation/PresentationSurface';
import { parseTerminalPreferences, type TerminalPreferences } from './terminal-preferences';

const h = vi.hoisted(() => ({
  shown: true,
  proposed: { cols: 100, rows: 30 },
  registry: { dispatchCommand: () => undefined },
}));

vi.mock('@xterm/xterm', () => {
  const disposable = () => ({ dispose: () => undefined });
  const buffer = {
    type: 'normal',
    viewportY: 0,
    baseY: 0,
    cursorX: 0,
    cursorY: 0,
    length: 0,
    getLine: () => undefined,
  };
  class Terminal {
    options: Record<string, unknown>;
    cols = 80;
    rows = 24;
    element: HTMLElement | undefined;
    textarea: HTMLTextAreaElement | undefined;
    buffer = { active: buffer, normal: buffer };
    unicode = { activeVersion: '6' };
    modes = { bracketedPasteMode: false, mouseTrackingMode: 'none' };
    parser = { registerOscHandler: disposable, registerCsiHandler: disposable };
    constructor(options: Record<string, unknown>) {
      this.options = { ...options };
    }
    loadAddon(addon: { activate?(terminal: unknown): void }) {
      addon.activate?.(this);
    }
    open(parent: HTMLElement) {
      this.element = document.createElement('div');
      this.textarea = document.createElement('textarea');
      this.element.append(this.textarea);
      parent.append(this.element);
    }
    resize(cols: number, rows: number) {
      this.cols = cols;
      this.rows = rows;
    }
    write(_data: string, callback?: () => void) {
      callback?.();
    }
    onData = disposable;
    onBinary = disposable;
    onBell = disposable;
    onSelectionChange = disposable;
    onRender = disposable;
    registerLinkProvider = disposable;
    attachCustomKeyEventHandler() {}
    hasSelection() {
      return false;
    }
    refresh() {}
    clear() {}
    paste() {}
    dispose() {}
  }
  return { Terminal };
});

vi.mock('@xterm/addon-fit', () => ({
  FitAddon: class {
    activate() {}
    dispose() {}
    proposeDimensions() {
      return h.shown ? h.proposed : undefined;
    }
  },
}));

vi.mock('@xterm/addon-search', () => ({
  SearchAddon: class {
    activate() {}
    dispose() {}
  },
}));

vi.mock('@xterm/addon-web-links', () => ({
  WebLinksAddon: class {
    activate() {}
    dispose() {}
  },
}));

vi.mock('@xterm/addon-unicode11', () => ({
  Unicode11Addon: class {
    activate() {}
    dispose() {}
  },
}));

vi.mock('./terminal-rendering', () => ({
  TerminalRendering: class {
    configure() {}
    dispose() {}
  },
}));

vi.mock('./terminal-command-decorations', () => ({
  TerminalCommandDecorations: class {
    configure() {}
    sync() {}
    clear() {}
    refresh() {}
    locations() {
      return [];
    }
    dispose() {}
  },
}));

vi.mock('./terminal-sticky-scroll', () => ({
  TerminalStickyScroll: class {
    configure() {}
    refresh() {}
    dispose() {}
  },
}));

vi.mock('../../shared/terminal-color-scheme', () => ({
  TerminalColorScheme: class {
    restore() {}
    resynchronize() {}
    paletteChanged() {}
    dispose() {}
  },
}));

vi.mock('../../shared/terminal-prompt-resize', () => ({
  TerminalPromptResize: class {
    seed() {}
    prepare() {
      return undefined;
    }
    revealPrompt() {}
    dispose() {}
  },
}));

vi.mock('./terminal-links', () => ({
  createTerminalFileLinkProvider: () => ({ provideLinks: () => undefined }),
}));

vi.mock('./terminal-theme', () => ({
  syncTerminalTheme: () => false,
  terminalTheme: () => ({}),
}));

vi.mock('./TerminalSearch', () => ({ TerminalSearch: () => null }));

vi.mock('../../commands', () => ({
  useCommandRegistry: () => h.registry,
}));

vi.mock('../../platform', () => ({ platform: () => ({}) }));

vi.mock('../../stores/workspaceStore', () => ({
  useWorkspaceStore: { getState: () => ({ folders: [] }) },
}));

vi.mock('../../components/confirm-dialog-store', () => ({ confirmDialog: vi.fn() }));

import { TerminalPane } from './TerminalPane';

const resize = vi.fn(async () => undefined);
const port = {
  subscribe: () => () => undefined,
  attach: async () => ({
    attachmentId: 'attachment-1',
    sequence: 0,
    replay: '',
    session: { cols: 80, rows: 24 },
  }),
  detach: async () => undefined,
  acknowledge: async () => undefined,
  resize,
} as unknown as TerminalPort;

let observedResizes = 0;

beforeEach(() => {
  h.shown = true;
  h.proposed = { cols: 100, rows: 30 };
  resize.mockClear();
  observedResizes = 0;
  Element.prototype.scrollIntoView = () => undefined;
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {
        observedResizes++;
      }
      unobserve() {}
      disconnect() {}
    }
  );
  for (const key of ['clientWidth', 'clientHeight'] as const)
    vi.spyOn(HTMLElement.prototype, key, 'get').mockImplementation(function (this: HTMLElement) {
      return h.shown && this.classList.contains('dnaforge-terminal-emulator') ? 800 : 0;
    });
});

afterEach(() => {
  cleanup();
  Reflect.deleteProperty(Element.prototype, 'scrollIntoView');
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function pane(presented: boolean, appearance: TerminalPreferences) {
  return (
    <PresentationBoundary active={presented} layout="fill">
      <TerminalPane
        id="session-1"
        cwd="/workspace"
        shellPath="/bin/bash"
        port={port}
        active
        appearance={appearance}
        onReady={() => undefined}
        onError={(message) => {
          throw new Error(message);
        }}
        onFocus={() => undefined}
        onNavigate={() => undefined}
        onNavigateGroup={() => undefined}
        onSplit={() => undefined}
        onHistory={() => undefined}
        onResize={() => undefined}
        onMove={() => undefined}
        direction="horizontal"
        onContextMenu={() => undefined}
        running
        canSuggest={false}
        onBell={() => undefined}
        bell={false}
      />
    </PresentationBoundary>
  );
}

const frame = () => new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));

it('refits the shell when a font change made while hidden is shown at the same size', async () => {
  const normal = parseTerminalPreferences({ fontSize: 14 });
  const larger = parseTerminalPreferences({ fontSize: 16 });
  const { rerender } = render(pane(true, normal));
  await waitFor(() => expect(resize).toHaveBeenCalledWith('session-1', 100, 30));
  expect(observedResizes).toBe(1);

  h.shown = false;
  rerender(pane(false, normal));
  h.proposed = { cols: 88, rows: 25 };
  rerender(pane(false, larger));
  await act(frame);
  await act(frame);
  expect(resize).toHaveBeenCalledTimes(1);

  h.shown = true;
  rerender(pane(true, larger));
  await waitFor(() => expect(resize).toHaveBeenLastCalledWith('session-1', 88, 25));
  expect(resize).toHaveBeenCalledTimes(2);
});
