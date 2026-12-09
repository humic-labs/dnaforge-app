import { userMessage } from '@waypoint/user-messages';
import { describe, it, expect, vi, beforeEach, onTestFinished } from 'vitest';
import { act, render, screen, waitFor, fireEvent } from '@testing-library/react';
import { HomePanel } from '../HomePanel';
import { useSequenceStore } from '../../features/sequence/store';
import {
  publishRecentlyEditedSnapshot,
  resetRecentlyEditedSnapshotForTests,
  type RecentlyEditedItem,
} from '../../features/home/recently-edited';

const recentNotebook: RecentlyEditedItem = {
  id: 'page-1',
  title: 'Lab notes',
  workspaceRoot: '/ws/lab',
  workspaceName: 'Lab',
  updatedAt: 1000,
  open: { kind: 'entity', tabType: 'page', entityId: 'page-1' },
};

const mockNewConversation = vi.fn();
const mockSendMessage = vi.fn();
vi.mock('../../features/ai/hooks/useChat', () => ({
  useChatStore: {
    getState: () => ({
      newConversation: mockNewConversation,
      sendMessage: mockSendMessage,
    }),
  },
}));

const { buildIdentity } = vi.hoisted(() => ({
  buildIdentity: { kind: 'release', version: '1.0.0', sourceCommit: null, sourceModified: false },
}));
vi.mock('../../lib/app-build', () => ({ APP_BUILD: buildIdentity }));

const mockGetReleaseNote = vi.fn();
vi.mock('../../lib/release-notes', () => ({
  getReleaseNote: (...args: unknown[]) => mockGetReleaseNote(...args),
}));

const mockRouteControls: {
  activeAssistantRoute:
    | { kind: 'provider'; provider: 'openai'; model: string }
    | { kind: 'hosted'; tier: 'auto' | 'deep' };
  activeRouteNeedsConfiguration: boolean;
  activeRouteSendBlocked: boolean;
  activeDirectApiNeedsKey: boolean;
  activeCliNeedsLogin: boolean;
  activeRouteChecking: boolean;
  renderAssistantRouteSelector: () => null;
  renderModelControls: () => null;
  renderRunningRouteStatus: () => null;
  renderRouteConfigurationPrompt: () => null;
  renderRouteCheckingStatus: () => null;
  renderConnectAiModal: () => null;
} = {
  activeAssistantRoute: { kind: 'provider', provider: 'openai', model: 'gpt-4o' },
  activeRouteNeedsConfiguration: false,
  activeRouteSendBlocked: false,
  activeDirectApiNeedsKey: false,
  activeCliNeedsLogin: false,
  activeRouteChecking: false,
  renderAssistantRouteSelector: () => null,
  renderModelControls: () => null,
  renderRunningRouteStatus: () => null,
  renderRouteConfigurationPrompt: () => null,
  renderRouteCheckingStatus: () => null,
  renderConnectAiModal: () => null,
};
const mockUseChatRouteControls = vi.fn();
vi.mock('../../features/ai/hooks/useChatRouteControls', () => ({
  useChatRouteControls: (...args: unknown[]) => {
    mockUseChatRouteControls(...args);
    return mockRouteControls;
  },
}));

const mockFocusPanel = vi.fn();
const mockSetActiveTab = vi.fn();
const mockCanvasState = {
  panels: {} as Record<
    string,
    {
      id: string;
      tabs: Array<{
        id: string;
        type: string;
        entityId: string;
        label: string;
        sequenceDocument?: import('@waypoint/scientific-artifacts/shared/managed-sequence-document').SequenceDocumentRef;
      }>;
    }
  >,
  focusPanel: mockFocusPanel,
  setActiveTab: mockSetActiveTab,
};
vi.mock('../../features/canvas/store', () => {
  const useCanvasStore = (selector: (state: typeof mockCanvasState) => unknown) =>
    selector(mockCanvasState);
  useCanvasStore.getState = () => mockCanvasState;
  return { useCanvasStore };
});

describe('HomePanel', () => {
  it.each([
    ['rna_oligo', 'primer', 'rna'],
    ['protein', 'scientific-document', 'protein'],
  ] as const)(
    'retains authoritative %s metadata in Recently edited icons',
    (kind, tabType, family) => {
      publishRecentlyEditedSnapshot([
        {
          id: 'native-recent',
          title: 'A display name',
          workspaceRoot: '/project',
          workspaceName: 'Project',
          updatedAt: 1,
          iconContext: { kind },
          open: { kind: 'file', path: '/project/Native.primer.json', tabType },
        },
      ]);
      render(<HomePanel />);
      expect(
        screen.getByTestId('home-recently-edited-native-recent').querySelector('svg')
      ).toHaveAttribute('data-entity-color-family', family);
    }
  );

  it('updates Home Open tabs when an existing sequence loads RNA metadata', async () => {
    const documentId = 'home-rna-document';
    const before = useSequenceStore.getState().sequences;
    onTestFinished(() => act(() => useSequenceStore.setState({ sequences: before })));
    mockCanvasState.panels = {
      main: {
        id: 'main',
        tabs: [
          {
            id: 'home-rna-tab',
            type: 'sequence',
            entityId: documentId,
            label: 'RNA transcript',
            sequenceDocument: { kind: 'catalog-sequence', entityId: documentId },
          },
        ],
      },
    };
    render(<HomePanel />);
    act(() =>
      useSequenceStore.setState({
        sequences: {
          ...before,
          [documentId]: {
            id: documentId,
            name: 'RNA transcript',
            sequence: 'ACGU',
            length: 4,
            annotations: [],
            molecule: 'RNA',
          },
        },
      })
    );
    await waitFor(() =>
      expect(screen.getByTestId('home-open-tab-home-rna-tab').querySelector('svg')).toHaveAttribute(
        'data-entity-color-family',
        'rna'
      )
    );
  });

  beforeEach(() => {
    resetRecentlyEditedSnapshotForTests();
    mockNewConversation.mockReset().mockResolvedValue('conv-1');
    vi.spyOn(crypto, 'randomUUID').mockReturnValue(
      'conv-1' as `${string}-${string}-${string}-${string}-${string}`
    );
    mockSendMessage
      .mockReset()
      .mockImplementation(
        async (
          _content: string,
          _workspacePath: string | null,
          conversationId: string,
          _referenceIds: string[],
          options?: { onStarted?: (startedConversationId: string) => void }
        ) => {
          options?.onStarted?.(conversationId);
          return 'started';
        }
      );
    buildIdentity.kind = 'release';
    mockGetReleaseNote.mockReset().mockReturnValue(null);
    mockRouteControls.activeAssistantRoute = {
      kind: 'provider',
      provider: 'openai',
      model: 'gpt-4o',
    };
    mockRouteControls.activeRouteNeedsConfiguration = false;
    mockRouteControls.activeRouteSendBlocked = false;
    mockRouteControls.activeDirectApiNeedsKey = false;
    mockRouteControls.activeCliNeedsLogin = false;
    mockCanvasState.panels = {};
    mockFocusPanel.mockReset();
    mockSetActiveTab.mockReset();
    mockUseChatRouteControls.mockReset();
  });

  it('renders a DNAForge-branded heading using the real green/gold wordmark', () => {
    render(<HomePanel />);
    const heading = screen.getByTestId('home-heading');
    expect(heading.tagName).toBe('H1');
    expect(screen.getByText('DNA')).toHaveStyle({ color: '#1f7a4f', fontWeight: '750' });
    expect(screen.getByText('FORGE')).toHaveStyle({ color: '#fbbf24', fontWeight: '750' });
    expect(heading).toHaveClass('uppercase');
  });

  it('omits workspace import and task management from Home', () => {
    render(<HomePanel />);
    expect(screen.queryByTestId('workspace-library')).not.toBeInTheDocument();
    expect(screen.queryByText(/your workspaces/i)).not.toBeInTheDocument();
    expect(screen.queryByTestId('workspace-library-import')).not.toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'My work' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Add task' })).not.toBeInTheDocument();
    expect(screen.queryByText('Reminders')).not.toBeInTheDocument();
  });

  describe('Open tabs / Recently edited — side-by-side layout', () => {
    it('renders both lists inside a shared side-by-side grid container', async () => {
      mockCanvasState.panels = {
        p1: { id: 'p1', tabs: [{ id: 't1', type: 'sequence', entityId: '/a.gb', label: 'a.gb' }] },
      };
      publishRecentlyEditedSnapshot([recentNotebook]);

      render(<HomePanel />);

      await waitFor(() => {
        expect(screen.getByText('Lab notes')).toBeInTheDocument();
      });
      const openTabsHeading = screen.getByText(/open tabs/i);
      const recentlyEditedHeading = screen.getByText(/recently edited/i);
      const grid = openTabsHeading.closest('.grid');
      expect(grid).not.toBeNull();
      expect(grid).toContainElement(recentlyEditedHeading);
    });
  });

  describe('Open tabs', () => {
    it('renders an Open tabs section listing open tabs', () => {
      mockCanvasState.panels = {
        p1: {
          id: 'p1',
          tabs: [
            { id: 't1', type: 'sequence', entityId: '/ws/lab/pUC19.gb', label: 'pUC19.gb' },
            { id: 't2', type: 'chat', entityId: 'conv-1', label: 'New Chat' },
          ],
        },
      };
      render(<HomePanel />);
      expect(screen.getByText(/open tabs/i)).toBeInTheDocument();
      expect(screen.getByText('pUC19.gb')).toBeInTheDocument();
      expect(screen.getByText('New Chat')).toBeInTheDocument();
    });

    it('uses the chromosome-stack icon only for indexed-genome sequence tabs', () => {
      mockCanvasState.panels = {
        p1: {
          id: 'p1',
          tabs: [
            {
              id: 'indexed',
              type: 'sequence',
              entityId: 'assembly:grch38',
              label: 'GRCh38',
              sequenceDocument: {
                kind: 'indexed-sequence',
                documentId: 'assembly:grch38',
              },
            },
            {
              id: 'plasmid',
              type: 'sequence',
              entityId: '/workspace/pUC19.gb',
              label: 'pUC19',
            },
          ],
        },
      };

      render(<HomePanel />);

      expect(
        screen.getByTestId('home-open-tab-indexed').querySelector('[data-icon="genome-assembly"]')
      ).toBeInTheDocument();
      expect(
        screen.getByTestId('home-open-tab-plasmid').querySelector('[data-icon="biology-file"]')
      ).toBeInTheDocument();
    });

    it('does not render the Open tabs section when there are no open tabs', () => {
      mockCanvasState.panels = { p1: { id: 'p1', tabs: [] } };
      render(<HomePanel />);
      expect(screen.queryByText(/open tabs/i)).not.toBeInTheDocument();
    });

    it('lists open tabs across multiple panels (a split view)', () => {
      mockCanvasState.panels = {
        p1: { id: 'p1', tabs: [{ id: 't1', type: 'sequence', entityId: '/a.gb', label: 'a.gb' }] },
        p2: {
          id: 'p2',
          tabs: [{ id: 't2', type: 'design', entityId: 'design-1', label: 'Assembly' }],
        },
      };
      render(<HomePanel />);
      expect(screen.getByText('a.gb')).toBeInTheDocument();
      expect(screen.getByText('Assembly')).toBeInTheDocument();
    });

    it('clicking an open tab focuses its panel/tab and navigates to Explorer', () => {
      const onNavigateToExplorer = vi.fn();
      mockCanvasState.panels = {
        p1: { id: 'p1', tabs: [{ id: 't1', type: 'sequence', entityId: '/a.gb', label: 'a.gb' }] },
      };
      render(<HomePanel onNavigateToExplorer={onNavigateToExplorer} />);
      fireEvent.click(screen.getByText('a.gb'));
      expect(mockFocusPanel).toHaveBeenCalledWith('p1');
      expect(mockSetActiveTab).toHaveBeenCalledWith('p1', 't1');
      expect(onNavigateToExplorer).toHaveBeenCalled();
    });

    it('does not throw clicking an open tab when onNavigateToExplorer is not provided', () => {
      mockCanvasState.panels = {
        p1: { id: 'p1', tabs: [{ id: 't1', type: 'sequence', entityId: '/a.gb', label: 'a.gb' }] },
      };
      render(<HomePanel />);
      expect(() => fireEvent.click(screen.getByText('a.gb'))).not.toThrow();
    });
  });

  describe('Recently Edited snapshot ', () => {
    it('shows snapshot items immediately, including after unmount/remount', () => {
      publishRecentlyEditedSnapshot([recentNotebook]);
      const { unmount } = render(<HomePanel />);
      expect(screen.getByText('Lab notes')).toBeInTheDocument();
      unmount();

      render(<HomePanel />);
      expect(screen.getByText('Lab notes')).toBeInTheDocument();
      expect(screen.getByTestId('home-recently-edited-list')).toBeInTheDocument();
    });

    it('renders Ask AI even when Recently Edited is empty', () => {
      render(<HomePanel />);
      expect(screen.getByTestId('ai-input')).toBeInTheDocument();
      expect(screen.queryByText(/recently edited/i)).not.toBeInTheDocument();
    });
  });

  describe('Recently Edited', () => {
    it('renders items returned by getRecentlyEdited, and clicking one calls onOpenRecentlyEdited', async () => {
      publishRecentlyEditedSnapshot([recentNotebook]);
      const onOpenRecentlyEdited = vi.fn();

      render(<HomePanel onOpenRecentlyEdited={onOpenRecentlyEdited} />);

      await waitFor(() => {
        expect(screen.getByText(/recently edited/i)).toBeInTheDocument();
      });
      expect(screen.getByText('Lab notes')).toBeInTheDocument();
      expect(screen.getByText('Lab')).toBeInTheDocument();

      await act(async () => fireEvent.click(screen.getByText('Lab notes')));
      expect(onOpenRecentlyEdited).toHaveBeenCalledWith(recentNotebook);
    });

    it('shows the entity icon supplied by the open target instead of guessing from its title', async () => {
      publishRecentlyEditedSnapshot([recentNotebook]);

      render(<HomePanel />);

      const row = await screen.findByTestId('home-recently-edited-page-1');
      expect(row.querySelector('svg[data-tab-type-icon="page"]')).not.toBeNull();
    });

    it.each([
      { outcome: 'opened', result: undefined, closeHome: false, navigations: 1 },
      { outcome: 'refused', result: false, closeHome: false, navigations: 0 },
      { outcome: 'opened after Home closed', result: undefined, closeHome: true, navigations: 0 },
    ])(
      'opens a recent item once and handles $outcome',
      async ({ result, closeHome, navigations }) => {
        publishRecentlyEditedSnapshot([recentNotebook]);
        const opening = Promise.withResolvers<void | boolean>();
        const onOpenRecentlyEdited = vi.fn(() => opening.promise);
        const onNavigateToExplorer = vi.fn();
        const { unmount } = render(
          <HomePanel
            onOpenRecentlyEdited={onOpenRecentlyEdited}
            onNavigateToExplorer={onNavigateToExplorer}
          />
        );

        const row = await screen.findByTestId('home-recently-edited-page-1');
        fireEvent.click(row);
        expect(row).toBeDisabled();
        expect(row).toHaveAttribute('aria-busy', 'true');
        expect(screen.getByText('Opening…')).toBeInTheDocument();
        fireEvent.click(row);
        expect(onOpenRecentlyEdited).toHaveBeenCalledTimes(1);
        expect(onNavigateToExplorer).not.toHaveBeenCalled();

        if (closeHome) unmount();
        await act(async () => opening.resolve(result));
        expect(onNavigateToExplorer).toHaveBeenCalledTimes(navigations);
        if (!closeHome) {
          expect(row).not.toBeDisabled();
          expect(row).toHaveAttribute('aria-busy', 'false');
        }
      }
    );

    it('makes the Recently Edited list a flexible, internally scrollable region', async () => {
      const items = Array.from({ length: 8 }, (_, i) => ({
        id: `item-${i}`,
        title: `File ${i}.gb`,
        workspaceRoot: '/ws/lab',
        workspaceName: 'Lab',
        updatedAt: 1000 - i,
        open: { kind: 'file' as const, path: `/ws/lab/file-${i}.gb`, tabType: 'sequence' as const },
      }));
      publishRecentlyEditedSnapshot(items);

      render(<HomePanel />);

      const list = await screen.findByTestId('home-recently-edited-list');
      expect(list).toHaveClass('flex-1');
      expect(list).toHaveClass('min-h-0');
      expect(list).toHaveClass('overflow-y-auto');
    });

    it('does not throw clicking a Recently Edited row when onOpenRecentlyEdited is not provided', async () => {
      publishRecentlyEditedSnapshot([recentNotebook]);

      render(<HomePanel />);

      await waitFor(() => {
        expect(screen.getByText('Lab notes')).toBeInTheDocument();
      });
      expect(() => fireEvent.click(screen.getByText('Lab notes'))).not.toThrow();
    });

    it('omits the secondary workspace label when the item has no workspaceName', async () => {
      const item = {
        id: 'page-2',
        title: 'Orphaned notes',
        workspaceRoot: '/ws/orphan',
        workspaceName: undefined,
        updatedAt: 1000,
        open: { kind: 'entity' as const, tabType: 'page' as const, entityId: 'page-2' },
      };
      publishRecentlyEditedSnapshot([item]);

      render(<HomePanel />);

      await waitFor(() => {
        expect(screen.getByText('Orphaned notes')).toBeInTheDocument();
      });
      expect(screen.queryByText('undefined')).not.toBeInTheDocument();
    });

    it('hides the file extension in the label and renders a file-type icon, matching the file tree', async () => {
      const item = {
        id: 'seq-1',
        title: 'pUC19.gb',
        workspaceRoot: '/ws/lab',
        workspaceName: 'Lab',
        updatedAt: 1000,
        open: { kind: 'file' as const, path: '/ws/lab/pUC19.gb', tabType: 'sequence' as const },
      };
      publishRecentlyEditedSnapshot([item]);

      render(<HomePanel />);

      await waitFor(() => {
        expect(screen.getByText('pUC19')).toBeInTheDocument();
      });
      expect(screen.queryByText('pUC19.gb')).not.toBeInTheDocument();
      const iconSvg = screen.getByTestId('home-recently-edited-seq-1').querySelector('svg');
      expect(iconSvg).toBeInTheDocument();
      expect(iconSvg).not.toHaveAttribute('data-file-type-icon');
    });

    it('leaves a non-file-shaped title (a notebook/entity name) unchanged', async () => {
      publishRecentlyEditedSnapshot([{ ...recentNotebook, title: 'Q3 planning notes' }]);

      render(<HomePanel />);

      await waitFor(() => {
        expect(screen.getByText('Q3 planning notes')).toBeInTheDocument();
      });
      const iconSvg = screen.getByTestId('home-recently-edited-page-1').querySelector('svg');
      expect(iconSvg).toBeInTheDocument();
    });

    it('omits the Recently Edited section when there is nothing to show', async () => {
      publishRecentlyEditedSnapshot([]);
      render(<HomePanel />);
      await waitFor(() => {
        expect(screen.getByText('What can I help with?')).toBeInTheDocument();
      });
      expect(screen.queryByText(/recently edited/i)).not.toBeInTheDocument();
    });
  });

  describe('Ask AI', () => {
    it('renders the shared empty-state composer inside the pinned Ask AI footer', () => {
      render(<HomePanel />);
      expect(screen.getByText('What can I help with?')).toBeInTheDocument();
      expect(screen.getByTestId('home-ask-ai-footer')).toContainElement(
        screen.getByTestId('ai-input')
      );
    });

    const prompt = 'What changed in this design?';

    function renderComposer(text: string, workspacePath?: string, onAskAI = vi.fn()) {
      const { unmount } = render(<HomePanel onAskAI={onAskAI} workspacePath={workspacePath} />);
      const input = screen.getByTestId('ai-input');
      const send = screen.getByTestId('chat-send-button');
      fireEvent.change(input, { target: { value: text } });
      return { input, send, unmount, onAskAI };
    }

    function expectSent(text: string, workspacePath: string | null = null) {
      expect(mockSendMessage).toHaveBeenCalledWith(
        text,
        workspacePath,
        'conv-1',
        [],
        expect.objectContaining({
          onStarted: expect.any(Function),
          onNotStarted: expect.any(Function),
        })
      );
    }

    it.each([
      { action: 'click', workspace: undefined },
      { action: 'Enter', workspace: undefined },
      { action: 'click', workspace: '/Users/dev/my-workspace' },
    ])('sends via $action in workspace $workspace', async ({ action, workspace }) => {
      const { input, send, onAskAI } = renderComposer(prompt, workspace);
      if (action === 'Enter') fireEvent.keyDown(input, { key: 'Enter' });
      else fireEvent.click(send);
      await waitFor(() => expect(onAskAI).toHaveBeenCalledWith('conv-1'));
      expectSent(prompt, workspace ?? null);
    });

    it('Shift+Enter does not send (allows a newline)', () => {
      const onAskAI = vi.fn();
      render(<HomePanel onAskAI={onAskAI} />);
      const input = screen.getByTestId('ai-input');
      fireEvent.change(input, { target: { value: 'line one' } });
      fireEvent.keyDown(input, { key: 'Enter', shiftKey: true });
      expect(mockNewConversation).not.toHaveBeenCalled();
      expect(onAskAI).not.toHaveBeenCalled();
    });

    it.each(['', '   '])('disables sending a blank prompt %j', (value) => {
      const { send, onAskAI } = renderComposer(value);
      expect(send).toBeDisabled();
      expect(mockNewConversation).not.toHaveBeenCalled();
      expect(onAskAI).not.toHaveBeenCalled();
    });

    it('does not start a conversation when onAskAI is not provided, even with a non-empty prompt', () => {
      render(<HomePanel />);
      fireEvent.change(screen.getByTestId('ai-input'), {
        target: { value: 'What changed in this design?' },
      });
      fireEvent.click(screen.getByTestId('chat-send-button'));
      expect(mockNewConversation).not.toHaveBeenCalled();
    });

    it.each([
      { outcome: 'send rejects', text: prompt, tier: null, error: userMessage('assistant.failed') },
      {
        outcome: 'Hosted admission declined',
        text: 'Read this workspace',
        tier: 'auto',
        error: null,
      },
      {
        outcome: 'Hosted policy unavailable',
        text: 'Explain this construct',
        tier: 'deep',
        error: 'DNAForge AI could not load the current contribution policy.',
      },
    ] as const)('keeps the draft when $outcome', async ({ text, tier, error }) => {
      if (tier) {
        mockRouteControls.activeAssistantRoute = { kind: 'hosted', tier };
        mockSendMessage.mockImplementation(async (_text, _path, _id, _refs, options) => {
          if (error) options.onNotStarted(error);
          return 'not_started';
        });
      } else {
        mockSendMessage.mockRejectedValue(new Error('sqlite write failed'));
      }
      const { input, send, onAskAI } = renderComposer(text);
      await act(async () => fireEvent.click(send));
      expectSent(text);
      expect(mockSendMessage).toHaveBeenCalledTimes(1);
      expect(mockNewConversation).not.toHaveBeenCalled();
      expect(onAskAI).not.toHaveBeenCalled();
      expect(input).toHaveValue(text);
      if (error) expect(screen.getByTestId('ai-error')).toHaveTextContent(error);
      else expect(screen.queryByTestId('ai-error')).not.toBeInTheDocument();
    });

    it('sends a Hosted turn through the admission callback', async () => {
      mockRouteControls.activeAssistantRoute = { kind: 'hosted', tier: 'auto' };
      const text = 'Use the actual hosted model';
      const { send, onAskAI } = renderComposer(text);
      fireEvent.click(send);
      await waitFor(() => expect(onAskAI).toHaveBeenCalledWith('conv-1'));
      expectSent(text);
    });

    it('hands off from inside sendMessage before its promise completes', async () => {
      const turn = Promise.withResolvers<void>();
      mockSendMessage.mockImplementation((_text, _path, id, _refs, options) => {
        options.onStarted(id);
        return turn.promise;
      });
      const { send, onAskAI } = renderComposer(prompt);
      fireEvent.click(send);
      expect(onAskAI).toHaveBeenCalledExactlyOnceWith('conv-1');
      expectSent(prompt);
      await act(async () => turn.resolve());
    });

    it.each(['stays open', 'closes'] as const)(
      'handles a delayed durable start when Home %s',
      async (lifetime) => {
        const turn = Promise.withResolvers<'started'>();
        mockSendMessage.mockReturnValue(turn.promise);
        const text = 'Keep this draft until admission succeeds';
        const { input, send, onAskAI, unmount } = renderComposer(text);
        fireEvent.click(send);
        fireEvent.click(send);
        fireEvent.keyDown(input, { key: 'Enter' });
        expect(mockSendMessage).toHaveBeenCalledTimes(1);
        expectSent(text);
        expect(onAskAI).not.toHaveBeenCalled();
        expect(input).toHaveValue(text);

        if (lifetime === 'closes') unmount();
        const options = mockSendMessage.mock.calls[0][4];
        act(() => options.onStarted('durable-conversation'));
        if (lifetime === 'stays open') {
          expect(onAskAI).toHaveBeenCalledExactlyOnceWith('durable-conversation');
          expect(input).toHaveValue('');
        }
        await act(async () => turn.resolve('started'));
        expect(onAskAI).toHaveBeenCalledTimes(lifetime === 'closes' ? 0 : 1);
      }
    );

    it('catches a rejected turn after the conversation handoff', async () => {
      const consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
      mockSendMessage.mockImplementation(async (_text, _path, id, _refs, options) => {
        options.onStarted(id);
        throw new Error('turn failed after handoff');
      });
      const { send, onAskAI } = renderComposer(prompt);
      await act(async () => fireEvent.click(send));
      expect(onAskAI).toHaveBeenCalledWith('conv-1');
      expect(consoleErrorSpy).toHaveBeenCalledWith(
        '[HomePanel] Ask AI send failed:',
        expect.any(Error)
      );
      consoleErrorSpy.mockRestore();
    });

    it.each([
      { route: 'needs configuration', needsKey: true },
      { route: 'unresolved', needsKey: false },
    ])('blocks both click and Enter when the route is $route', ({ needsKey }) => {
      mockRouteControls.activeRouteNeedsConfiguration = needsKey;
      mockRouteControls.activeDirectApiNeedsKey = needsKey;
      mockRouteControls.activeRouteSendBlocked = true;
      const { input, send, onAskAI } = renderComposer('hello');
      expect(send).toBeDisabled();
      fireEvent.click(send);
      fireEvent.keyDown(input, { key: 'Enter' });
      expect(mockNewConversation).not.toHaveBeenCalled();
      expect(mockSendMessage).not.toHaveBeenCalled();
      expect(onAskAI).not.toHaveBeenCalled();
    });

    it('does not misreport a send failure when only the onAskAI handoff throws', async () => {
      const onAskAI = vi.fn(() => {
        throw new Error('retargetChatTab exploded');
      });
      const { send } = renderComposer(prompt, undefined, onAskAI);
      await act(async () => fireEvent.click(send));
      expectSent(prompt);
      expect(onAskAI).toHaveBeenCalledWith('conv-1');
      expect(screen.queryByTestId('ai-error')).not.toBeInTheDocument();
    });

    it('threads onConfigureHost/onOpenAssistantSources into useChatRouteControls', () => {
      const onConfigureHost = vi.fn();
      const onOpenAssistantSources = vi.fn();
      render(
        <HomePanel
          onConfigureHost={onConfigureHost}
          onOpenAssistantSources={onOpenAssistantSources}
        />
      );
      expect(mockUseChatRouteControls).toHaveBeenCalledWith(
        expect.objectContaining({ onConfigureHost, onOpenAssistantSources })
      );
    });
  });

  describe("What's New", () => {
    it.each(['development', 'local', 'test', 'unknown'])(
      'does not claim a new release for %s',
      (kind) => {
        buildIdentity.kind = kind;
        mockGetReleaseNote.mockReturnValue({ date: '2026-07-16', highlights: ['Fixed things'] });
        render(<HomePanel onViewReleaseNotes={vi.fn()} />);
        expect(screen.queryByTestId('home-whats-new')).not.toBeInTheDocument();
      }
    );

    it('shows a quiet release-notes line when a release note exists for the running version', () => {
      mockGetReleaseNote.mockReturnValue({ date: '2026-07-16', highlights: ['Fixed things'] });
      const onViewReleaseNotes = vi.fn();
      render(<HomePanel onViewReleaseNotes={onViewReleaseNotes} />);
      const link = screen.getByTestId('home-whats-new');
      expect(link).toBeInTheDocument();
      fireEvent.click(link);
      expect(onViewReleaseNotes).toHaveBeenCalled();
      expect(onViewReleaseNotes).toHaveBeenCalledWith(link);
    });

    it('omits the line when there is no release note for the running version', () => {
      mockGetReleaseNote.mockReturnValue(null);
      render(<HomePanel onViewReleaseNotes={vi.fn()} />);
      expect(screen.queryByTestId('home-whats-new')).not.toBeInTheDocument();
    });

    it('omits the line when a release note exists but onViewReleaseNotes is not provided', () => {
      mockGetReleaseNote.mockReturnValue({ date: '2026-07-16', highlights: ['Fixed things'] });
      render(<HomePanel />);
      expect(screen.queryByTestId('home-whats-new')).not.toBeInTheDocument();
    });
  });
});
