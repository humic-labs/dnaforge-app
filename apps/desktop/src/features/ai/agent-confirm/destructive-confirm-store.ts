import { create } from 'zustand';

import type { DestructiveFileConfirmRequest } from '../../../shared/agent-confirm-types';
import {
  useApprovalPromptQueueStore,
  type ApprovalPromptEntry,
} from './approval-prompt-queue';

interface DestructiveConfirmStore {
  request: DestructiveFileConfirmRequest | null;
  queue: readonly DestructiveFileConfirmRequest[];
  present: (request: DestructiveFileConfirmRequest) => void;
  clear: (requestId?: string) => void;
}

function projectDestructiveQueue(
  entries: readonly ApprovalPromptEntry[]
): readonly DestructiveFileConfirmRequest[] {
  const projected: DestructiveFileConfirmRequest[] = [];
  for (const entry of entries) {
    if (entry.kind === 'destructive') projected.push(entry.request);
  }
  return projected;
}

let syncingFromQueue = false;

const initialDestructiveQueue = projectDestructiveQueue(
  useApprovalPromptQueueStore.getState().queue
);

export const useDestructiveConfirmStore = create<DestructiveConfirmStore>(() => ({
  request: initialDestructiveQueue[0] ?? null,
  queue: initialDestructiveQueue,
  present: (request) => {
    useApprovalPromptQueueStore.getState().enqueueDestructive(request);
  },
  clear: (requestId) => {
    useApprovalPromptQueueStore.getState().clearKind('destructive', requestId);
  },
}));

useApprovalPromptQueueStore.subscribe((state) => {
  const projected = projectDestructiveQueue(state.queue);
  const head = projected[0] ?? null;
  const current = useDestructiveConfirmStore.getState();
  const sameQueue =
    projected.length === current.queue.length &&
    projected.every((item, index) => item === current.queue[index]);
  if (sameQueue && head === current.request) return;
  syncingFromQueue = true;
  try {
    useDestructiveConfirmStore.setState({ request: head, queue: projected });
  } finally {
    syncingFromQueue = false;
  }
});

useDestructiveConfirmStore.subscribe((state, previous) => {
  if (syncingFromQueue) return;
  if (state.request === previous.request) return;
  if (state.request === null) {
    useApprovalPromptQueueStore.getState().clearKind('destructive');
  } else {
    useApprovalPromptQueueStore.getState().enqueueDestructive(state.request);
  }
});
