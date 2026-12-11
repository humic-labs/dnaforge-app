import { EventEmitter } from 'node:events';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type Database from 'better-sqlite3';
import {
  HOSTED_TOOL_DISCOVERY_NAME,
  hostedResponsesFunctionWireName,
} from '@waypoint/hosted-ai-contract';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  DIRECT_API_TURN_EVENT_CHANNEL,
  type DirectApiTurnEvent,
  type DirectApiTurnResult,
} from '../../shared/direct-api-turn-ipc';
import { createTestDb, insertWorkspaceRow } from '../__tests__/test-db';
import { registerAdmittedProjectRoot } from '../admitted-project-roots';
import { AgentAttachmentStore } from '../agent-capabilities/attachments';
import type { AgentToolsBridgeServer } from '../agent-tools-bridge';
import type { ModelStepTransport, NativeRunnerStepEvent } from '../hosted-ai/model-step-transport';
import type { HostedResponsesStepInput } from '../hosted-codex/hosted-gateway-workflow';
import { ensureSchema } from '../schema';

const DISCOVERY_WIRE_NAME = hostedResponsesFunctionWireName(HOSTED_TOOL_DISCOVERY_NAME);

const state = vi.hoisted(() => ({
  handlers: new Map<string, (event: unknown, ...args: unknown[]) => Promise<unknown>>(),
  rootDir: '',
  userDataDir: '',
  appDataDir: '',
  homeDir: '',
  db: null as Database.Database | null,
  confirmDestructiveFileWithRenderer: vi.fn(),
  requestAgentUserInputWithRenderer: vi.fn(),
}));

vi.mock('electron', () => ({
  app: {
    isPackaged: false,
    getPath: (name: string) => {
      if (name === 'userData') return state.userDataDir;
      if (name === 'appData') return state.appDataDir;
      if (name === 'home') return state.homeDir;
      return state.userDataDir;
    },
  },
  ipcMain: {
    handle: (
      channel: string,
      listener: (event: unknown, ...args: unknown[]) => Promise<unknown>
    ) => {
      state.handlers.set(channel, listener);
    },
    removeHandler: (channel: string) => {
      state.handlers.delete(channel);
    },
  },
  BrowserWindow: {
    fromWebContents: () => null,
  },
  shell: {
    trashItem: vi.fn().mockResolvedValue(undefined),
  },
}));

vi.mock('./database', () => ({
  getDb: () => {
    if (!state.db) throw new Error('Test DB not initialized.');
    return state.db;
  },
}));

vi.mock('../agent-confirm', () => ({
  confirmDestructiveFileWithRenderer: state.confirmDestructiveFileWithRenderer,
  requestAgentUserInputWithRenderer: state.requestAgentUserInputWithRenderer,
}));

vi.mock('../agent-sdk/agent-permission-catalog', async () => {
  const { BUILT_IN_AGENT_PERMISSION_CATALOG } = await import('../../shared/agent-permissions');
  return {
    readAgentPermissionCatalog: vi.fn().mockResolvedValue(BUILT_IN_AGENT_PERMISSION_CATALOG),
  };
});

import { registerDirectApiTurnHandlers, shutdownDirectApiTurnHandlers } from './direct-api-turn';

function fakeSender(id = 1) {
  const emitter = new EventEmitter();
  const sent: Array<{ channel: string; payload: unknown }> = [];
  return {
    id,
    sent,
    isDestroyed: () => false,
    send: (channel: string, payload: unknown) => {
      sent.push({ channel, payload });
    },
    once: emitter.once.bind(emitter),
    emit: emitter.emit.bind(emitter),
  };
}

function finishEvent(
  seq: number,
  unified: 'stop' | 'tool-calls' = 'stop'
): Extract<NativeRunnerStepEvent, { event: 'finish' }> {
  return {
    event: 'finish',
    seq,
    outcome: 'completed',
    usage: {
      status: 'reported',
      inputTokens: 30,
      outputTokens: 15,
      cacheReadTokens: null,
      cacheWriteTokens: null,
      reasoningTokens: null,
    },
    finishReason: { unified, raw: unified },
  };
}

describe('registerDirectApiTurnHandlers', () => {
  let workspaceDir = '';

  beforeAll(() => {
    state.rootDir = realpathSync(mkdtempSync(join(tmpdir(), 'direct-api-ipc-root-')));
    state.userDataDir = join(state.rootDir, 'userData');
    state.appDataDir = join(state.rootDir, 'appData');
    state.homeDir = join(state.rootDir, 'home');
    mkdirSync(state.userDataDir, { recursive: true });
    mkdirSync(state.appDataDir, { recursive: true });
    mkdirSync(state.homeDir, { recursive: true });
  });

  afterAll(() => {
    if (state.rootDir) rmSync(state.rootDir, { recursive: true, force: true });
    state.rootDir = '';
    state.userDataDir = '';
    state.appDataDir = '';
    state.homeDir = '';
  });

  beforeEach(() => {
    state.handlers.clear();
    state.confirmDestructiveFileWithRenderer.mockReset().mockResolvedValue('once');
    state.requestAgentUserInputWithRenderer.mockReset();
    workspaceDir = realpathSync(mkdtempSync(join(tmpdir(), 'direct-api-ipc-workspace-')));
    state.db = createTestDb();
    ensureSchema(state.db, state.db.name);
    insertWorkspaceRow(state.db, 'Test Workspace', workspaceDir, 1);
    registerAdmittedProjectRoot(workspaceDir);
  });

  afterEach(async () => {
    await shutdownDirectApiTurnHandlers();
    state.db?.close();
    state.db = null;
    if (workspaceDir) rmSync(workspaceDir, { recursive: true, force: true });
    workspaceDir = '';
  });

  it('runs native Read, discovered renderer tool, request_user_input, and hydrates backend attachments', async () => {
    writeFileSync(join(workspaceDir, 'sample.txt'), 'ATGCTAGCTA\n', 'utf8');
    const attachmentSource = join(workspaceDir, 'notes.fasta');
    writeFileSync(attachmentSource, '>seq1\nATGC\n', 'utf8');
    const attachmentStore = new AgentAttachmentStore({
      rootDir: join(state.userDataDir, 'agent-attachments'),
    });
    const attachment = await attachmentStore.capture(attachmentSource);

    state.requestAgentUserInputWithRenderer.mockResolvedValue({
      outcome: 'submitted',
      answers: {
        choice: { selectedOptionIds: ['option-0'], text: '' },
      },
    });

    const bridgeCallTool = vi.fn().mockResolvedValue({
      ok: true,
      result: { files: ['sample.txt'] },
      audit_id: 'audit-list-files',
    });
    const seenSteps: HostedResponsesStepInput[] = [];
    let stepIndex = 0;

    const transport: ModelStepTransport = {
      kind: 'direct-api',
      async *step(request) {
        const current = stepIndex++;
        seenSteps.push(request);
        yield { event: 'accepted', seq: 0 };
        if (current === 0) {
          yield {
            event: 'tool_call',
            seq: 1,
            toolCallId: 'call-read',
            name: 'Read',
            input: { file_path: 'sample.txt' },
          };
          yield {
            event: 'child_tool_call',
            seq: 2,
            toolCallId: 'call-discover',
            name: DISCOVERY_WIRE_NAME,
            input: { query: 'list_files', limit: 4 },
          };
          yield {
            event: 'child_tool_call',
            seq: 3,
            toolCallId: 'call-ask',
            name: 'request_user_input',
            input: {
              questions: [
                {
                  id: 'choice',
                  header: 'Action',
                  question: 'Which format?',
                  options: [
                    { label: 'FASTA (Recommended)', description: 'Plain FASTA output.' },
                    { label: 'GenBank', description: 'Annotated GenBank output.' },
                  ],
                },
              ],
            },
          };
          yield finishEvent(4, 'tool-calls');
          return;
        }
        if (current === 1) {
          yield {
            event: 'tool_call',
            seq: 1,
            toolCallId: 'call-list',
            name: 'list_files',
            input: {},
          };
          yield finishEvent(2, 'tool-calls');
          return;
        }
        yield { event: 'text_delta', seq: 1, delta: 'Read sample and listed files.' };
        yield finishEvent(2, 'stop');
      },
    };

    registerDirectApiTurnHandlers({
      getAgentToolsBridge: () =>
        ({ callTool: bridgeCallTool }) as unknown as AgentToolsBridgeServer,
      createTransport: () => transport,
      resolveAttachmentText: (attachments) => attachmentStore.projectText(attachments),
    });

    const sender = fakeSender(1);
    const startTurn = state.handlers.get('directApiTurn:startTurn')!;
    const result = (await startTurn(
      { sender },
      {
        workflowId: 'conv-1',
        runId: 'turn-1',
        turnId: 'turn-1',
        provider: 'anthropic',
        model: 'claude-sonnet-4-6',
        developerInstructions: 'Inspect workspace files.',
        userMessage: 'Inspect sample.txt and list files.',
        priorConversationContext: null,
        workspacePath: workspaceDir,
        attachments: [attachment],
      }
    )) as DirectApiTurnResult;

    expect(result).toEqual({
      ok: true,
      outcome: 'completed',
      text: 'Read sample and listed files.',
    });

    const initialInput = seenSteps[0]!.input as Array<{ content: Array<{ text: string }> }>;
    expect(initialInput[0]!.content[0]!.text).toContain('Inspect sample.txt and list files.');
    expect(initialInput[0]!.content[0]!.text).toContain('name="notes.fasta"');
    expect(initialInput[0]!.content[0]!.text).toContain('&gt;seq1\nATGC');

    expect(bridgeCallTool).toHaveBeenCalledWith(
      expect.objectContaining({
        turnId: 'turn-1',
        toolName: 'list_files',
        boundWorkspaceId: `folder:${JSON.stringify(workspaceDir)}`,
        projectScope: { kind: 'project-roots', roots: [workspaceDir] },
      })
    );
    expect(state.requestAgentUserInputWithRenderer).toHaveBeenCalledOnce();

    const step1Input = seenSteps[1]!.input as Array<Record<string, unknown>>;
    expect(step1Input).toContainEqual(
      expect.objectContaining({
        type: 'function_call_output',
        call_id: 'call-read',
        output: expect.stringContaining('ATGCTAGCTA'),
      })
    );
    expect(step1Input).toContainEqual({
      type: 'function_call_output',
      call_id: 'call-ask',
      output: JSON.stringify({ answers: { choice: { answers: ['FASTA (Recommended)'] } } }),
    });

    const events = sender.sent
      .filter((entry) => entry.channel === DIRECT_API_TURN_EVENT_CHANNEL)
      .map((entry) => entry.payload as DirectApiTurnEvent);
    expect(events).toEqual([
      expect.objectContaining({ kind: 'tool_completed', toolName: 'Read', isError: false }),
      expect.objectContaining({ kind: 'tool_completed', toolName: 'list_files', isError: false }),
      {
        workflowId: 'conv-1',
        runId: 'turn-1',
        turnId: 'turn-1',
        kind: 'text_delta',
        delta: 'Read sample and listed files.',
      },
    ]);
  });

  it('enforces approval and decline for mutating native Write tool', async () => {
    const runWriteScenario = async (choice: 'once' | 'deny', filename: string) => {
      state.confirmDestructiveFileWithRenderer.mockReset().mockResolvedValue(choice);
      let stepIndex = 0;
      const seenSteps: HostedResponsesStepInput[] = [];

      const transport: ModelStepTransport = {
        kind: 'direct-api',
        async *step(request) {
          const current = stepIndex++;
          seenSteps.push(request);
          yield { event: 'accepted', seq: 0 };
          if (current === 0) {
            yield {
              event: 'tool_call',
              seq: 1,
              toolCallId: `call-write-${choice}`,
              name: 'Write',
              input: { file_path: filename, content: 'written content' },
            };
            yield finishEvent(2, 'tool-calls');
            return;
          }
          yield { event: 'text_delta', seq: 1, delta: `Outcome:${choice}` };
          yield finishEvent(2, 'stop');
        },
      };

      registerDirectApiTurnHandlers({
        getAgentToolsBridge: () => ({ callTool: vi.fn() }) as unknown as AgentToolsBridgeServer,
        createTransport: () => transport,
      });

      const sender = fakeSender(choice === 'once' ? 10 : 11);
      const startTurn = state.handlers.get('directApiTurn:startTurn')!;
      const result = (await startTurn(
        { sender },
        {
          workflowId: `wf-${choice}`,
          runId: `run-${choice}`,
          turnId: `turn-${choice}`,
          provider: 'openai',
          model: 'gpt-4o',
          developerInstructions: 'Write requested file.',
          userMessage: `Write ${filename}`,
          priorConversationContext: null,
          workspacePath: workspaceDir,
        }
      )) as DirectApiTurnResult;
      return { result, seenSteps };
    };

    const approved = await runWriteScenario('once', 'approved.txt');
    expect(approved.result).toEqual({ ok: true, outcome: 'completed', text: 'Outcome:once' });
    expect(state.confirmDestructiveFileWithRenderer).toHaveBeenCalledOnce();
    expect(readFileSync(join(workspaceDir, 'approved.txt'), 'utf8')).toBe('written content');

    const declined = await runWriteScenario('deny', 'declined.txt');
    expect(declined.result).toEqual({ ok: true, outcome: 'completed', text: 'Outcome:deny' });
    expect(state.confirmDestructiveFileWithRenderer).toHaveBeenCalledOnce();
    expect(() => readFileSync(join(workspaceDir, 'declined.txt'), 'utf8')).toThrow();
    const declinedOutputs = declined.seenSteps[1]!.input as Array<Record<string, unknown>>;
    expect(declinedOutputs).toContainEqual({
      type: 'function_call_output',
      call_id: 'call-write-deny',
      output: JSON.stringify({ error: 'declined' }),
    });
  });

  it('stops an active turn via directApiTurn:stopTurn, preserves provider HTTP errors, and rejects apiKey fields', async () => {
    let resolveStarted!: () => void;
    const started = new Promise<void>((resolve) => {
      resolveStarted = resolve;
    });

    const slowTransport: ModelStepTransport = {
      kind: 'direct-api',
      async *step(_request, signal) {
        yield { event: 'accepted', seq: 0 };
        yield { event: 'text_delta', seq: 1, delta: 'Partial before stop' };
        resolveStarted();
        await new Promise<void>((resolve) => {
          if (signal?.aborted) {
            resolve();
            return;
          }
          signal?.addEventListener('abort', () => resolve(), { once: true });
        });
      },
    };

    registerDirectApiTurnHandlers({
      getAgentToolsBridge: () => ({ callTool: vi.fn() }) as unknown as AgentToolsBridgeServer,
      createTransport: () => slowTransport,
    });

    const sender = fakeSender(20);
    const startTurn = state.handlers.get('directApiTurn:startTurn')!;
    const stopTurn = state.handlers.get('directApiTurn:stopTurn')!;

    await expect(
      startTurn(
        { sender },
        {
          workflowId: 'wf-bad',
          runId: 'run-bad',
          turnId: 'turn-bad',
          provider: 'anthropic',
          model: 'claude-sonnet-4-6',
          developerInstructions: 'Test',
          userMessage: 'Hi',
          priorConversationContext: null,
          workspacePath: null,
          apiKey: 'sk-must-be-rejected',
        }
      )
    ).resolves.toMatchObject({ ok: false, code: 'invalid_request' });

    const pendingTurn = startTurn(
      { sender },
      {
        workflowId: 'wf-stop',
        runId: 'run-stop',
        turnId: 'turn-stop',
        provider: 'anthropic',
        model: 'claude-sonnet-4-6',
        developerInstructions: 'Stream slowly.',
        userMessage: 'Go',
        priorConversationContext: null,
        workspacePath: null,
      }
    ) as Promise<DirectApiTurnResult>;

    await started;
    await expect(
      stopTurn({ sender }, { workflowId: 'wf-stop', runId: 'run-stop', turnId: 'turn-stop' })
    ).resolves.toEqual({ ok: true });

    await expect(pendingTurn).resolves.toEqual({
      ok: true,
      outcome: 'stopped',
      text: 'Partial before stop',
    });

    const errorTransport: ModelStepTransport = {
      kind: 'direct-api',
      async *step() {
        yield { event: 'accepted', seq: 0 };
        yield {
          event: 'error',
          seq: 1,
          code: 'provider_error',
          message: 'HTTP 429: Rate limit exceeded',
          httpStatusCode: 429,
        };
      },
    };
    registerDirectApiTurnHandlers({
      getAgentToolsBridge: () => ({ callTool: vi.fn() }) as unknown as AgentToolsBridgeServer,
      createTransport: () => errorTransport,
    });

    const errorResult = await state.handlers.get('directApiTurn:startTurn')!(
      { sender },
      {
        workflowId: 'wf-err',
        runId: 'run-err',
        turnId: 'turn-err',
        provider: 'anthropic',
        model: 'claude-sonnet-4-6',
        developerInstructions: 'Answer.',
        userMessage: 'Hello',
        priorConversationContext: null,
        workspacePath: null,
      }
    );
    expect(errorResult).toEqual({
      ok: false,
      code: 'provider_error',
      message: 'HTTP 429: Rate limit exceeded',
      statusCode: 429,
    });
  });
});
