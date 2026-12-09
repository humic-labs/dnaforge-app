import type { DBConversation } from '../../db';
import type { ConversationSummary } from '../../features/ai/orchestration/chat-store-types';

export function conversationSummaryFixture(
  conversation: Partial<ConversationSummary> &
    Pick<ConversationSummary, 'id' | 'title' | 'workspacePath'>
): ConversationSummary {
  return {
    pinned: false,
    provider: null,
    model: null,
    createdAt: 0,
    updatedAt: 0,
    ...conversation,
  };
}

export function conversationRowFixture(
  conversation: Partial<DBConversation> & Pick<DBConversation, 'id' | 'title' | 'workspace_path'>
): DBConversation {
  return {
    pinned: 0,
    provider: null,
    model: null,
    created_at: 0,
    updated_at: 0,
    ...conversation,
  };
}

export function persistedHistoryRow(id: string, title = id, pinned = 0, updatedAt = 1) {
  return conversationRowFixture({
    id,
    title,
    pinned,
    workspace_path: `/${id}`,
    created_at: 1,
    updated_at: updatedAt,
  });
}
