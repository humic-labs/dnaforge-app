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

interface ChatRecordDatabase {
  execute(sql: string, params: (string | number | null)[]): Promise<{ changes: number }>;
  select<T>(sql: string, params: (string | number | null)[]): Promise<T>;
}

export async function toggleStoredConversationPin(db: ChatRecordDatabase, id: string) {
  const rows = await db.select<Array<{ pinned: number }>>(
    'SELECT pinned FROM conversations WHERE id = ?',
    [id]
  );
  if (!rows.length) return { status: 'missing', pinned: false } as const;
  const pinned = rows[0].pinned !== 1;
  const result = await db.execute('UPDATE conversations SET pinned = ? WHERE id = ?', [
    Number(pinned),
    id,
  ]);
  return {
    status:
      result?.changes === 1 ? 'updated' : result?.changes === 0 ? 'not_applied' : 'not_attested',
    pinned,
  } as const;
}

export async function appendStoredChatMessage(db: ChatRecordDatabase, message: ChatMessageIpcRow) {
  await db.execute(INSERT_MESSAGE_SQL, messageInsertValues(message, message.turn_id ?? null));
  await db.execute('UPDATE conversations SET updated_at = ? WHERE id = ?', [
    Date.now(),
    message.conversation_id,
  ]);
}

export async function replaceStoredMessageReferences(
  db: ChatRecordDatabase,
  messageId: string,
  referenceIds: string[]
) {
  await db.execute('DELETE FROM message_references WHERE message_id = ?', [messageId]);
  for (const [position, referenceId] of referenceIds.entries()) {
    await db.execute(INSERT_MESSAGE_REFERENCE_SQL, [messageId, referenceId, position]);
  }
}

const messageDependents = ['message_references', 'message_attachments'];

export async function deleteStoredConversation(
  db: ChatRecordDatabase,
  id: string,
  store: 'hosted' | 'preview'
) {
  const preview = store === 'preview';
  const turnDependents = ['agent_structured_outputs'];
  if (preview) turnDependents.push('agent_capability_invocations');
  const relations = [
    ['messages', 'message_id', messageDependents],
    ['chat_turns', 'turn_id', turnDependents],
  ] as const;
  for (const [parent, foreignKey, children] of relations) {
    const rows = await db.select<{ id: string }[]>(
      `SELECT id FROM ${parent} WHERE conversation_id = ?`,
      [id]
    );
    const batchSize = 256;
    for (let start = 0; start < rows.length; start += batchSize) {
      const ids = rows.slice(start, start + batchSize).map((row) => row.id);
      const predicate = `${foreignKey} IN (${ids.map(() => '?').join(',')})`;
      for (const table of children)
        await db.execute(`DELETE FROM ${table} WHERE ${predicate}`, ids);
    }
  }
  const tables = preview
    ? ['agent_provider_session_bindings', 'conversation_lineage', 'chat_turns', 'messages']
    : ['chat_composer_drafts', 'chat_message_queue', 'messages', 'chat_turns'];
  for (const table of tables) {
    await db.execute(`DELETE FROM ${table} WHERE conversation_id = ?`, [id]);
    if (table === 'conversation_lineage')
      await db.execute('DELETE FROM conversation_lineage WHERE parent_conversation_id = ?', [id]);
  }
  await db.execute('DELETE FROM conversations WHERE id = ?', [id]);
}

export async function deleteStoredChatMessage(db: ChatRecordDatabase, id: string) {
  for (const table of messageDependents)
    await db.execute(`DELETE FROM ${table} WHERE message_id = ?`, [id]);
  await db.execute('DELETE FROM messages WHERE id = ?', [id]);
}
