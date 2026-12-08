import { createStore } from 'zustand/vanilla';
import {
  createEmptyChatState,
  type ConversationState,
} from '../../features/ai/orchestration/chat-store-types';

export function chatStoreForTest(
  currentConversationId: string | null = null,
  conversation?: ConversationState
) {
  const state = createEmptyChatState();
  if (currentConversationId && conversation) {
    state._convStates.set(currentConversationId, conversation);
  }
  const { getState, setState } = createStore(() => ({
    ...state,
    ...conversation,
    currentConversationId,
  }));
  return { get: getState, set: setState };
}
