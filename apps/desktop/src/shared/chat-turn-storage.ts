import { isAgentAttachmentManifest, type AgentAttachmentManifest } from './agent-attachments';
import {
  INSERT_CHAT_TURN_SQL,
  INSERT_MESSAGE_SQL,
  INSERT_MESSAGE_ATTACHMENT_SQL,
  INSERT_MESSAGE_REFERENCE_SQL,
  attachmentInsertValues,
  chatTurnInsertValues,
  messageInsertValues,
} from './chat-record-sql';
import {
  validateTerminalReferenceProposals,
  type ChatEntityReferenceIpcRow,
  type CommitChatTurnTerminalStateRequest,
  type CreateChatTurnWithUserMessageRequest,
} from './chat-turn-ipc';

export type PrepareChatStatement = (sql: string) => {
  run(...values: (string | number | null)[]): unknown;
  get(id: string): unknown;
};

export function validateInitialChatTurn(input: CreateChatTurnWithUserMessageRequest) {
  if (input.turn.conversation_id !== input.message.conversation_id) {
    throw new Error('Chat turn and initial message must belong to the same conversation.');
  }
  const attachments = input.attachment_manifests ?? [];
  if (
    attachments.some((attachment) => !isAgentAttachmentManifest(attachment)) ||
    new Set(attachments.map((attachment) => attachment.id)).size !== attachments.length
  ) {
    throw new Error('Chat turn attachments must be unique valid immutable manifests.');
  }
  return attachments;
}

export function validateTerminalChatTurn(input: CommitChatTurnTerminalStateRequest) {
  for (const entry of input.messages) {
    if (
      entry.message.conversation_id !== input.conversation_id ||
      entry.message.turn_id !== input.turn_id
    ) {
      throw new Error('Every terminal message must belong to the committed turn.');
    }
  }
  validateTerminalReferenceProposals(input);
}

export function insertInitialChatTurn(
  prepare: PrepareChatStatement,
  input: CreateChatTurnWithUserMessageRequest,
  attachments: readonly AgentAttachmentManifest[],
  now: () => number
) {
  prepare(INSERT_CHAT_TURN_SQL).run(...chatTurnInsertValues(input.turn));
  prepare(INSERT_MESSAGE_SQL).run(...messageInsertValues(input.message, input.turn.id));
  const references = prepare(INSERT_MESSAGE_REFERENCE_SQL);
  (input.reference_ids ?? []).forEach((id, position) =>
    references.run(input.message.id, id, position)
  );
  const files = prepare(INSERT_MESSAGE_ATTACHMENT_SQL);
  attachments.forEach((file, position) =>
    files.run(...attachmentInsertValues(input.message.id, position, file))
  );
  prepare('UPDATE conversations SET updated_at = ? WHERE id = ?').run(
    now(),
    input.message.conversation_id
  );
}

export function finishStoredChatTurn(
  prepare: PrepareChatStatement,
  input: CommitChatTurnTerminalStateRequest,
  createReference: (row: ChatEntityReferenceIpcRow) => void,
  now: () => number
) {
  const turn = prepare('SELECT conversation_id, status FROM chat_turns WHERE id = ?').get(
    input.turn_id
  ) as { conversation_id: string; status: string } | undefined;
  if (!turn || turn.conversation_id !== input.conversation_id) {
    throw new Error('Chat turn does not belong to the requested conversation.');
  }
  if (turn.status !== 'running') return { committed: false };
  for (const row of input.proposed_entity_references ?? []) createReference(row);
  const messages = prepare(INSERT_MESSAGE_SQL);
  const references = prepare(INSERT_MESSAGE_REFERENCE_SQL);
  for (const { message, reference_ids } of input.messages) {
    messages.run(...messageInsertValues(message, input.turn_id));
    reference_ids.forEach((id, position) => references.run(message.id, id, position));
  }
  prepare(
    `UPDATE chat_turns SET status = ?, terminal_reason = ?, error = ?, completed_at = ?
    WHERE id = ? AND conversation_id = ? AND status = 'running'`
  ).run(
    input.status,
    input.terminal_reason,
    input.error,
    input.completed_at,
    input.turn_id,
    input.conversation_id
  );
  prepare('UPDATE conversations SET updated_at = ? WHERE id = ?').run(now(), input.conversation_id);
  return { committed: true };
}
