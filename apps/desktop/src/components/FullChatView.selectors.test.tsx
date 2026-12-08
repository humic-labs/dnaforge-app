import { act, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { setConversationState } from '../features/ai/orchestration/chat-runtime';
import { FullChatView, resetFullChatViewHarness } from './FullChatView.test-harness';
import { FormattedMessage } from './chat';

vi.mock('./chat', async (importOriginal) => {
  const chat = await importOriginal<typeof import('./chat')>();
  return {
    ...chat,
    FormattedMessage: vi.fn((props: React.ComponentProps<typeof chat.FormattedMessage>) => (
      <chat.FormattedMessage {...props} />
    )),
  };
});

const { useChatStore } = await import('../features/ai/hooks/useChat');

describe('FullChatView selector isolation', () => {
  it('does not re-render persisted transcript messages on streaming token chunks or background conversation updates', () => {
    resetFullChatViewHarness();
    useChatStore.setState({ currentConversationId: 'conv-active' });
    const formattedMessage = vi.mocked(FormattedMessage);
    setConversationState(useChatStore.setState, 'conv-active', () => ({
      messages: [
        { id: 'msg-user-1', role: 'user', content: 'Hello persisted message', createdAt: 1 },
      ],
      isLoading: true,
      isStreaming: true,
      streamingBlocks: [{ type: 'text', id: 'stream-1', content: 'Token 1' }],
    }));

    render(<FullChatView workspacePath="/workspace" conversationId="conv-active" />);

    expect(screen.getByText('Hello persisted message')).toBeInTheDocument();
    expect(screen.getByText('Token 1')).toBeInTheDocument();
    formattedMessage.mockClear();

    act(() => {
      setConversationState(useChatStore.setState, 'conv-active', () => ({
        streamingBlocks: [{ type: 'text', id: 'stream-1', content: 'Token 1 Token 2' }],
      }));
    });

    expect(screen.getByText('Token 1 Token 2')).toBeInTheDocument();
    expect(formattedMessage).toHaveBeenCalledTimes(1);
    expect(formattedMessage.mock.calls[0][0]).toMatchObject({ streaming: true });
    formattedMessage.mockClear();

    act(() => {
      setConversationState(useChatStore.setState, 'conv-background', () => ({
        messages: [{ id: 'bg-1', role: 'user', content: 'Background msg', createdAt: 2 }],
        streamingBlocks: [{ type: 'text', id: 'bg-stream', content: 'Background token' }],
        isLoading: true,
        isStreaming: true,
      }));
    });

    expect(formattedMessage).not.toHaveBeenCalled();
  });
});
