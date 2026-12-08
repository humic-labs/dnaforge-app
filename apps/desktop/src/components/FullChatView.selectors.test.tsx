import { act, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { create } from 'zustand';
import { setConversationState } from '../features/ai/orchestration/chat-runtime';
import {
  createEmptyChatState,
  type ChatState,
} from '../features/ai/orchestration/chat-store-types';
import { FullChatView, getFullChatViewHarness } from './FullChatView.test-harness';
import * as chat from './chat';

const { useChatStore } = await import('../features/ai/hooks/useChat');

describe('FullChatView selector isolation', () => {
  it('does not re-render persisted transcript messages on streaming token chunks or background conversation updates', () => {
    const { mockChatState } = getFullChatViewHarness();
    const fixture = create<ChatState>(() => ({
      ...mockChatState,
      ...createEmptyChatState(),
      conversationHistoryRead: mockChatState.conversationHistoryRead,
      currentConversationId: 'conv-active',
    }));
    const formattedMessage = vi.spyOn(chat, 'FormattedMessage');
    setConversationState(fixture.setState, 'conv-active', () => ({
      messages: [
        { id: 'msg-user-1', role: 'user', content: 'Hello persisted message', createdAt: 1 },
      ],
      isLoading: true,
      isStreaming: true,
      streamingBlocks: [{ type: 'text', id: 'stream-1', content: 'Token 1' }],
    }));

    const selectChatState: (select: (state: ChatState) => unknown) => unknown = useChatStore;
    vi.mocked(selectChatState).withImplementation(fixture, () => {
      render(<FullChatView workspacePath="/workspace" conversationId="conv-active" />);

      expect(screen.getByText('Hello persisted message')).toBeInTheDocument();
      expect(screen.getByText('Token 1')).toBeInTheDocument();
      formattedMessage.mockClear();

      act(() => {
        setConversationState(fixture.setState, 'conv-active', () => ({
          streamingBlocks: [{ type: 'text', id: 'stream-1', content: 'Token 1 Token 2' }],
        }));
      });

      expect(screen.getByText('Token 1 Token 2')).toBeInTheDocument();
      expect(formattedMessage).toHaveBeenCalledTimes(1);
      expect(formattedMessage.mock.calls[0][0]).toMatchObject({ streaming: true });
      formattedMessage.mockClear();

      act(() => {
        setConversationState(fixture.setState, 'conv-background', () => ({
          messages: [{ id: 'bg-1', role: 'user', content: 'Background msg', createdAt: 2 }],
          streamingBlocks: [{ type: 'text', id: 'bg-stream', content: 'Background token' }],
          isLoading: true,
          isStreaming: true,
        }));
      });

      expect(formattedMessage).not.toHaveBeenCalled();
    });
  });
});
