function replay<T>(parts: readonly T[]) {
  return {
    [Symbol.asyncIterator]() {
      const cursor = parts.values();
      return { next: async () => cursor.next() };
    },
  };
}

export function mockTextStream(text: string) {
  const words = text.split(' ').filter(Boolean);
  const chunks = words.map((word, index) => (index === words.length - 1 ? word : word + ' '));
  return {
    fullStream: replay(chunks.map((chunk) => ({ type: 'text-delta', id: 'text-1', text: chunk }))),
    textStream: replay(chunks),
    text: Promise.resolve(text),
    toolCalls: Promise.resolve([]),
    toolResults: Promise.resolve([]),
    steps: Promise.resolve([
      {
        text,
        toolCalls: [],
        toolResults: [],
        finishReason: 'stop',
        response: { messages: [{ role: 'assistant', content: text }] },
      },
    ]),
    finishReason: Promise.resolve('stop' as const),
    usage: Promise.resolve({ promptTokens: 10, completionTokens: 5, totalTokens: 15 }),
    response: Promise.resolve({
      messages: [{ role: 'assistant' as const, content: text }],
    }),
  };
}
