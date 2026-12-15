type ToolCall = { name: string; input: Record<string, unknown> };

export function mockMessageStream(
  messageId: string,
  text: string | undefined,
  toolCalls: readonly ToolCall[],
  toolId = (index: number) => `toolu_${index}_${Date.now()}`
): string {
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
      model: 'claude-sonnet-4-20250514',
      stop_reason: null,
      stop_sequence: null,
      usage: { input_tokens: 100, output_tokens: 1 },
    },
  });
  let index = 0;
  function block(content_block: Record<string, unknown>, delta: Record<string, unknown>) {
    emit('content_block_start', { index, content_block });
    emit('content_block_delta', { index, delta });
    emit('content_block_stop', { index });
    index++;
  }
  if (text !== undefined) block({ type: 'text', text: '' }, { type: 'text_delta', text });
  for (const call of toolCalls) {
    block(
      { type: 'tool_use', id: toolId(index), name: call.name, input: {} },
      { type: 'input_json_delta', partial_json: JSON.stringify(call.input) }
    );
  }
  emit('message_delta', {
    delta: { stop_reason: toolCalls.length ? 'tool_use' : 'end_turn', stop_sequence: null },
    usage: { output_tokens: 50 },
  });
  emit('message_stop');
  return stream;
}

export function createTextSSE(text: string): string {
  return mockMessageStream(`msg_${Date.now()}`, text, []);
}
