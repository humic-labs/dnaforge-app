import { generateText, jsonSchema, tool } from 'ai';
import { expect, it, vi } from 'vitest';
import { createModelFromProviderMeta, PROVIDERS } from './ai-providers';

it('sends nested tuples to xAI using ordered prefix items', async () => {
  const request = vi.fn<typeof fetch>().mockResolvedValue(
    Response.json({
      id: 'result',
      created: 1,
      model: 'grok-4.3',
      choices: [{ index: 0, message: { role: 'assistant', content: 'ok' }, finish_reason: 'stop' }],
    })
  );
  vi.stubGlobal('fetch', request);
  try {
    const pair = [{ type: 'string' }, { type: 'number' }] as const;
    const input = {
      type: 'object' as const,
      properties: {
        marker: {
          anyOf: [
            { type: 'array' as const, items: [...pair], minItems: 2, additionalItems: false },
          ],
        },
      },
    };
    const original = structuredClone(input);
    const model = createModelFromProviderMeta(
      PROVIDERS.find(({ name }) => name === 'xai')!,
      'test'
    );
    await generateText({
      model,
      prompt: 'Hello',
      maxRetries: 0,
      tools: { mark: tool({ inputSchema: jsonSchema(input) }) },
    });
    const body = JSON.parse(String(request.mock.calls[0][1]?.body));
    expect(body.tools[0].function.parameters.properties.marker.anyOf).toEqual([
      { type: 'array', prefixItems: pair, items: false, minItems: 2 },
    ]);
    expect(input).toEqual(original);
  } finally {
    vi.unstubAllGlobals();
  }
});
