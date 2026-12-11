type ToolCall = { name: string; input: Record<string, unknown> };

export function mockMessageStream({
  messageId,
  model = 'claude-sonnet-4-20250514',
  textChunks,
  toolCalls = [],
  inputTokens = 100,
  outputTokens = 50,
  toolId = (index) => `toolu_${index}_${Date.now()}`,
}: {
  messageId: string;
  model?: string;
  textChunks?: readonly string[];
  toolCalls?: readonly ToolCall[];
  inputTokens?: number;
  outputTokens?: number;
  toolId?: (index: number) => string;
}): string {
  let stream = '';
  function emit(type: string, fields: Record<string, unknown> = {}) {
    stream += `event: ${type}\ndata: ${JSON.stringify({ type, ...fields })}\n\n`;
  }
  emit('message_start', {
    message: {
      id: messageId,
      type: 'message',
      role: 'assistant',
      content: [],
      model,
      stop_reason: null,
      stop_sequence: null,
      usage: { input_tokens: inputTokens, output_tokens: 1 },
    },
  });
  let index = 0;
  function block(content_block: Record<string, unknown>, deltas: Record<string, unknown>[]) {
    emit('content_block_start', { index, content_block });
    for (const delta of deltas) emit('content_block_delta', { index, delta });
    emit('content_block_stop', { index });
    index++;
  }
  if (textChunks) {
    block(
      { type: 'text', text: '' },
      textChunks.map((text) => ({ type: 'text_delta', text }))
    );
  }
  for (const call of toolCalls) {
    block({ type: 'tool_use', id: toolId(index), name: call.name, input: {} }, [
      { type: 'input_json_delta', partial_json: JSON.stringify(call.input) },
    ]);
  }
  emit('message_delta', {
    delta: { stop_reason: toolCalls.length ? 'tool_use' : 'end_turn', stop_sequence: null },
    usage: { output_tokens: outputTokens },
  });
  emit('message_stop');
  return stream;
}

export function createTextSSE(text: string): string {
  return mockMessageStream({ messageId: `msg_${Date.now()}`, textChunks: [text] });
}
