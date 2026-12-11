import {
  HOSTED_CODEX_RESERVED_TOOLS,
  HOSTED_GENERATION_WIRE_VERSION,
  HOSTED_TOOL_DISCOVERY_NAME,
  HOSTED_TOOL_DISPATCH_NAME,
  MAX_HOSTED_WHOLE_REQUEST_BYTES,
  hostedResponsesFunctionWireName,
  type HostedResponsesRequest,
  type HostedStreamEvent,
} from '@waypoint/hosted-ai-contract';
import { describe, expect, it, vi } from 'vitest';

import type {
  HostedAiStreamStartRequest,
  HostedAiToolClaim,
} from '../../shared/hosted-ai-gateway-ipc';
import { createTestDb } from '../__tests__/test-db';
import {
  AgentStateCapsuleStore,
  createAgentStateCapsuleTable,
} from '../hosted-codex/agent-state-capsule';
import {
  buildHostedCodexToolCatalog,
  type HostedCodexTool,
  type HostedCodexToolCatalog,
} from '../hosted-codex/dynamic-tool-catalog';
import {
  createHostedCodexGatewayWorkflow,
  type HostedResponsesStepInput,
} from '../hosted-codex/hosted-gateway-workflow';
import { terminalizeStoppedHostedWorkflow } from '../hosted-codex/interstep-stop';
import {
  HostedCodexStreamFailure,
  type ResponsesRequestSizeTrace,
  type ResponsesTransportTrace,
} from '../hosted-codex/hosted-transport-types';
import { appendHostedCodexTurnJournal } from '../hosted-codex/turn-journal';
import { checkOriginalAssembly } from '../../../../../e2e/electron/helpers/original-assembly-acceptance';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  DEFAULT_HOSTED_RUN_BUDGET,
  encodeBoundedToolOutput,
  HOSTED_REQUEST_USER_INPUT_TOOL_NAME,
  HostedTurnRunner,
  type HostedTurnRunnerEvent,
} from './native-turn-runner';
import { NativeRunnerStepError, type ModelStepTransport } from './model-step-transport';

const RESERVATION_ID = '55555555-5555-4555-8555-555555555555';
const USAGE_EVENT_ID = '66666666-6666-4666-8666-666666666666';
const WORKFLOW_RUN_ID = '33333333-3333-4333-8333-333333333333';
const WORKFLOW_STEP_ID = '44444444-4444-4444-8444-444444444444';
const TOOL_TICKET_ID = '22222222-2222-4222-8222-222222222222';
const CLAIM_ID = '11111111-1111-4111-8111-111111111111';
const DISCOVERY_WIRE_NAME = hostedResponsesFunctionWireName(HOSTED_TOOL_DISCOVERY_NAME);
const DISPATCH_WIRE_NAME = hostedResponsesFunctionWireName(HOSTED_TOOL_DISPATCH_NAME);

function createStore(): AgentStateCapsuleStore {
  const db = createTestDb();
  createAgentStateCapsuleTable(db);
  return new AgentStateCapsuleStore(db);
}

type StreamFixture = HostedStreamEvent extends infer Event
  ? Event extends HostedStreamEvent
    ? Omit<Event, 'v' | 'requestId' | 'runId' | 'turnId' | 'stepSequence' | 'seq'> & {
        seq: number;
      }
    : never
  : never;

function streamEvent(value: StreamFixture, stepSequence = 0): HostedStreamEvent {
  return {
    v: HOSTED_GENERATION_WIRE_VERSION,
    requestId: `request-${stepSequence}`,
    runId: 'run-1',
    turnId: 'turn-1',
    stepSequence,
    ...value,
  } as HostedStreamEvent;
}

function acceptedEvent(seq = 0, stepSequence = 0): HostedStreamEvent {
  return streamEvent(
    {
      seq,
      event: 'accepted',
      reservationId: RESERVATION_ID,
      tier: 'auto',
      catalogVersion: 'catalog-1',
      rateCardVersion: 'rates-1',
      workflowTrace: {
        workflowRunId: WORKFLOW_RUN_ID,
        workflowStepId: WORKFLOW_STEP_ID,
      },
    },
    stepSequence
  );
}

function finishEvent(
  seq: number,
  options: {
    readonly stepSequence?: number;
    readonly unified?: 'stop' | 'tool-calls' | 'length' | 'content-filter' | 'error' | 'other';
    readonly outcome?: 'completed' | 'reconciliation_required';
    readonly inputTokens?: number;
    readonly outputTokens?: number;
    readonly reasoningTokens?: number | null;
  } = {}
): HostedStreamEvent {
  const unified = options.unified ?? 'stop';
  return streamEvent(
    {
      seq,
      event: 'finish',
      reservationId: RESERVATION_ID,
      usageEventId: USAGE_EVENT_ID,
      outcome: options.outcome ?? 'completed',
      usage: {
        status: 'reported',
        inputTokens: options.inputTokens ?? 25,
        outputTokens: options.outputTokens ?? 10,
        cacheReadTokens: null,
        cacheWriteTokens: null,
        reasoningTokens: options.reasoningTokens ?? null,
      },
      finishReason: { unified, raw: unified },
      workflowTrace: {
        workflowRunId: WORKFLOW_RUN_ID,
        workflowStepId: WORKFLOW_STEP_ID,
      },
      researchContributionNotice: null,
    },
    options.stepSequence ?? 0
  );
}

function signedTicket(
  toolName: string,
  callId: string,
  requiresUserApproval = false
): Extract<HostedStreamEvent, { event: 'tool_call' }>['ticket'] {
  const payload = Buffer.from(JSON.stringify({ id: TOOL_TICKET_ID }), 'utf8').toString('base64url');
  return {
    token: `${payload}.signature`,
    expiresAt: '2099-01-01T00:00:00.000Z',
    providerCallId: callId,
    toolName,
    requiresUserApproval,
  };
}

function claimFixture(
  toolName: string,
  overrides: Partial<HostedAiToolClaim> = {}
): HostedAiToolClaim {
  return {
    claimId: CLAIM_ID,
    status: 'claimed',
    toolTicketId: TOOL_TICKET_ID,
    toolName,
    expiresAt: '2099-01-01T00:00:00.000Z',
    version: 1,
    alreadyApplied: false,
    ...overrides,
  };
}

function observationReceipt(callId: string, toolName: string) {
  return {
    ok: true as const,
    receipt: {
      ticketId: TOOL_TICKET_ID,
      workflowRunId: WORKFLOW_RUN_ID,
      workflowStepId: WORKFLOW_STEP_ID,
      providerCallId: callId,
      toolName,
    },
  };
}

describe('HostedTurnRunner', () => {
  it('streams single-step text deltas, preserves gateway invariants, and omits dnaforge_execute_tool', async () => {
    const gatewayRequests: HostedResponsesRequest[] = [];
    const events: HostedTurnRunnerEvent[] = [];
    const transportTraces: ResponsesTransportTrace[] = [];
    const requestSizeTraces: ResponsesRequestSizeTrace[] = [];

    const workflow = createHostedCodexGatewayWorkflow({
      identity: { workflowId: 'workflow-1', runId: 'run-1', turnId: 'turn-1' },
      tier: 'deep',
      gatewayOrigin: 'https://hosted.dnaforge.com',
      turnBindingToken: 'binding-1',
      workspaceOpen: true,
      stagedReferenceIds: ['ref-1'],
      stream: async function* (startRequest: HostedAiStreamStartRequest) {
        gatewayRequests.push(startRequest.request as HostedResponsesRequest);
        yield acceptedEvent(0, 0);
        yield streamEvent({ seq: 1, event: 'text_delta', delta: 'Hello ' }, 0);
        yield streamEvent({ seq: 2, event: 'text_delta', delta: 'DNAForge.' }, 0);
        yield finishEvent(3, { stepSequence: 0, inputTokens: 120, outputTokens: 15 });
      },
      callLocalTool: vi.fn(),
      requestUserApproval: vi.fn(),
      recordObservation: vi.fn(),
      claimTool: vi.fn(),
      completeToolClaim: vi.fn(),
      cancelToolClaim: vi.fn(),
    });

    const store = createStore();
    const runner = new HostedTurnRunner({
      workflowId: 'workflow-1',
      runId: 'run-1',
      turnId: 'turn-1',
      store,
      step: workflow.step,
      developerInstructions: 'Follow molecular biology authority rules.',
      priorConversationContext: '<wp-conversation>Earlier note</wp-conversation>',
      allowEffects: ['read-only', 'ui-bound', 'mutating'],
      onTransportTrace: (trace) => transportTraces.push(trace),
      onRequestSizeTrace: (trace) => requestSizeTraces.push(trace),
    });

    const result = await runner.runTurn({
      message: 'Summarize the plasmid.',
      conversationId: 'workflow-1',
      approve: workflow.approve,
      execute: workflow.execute,
      onEvent: (event) => events.push(event),
    });

    expect(result).toEqual({ outcome: 'completed', text: 'Hello DNAForge.' });
    expect(events).toEqual([
      { type: 'text_delta', delta: 'Hello ' },
      { type: 'text_delta', delta: 'DNAForge.' },
    ]);

    expect(gatewayRequests).toHaveLength(1);
    const first = gatewayRequests[0]!;
    expect(first.version).toBe(2);
    expect(first.tier).toBe('deep');
    expect(first.workflowId).toBe('workflow-1');
    expect(first.runId).toBe('run-1');
    expect(first.turnId).toBe('turn-1');
    expect(first.stepSequence).toBe(0);
    expect(first.workflowRunId).toBeUndefined();
    expect(first.parallelToolCalls).toBe(true);
    expect(first.reasoning).toEqual({ effort: 'medium', summary: 'auto' });
    expect(first.include).toEqual(['reasoning.encrypted_content']);
    expect(first.promptCacheKey).toMatch(/^[0-9a-f-]{36}$/u);
    expect(first.instructions).toContain('Follow molecular biology authority rules.');
    expect(first.instructions).toContain('Discover only the next needed application action.');
    expect(first.traceContext).toEqual({
      source: 'desktop_chat',
      workspaceOpen: true,
      stagedReferenceIds: ['ref-1'],
    });
    expect(first.input).toEqual([
      {
        type: 'message',
        role: 'user',
        content: [{ type: 'input_text', text: '<wp-conversation>Earlier note</wp-conversation>' }],
      },
      {
        type: 'message',
        role: 'user',
        content: [{ type: 'input_text', text: 'Summarize the plasmid.' }],
      },
    ]);

    const toolNames = first.tools.map((tool) => tool.name);
    expect(toolNames).toHaveLength(16);
    expect(toolNames).toContain(DISCOVERY_WIRE_NAME);
    expect(toolNames).toContain(HOSTED_REQUEST_USER_INPUT_TOOL_NAME);
    expect(toolNames).not.toContain(DISPATCH_WIRE_NAME);
    expect(toolNames).not.toContain(HOSTED_TOOL_DISPATCH_NAME);
    expect(toolNames).toEqual(
      expect.arrayContaining([
        'Read',
        'LS',
        'Glob',
        'Grep',
        'WebFetch',
        'Write',
        'Edit',
        'MultiEdit',
        'Move',
        'Delete',
        'Bash',
        'ProcessStart',
        'ProcessStatus',
        'ProcessStop',
      ])
    );
    for (const reserved of HOSTED_CODEX_RESERVED_TOOLS) {
      expect(toolNames).not.toContain(reserved);
      expect(toolNames).not.toContain(hostedResponsesFunctionWireName(reserved));
    }

    expect(requestSizeTraces).toHaveLength(1);
    expect(requestSizeTraces[0]).toMatchObject({
      requestSequence: 0,
      phase: 'initial',
      disposition: 'accepted',
      gatewayAttempted: true,
    });
    expect(transportTraces).toHaveLength(1);
    expect(transportTraces[0]).toMatchObject({
      responseSequence: 0,
      requestSequence: 0,
      outcome: 'completed',
      errorCode: null,
    });
    expect(store.readActive('run-1')?.budget).toMatchObject({
      providerAttempts: 1,
      tokens: 135,
    });
  });

  it('runs multi-step native tool, discovery LRU, and direct dotted renderer tool without dnaforge_execute_tool', async () => {
    const fullCatalog = buildHostedCodexToolCatalog({
      allowEffects: ['read-only', 'ui-bound', 'mutating'],
      omitNames: HOSTED_CODEX_RESERVED_TOOLS,
    });
    const dottedTool = fullCatalog.tools.find(
      (tool) => tool.name.includes('.') && !tool.effects.includes('mutating')
    );
    expect(dottedTool).toBeDefined();
    const dottedWireName = hostedResponsesFunctionWireName(dottedTool!.name);
    expect(dottedWireName).not.toBe(dottedTool!.name);

    const gatewayRequests: HostedResponsesRequest[] = [];
    const localCalls: Array<{ toolName: string; input: unknown; actionId: string }> = [];
    const emittedEvents: HostedTurnRunnerEvent[] = [];
    let stepIndex = 0;

    const workflow = createHostedCodexGatewayWorkflow({
      identity: { workflowId: 'workflow-1', runId: 'run-1', turnId: 'turn-1' },
      tier: 'auto',
      gatewayOrigin: 'https://hosted.dnaforge.com',
      turnBindingToken: 'binding-1',
      workspaceOpen: true,
      stagedReferenceIds: [],
      stream: async function* (startRequest: HostedAiStreamStartRequest) {
        const current = stepIndex++;
        gatewayRequests.push(startRequest.request as HostedResponsesRequest);
        yield acceptedEvent(0, current);
        if (current === 0) {
          yield streamEvent(
            {
              seq: 1,
              event: 'tool_call',
              toolCallId: 'call-read',
              name: 'Read',
              input: { file_path: 'pUC19.gb' },
              ticket: signedTicket('Read', 'call-read', false),
            },
            current
          );
          yield streamEvent(
            {
              seq: 2,
              event: 'child_tool_call',
              toolCallId: 'call-discover',
              name: DISCOVERY_WIRE_NAME,
              input: { query: dottedTool!.name, limit: 4 },
            },
            current
          );
          yield finishEvent(3, { stepSequence: current, unified: 'tool-calls' });
          return;
        }
        if (current === 1) {
          yield streamEvent(
            {
              seq: 1,
              event: 'tool_call',
              toolCallId: 'call-dotted',
              name: dottedTool!.name,
              input: { target: 'demo' },
              ticket: signedTicket(dottedTool!.name, 'call-dotted', false),
            },
            current
          );
          yield finishEvent(2, { stepSequence: current, unified: 'tool-calls' });
          return;
        }
        yield streamEvent({ seq: 1, event: 'text_delta', delta: 'Completed inspection.' }, current);
        yield finishEvent(2, { stepSequence: current, unified: 'stop' });
      },
      callLocalTool: async (request) => {
        localCalls.push({
          toolName: request.toolName,
          input: request.input,
          actionId: request.actionId,
        });
        return {
          ok: true,
          result:
            request.toolName === 'Read'
              ? { content: 'LOCUS pUC19' }
              : { inspected: request.toolName },
          effectReceiptRef: `receipt-${request.actionId}`,
        };
      },
      requestUserApproval: vi.fn().mockResolvedValue(true),
      recordObservation: async (request) => {
        const callId = request.ticket.includes('.')
          ? localCalls[localCalls.length - 1]!.actionId
          : 'unknown';
        const toolName = localCalls[localCalls.length - 1]!.toolName;
        return observationReceipt(callId, toolName);
      },
      claimTool: vi.fn(),
      completeToolClaim: vi.fn(),
      cancelToolClaim: vi.fn(),
    });

    const runner = new HostedTurnRunner({
      workflowId: 'workflow-1',
      runId: 'run-1',
      turnId: 'turn-1',
      store: createStore(),
      step: workflow.step,
      developerInstructions: 'Inspect files.',
      allowEffects: ['read-only', 'ui-bound', 'mutating'],
      discoverRanker: async () => null,
    });

    const result = await runner.runTurn({
      message: 'Read pUC19 and run the dotted tool.',
      approve: workflow.approve,
      execute: workflow.execute,
      onEvent: (event) => emittedEvents.push(event),
    });

    expect(result).toEqual({ outcome: 'completed', text: 'Completed inspection.' });
    expect(gatewayRequests).toHaveLength(3);
    expect(gatewayRequests[0]!.stepSequence).toBe(0);
    expect(gatewayRequests[0]!.workflowRunId).toBeUndefined();
    expect(gatewayRequests[1]!.stepSequence).toBe(1);
    expect(gatewayRequests[1]!.workflowRunId).toBe(WORKFLOW_RUN_ID);
    expect(gatewayRequests[2]!.stepSequence).toBe(2);
    expect(gatewayRequests[2]!.workflowRunId).toBe(WORKFLOW_RUN_ID);
    expect(gatewayRequests[1]!.promptCacheKey).toBe(gatewayRequests[0]!.promptCacheKey);

    const step0ToolNames = gatewayRequests[0]!.tools.map((tool) => tool.name);
    const step1ToolNames = gatewayRequests[1]!.tools.map((tool) => tool.name);
    expect(step0ToolNames).not.toContain(dottedWireName);
    expect(step1ToolNames).toContain(dottedWireName);
    expect(step1ToolNames).not.toContain(DISPATCH_WIRE_NAME);
    expect(step1ToolNames).not.toContain(HOSTED_TOOL_DISPATCH_NAME);

    const step2Input = gatewayRequests[2]!.input as Array<Record<string, unknown>>;
    expect(step2Input).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          type: 'function_call',
          call_id: 'call-read',
          name: 'Read',
          arguments: JSON.stringify({ file_path: 'pUC19.gb' }),
        }),
        expect.objectContaining({
          type: 'function_call_output',
          call_id: 'call-read',
          output: JSON.stringify({ content: 'LOCUS pUC19' }),
        }),
        expect.objectContaining({
          type: 'function_call',
          call_id: 'call-discover',
          name: DISCOVERY_WIRE_NAME,
        }),
        expect.objectContaining({
          type: 'function_call',
          call_id: 'call-dotted',
          name: dottedWireName,
          arguments: JSON.stringify({ target: 'demo' }),
        }),
        expect.objectContaining({
          type: 'function_call_output',
          call_id: 'call-dotted',
          output: JSON.stringify({ inspected: dottedTool!.name }),
        }),
      ])
    );

    expect(localCalls).toEqual([
      { toolName: 'Read', input: { file_path: 'pUC19.gb' }, actionId: 'call-read' },
      { toolName: dottedTool!.name, input: { target: 'demo' }, actionId: 'call-dotted' },
    ]);
    expect(emittedEvents).toEqual([
      {
        type: 'tool_completed',
        toolCallId: 'call-read',
        toolName: 'Read',
        effects: ['read-only'],
        input: { file_path: 'pUC19.gb' },
        output: { content: 'LOCUS pUC19' },
        isError: false,
      },
      {
        type: 'tool_completed',
        toolCallId: 'call-dotted',
        toolName: dottedTool!.name,
        effects: dottedTool!.effects,
        input: { target: 'demo' },
        output: { inspected: dottedTool!.name },
        isError: false,
      },
      { type: 'text_delta', delta: 'Completed inspection.' },
    ]);
    expect(runner.getToolInventorySummary()).toMatchObject({
      projectionCount: 3,
      acceptedDiscoveryPageCount: 1,
    });
    expect(runner.getToolInventorySummary().retainedDefinitionCount).toBeGreaterThanOrEqual(1);
  });

  it('round-trips stateless reasoning_continuation across steps and fails closed on unsealed or duplicated items', async () => {
    const seenSteps: HostedResponsesStepInput[] = [];
    let stepIndex = 0;

    const runner = new HostedTurnRunner({
      workflowId: 'workflow-1',
      runId: 'run-reasoning-ok',
      turnId: 'turn-1',
      store: createStore(),
      allowEffects: ['read-only'],
      step: async function* (stepInput) {
        const current = stepIndex++;
        seenSteps.push(stepInput);
        yield acceptedEvent(0, current);
        if (current === 0) {
          yield streamEvent(
            { seq: 1, event: 'reasoning_delta', summary: true, delta: 'Checking ' },
            current
          );
          yield streamEvent(
            { seq: 2, event: 'reasoning_delta', summary: true, delta: 'the file.' },
            current
          );
          yield streamEvent(
            {
              seq: 3,
              event: 'reasoning_continuation',
              itemId: 'rs_1',
              encryptedContent: 'enc_blob_1',
            },
            current
          );
          yield streamEvent(
            {
              seq: 4,
              event: 'reasoning_continuation',
              itemId: 'rs_2',
              encryptedContent: 'enc_blob_2',
            },
            current
          );
          yield streamEvent({ seq: 5, event: 'text_delta', delta: 'Reading now.' }, current);
          yield streamEvent(
            {
              seq: 6,
              event: 'tool_call',
              toolCallId: 'call-read',
              name: 'Read',
              input: { file_path: 'a.gb' },
              ticket: signedTicket('Read', 'call-read', false),
            },
            current
          );
          yield finishEvent(7, { stepSequence: current, unified: 'tool-calls' });
          return;
        }
        yield streamEvent({ seq: 1, event: 'text_delta', delta: ' Done.' }, current);
        yield finishEvent(2, { stepSequence: current, unified: 'stop' });
      },
    });

    const result = await runner.runTurn({
      message: 'Check a.gb',
      approve: async () => 'approved',
      execute: async () => ({ outcome: 'no_effect', output: { ok: true } }),
    });

    expect(result).toEqual({ outcome: 'completed', text: 'Reading now. Done.' });
    expect(seenSteps).toHaveLength(2);
    expect(seenSteps[1]!.input).toEqual([
      {
        type: 'message',
        role: 'user',
        content: [{ type: 'input_text', text: 'Check a.gb' }],
      },
      {
        type: 'reasoning',
        id: 'rs_1',
        summary: [{ type: 'summary_text', text: 'Checking the file.' }],
        encrypted_content: 'enc_blob_1',
      },
      {
        type: 'reasoning',
        id: 'rs_2',
        summary: [],
        encrypted_content: 'enc_blob_2',
      },
      {
        type: 'message',
        role: 'assistant',
        content: [{ type: 'output_text', text: 'Reading now.' }],
      },
      {
        type: 'function_call',
        call_id: 'call-read',
        name: 'Read',
        arguments: '{"file_path":"a.gb"}',
      },
      {
        type: 'function_call_output',
        call_id: 'call-read',
        output: '{"ok":true}',
      },
    ]);

    const missingTraces: ResponsesTransportTrace[] = [];
    const unsealedRunner = new HostedTurnRunner({
      workflowId: 'workflow-1',
      runId: 'run-reasoning-missing',
      turnId: 'turn-2',
      store: createStore(),
      allowEffects: ['read-only'],
      onTransportTrace: (trace) => missingTraces.push(trace),
      step: async function* () {
        yield acceptedEvent(0, 0);
        yield streamEvent(
          { seq: 1, event: 'reasoning_delta', summary: true, delta: 'Unsealed thought' },
          0
        );
        yield streamEvent(
          {
            seq: 2,
            event: 'tool_call',
            toolCallId: 'call-read',
            name: 'Read',
            input: { file_path: 'a.gb' },
            ticket: signedTicket('Read', 'call-read', false),
          },
          0
        );
        yield finishEvent(3, { stepSequence: 0, unified: 'tool-calls' });
      },
    });
    const executeSpy = vi.fn();
    const unsealedResult = await unsealedRunner.runTurn({
      message: 'Check a.gb',
      approve: async () => 'approved',
      execute: executeSpy,
    });
    expect(unsealedResult).toEqual({
      outcome: 'failed',
      text: '',
      errorCode: 'provider_continuity_missing',
    });
    expect(executeSpy).not.toHaveBeenCalled();
    expect(missingTraces[0]).toMatchObject({
      outcome: 'translation_error',
      errorCode: 'stream_provider_continuity_missing',
    });

    const mismatchTraces: ResponsesTransportTrace[] = [];
    const duplicateRunner = new HostedTurnRunner({
      workflowId: 'workflow-1',
      runId: 'run-reasoning-dup',
      turnId: 'turn-3',
      store: createStore(),
      allowEffects: ['read-only'],
      onTransportTrace: (trace) => mismatchTraces.push(trace),
      step: async function* () {
        yield acceptedEvent(0, 0);
        yield streamEvent(
          {
            seq: 1,
            event: 'reasoning_continuation',
            itemId: 'rs_dup',
            encryptedContent: 'enc_1',
          },
          0
        );
        yield streamEvent(
          {
            seq: 2,
            event: 'reasoning_continuation',
            itemId: 'rs_dup',
            encryptedContent: 'enc_2',
          },
          0
        );
        yield finishEvent(3, { stepSequence: 0, unified: 'stop' });
      },
    });
    const duplicateResult = await duplicateRunner.runTurn({
      message: 'Check a.gb',
      approve: async () => 'approved',
      execute: vi.fn(),
    });
    expect(duplicateResult).toEqual({
      outcome: 'failed',
      text: '',
      errorCode: 'provider_continuity_mismatch',
    });
    expect(mismatchTraces[0]).toMatchObject({
      outcome: 'translation_error',
      errorCode: 'stream_provider_continuity_mismatch',
    });
  });

  it('handles request_user_input child_tool_call through answerCodexRequestUserInput', async () => {
    const seenSteps: HostedResponsesStepInput[] = [];
    let stepIndex = 0;

    const requestUserInput = vi.fn().mockResolvedValue({
      outcome: 'submitted' as const,
      answers: {
        backbone: { selectedOptionIds: ['option-0'], text: '' },
      },
    });

    const runner = new HostedTurnRunner({
      workflowId: 'workflow-1',
      runId: 'run-user-input',
      turnId: 'turn-1',
      store: createStore(),
      allowEffects: ['read-only'],
      step: async function* (stepInput) {
        const current = stepIndex++;
        seenSteps.push(stepInput);
        yield acceptedEvent(0, current);
        if (current === 0) {
          yield streamEvent(
            {
              seq: 1,
              event: 'child_tool_call',
              toolCallId: 'call-ask',
              name: HOSTED_REQUEST_USER_INPUT_TOOL_NAME,
              input: {
                questions: [
                  {
                    id: 'backbone',
                    header: 'Backbone',
                    question: 'Which plasmid backbone should I use?',
                    options: [
                      { label: 'pUC19 (Recommended)', description: 'High-copy E. coli vector.' },
                      { label: 'pACYC177', description: 'Low-copy p15A vector.' },
                    ],
                  },
                ],
              },
            },
            current
          );
          yield finishEvent(2, { stepSequence: current, unified: 'tool-calls' });
          return;
        }
        yield streamEvent({ seq: 1, event: 'text_delta', delta: 'Using pUC19.' }, current);
        yield finishEvent(2, { stepSequence: current, unified: 'stop' });
      },
    });

    const result = await runner.runTurn({
      message: 'Pick a backbone.',
      conversationId: 'workflow-1',
      requestUserInput,
      approve: async () => 'approved',
      execute: vi.fn(),
    });

    expect(result).toEqual({ outcome: 'completed', text: 'Using pUC19.' });
    expect(requestUserInput).toHaveBeenCalledWith(
      {
        provider: 'hosted-codex',
        conversationId: 'workflow-1',
        questions: [
          {
            id: 'backbone',
            header: 'Backbone',
            prompt: 'Which plasmid backbone should I use?',
            options: [
              {
                id: 'option-0',
                label: 'pUC19 (Recommended)',
                description: 'High-copy E. coli vector.',
              },
              { id: 'option-1', label: 'pACYC177', description: 'Low-copy p15A vector.' },
            ],
            multiSelect: false,
            allowFreeText: true,
            secret: false,
          },
        ],
      },
      expect.any(AbortSignal)
    );
    expect(seenSteps[1]!.input).toContainEqual({
      type: 'function_call_output',
      call_id: 'call-ask',
      output: JSON.stringify({ answers: { backbone: { answers: ['pUC19 (Recommended)'] } } }),
    });
  });

  it('enforces mutating tool approval, decline, claim completion, pre-effect cancel, and outcome_unknown', async () => {
    const runMutationCase = async (
      scenario: 'approved' | 'declined' | 'pre_effect' | 'unknown'
    ) => {
      const seenSteps: HostedResponsesRequest[] = [];
      const emittedEvents: HostedTurnRunnerEvent[] = [];
      let stepIndex = 0;

      const requestUserApproval = vi.fn().mockResolvedValue(scenario !== 'declined');
      const claimTool = vi.fn().mockResolvedValue({
        ok: true,
        claim: claimFixture('Write'),
      });
      const completeToolClaim = vi.fn().mockResolvedValue({
        ok: true,
        claim: claimFixture('Write', { status: 'completed' }),
      });
      const cancelToolClaim = vi.fn().mockResolvedValue({
        ok: true,
        claim: claimFixture('Write', { status: 'canceled' }),
      });
      const recordObservation = vi
        .fn()
        .mockResolvedValue(observationReceipt('call-write', 'Write'));
      const callLocalTool = vi.fn().mockImplementation(async () => {
        if (scenario === 'approved') {
          return { ok: true, result: { written: true }, effectReceiptRef: 'effect-1' };
        }
        if (scenario === 'pre_effect') {
          return {
            ok: false,
            error: {
              code: 'PRECONDITION_FAILED',
              message: 'Blocked before writing.',
              retriable: false,
              details: { stateChanged: false, partialEffects: [] },
            },
          };
        }
        return {
          ok: false,
          error: {
            code: 'WRITE_INTERRUPTED',
            message: 'Disk write outcome unknown.',
            retriable: false,
            details: { stateMayHaveChanged: true },
          },
        };
      });

      const workflow = createHostedCodexGatewayWorkflow({
        identity: { workflowId: 'workflow-1', runId: `run-${scenario}`, turnId: 'turn-1' },
        tier: 'auto',
        gatewayOrigin: 'https://hosted.dnaforge.com',
        turnBindingToken: 'binding-1',
        workspaceOpen: true,
        stagedReferenceIds: [],
        stream: async function* (startRequest: HostedAiStreamStartRequest) {
          const current = stepIndex++;
          seenSteps.push(startRequest.request as HostedResponsesRequest);
          yield acceptedEvent(0, current);
          if (current === 0) {
            yield streamEvent(
              {
                seq: 1,
                event: 'tool_call',
                toolCallId: 'call-write',
                name: 'Write',
                input: { file_path: 'notes.txt', content: 'ATGC' },
                ticket: signedTicket('Write', 'call-write', true),
              },
              current
            );
            yield finishEvent(2, { stepSequence: current, unified: 'tool-calls' });
            return;
          }
          yield streamEvent({ seq: 1, event: 'text_delta', delta: `Result:${scenario}` }, current);
          yield finishEvent(2, { stepSequence: current, unified: 'stop' });
        },
        callLocalTool,
        requestUserApproval,
        recordObservation,
        claimTool,
        completeToolClaim,
        cancelToolClaim,
      });

      const runner = new HostedTurnRunner({
        workflowId: 'workflow-1',
        runId: `run-${scenario}`,
        turnId: 'turn-1',
        store: createStore(),
        step: workflow.step,
        allowEffects: ['read-only', 'ui-bound', 'mutating'],
      });

      const result = await runner.runTurn({
        message: 'Write notes.txt',
        approve: workflow.approve,
        execute: workflow.execute,
        onEvent: (event) => emittedEvents.push(event),
      });

      return {
        result,
        seenSteps,
        emittedEvents,
        requestUserApproval,
        claimTool,
        completeToolClaim,
        cancelToolClaim,
        recordObservation,
        callLocalTool,
      };
    };

    const approved = await runMutationCase('approved');
    expect(approved.result).toEqual({ outcome: 'completed', text: 'Result:approved' });
    expect(approved.claimTool).toHaveBeenCalledOnce();
    expect(approved.completeToolClaim).toHaveBeenCalledWith(
      expect.objectContaining({ claimId: CLAIM_ID, effectReceiptRef: 'effect-1' })
    );
    expect(approved.cancelToolClaim).not.toHaveBeenCalled();
    expect(approved.recordObservation).toHaveBeenCalledWith(
      expect.objectContaining({
        claimId: CLAIM_ID,
        observationPayload: { ok: true, result: { written: true } },
      })
    );
    expect(approved.emittedEvents[0]).toMatchObject({
      type: 'tool_completed',
      toolName: 'Write',
      isError: false,
    });

    const declined = await runMutationCase('declined');
    expect(declined.result).toEqual({ outcome: 'completed', text: 'Result:declined' });
    expect(declined.claimTool).not.toHaveBeenCalled();
    expect(declined.callLocalTool).not.toHaveBeenCalled();
    expect(declined.recordObservation).toHaveBeenCalledWith(
      expect.objectContaining({
        observationPayload: expect.objectContaining({
          ok: false,
          error: expect.objectContaining({ code: 'USER_DECLINED' }),
        }),
      })
    );
    expect(declined.seenSteps[1]!.input).toContainEqual({
      type: 'function_call_output',
      call_id: 'call-write',
      output: JSON.stringify({ error: 'declined' }),
    });

    const preEffect = await runMutationCase('pre_effect');
    expect(preEffect.result).toEqual({ outcome: 'completed', text: 'Result:pre_effect' });
    expect(preEffect.cancelToolClaim).toHaveBeenCalledWith(
      expect.objectContaining({ claimId: CLAIM_ID, reason: 'pre_effect_failure' })
    );
    expect(preEffect.completeToolClaim).not.toHaveBeenCalled();
    expect(preEffect.recordObservation).toHaveBeenCalledOnce();
    expect(preEffect.emittedEvents[0]).toMatchObject({
      type: 'tool_completed',
      toolName: 'Write',
      isError: true,
    });

    const unknown = await runMutationCase('unknown');
    expect(unknown.result).toEqual({ outcome: 'outcome_unknown', text: '' });
    expect(unknown.seenSteps).toHaveLength(1);
    expect(unknown.completeToolClaim).not.toHaveBeenCalled();
    expect(unknown.cancelToolClaim).not.toHaveBeenCalled();
    expect(unknown.recordObservation).not.toHaveBeenCalled();
  });

  it('handles abort before step 0, mid-stream stop, and interstep stop terminalization', async () => {
    const preAborted = new AbortController();
    preAborted.abort();
    const stepNeverCalled = vi.fn();
    const preAbortRunner = new HostedTurnRunner({
      workflowId: 'workflow-1',
      runId: 'run-pre-abort',
      turnId: 'turn-1',
      store: createStore(),
      allowEffects: ['read-only'],
      step: stepNeverCalled,
    });
    await expect(
      preAbortRunner.runTurn({
        message: 'Do not run.',
        signal: preAborted.signal,
        approve: async () => 'approved',
        execute: vi.fn(),
      })
    ).resolves.toEqual({ outcome: 'stopped', text: '' });
    expect(stepNeverCalled).not.toHaveBeenCalled();

    const midAbort = new AbortController();
    const midStreamRunner = new HostedTurnRunner({
      workflowId: 'workflow-1',
      runId: 'run-mid-stop',
      turnId: 'turn-2',
      store: createStore(),
      allowEffects: ['read-only'],
      step: async function* () {
        yield acceptedEvent(0, 0);
        yield streamEvent({ seq: 1, event: 'text_delta', delta: 'Partial answer' }, 0);
        midAbort.abort();
        throw new HostedCodexStreamFailure('gateway_unavailable', 'The user stopped this turn.');
      },
    });
    await expect(
      midStreamRunner.runTurn({
        message: 'Stream then stop.',
        signal: midAbort.signal,
        approve: async () => 'approved',
        execute: vi.fn(),
      })
    ).resolves.toEqual({ outcome: 'stopped', text: 'Partial answer' });

    const interstepController = new AbortController();
    let stepCalls = 0;
    const workflow = createHostedCodexGatewayWorkflow({
      identity: { workflowId: 'workflow-1', runId: 'run-interstep', turnId: 'turn-3' },
      tier: 'auto',
      gatewayOrigin: 'https://hosted.dnaforge.com',
      turnBindingToken: 'binding-1',
      workspaceOpen: true,
      stagedReferenceIds: [],
      stream: async function* () {
        stepCalls += 1;
        yield acceptedEvent(0, 0);
        yield streamEvent(
          {
            seq: 1,
            event: 'tool_call',
            toolCallId: 'call-read',
            name: 'Read',
            input: { file_path: 'a.gb' },
            ticket: signedTicket('Read', 'call-read', false),
          },
          0
        );
        yield finishEvent(2, { stepSequence: 0, unified: 'tool-calls' });
      },
      callLocalTool: async () => {
        interstepController.abort();
        return { ok: true, result: { content: 'ATG' }, effectReceiptRef: 'r-1' };
      },
      requestUserApproval: async () => true,
      recordObservation: async () => observationReceipt('call-read', 'Read'),
      claimTool: vi.fn(),
      completeToolClaim: vi.fn(),
      cancelToolClaim: vi.fn(),
    });
    const interstepRunner = new HostedTurnRunner({
      workflowId: 'workflow-1',
      runId: 'run-interstep',
      turnId: 'turn-3',
      store: createStore(),
      step: workflow.step,
      allowEffects: ['read-only'],
    });
    const stopped = await interstepRunner.runTurn({
      message: 'Read and stop between steps.',
      signal: interstepController.signal,
      approve: workflow.approve,
      execute: workflow.execute,
    });
    expect(stopped).toEqual({ outcome: 'stopped', text: '' });
    expect(stepCalls).toBe(1);

    const cancelWorkflow = vi.fn().mockResolvedValue({ ok: true });
    const terminalized = await terminalizeStoppedHostedWorkflow({
      identity: {
        turnBindingToken: 'binding-1',
        workflowId: 'workflow-1',
        runId: 'run-interstep',
        turnId: 'turn-3',
      },
      provenance: workflow.provenance(),
      cancel: cancelWorkflow,
    });
    expect(terminalized).toEqual({ attempted: true, result: { ok: true } });
    expect(cancelWorkflow).toHaveBeenCalledWith({
      turnBindingToken: 'binding-1',
      workflowId: 'workflow-1',
      runId: 'run-interstep',
      turnId: 'turn-3',
      workflowRunId: WORKFLOW_RUN_ID,
      workflowStepId: WORKFLOW_STEP_ID,
    });
  });

  it('enforces run budget limits, bounds tool output UTF-8 bytes, and evicts oldest LRU tools under byte caps', async () => {
    const budgetRunner = new HostedTurnRunner({
      workflowId: 'workflow-1',
      runId: 'run-budget',
      turnId: 'turn-1',
      store: createStore(),
      allowEffects: ['read-only'],
      limits: { ...DEFAULT_HOSTED_RUN_BUDGET, providerAttempts: 1 },
      step: async function* () {
        yield acceptedEvent(0, 0);
        yield streamEvent(
          {
            seq: 1,
            event: 'tool_call',
            toolCallId: 'call-read',
            name: 'Read',
            input: { file_path: 'a.gb' },
            ticket: signedTicket('Read', 'call-read', false),
          },
          0
        );
        yield finishEvent(2, { stepSequence: 0, unified: 'tool-calls' });
      },
    });
    const budgetResult = await budgetRunner.runTurn({
      message: 'Keep looping.',
      approve: async () => 'approved',
      execute: async () => ({ outcome: 'no_effect', output: { ok: true } }),
    });
    expect(budgetResult).toEqual({
      outcome: 'failed',
      text: '',
      failure: { code: 'session_budget_exceeded', httpStatusCode: null, willRetry: false },
      errorCode: 'session_budget_exceeded',
    });

    const largeEmojiPayload = { data: '🧬'.repeat(5_000) };
    const bounded = encodeBoundedToolOutput(largeEmojiPayload, 10_000);
    expect(Buffer.byteLength(bounded, 'utf8')).toBeLessThanOrEqual(10_000);
    expect(
      /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/u.test(bounded)
    ).toBe(false);
    const parsedBounded = JSON.parse(bounded) as {
      truncated: boolean;
      originalUtf8Bytes: number;
      omittedUtf8Bytes: number;
      preview: string;
    };
    expect(parsedBounded.truncated).toBe(true);
    expect(parsedBounded.originalUtf8Bytes).toBeGreaterThan(20_000);
    expect(parsedBounded.omittedUtf8Bytes).toBeGreaterThan(0);

    const toolA: HostedCodexTool = {
      name: 'custom_large_alpha',
      description: 'A'.repeat(1_100_000),
      inputSchema: { type: 'object', properties: {} },
      effects: ['read-only'],
      requiresWorkspace: false,
    };
    const toolB: HostedCodexTool = {
      name: 'custom_large_beta',
      description: 'B'.repeat(1_100_000),
      inputSchema: { type: 'object', properties: {} },
      effects: ['read-only'],
      requiresWorkspace: false,
    };
    const readTool = buildHostedCodexToolCatalog({
      allowEffects: ['read-only'],
      omitNames: HOSTED_CODEX_RESERVED_TOOLS,
    }).tools.find((tool) => tool.name === 'Read')!;
    const largeCatalog: HostedCodexToolCatalog = {
      tools: [readTool, toolA, toolB],
      digest: 'large-catalog-digest',
    };

    const capturedSteps: HostedResponsesStepInput[] = [];
    let evictStep = 0;
    const evictRunner = new HostedTurnRunner({
      workflowId: 'workflow-1',
      runId: 'run-evict',
      turnId: 'turn-2',
      store: createStore(),
      catalog: largeCatalog,
      maxToolOutputBytes: 512,
      discoverRanker: async () => ['custom_large_alpha', 'custom_large_beta'],
      step: async function* (stepInput) {
        const current = evictStep++;
        capturedSteps.push(stepInput);
        yield acceptedEvent(0, current);
        if (current === 0) {
          yield streamEvent(
            {
              seq: 1,
              event: 'child_tool_call',
              toolCallId: 'call-discover',
              name: DISCOVERY_WIRE_NAME,
              input: { query: 'large', limit: 2 },
            },
            current
          );
          yield finishEvent(2, { stepSequence: current, unified: 'tool-calls' });
          return;
        }
        yield streamEvent({ seq: 1, event: 'text_delta', delta: 'Evicted oldest.' }, current);
        yield finishEvent(2, { stepSequence: current, unified: 'stop' });
      },
    });
    const evictResult = await evictRunner.runTurn({
      message: 'Discover oversized tools.',
      approve: async () => 'approved',
      execute: vi.fn(),
    });
    expect(evictResult).toEqual({ outcome: 'completed', text: 'Evicted oldest.' });
    const step1Names = (capturedSteps[1]!.tools ?? []).map((tool) => tool.name);
    expect(step1Names).not.toContain('custom_large_alpha');
    expect(step1Names).toContain('custom_large_beta');
    expect(Buffer.byteLength(JSON.stringify(capturedSteps[1]), 'utf8')).toBeLessThanOrEqual(
      MAX_HOSTED_WHOLE_REQUEST_BYTES
    );

    const step1Input = capturedSteps[1]!.input as Array<Record<string, unknown>>;
    const discoveryOutput = step1Input.find((item) => item.type === 'function_call_output');
    expect(Buffer.byteLength(String(discoveryOutput?.output ?? ''), 'utf8')).toBeLessThanOrEqual(
      512
    );

    const sizeTraces: ResponsesRequestSizeTrace[] = [];
    const oversizedRunner = new HostedTurnRunner({
      workflowId: 'workflow-1',
      runId: 'run-oversized',
      turnId: 'turn-3',
      store: createStore(),
      allowEffects: ['read-only'],
      onRequestSizeTrace: (trace) => sizeTraces.push(trace),
      step: vi.fn(),
    });
    const oversizedResult = await oversizedRunner.runTurn({
      message: 'x'.repeat(MAX_HOSTED_WHOLE_REQUEST_BYTES),
      approve: async () => 'approved',
      execute: vi.fn(),
    });
    expect(oversizedResult).toEqual({
      outcome: 'failed',
      text: '',
      errorCode: 'request_too_large',
    });
    expect(sizeTraces).toEqual([
      expect.objectContaining({
        requestSequence: 0,
        phase: 'initial',
        threshold: 'maximum',
        disposition: 'rejected',
        gatewayAttempted: false,
      }),
    ]);
  });

  it('retains at most 32 discovered tools with LRU recency refresh and satisfies journal inventory acceptance', async () => {
    const readTool = buildHostedCodexToolCatalog({
      allowEffects: ['read-only'],
      omitNames: HOSTED_CODEX_RESERVED_TOOLS,
    }).tools.find((tool) => tool.name === 'Read')!;
    const syntheticDiscovered: HostedCodexTool[] = Array.from({ length: 40 }, (_, index) => ({
      name: `synthetic_action_${String(index).padStart(2, '0')}`,
      description: `Action ${index}`,
      inputSchema: { type: 'object', properties: {} },
      effects: ['read-only'],
      requiresWorkspace: false,
    }));
    const catalog: HostedCodexToolCatalog = {
      tools: [readTool, ...syntheticDiscovered],
      digest: 'lru-40-digest',
    };

    const capturedSteps: HostedResponsesStepInput[] = [];
    const transportTraces: ResponsesTransportTrace[] = [];
    const requestSizeTraces: ResponsesRequestSizeTrace[] = [];
    let stepIndex = 0;

    const runner = new HostedTurnRunner({
      workflowId: 'workflow-lru',
      runId: 'run-lru',
      turnId: 'turn-lru',
      store: createStore(),
      catalog,
      onTransportTrace: (trace) => transportTraces.push(trace),
      onRequestSizeTrace: (trace) => requestSizeTraces.push(trace),
      step: async function* (stepInput) {
        const current = stepIndex++;
        capturedSteps.push(stepInput);
        yield acceptedEvent(0, current);
        if (current < 5) {
          yield streamEvent(
            {
              seq: 1,
              event: 'child_tool_call',
              toolCallId: `call-discover-${current}`,
              name: DISCOVERY_WIRE_NAME,
              input: { query: '', offset: current * 8, limit: 8 },
            },
            current
          );
          yield finishEvent(2, { stepSequence: current, unified: 'tool-calls' });
          return;
        }
        if (current === 5) {
          yield streamEvent(
            {
              seq: 1,
              event: 'child_tool_call',
              toolCallId: 'call-refresh',
              name: DISCOVERY_WIRE_NAME,
              input: { query: 'synthetic_action_08', limit: 1 },
            },
            current
          );
          yield finishEvent(2, { stepSequence: current, unified: 'tool-calls' });
          return;
        }
        yield streamEvent({ seq: 1, event: 'text_delta', delta: 'LRU verified.' }, current);
        yield finishEvent(2, { stepSequence: current, unified: 'stop' });
      },
    });

    const result = await runner.runTurn({
      message: 'Discover tools across pages.',
      approve: async () => 'approved',
      execute: vi.fn(),
    });
    expect(result).toEqual({ outcome: 'completed', text: 'LRU verified.' });

    const finalNames = (capturedSteps[capturedSteps.length - 1]!.tools ?? []).map(
      (tool) => tool.name
    );
    expect(finalNames).toHaveLength(3 + 32);
    expect(finalNames).not.toContain('synthetic_action_00');
    expect(finalNames).toContain('synthetic_action_08');
    expect(finalNames).toContain('synthetic_action_39');

    const userDataRoot = mkdtempSync(join(tmpdir(), 'native-runner-journal-'));
    try {
      const journal = await appendHostedCodexTurnJournal({
        userDataRoot,
        identity: { workflowId: 'workflow-lru', runId: 'run-lru', turnId: 'turn-lru' },
        gateway: {
          gatewayOrigin: 'https://unit.invalid',
          catalogVersion: 'catalog-1',
          rateCardVersion: 'rates-1',
          reservationIds: [RESERVATION_ID],
          usageEventIds: [USAGE_EVENT_ID],
          workflowRunId: WORKFLOW_RUN_ID,
          workflowStepId: WORKFLOW_STEP_ID,
          completedToolCallIds: [],
          providerAttempts: 1,
          terminalError: null,
        },
        artifact: {
          desktopSourceCommit: null,
          appServerVersion: 'native-ts',
          appServerSha256: 'native-ts',
          appServerTarget: `${process.platform}-${process.arch}`,
        },
        transport: {
          responseStreams: transportTraces,
          requestSizes: requestSizeTraces,
          childFailure: null,
          toolInventorySummary: { ...runner.getToolInventorySummary(), status: 'observed' },
        },
        outcome: 'completed',
        answer: result.text,
      });
      const acceptance = checkOriginalAssembly({
        journal,
        turns: [
          {
            id: 'turn-lru',
            conversation_id: 'workflow-lru',
            route_kind: 'hosted',
            host_id: 'unit',
            provider: null,
            model: null,
            transport: null,
            authority_profile_id: null,
            permission_mode: null,
            route_snapshot_json: '{}',
            status: 'completed',
            terminal_reason: 'completed',
            error: null,
            started_at: 1,
            completed_at: 2,
          },
        ],
      });
      expect(acceptance.recordedJourney.checks).toContainEqual({
        criterion: 'catalog-definition-and-retained-projection-ceilings',
        status: 'PASS',
      });
    } finally {
      rmSync(userDataRoot, { recursive: true, force: true });
    }
  });

  it('fails closed when reasoning_delta itemId metadata conflicts with reasoning_continuation itemId', async () => {
    const runner = new HostedTurnRunner({
      workflowId: 'workflow-1',
      runId: 'run-meta-mismatch',
      turnId: 'turn-1',
      store: createStore(),
      allowEffects: ['read-only'],
      step: async function* () {
        yield acceptedEvent(0, 0);
        yield streamEvent(
          {
            seq: 1,
            event: 'reasoning_delta',
            summary: true,
            delta: 'Thinking...',
            providerMetadata: { azure: { itemId: 'rs_expected' } },
          },
          0
        );
        yield streamEvent(
          {
            seq: 2,
            event: 'reasoning_continuation',
            itemId: 'rs_different',
            encryptedContent: 'enc_blob',
          },
          0
        );
        yield finishEvent(3, { stepSequence: 0, unified: 'stop' });
      },
    });
    const result = await runner.runTurn({
      message: 'Check mismatch.',
      approve: async () => 'approved',
      execute: vi.fn(),
    });
    expect(result).toEqual({
      outcome: 'failed',
      text: '',
      errorCode: 'provider_continuity_mismatch',
    });
  });

  it('supports ModelStepTransport, omitToolNames, and attachmentProjection', async () => {
    const capturedRequests: HostedResponsesStepInput[] = [];
    const transport: ModelStepTransport = {
      kind: 'direct-api',
      step: async function* (request) {
        capturedRequests.push(request);
        yield { seq: 0, event: 'accepted' };
        yield { seq: 1, event: 'text_delta', delta: 'Checked attachment.' };
        yield {
          seq: 2,
          event: 'finish',
          outcome: 'completed',
          usage: {
            status: 'reported',
            inputTokens: 10,
            outputTokens: 5,
            cacheReadTokens: null,
            cacheWriteTokens: null,
            reasoningTokens: null,
          },
          finishReason: { unified: 'stop', raw: 'stop' },
        };
      },
    };
    const runner = new HostedTurnRunner({
      workflowId: 'workflow-direct',
      runId: 'run-direct',
      turnId: 'turn-direct',
      store: createStore(),
      transport,
      omitToolNames: ['Delete', 'Bash'],
      attachmentProjection: '<attached_files>\nnotes.txt: hello\n</attached_files>',
      allowEffects: ['read-only', 'mutating'],
    });

    const result = await runner.runTurn({
      message: 'Summarize the attached file.',
      approve: async () => 'approved',
      execute: vi.fn(),
    });

    expect(result).toEqual({ outcome: 'completed', text: 'Checked attachment.' });
    expect(capturedRequests).toHaveLength(1);
    const request = capturedRequests[0]!;
    const toolNames = (request.tools ?? []).map((tool) => tool.name);
    expect(toolNames).not.toContain('Delete');
    expect(toolNames).not.toContain('Bash');
    expect(toolNames).toContain('Read');
    expect(request.input).toEqual([
      {
        type: 'message',
        role: 'user',
        content: [
          {
            type: 'input_text',
            text: 'Summarize the attached file.\n\n<attached_files>\nnotes.txt: hello\n</attached_files>',
          },
        ],
      },
    ]);
  });

  it('preserves NativeRunnerStepError code and statusCode on failure', async () => {
    const transport: ModelStepTransport = {
      kind: 'direct-api',
      step: async function* () {
        throw new NativeRunnerStepError('provider_error', 'HTTP 429: Rate limit exceeded', 429);
      },
    };
    const runner = new HostedTurnRunner({
      workflowId: 'workflow-err',
      runId: 'run-err',
      turnId: 'turn-err',
      store: createStore(),
      transport,
      allowEffects: ['read-only'],
    });

    const result = await runner.runTurn({
      message: 'Test error propagation.',
      approve: async () => 'approved',
      execute: vi.fn(),
    });

    expect(result).toEqual({
      outcome: 'failed',
      text: '',
      errorCode: 'provider_stream_failed',
      errorMessage: 'HTTP 429: Rate limit exceeded',
      httpStatusCode: 429,
      stepErrorCode: 'provider_error',
    });
  });
});
