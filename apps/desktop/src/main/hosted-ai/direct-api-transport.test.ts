import {
  HOSTED_TOOL_DISCOVERY_NAME,
  hostedResponsesFunctionWireName,
  type HostedStreamEvent,
} from '@waypoint/hosted-ai-contract';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const sdkMocks = vi.hoisted(() => ({
  createAnthropic: vi.fn(() => (modelId: string) => ({ modelId, provider: 'anthropic' })),
  createOpenAI: vi.fn(() => (modelId: string) => ({ modelId, provider: 'openai' })),
}));

vi.mock('electron', () => ({
  app: {
    isPackaged: false,
    getPath: () => '/tmp/direct-api-test',
  },
  safeStorage: {
    isEncryptionAvailable: () => false,
    decryptString: () => '',
    encryptString: () => Buffer.alloc(0),
  },
}));

vi.mock('@ai-sdk/anthropic', () => ({
  createAnthropic: sdkMocks.createAnthropic,
}));

vi.mock('@ai-sdk/openai', () => ({
  createOpenAI: sdkMocks.createOpenAI,
}));

import { createTestDb } from '../__tests__/test-db';
import { CUSTOM_PROVIDERS_SETTING_KEY, type ProviderMeta } from '../../shared/ai-providers';
import { KEYRING_SERVICE } from '../../shared/keyring-service';
import { createDirectApiTransport } from './direct-api-transport';
import {
  createHostedGatewayTransport,
  NativeRunnerStepError,
  type NativeRunnerStepEvent,
} from './model-step-transport';

const DISCOVERY_WIRE_NAME = hostedResponsesFunctionWireName(HOSTED_TOOL_DISCOVERY_NAME);

async function collectEvents(
  iterable: AsyncIterable<NativeRunnerStepEvent>
): Promise<NativeRunnerStepEvent[]> {
  const events: NativeRunnerStepEvent[] = [];
  for await (const event of iterable) {
    events.push(event);
  }
  return events;
}

function fakeStreamText(parts: readonly Record<string, unknown>[]) {
  return vi.fn(() => ({
    fullStream: (async function* () {
      for (const part of parts) {
        yield part;
      }
    })(),
  })) as unknown as typeof import('ai').streamText;
}

describe('createDirectApiTransport', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('translates Responses step inputs, skips gateway reasoning items, converts tools without execute, and streams monotonic events', async () => {
    const streamTextFn = fakeStreamText([
      { type: 'start' },
      { type: 'text-delta', id: 't1', text: 'Inspecting ' },
      { type: 'text-delta', id: 't1', text: 'pUC19.' },
      {
        type: 'tool-call',
        toolCallId: 'call-read-2',
        toolName: 'Read',
        input: { file_path: 'pUC19.gb' },
      },
      {
        type: 'tool-call',
        toolCallId: 'call-discover',
        toolName: DISCOVERY_WIRE_NAME,
        input: { query: 'get_sequence', limit: 4 },
      },
      {
        type: 'tool-call',
        toolCallId: 'call-ask',
        toolName: 'request_user_input',
        input: { questions: [] },
      },
      {
        type: 'finish',
        finishReason: 'tool-calls',
        rawFinishReason: 'tool_use',
        totalUsage: {
          inputTokens: 120,
          outputTokens: 45,
          totalTokens: 165,
          inputTokenDetails: {
            noCacheTokens: 100,
            cacheReadTokens: 20,
            cacheWriteTokens: 0,
          },
          outputTokenDetails: {
            textTokens: 35,
            reasoningTokens: 10,
          },
        },
      },
    ]);

    const readCredential = vi.fn().mockResolvedValue('sk-ant-real-key-12345');
    const transport = createDirectApiTransport({
      provider: 'anthropic',
      model: 'claude-sonnet-4-6',
      readCredential,
      readSetting: () => null,
      streamTextFn,
      isPackaged: false,
      env: {},
    });

    const events = await collectEvents(
      transport.step({
        instructions: 'Follow workspace safety rules.',
        input: [
          {
            type: 'message',
            role: 'user',
            content: [{ type: 'input_text', text: '<wp-conversation>Earlier</wp-conversation>' }],
          },
          {
            type: 'message',
            role: 'user',
            content: [{ type: 'input_text', text: 'Read pUC19.gb' }],
          },
          {
            type: 'reasoning',
            id: 'rs_1',
            summary: [{ type: 'summary_text', text: 'hidden gateway reasoning' }],
            encrypted_content: 'enc_blob',
          },
          {
            type: 'message',
            role: 'assistant',
            content: [{ type: 'output_text', text: 'Let me read that.' }],
          },
          {
            type: 'function_call',
            call_id: 'call-read-1',
            name: 'Read',
            arguments: JSON.stringify({ file_path: 'notes.txt' }),
          },
          {
            type: 'function_call_output',
            call_id: 'call-read-1',
            output: JSON.stringify({ content: 'LOCUS pUC19' }),
          },
        ],
        tools: [
          {
            type: 'function',
            name: 'Read',
            description: 'Read a file.',
            strict: false,
            parameters: {
              type: 'object',
              properties: { file_path: { type: 'string' } },
              required: ['file_path'],
            },
          },
        ],
        toolChoice: { type: 'auto' },
      })
    );

    expect(readCredential).toHaveBeenCalledWith(KEYRING_SERVICE, 'anthropic_api_key');
    expect(sdkMocks.createAnthropic).toHaveBeenCalledWith({
      apiKey: 'sk-ant-real-key-12345',
      fetch: globalThis.fetch,
    });
    expect(sdkMocks.createAnthropic).not.toHaveBeenCalledWith(
      expect.objectContaining({
        headers: expect.objectContaining({
          'anthropic-dangerous-direct-browser-access': 'true',
        }),
      })
    );

    const callArg = vi.mocked(streamTextFn).mock.calls[0]?.[0] as Record<string, unknown>;
    expect(callArg.system).toBe('Follow workspace safety rules.');
    expect(callArg.toolChoice).toBe('auto');
    expect(callArg.messages).toEqual([
      { role: 'user', content: '<wp-conversation>Earlier</wp-conversation>' },
      { role: 'user', content: 'Read pUC19.gb' },
      {
        role: 'assistant',
        content: [
          { type: 'text', text: 'Let me read that.' },
          {
            type: 'tool-call',
            toolCallId: 'call-read-1',
            toolName: 'Read',
            input: { file_path: 'notes.txt' },
          },
        ],
      },
      {
        role: 'tool',
        content: [
          {
            type: 'tool-result',
            toolCallId: 'call-read-1',
            toolName: 'Read',
            output: { type: 'json', value: { content: 'LOCUS pUC19' } },
          },
        ],
      },
    ]);

    const tools = callArg.tools as Record<string, Record<string, unknown>>;
    expect(Object.keys(tools)).toEqual(['Read']);
    expect(tools.Read?.execute).toBeUndefined();
    expect(tools.Read?.description).toBe('Read a file.');

    expect(events).toEqual([
      { event: 'accepted', seq: 0 },
      { event: 'text_delta', seq: 1, delta: 'Inspecting ' },
      { event: 'text_delta', seq: 2, delta: 'pUC19.' },
      {
        event: 'tool_call',
        seq: 3,
        toolCallId: 'call-read-2',
        name: 'Read',
        input: { file_path: 'pUC19.gb' },
      },
      {
        event: 'child_tool_call',
        seq: 4,
        toolCallId: 'call-discover',
        name: DISCOVERY_WIRE_NAME,
        input: { query: 'get_sequence', limit: 4 },
      },
      {
        event: 'child_tool_call',
        seq: 5,
        toolCallId: 'call-ask',
        name: 'request_user_input',
        input: { questions: [] },
      },
      {
        event: 'finish',
        seq: 6,
        outcome: 'completed',
        usage: {
          status: 'reported',
          inputTokens: 120,
          outputTokens: 45,
          cacheReadTokens: 20,
          cacheWriteTokens: 0,
          reasoningTokens: 10,
        },
        finishReason: { unified: 'tool-calls', raw: 'tool_use' },
      },
    ]);
  });

  it('preserves HTTP status code and provider message from error stream chunks and nested retry errors', async () => {
    const authErrorStream = fakeStreamText([
      {
        type: 'error',
        error: Object.assign(new Error(''), {
          statusCode: 401,
          responseBody: JSON.stringify({ error: { message: 'Invalid API key provided.' } }),
        }),
      },
    ]);
    const transportA = createDirectApiTransport({
      provider: 'openai',
      model: 'gpt-4o',
      readCredential: vi.fn().mockResolvedValue('sk-openai-valid-key'),
      readSetting: () => null,
      streamTextFn: authErrorStream,
    });
    const eventsA = await collectEvents(
      transportA.step({
        input: [{ type: 'message', role: 'user', content: [{ type: 'input_text', text: 'Hi' }] }],
      })
    );
    expect(eventsA).toEqual([
      { event: 'accepted', seq: 0 },
      {
        event: 'error',
        seq: 1,
        code: 'provider_error',
        message: 'HTTP 401: Invalid API key provided.',
        httpStatusCode: 401,
      },
    ]);

    const rateLimitStream = vi.fn(() => {
      throw Object.assign(new Error('Failed after 3 attempts.'), {
        lastError: Object.assign(new Error('Rate limit reached'), {
          statusCode: 429,
          responseBody: JSON.stringify({ error: 'Rate limit exceeded for requests' }),
        }),
      });
    }) as unknown as typeof import('ai').streamText;
    const transportB = createDirectApiTransport({
      provider: 'openai',
      model: 'gpt-4o',
      readCredential: vi.fn().mockResolvedValue('sk-openai-valid-key'),
      readSetting: () => null,
      streamTextFn: rateLimitStream,
    });
    const eventsB = await collectEvents(
      transportB.step({
        input: [{ type: 'message', role: 'user', content: [{ type: 'input_text', text: 'Hi' }] }],
      })
    );
    expect(eventsB).toEqual([
      { event: 'accepted', seq: 0 },
      {
        event: 'error',
        seq: 1,
        code: 'provider_error',
        message: 'HTTP 429: Rate limit exceeded for requests',
        httpStatusCode: 429,
      },
    ]);
  });

  it('rejects missing API keys and only allows dev env fallback outside production/packaged builds', async () => {
    const missingTransport = createDirectApiTransport({
      provider: 'openai',
      model: 'gpt-4o',
      readCredential: vi.fn().mockResolvedValue(null),
      readSetting: () => null,
      streamTextFn: fakeStreamText([]),
      env: {},
      isPackaged: false,
    });
    await expect(
      collectEvents(
        missingTransport.step({
          input: [{ type: 'message', role: 'user', content: [{ type: 'input_text', text: 'Hi' }] }],
        })
      )
    ).rejects.toMatchObject({
      name: NativeRunnerStepError.name,
      code: 'missing_api_key',
    });

    const prodTransport = createDirectApiTransport({
      provider: 'openai',
      model: 'gpt-4o',
      readCredential: vi.fn().mockResolvedValue(null),
      readSetting: () => null,
      streamTextFn: fakeStreamText([]),
      env: {
        NODE_ENV: 'production',
        VITE_DNAFORGE_ENABLE_DEV_AI_ENV_KEYS: '1',
        WAYPOINT_DEV_OPENAI_API_KEY: 'sk-dev-openai-1234567890',
      },
      isPackaged: false,
    });
    await expect(
      collectEvents(
        prodTransport.step({
          input: [{ type: 'message', role: 'user', content: [{ type: 'input_text', text: 'Hi' }] }],
        })
      )
    ).rejects.toMatchObject({ code: 'missing_api_key' });

    const packagedTransport = createDirectApiTransport({
      provider: 'openai',
      model: 'gpt-4o',
      readCredential: vi.fn().mockResolvedValue(null),
      readSetting: () => null,
      streamTextFn: fakeStreamText([]),
      env: {
        NODE_ENV: 'development',
        VITE_DNAFORGE_ENABLE_DEV_AI_ENV_KEYS: '1',
        WAYPOINT_DEV_OPENAI_API_KEY: 'sk-dev-openai-1234567890',
      },
      isPackaged: true,
    });
    await expect(
      collectEvents(
        packagedTransport.step({
          input: [{ type: 'message', role: 'user', content: [{ type: 'input_text', text: 'Hi' }] }],
        })
      )
    ).rejects.toMatchObject({ code: 'missing_api_key' });

    const devStream = fakeStreamText([
      { type: 'text-delta', id: 't1', text: 'Dev key worked' },
      {
        type: 'finish',
        finishReason: 'stop',
        rawFinishReason: 'stop',
        totalUsage: {
          inputTokens: 10,
          outputTokens: 5,
          totalTokens: 15,
          inputTokenDetails: { noCacheTokens: 10, cacheReadTokens: 0, cacheWriteTokens: 0 },
          outputTokenDetails: { textTokens: 5, reasoningTokens: 0 },
        },
      },
    ]);
    const devTransport = createDirectApiTransport({
      provider: 'openai',
      model: 'gpt-4o',
      readCredential: vi.fn().mockResolvedValue(null),
      readSetting: () => null,
      streamTextFn: devStream,
      env: {
        NODE_ENV: 'development',
        VITE_DNAFORGE_ENABLE_DEV_AI_ENV_KEYS: '1',
        WAYPOINT_DEV_OPENAI_API_KEY: 'sk-dev-openai-1234567890',
      },
      isPackaged: false,
    });
    const devEvents = await collectEvents(
      devTransport.step({
        input: [{ type: 'message', role: 'user', content: [{ type: 'input_text', text: 'Hi' }] }],
      })
    );
    expect(sdkMocks.createOpenAI).toHaveBeenCalledWith({
      apiKey: 'sk-dev-openai-1234567890',
      fetch: globalThis.fetch,
    });
    expect(devEvents.at(-1)).toMatchObject({ event: 'finish', outcome: 'completed' });
  });

  it('resolves custom providers from SQLite settings ai_custom_providers_v1 and reads their keyring account', async () => {
    const db = createTestDb();
    try {
      db.exec(
        'CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT, updated_at INTEGER)'
      );
      db.prepare('INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?)').run(
        CUSTOM_PROVIDERS_SETTING_KEY,
        JSON.stringify([
          {
            id: 'custom:lab-endpoint',
            label: 'Lab Gateway',
            baseUrl: 'https://models.lab.example/v1/',
            defaultModel: 'lab-default-model',
          },
        ]),
        1
      );

      let resolvedMeta: ProviderMeta | null = null;
      const readCredential = vi.fn().mockResolvedValue('lab-secret-key-12345');
      const transport = createDirectApiTransport({
        provider: 'custom:lab-endpoint',
        model: 'lab-chat-v2',
        readCredential,
        readSetting: (key) => {
          const row = db.prepare('SELECT value FROM settings WHERE key = ?').get(key) as
            | { value?: unknown }
            | undefined;
          return typeof row?.value === 'string' ? row.value : null;
        },
        createModel: (meta, apiKey, modelId) => {
          resolvedMeta = meta;
          expect(apiKey).toBe('lab-secret-key-12345');
          expect(modelId).toBe('lab-chat-v2');
          return { modelId: modelId ?? meta.defaultModel } as never;
        },
        streamTextFn: fakeStreamText([
          { type: 'text-delta', id: 't1', text: 'Lab response' },
          {
            type: 'finish',
            finishReason: 'stop',
            rawFinishReason: 'stop',
            totalUsage: {
              inputTokens: 5,
              outputTokens: 3,
              totalTokens: 8,
              inputTokenDetails: { noCacheTokens: 5, cacheReadTokens: 0, cacheWriteTokens: 0 },
              outputTokenDetails: { textTokens: 3, reasoningTokens: 0 },
            },
          },
        ]),
      });

      const events = await collectEvents(
        transport.step({
          input: [
            { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'Ping' }] },
          ],
        })
      );

      expect(resolvedMeta).toMatchObject({
        name: 'custom:lab-endpoint',
        label: 'Lab Gateway',
        modelFactory: {
          adapter: 'openai-compatible',
          baseUrl: 'https://models.lab.example/v1',
        },
      });
      expect(readCredential).toHaveBeenCalledWith(
        KEYRING_SERVICE,
        resolvedMeta!.credential.keyringAccount
      );
      expect(events.map((e) => e.event)).toEqual(['accepted', 'text_delta', 'finish']);
    } finally {
      db.close();
    }
  });

  it('adapts HostedCodexGatewayWorkflow as a strict HostedStreamEvent subtype transport', async () => {
    const gatewayTransport = createHostedGatewayTransport({
      step: async function* (): AsyncIterable<HostedStreamEvent> {
        yield {
          v: 2,
          seq: 0,
          requestId: 'req-1',
          runId: 'run-1',
          turnId: 'turn-1',
          stepSequence: 0,
          event: 'accepted',
          reservationId: '55555555-5555-4555-8555-555555555555',
          tier: 'auto',
          catalogVersion: 'cat-1',
          rateCardVersion: 'rate-1',
          workflowTrace: null,
        };
      },
    });
    expect(gatewayTransport.kind).toBe('hosted-gateway');
    const events = await collectEvents(gatewayTransport.step({ input: [] }));
    expect(events).toHaveLength(1);
    expect(events[0]?.event).toBe('accepted');
  });
});
