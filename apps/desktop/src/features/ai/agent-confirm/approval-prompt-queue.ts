import { create } from 'zustand';

import type {
  AgentUserInputRequest,
  DestructiveFileConfirmRequest,
} from '../../../shared/agent-confirm-types';

export type ApprovalPromptEntry =
  | {
      readonly kind: 'destructive';
      readonly requestId: string;
      readonly conversationId: string | null;
      readonly request: DestructiveFileConfirmRequest;
    }
  | {
      readonly kind: 'user-input';
      readonly requestId: string;
      readonly conversationId: string | null;
      readonly request: AgentUserInputRequest;
    };

export interface ApprovalPromptQueueState {
  queue: readonly ApprovalPromptEntry[];
  byRequestId: Readonly<Record<string, ApprovalPromptEntry>>;
  byConversationId: Readonly<Record<string, readonly string[]>>;
  enqueueDestructive: (request: DestructiveFileConfirmRequest) => void;
  enqueueUserInput: (request: AgentUserInputRequest) => void;
  remove: (requestId: string) => ApprovalPromptEntry | null;
  clearKind: (kind: ApprovalPromptEntry['kind'], requestId?: string) => void;
  clear: () => void;
}

function buildIndices(queue: readonly ApprovalPromptEntry[]): {
  byRequestId: Record<string, ApprovalPromptEntry>;
  byConversationId: Record<string, string[]>;
} {
  const byRequestId: Record<string, ApprovalPromptEntry> = {};
  const byConversationId: Record<string, string[]> = {};
  for (const entry of queue) {
    byRequestId[entry.requestId] = entry;
    if (entry.conversationId) {
      const existing = byConversationId[entry.conversationId];
      if (existing) existing.push(entry.requestId);
      else byConversationId[entry.conversationId] = [entry.requestId];
    }
  }
  return { byRequestId, byConversationId };
}

function upsertEntry(
  queue: readonly ApprovalPromptEntry[],
  entry: ApprovalPromptEntry
): readonly ApprovalPromptEntry[] {
  const index = queue.findIndex((candidate) => candidate.requestId === entry.requestId);
  if (index >= 0) {
    const next = [...queue];
    next[index] = entry;
    return next;
  }
  return [...queue, entry];
}

export const useApprovalPromptQueueStore = create<ApprovalPromptQueueState>((set, get) => ({
  queue: [],
  byRequestId: {},
  byConversationId: {},
  enqueueDestructive: (request) => {
    set((state) => {
      const entry: ApprovalPromptEntry = {
        kind: 'destructive',
        requestId: request.requestId,
        conversationId: request.conversationId ?? null,
        request,
      };
      const queue = upsertEntry(state.queue, entry);
      return { queue, ...buildIndices(queue) };
    });
  },
  enqueueUserInput: (request) => {
    set((state) => {
      const entry: ApprovalPromptEntry = {
        kind: 'user-input',
        requestId: request.requestId,
        conversationId: request.conversationId ?? null,
        request,
      };
      const queue = upsertEntry(state.queue, entry);
      return { queue, ...buildIndices(queue) };
    });
  },
  remove: (requestId) => {
    const existing = get().byRequestId[requestId] ?? null;
    if (!existing) return null;
    set((state) => {
      const queue = state.queue.filter((entry) => entry.requestId !== requestId);
      return { queue, ...buildIndices(queue) };
    });
    return existing;
  },
  clearKind: (kind, requestId) => {
    set((state) => {
      const queue = requestId
        ? state.queue.filter((entry) => !(entry.kind === kind && entry.requestId === requestId))
        : state.queue.filter((entry) => entry.kind !== kind);
      if (queue.length === state.queue.length) return state;
      return { queue, ...buildIndices(queue) };
    });
  },
  clear: () => {
    set({ queue: [], byRequestId: {}, byConversationId: {} });
  },
}));

export function selectPendingApplicationPrompt(
  queue: readonly ApprovalPromptEntry[]
): AgentUserInputRequest | null {
  for (const entry of queue) {
    if (entry.kind === 'user-input' && entry.request.provider === 'application') {
      return entry.request;
    }
  }
  return null;
}

export function selectPendingPromptForConversation(
  queue: readonly ApprovalPromptEntry[],
  conversationId: string | null,
  scoped: boolean
): ApprovalPromptEntry | null {
  const inlineEntries = queue.filter(
    (entry) => !(entry.kind === 'user-input' && entry.request.provider === 'application')
  );
  if (conversationId) {
    const owned = inlineEntries.find((entry) => entry.conversationId === conversationId);
    if (owned) return owned;
  }
  if (!scoped) {
    return inlineEntries.find((entry) => entry.conversationId === null) ?? null;
  }
  return null;
}

export function selectWaitingConversationIds(queue: readonly ApprovalPromptEntry[]): string[] {
  const ids: string[] = [];
  const seen = new Set<string>();
  for (const entry of queue) {
    if (entry.conversationId && !seen.has(entry.conversationId)) {
      seen.add(entry.conversationId);
      ids.push(entry.conversationId);
    }
  }
  return ids;
}
