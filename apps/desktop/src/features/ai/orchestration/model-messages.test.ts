import { describe, expect, it } from 'vitest';

import { encodeAgentActivityMessage } from '../agent-activity-message';
import type { ChatMessage } from './chat-types';
import { convertToModelMessages } from './model-messages';

function msg(overrides: Partial<ChatMessage> & { role: ChatMessage['role'] }): ChatMessage {
  return { id: `msg-${Math.random()}`, content: '', createdAt: Date.now(), ...overrides };
}

describe('convertToModelMessages', () => {
  it('converts plain user messages', () => {
    const result = convertToModelMessages([msg({ role: 'user', content: 'hello' })]);
    expect(result).toEqual([{ role: 'user', content: 'hello' }]);
  });

  it('converts plain assistant messages (no tool calls following)', () => {
    const result = convertToModelMessages([
      msg({ role: 'user', content: 'hi' }),
      msg({ role: 'assistant', content: 'hello back' }),
    ]);
    expect(result).toHaveLength(2);
    expect(result[1]).toEqual({ role: 'assistant', content: 'hello back' });
  });

  it('skips persisted activity rows when building model context', () => {
    const result = convertToModelMessages([
      msg({ role: 'user', content: 'hi' }),
      msg({
        role: 'activity',
        content: encodeAgentActivityMessage({
          transport: 'codex-sdk',
          sequence: 0,
          receivedAt: '2026-06-02T00:00:00.000Z',
          providerEventType: 'item.completed',
          providerItemType: 'command_execution',
          raw: {},
          display: {
            kind: 'command',
            title: 'Ran command',
            status: 'completed',
            text: 'pwd',
          },
          versions: { sdkVersion: null, cliVersion: null },
        }),
      }),
      msg({ role: 'assistant', content: 'hello back' }),
    ]);

    expect(result).toEqual([
      { role: 'user', content: 'hi' },
      { role: 'assistant', content: 'hello back' },
    ]);
  });

  it('pairs assistant + tool messages into tool-call and tool-result parts', () => {
    const result = convertToModelMessages([
      msg({ role: 'user', content: 'list files' }),
      msg({ role: 'assistant', content: 'Let me check.' }),
      msg({
        role: 'tool',
        toolCallId: 'tc-1',
        toolName: 'list_files',
        content: JSON.stringify({ input: { path: '.' }, output: { entries: ['a.gb'] } }),
      }),
    ]);

    expect(result).toHaveLength(3);

    const assistantMsg = result[1] as any;
    expect(assistantMsg.role).toBe('assistant');
    expect(assistantMsg.content).toHaveLength(2);
    expect(assistantMsg.content[0]).toEqual({ type: 'text', text: 'Let me check.' });
    expect(assistantMsg.content[1]).toMatchObject({
      type: 'tool-call',
      toolCallId: 'tc-1',
      toolName: 'list_files',
      input: { path: '.' },
    });

    const toolMsg = result[2] as any;
    expect(toolMsg.role).toBe('tool');
    expect(toolMsg.content).toHaveLength(1);
    expect(toolMsg.content[0]).toMatchObject({
      type: 'tool-result',
      toolCallId: 'tc-1',
      toolName: 'list_files',
      output: { type: 'json', value: { entries: ['a.gb'] } },
    });
  });

  it('handles assistant with empty content + tool calls (no text part)', () => {
    const result = convertToModelMessages([
      msg({ role: 'user', content: 'do it' }),
      msg({ role: 'assistant', content: '' }),
      msg({
        role: 'tool',
        toolCallId: 'tc-2',
        toolName: 'read_file',
        content: JSON.stringify({ input: { path: 'x.gb' }, output: { data: '...' } }),
      }),
    ]);

    const assistantMsg = result[1] as any;
    expect(assistantMsg.content).toHaveLength(1);
    expect(assistantMsg.content[0].type).toBe('tool-call');
  });

  it('handles orphaned tool messages (no preceding assistant)', () => {
    const result = convertToModelMessages([
      msg({ role: 'user', content: 'go' }),
      msg({
        role: 'tool',
        toolCallId: 'tc-3',
        toolName: 'get_workspace',
        content: JSON.stringify({ input: {}, output: { panels: [] } }),
      }),
    ]);

    expect(result).toHaveLength(3);
    const syntheticAssistant = result[1] as any;
    expect(syntheticAssistant.role).toBe('assistant');
    expect(syntheticAssistant.content[0]).toMatchObject({
      type: 'tool-call',
      toolCallId: 'tc-3',
      toolName: 'get_workspace',
    });

    const toolResult = result[2] as any;
    expect(toolResult.role).toBe('tool');
    expect(toolResult.content[0]).toMatchObject({
      type: 'tool-result',
      toolCallId: 'tc-3',
      output: { type: 'json', value: { panels: [] } },
    });
  });

  it('emits fallback for tool messages with invalid JSON content (M11)', () => {
    const result = convertToModelMessages([
      msg({ role: 'user', content: 'go' }),
      msg({ role: 'assistant', content: 'trying' }),
      msg({
        role: 'tool',
        toolCallId: 'tc-4',
        toolName: 'list_files',
        content: 'NOT VALID JSON',
      }),
    ]);

    expect(result).toHaveLength(3);
    const assistantMsg = result[1] as any;
    expect(assistantMsg.content).toHaveLength(2);
    expect(assistantMsg.content[0]).toEqual({ type: 'text', text: 'trying' });
    expect(assistantMsg.content[1]).toMatchObject({ type: 'tool-call', toolCallId: 'tc-4' });
  });

  it('skips orphaned tool messages with invalid JSON content', () => {
    const result = convertToModelMessages([
      msg({
        role: 'tool',
        toolCallId: 'tc-5',
        toolName: 'list_files',
        content: 'NOT JSON',
      }),
    ]);
    expect(result).toEqual([]);
  });

  it('skips tool messages missing toolCallId or toolName', () => {
    const result = convertToModelMessages([
      msg({ role: 'assistant', content: 'check' }),
      msg({ role: 'tool', content: JSON.stringify({ input: {}, output: {} }) }),
    ]);
    expect(result).toHaveLength(1);
    expect(result[0]).toEqual({ role: 'assistant', content: [{ type: 'text', text: 'check' }] });
  });

  it('handles multiple consecutive tool messages after one assistant', () => {
    const result = convertToModelMessages([
      msg({ role: 'assistant', content: '' }),
      msg({
        role: 'tool',
        toolCallId: 'tc-a',
        toolName: 'list_files',
        content: JSON.stringify({ input: {}, output: ['a'] }),
      }),
      msg({
        role: 'tool',
        toolCallId: 'tc-b',
        toolName: 'read_file',
        content: JSON.stringify({ input: { path: 'x' }, output: 'data' }),
      }),
    ]);

    const assistantMsg = result[0] as any;
    expect(assistantMsg.content).toHaveLength(2);
    expect(assistantMsg.content[0].toolName).toBe('list_files');
    expect(assistantMsg.content[1].toolName).toBe('read_file');

    const toolMsg = result[1] as any;
    expect(toolMsg.content).toHaveLength(2);
  });

  it('uses empty object for missing input field', () => {
    const result = convertToModelMessages([
      msg({ role: 'assistant', content: '' }),
      msg({
        role: 'tool',
        toolCallId: 'tc-x',
        toolName: 'get_workspace',
        content: JSON.stringify({ output: { panels: [] } }),
      }),
    ]);

    const assistantMsg = result[0] as any;
    expect(assistantMsg.content[0].input).toEqual({});
  });

  it('wraps tool output as discriminated union for AI SDK schema compliance', () => {
    const result1 = convertToModelMessages([
      msg({ role: 'assistant', content: '' }),
      msg({
        role: 'tool',
        toolCallId: 'tc-wrap-1',
        toolName: 'create_reference',
        content: JSON.stringify({ input: {}, output: { referenceId: 'ref-123' } }),
      }),
    ]);
    const toolMsg1 = result1[1] as any;
    expect(toolMsg1.content[0].output).toEqual({
      type: 'json',
      value: { referenceId: 'ref-123' },
    });

    const result2 = convertToModelMessages([
      msg({ role: 'assistant', content: '' }),
      msg({
        role: 'tool',
        toolCallId: 'tc-wrap-2',
        toolName: 'read_file',
        content: JSON.stringify({ input: {}, output: 'file contents here' }),
      }),
    ]);
    const toolMsg2 = result2[1] as any;
    expect(toolMsg2.content[0].output).toEqual({
      type: 'text',
      value: 'file contents here',
    });

    const result3 = convertToModelMessages([
      msg({ role: 'assistant', content: '' }),
      msg({
        role: 'tool',
        toolCallId: 'tc-wrap-3',
        toolName: 'run_action',
        content: JSON.stringify({ input: {} }),
      }),
    ]);
    const toolMsg3 = result3[1] as any;
    expect(toolMsg3.content[0].output).toEqual({
      type: 'text',
      value: '',
    });

    const result4 = convertToModelMessages([
      msg({ role: 'assistant', content: '' }),
      msg({
        role: 'tool',
        toolCallId: 'tc-wrap-4',
        toolName: 'do_thing',
        content: JSON.stringify({ input: {}, output: {} }),
      }),
    ]);
    const toolMsg4 = result4[1] as any;
    expect(toolMsg4.content[0].output).toEqual({
      type: 'json',
      value: {},
    });
  });
});

describe('convertToModelMessages — M11 fallback', () => {
  it('produces fallback tool-call/result pair for unparseable tool JSON after assistant', () => {
    const result = convertToModelMessages([
      msg({ role: 'user', content: 'go' }),
      msg({ role: 'assistant', content: 'working on it' }),
      msg({
        role: 'tool',
        toolCallId: 'tc-bad',
        toolName: 'list_files',
        content: 'INVALID JSON HERE',
      }),
    ]);

    expect(result.length).toBeGreaterThanOrEqual(3);
    const assistantMsg = result[1] as any;
    expect(assistantMsg.role).toBe('assistant');
    const toolCallPart = assistantMsg.content.find((p: any) => p.type === 'tool-call');
    expect(toolCallPart).toBeTruthy();
    expect(toolCallPart.toolCallId).toBe('tc-bad');

    const toolMsg = result[2] as any;
    expect(toolMsg.role).toBe('tool');
    const toolResultPart = toolMsg.content.find((p: any) => p.type === 'tool-result');
    expect(toolResultPart).toBeTruthy();
    expect(toolResultPart.toolCallId).toBe('tc-bad');
  });
});
