import type { AgentAttachmentManifest } from './agent-attachments';
import type { ChatMessageIpcRow, ChatTurnIpcRow } from './chat-turn-ipc';

export const INSERT_MESSAGE_SQL = `INSERT INTO messages (
  id, conversation_id, turn_id, role, content, tool_name, tool_call_id, created_at
) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`;

export const INSERT_CHAT_TURN_SQL = `INSERT INTO chat_turns (
  id, conversation_id, route_kind, host_id, provider, model, transport,
  authority_profile_id, permission_mode, route_snapshot_json, status,
  terminal_reason, error, started_at, completed_at
) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`;

export const INSERT_MESSAGE_ATTACHMENT_SQL = `INSERT INTO message_attachments (
  message_id, attachment_id, position, name, media_type, size, sha256, kind
) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`;

export const INSERT_MESSAGE_REFERENCE_SQL = `INSERT INTO message_references (
  message_id, reference_id, position) VALUES (?, ?, ?)`;

export function messageInsertValues(message: ChatMessageIpcRow, turnId: string | null) {
  return [
    message.id,
    message.conversation_id,
    turnId,
    message.role,
    message.content,
    message.tool_name,
    message.tool_call_id,
    message.created_at,
  ];
}

export function chatTurnInsertValues(turn: ChatTurnIpcRow) {
  return [
    turn.id,
    turn.conversation_id,
    turn.route_kind,
    turn.host_id,
    turn.provider,
    turn.model,
    turn.transport,
    turn.authority_profile_id,
    turn.permission_mode,
    turn.route_snapshot_json,
    turn.status,
    turn.terminal_reason,
    turn.error,
    turn.started_at,
    turn.completed_at,
  ];
}

export function attachmentInsertValues(
  messageId: string,
  position: number,
  attachment: AgentAttachmentManifest
) {
  return [
    messageId,
    attachment.id,
    position,
    attachment.name,
    attachment.mediaType,
    attachment.size,
    attachment.sha256,
    attachment.kind,
  ];
}
