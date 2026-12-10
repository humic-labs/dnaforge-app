async function observe(read) {
  let timer;
  try {
    return await Promise.race([
      Promise.resolve()
        .then(read)
        .then(
          (value) => ({ status: 'captured', value }),
          () => ({ status: 'unavailable', reason: 'probe-failed' })
        ),
      new Promise((resolve) => {
        timer = setTimeout(() => resolve({ status: 'unavailable', reason: 'probe-timeout' }), 2000);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

export async function captureQualificationFailureDiagnostics(page, conversationId) {
  const capturedAt = new Date().toISOString();
  const [turn, messages, stream] = await Promise.all([
    observe(() =>
      page.evaluate(async (id) => {
        const rows = await window.electronAPI.db.select(
          `SELECT id, status, model, transport, route_kind FROM chat_turns
          WHERE conversation_id = ? ORDER BY started_at DESC LIMIT 1`,
          [id]
        );
        const row = rows[0];
        if (!row) return null;
        return {
          id: row.id,
          status: row.status,
          model: row.model,
          transport: row.transport,
          route_kind: row.route_kind,
        };
      }, conversationId)
    ),
    observe(() =>
      page.evaluate(async (id) => {
        const rows = await window.electronAPI.db.select(
          `SELECT role, COUNT(*) AS count FROM messages
          WHERE conversation_id = ? GROUP BY role ORDER BY role`,
          [id]
        );
        return rows.map((row) => ({ role: row.role, count: row.count }));
      }, conversationId)
    ),
    observe(() =>
      page.evaluate((id) => {
        const state = window.__chatStore.getState()._convStates.get(id);
        if (
          !state ||
          typeof state.isStreaming !== 'boolean' ||
          !Array.isArray(state.streamingBlocks)
        ) {
          throw new Error('Conversation stream state unavailable');
        }
        return {
          isStreaming: state.isStreaming,
          streamingBlockCount: state.streamingBlocks.length,
          textBlockCount: state.streamingBlocks.filter((block) => block.type === 'text').length,
          toolBlockCount: state.streamingBlocks.filter((block) => block.type === 'tool').length,
        };
      }, conversationId)
    ),
  ]);
  return { capturedAt, conversationId, turn, messages, stream };
}
