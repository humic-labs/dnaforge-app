import { create } from 'zustand';

import type { AgentUserInputRequest } from '../../../shared/agent-confirm-types';
import {
  useApprovalPromptQueueStore,
  type ApprovalPromptEntry,
} from './approval-prompt-queue';

interface AgentUserInputStore {
  request: AgentUserInputRequest | null;
  queue: readonly AgentUserInputRequest[];
  present: (request: AgentUserInputRequest) => void;
  clear: (requestId?: string) => void;
}

function projectUserInputQueue(
  entries: readonly ApprovalPromptEntry[]
): readonly AgentUserInputRequest[] {
  const projected: AgentUserInputRequest[] = [];
  for (const entry of entries) {
    if (entry.kind === 'user-input') projected.push(entry.request);
  }
  return projected;
}

let syncingFromQueue = false;

const initialUserInputQueue = projectUserInputQueue(
  useApprovalPromptQueueStore.getState().queue
);

export const useAgentUserInputStore = create<AgentUserInputStore>(() => ({
  request: initialUserInputQueue[0] ?? null,
  queue: initialUserInputQueue,
  present: (request) => {
    useApprovalPromptQueueStore.getState().enqueueUserInput(request);
  },
  clear: (requestId) => {
    useApprovalPromptQueueStore.getState().clearKind('user-input', requestId);
  },
}));

useApprovalPromptQueueStore.subscribe((state) => {
  const projected = projectUserInputQueue(state.queue);
  const head = projected[0] ?? null;
  const current = useAgentUserInputStore.getState();
  const sameQueue =
    projected.length === current.queue.length &&
    projected.every((item, index) => item === current.queue[index]);
  if (sameQueue && head === current.request) return;
  syncingFromQueue = true;
  try {
    useAgentUserInputStore.setState({ request: head, queue: projected });
  } finally {
    syncingFromQueue = false;
  }
});

useAgentUserInputStore.subscribe((state, previous) => {
  if (syncingFromQueue) return;
  if (state.request === previous.request) return;
  if (state.request === null) {
    useApprovalPromptQueueStore.getState().clearKind('user-input');
  } else {
    useApprovalPromptQueueStore.getState().enqueueUserInput(state.request);
  }
});
