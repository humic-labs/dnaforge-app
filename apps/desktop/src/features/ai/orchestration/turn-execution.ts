import type { DBChatTurnStatus } from '../../../db';
import type { ChatMessage } from './chat-types';
import type { ChatEntityReferenceIpcRow } from '../../../shared/chat-turn-ipc';

export type QueueTerminalMessage = (message: ChatMessage, referenceIds?: string[]) => void;

export type QueueProposedEntityReference = (row: ChatEntityReferenceIpcRow) => void;

export type QueueMaterializedEntityReference = (row: ChatEntityReferenceIpcRow) => void;

export type FinishChatTurn = (
  status: Exclude<DBChatTurnStatus, 'running'>,
  terminalReason: string,
  error?: string | null
) => Promise<void>;

export type TrackShadowLedgerAppend = (pending: Promise<unknown>, label: string) => void;

export interface IsolatedTurnEventQueue {
  enqueue(task: () => void | Promise<void>): void;
  drain(): Promise<void>;
}

export function createIsolatedTurnEventQueue(
  onError: (error: unknown) => void
): IsolatedTurnEventQueue {
  let chain: Promise<void> = Promise.resolve();
  return {
    enqueue(task) {
      chain = chain
        .then(async () => {
          await task();
        })
        .catch((error) => {
          onError(error);
        });
    },
    drain() {
      return chain;
    },
  };
}
