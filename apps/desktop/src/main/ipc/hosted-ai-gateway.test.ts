import { EventEmitter } from 'node:events';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type Database from 'better-sqlite3';
import {
  HOSTED_GENERATION_WIRE_VERSION,
  type HostedResponsesRequest,
  type HostedStreamEvent,
} from '@waypoint/hosted-ai-contract';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { AgentToolsBridgeServer } from '../agent-tools-bridge';
import { createTestDb } from '../__tests__/test-db';
import { createAgentStateCapsuleTable } from '../hosted-codex/agent-state-capsule';
import { HOSTED_CODEX_TURN_JOURNAL_FILE } from '../hosted-codex/turn-journal';
import {
  HOSTED_CODEX_TURN_EVENT_CHANNEL,
  type HostedCodexTurnEvent,
  type HostedCodexTurnResult,
} from '../../shared/hosted-codex-ipc';

const state = vi.hoisted(() => ({
  handlers: new Map<string, (event: unknown, ...args: unknown[]) => Promise<unknown>>(),
  userDataDir: '',
  db: null as Database.Database | null,
}));

vi.mock('electron', () => ({
  app: {
    isPackaged: false,
    getPath: (name: string) => {
      if (name === 'userData') return state.userDataDir;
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

vi.mock('../auth/session-store', () => ({
  getActiveStoredSession: vi.fn().mockResolvedValue({
    accountId: 'account-1',
    desktopSessionId: '11111111-1111-4111-8111-111111111111',
    accessToken: 'desktop-access-token',
    accessTokenExpiresAt: '2099-01-01T00:00:00.000Z',
    refreshToken: 'refresh-token',
    channel: 'dev',
    updatedAt: 1,
  }),
}));

vi.mock('../auth/controller', () => ({
  subscribeAuthState: vi.fn(() => () => undefined),
}));

vi.mock('../telemetry-runtime', () => ({
  resolvePublicTelemetryActorRequestContext: () => ({
    telemetrySuppressed: true,
    telemetryActor: 'anonymous',
    appVersion: '0.0.0-test',
    releaseChannel: 'dev',
  }),
}));

vi.mock('../agent-sdk/agent-permission-catalog', async () => {
  const { BUILT_IN_AGENT_PERMISSION_CATALOG } = await import('../../shared/agent-permissions');
  return {
    readAgentPermissionCatalog: vi.fn().mockResolvedValue(BUILT_IN_AGENT_PERMISSION_CATALOG),
  };
});

import {
  registerHostedAiGatewayHandlers,
  shutdownHostedAiGatewayHandlers,
} from './hosted-ai-gateway';

const RESERVATION_ID = '55555555-5555-4555-8555-555555555555';
const USAGE_EVENT_ID = '66666666-6666-4666-8666-666666666666';
const WORKFLOW_RUN_ID = '33333333-3333-4333-8333-333333333333';
const WORKFLOW_STEP_ID = '44444444-4444-4444-8444-444444444444';

const AUTHORIZED_POLICY = {
  account_plan_setting: 'never_corpus',
  account_setting_id: '00000000-0000-4000-8000-000000000015',
  plan_authority_basis: 'signin_default',
  choice_offered: true,
  contribution_choice: 'unchosen',
  contribution_choice_id: null,
  contribution_choice_recorded_at: null,
  hosted_authorized: true,
  hosted_unauthorized_reason: null,
  contribution_authority_epoch: 0,
  show_research_contribution_notice: false,
  legal_challenge: {
    terms_version_id: '00000000-0000-4000-8000-000000000011',
    terms_version: 'terms-2026-08-11-aaaaaaaaaaaa',
    terms_effective_at: '2026-08-11T00:00:00.000Z',
    terms_url: 'https://www.dnaforge.com/terms',
    terms_content_sha256: 'a'.repeat(64),
    privacy_version_id: '00000000-0000-4000-8000-000000000012',
    privacy_version: 'privacy-2026-08-11-bbbbbbbbbbbb',
    privacy_effective_at: '2026-08-11T00:00:00.000Z',
    privacy_url: 'https://www.dnaforge.com/privacy',
    privacy_content_sha256: 'b'.repeat(64),
  },
  contribution_policy_generation: 'c'.repeat(64),
  contribution_choice_policy_generation: null,
  private_trial_limit: 3,
  private_trial_used: 3,
  private_trial_remaining: 0,
  private_trial_eligible: false,
};

function sseStream(events: readonly HostedStreamEvent[]): Response {
  const encoder = new TextEncoder();
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const event of events) {
        controller.enqueue(
          encoder.encode(`event: ${event.event}\ndata: ${JSON.stringify(event)}\n\n`)
        );
      }
      controller.close();
    },
  });
  return new Response(body, {
    status: 200,
    headers: { 'content-type': 'text/event-stream; charset=utf-8' },
  });
}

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

describe('registerHostedAiGatewayHandlers (native TypeScript turn runner)', () => {
  const previousGatewayUrl = process.env.DNAFORGE_HOSTED_AI_GATEWAY_URL;

  beforeEach(() => {
    state.handlers.clear();
    state.userDataDir = mkdtempSync(join(tmpdir(), 'hosted-gateway-ipc-'));
    state.db = createTestDb();
    createAgentStateCapsuleTable(state.db);
    process.env.DNAFORGE_HOSTED_AI_GATEWAY_URL = 'https://hosted.example.test';
  });

  afterEach(async () => {
    await shutdownHostedAiGatewayHandlers();
    vi.unstubAllGlobals();
    state.db?.close();
    state.db = null;
    if (state.userDataDir) rmSync(state.userDataDir, { recursive: true, force: true });
    state.userDataDir = '';
    if (previousGatewayUrl === undefined) delete process.env.DNAFORGE_HOSTED_AI_GATEWAY_URL;
    else process.env.DNAFORGE_HOSTED_AI_GATEWAY_URL = previousGatewayUrl;
  });

  it('runs hostedCodex:startTurn directly via HostedTurnRunner without spawning an app-server or loopback server', async () => {
    const gatewayBodies: HostedResponsesRequest[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn<typeof fetch>(async (url, init) => {
        const href = String(url);
        if (href.endsWith('/v1/hosted/contribution-policy')) {
          return Response.json(AUTHORIZED_POLICY, { status: 200 });
        }
        if (href.endsWith('/v1/hosted/responses')) {
          const headers = new Headers(init?.headers);
          const requestId = headers.get('x-request-id') ?? 'req-1';
          const body = JSON.parse(String(init?.body)) as HostedResponsesRequest;
          gatewayBodies.push(body);
          return sseStream([
            {
              v: HOSTED_GENERATION_WIRE_VERSION,
              seq: 0,
              requestId,
              runId: body.runId,
              turnId: body.turnId,
              stepSequence: body.stepSequence,
              event: 'accepted',
              reservationId: RESERVATION_ID,
              tier: body.tier,
              catalogVersion: 'catalog-1',
              rateCardVersion: 'rates-1',
              workflowTrace: {
                workflowRunId: WORKFLOW_RUN_ID,
                workflowStepId: WORKFLOW_STEP_ID,
              },
            },
            {
              v: HOSTED_GENERATION_WIRE_VERSION,
              seq: 1,
              requestId,
              runId: body.runId,
              turnId: body.turnId,
              stepSequence: body.stepSequence,
              event: 'text_delta',
              delta: 'Native runner answer.',
            },
            {
              v: HOSTED_GENERATION_WIRE_VERSION,
              seq: 2,
              requestId,
              runId: body.runId,
              turnId: body.turnId,
              stepSequence: body.stepSequence,
              event: 'finish',
              reservationId: RESERVATION_ID,
              usageEventId: USAGE_EVENT_ID,
              outcome: 'completed',
              usage: {
                status: 'reported',
                inputTokens: 40,
                outputTokens: 12,
                cacheReadTokens: null,
                cacheWriteTokens: null,
                reasoningTokens: null,
              },
              finishReason: { unified: 'stop', raw: 'stop' },
              workflowTrace: {
                workflowRunId: WORKFLOW_RUN_ID,
                workflowStepId: WORKFLOW_STEP_ID,
              },
              researchContributionNotice: null,
            },
          ]);
        }
        throw new Error(`Unexpected fetch URL: ${href}`);
      })
    );

    const fakeBridge = { callTool: vi.fn() } as unknown as AgentToolsBridgeServer;
    registerHostedAiGatewayHandlers({ getAgentToolsBridge: () => fakeBridge });

    const sender = fakeSender(1);
    const prepare = state.handlers.get('hostedCodex:prepareContribution')!;
    const startTurn = state.handlers.get('hostedCodex:startTurn')!;

    const prepared = await prepare(
      { sender },
      { workflowId: 'wf-1', runId: 'run-1', turnId: 'turn-1', workspacePath: null }
    );
    expect(prepared).toMatchObject({ ok: true, started: true });

    const result = (await startTurn(
      { sender },
      {
        workflowId: 'wf-1',
        runId: 'run-1',
        turnId: 'turn-1',
        tier: 'auto',
        developerInstructions: 'Answer concisely.',
        userMessage: 'Hello hosted AI.',
        priorConversationContext: null,
        workspaceOpen: false,
        stagedReferenceIds: [],
      }
    )) as HostedCodexTurnResult;

    expect(result).toMatchObject({
      ok: true,
      outcome: 'completed',
      text: 'Native runner answer.',
      artifact: {
        appServerVersion: 'native-ts',
        appServerSha256: 'native-ts',
        appServerTarget: `${process.platform}-${process.arch}`,
      },
      gateway: {
        gatewayOrigin: 'https://hosted.example.test',
        workflowRunId: WORKFLOW_RUN_ID,
        workflowStepId: WORKFLOW_STEP_ID,
      },
    });
    expect(gatewayBodies).toHaveLength(1);
    expect(gatewayBodies[0]!.tools.some((tool) => tool.name === 'dnaforge_execute_tool')).toBe(
      false
    );

    const turnEvents = sender.sent
      .filter((entry) => entry.channel === HOSTED_CODEX_TURN_EVENT_CHANNEL)
      .map((entry) => entry.payload as HostedCodexTurnEvent);
    expect(turnEvents).toEqual([
      {
        workflowId: 'wf-1',
        runId: 'run-1',
        turnId: 'turn-1',
        kind: 'text_delta',
        delta: 'Native runner answer.',
      },
    ]);

    const journalLines = readFileSync(
      join(state.userDataDir, 'logs', HOSTED_CODEX_TURN_JOURNAL_FILE),
      'utf8'
    )
      .trim()
      .split('\n');
    expect(journalLines).toHaveLength(1);
    expect(JSON.parse(journalLines[0]!)).toMatchObject({
      outcome: 'completed',
      artifact: {
        appServerVersion: 'native-ts',
        appServerSha256: 'native-ts',
        appServerTarget: `${process.platform}-${process.arch}`,
      },
      transport: {
        toolInventorySummary: { status: 'observed', projectionCount: 1 },
      },
    });
  });

  it('stops an active turn cleanly through hostedCodex:stopTurn', async () => {
    const encoder = new TextEncoder();
    const stopIntentBodies: unknown[] = [];
    let streamStartedResolve: (() => void) | null = null;
    const streamStarted = new Promise<void>((resolve) => {
      streamStartedResolve = resolve;
    });

    vi.stubGlobal(
      'fetch',
      vi.fn<typeof fetch>(async (url, init) => {
        const href = String(url);
        if (href.endsWith('/v1/hosted/contribution-policy')) {
          return Response.json(AUTHORIZED_POLICY, { status: 200 });
        }
        if (href.endsWith('/v1/hosted/workflow-stop-intent')) {
          stopIntentBodies.push(JSON.parse(String(init?.body)));
          return Response.json(
            {
              workflow_run_id: WORKFLOW_RUN_ID,
              workflow_step_id: WORKFLOW_STEP_ID,
              idempotent: false,
            },
            { status: 200 }
          );
        }
        if (href.endsWith('/v1/hosted/responses')) {
          const headers = new Headers(init?.headers);
          const requestId = headers.get('x-request-id') ?? 'req-stop';
          const body = JSON.parse(String(init?.body)) as HostedResponsesRequest;
          const streamBody = new ReadableStream<Uint8Array>({
            start(controller) {
              const accepted: HostedStreamEvent = {
                v: HOSTED_GENERATION_WIRE_VERSION,
                seq: 0,
                requestId,
                runId: body.runId,
                turnId: body.turnId,
                stepSequence: body.stepSequence,
                event: 'accepted',
                reservationId: RESERVATION_ID,
                tier: body.tier,
                catalogVersion: 'catalog-1',
                rateCardVersion: 'rates-1',
                workflowTrace: {
                  workflowRunId: WORKFLOW_RUN_ID,
                  workflowStepId: WORKFLOW_STEP_ID,
                },
              };
              const delta: HostedStreamEvent = {
                v: HOSTED_GENERATION_WIRE_VERSION,
                seq: 1,
                requestId,
                runId: body.runId,
                turnId: body.turnId,
                stepSequence: body.stepSequence,
                event: 'text_delta',
                delta: 'Partial before stop',
              };
              controller.enqueue(
                encoder.encode(`event: accepted\ndata: ${JSON.stringify(accepted)}\n\n`)
              );
              controller.enqueue(
                encoder.encode(`event: text_delta\ndata: ${JSON.stringify(delta)}\n\n`)
              );
              streamStartedResolve?.();
            },
          });
          return new Response(streamBody, {
            status: 200,
            headers: { 'content-type': 'text/event-stream; charset=utf-8' },
          });
        }
        throw new Error(`Unexpected fetch URL: ${href}`);
      })
    );

    const fakeBridge = { callTool: vi.fn() } as unknown as AgentToolsBridgeServer;
    registerHostedAiGatewayHandlers({ getAgentToolsBridge: () => fakeBridge });

    const sender = fakeSender(2);
    const prepare = state.handlers.get('hostedCodex:prepareContribution')!;
    const startTurn = state.handlers.get('hostedCodex:startTurn')!;
    const stopTurn = state.handlers.get('hostedCodex:stopTurn')!;

    await prepare(
      { sender },
      { workflowId: 'wf-2', runId: 'run-2', turnId: 'turn-2', workspacePath: null }
    );

    const pendingTurn = startTurn(
      { sender },
      {
        workflowId: 'wf-2',
        runId: 'run-2',
        turnId: 'turn-2',
        tier: 'auto',
        developerInstructions: 'Answer concisely.',
        userMessage: 'Stream slowly.',
        priorConversationContext: null,
        workspaceOpen: false,
        stagedReferenceIds: [],
      }
    ) as Promise<HostedCodexTurnResult>;

    await streamStarted;
    await vi.waitFor(() => {
      expect(sender.sent.some((entry) => entry.channel === HOSTED_CODEX_TURN_EVENT_CHANNEL)).toBe(
        true
      );
    });

    await expect(
      stopTurn({ sender }, { workflowId: 'wf-2', runId: 'run-2', turnId: 'turn-2' })
    ).resolves.toEqual({ ok: true });

    await expect(pendingTurn).resolves.toMatchObject({
      ok: true,
      outcome: 'stopped',
      text: 'Partial before stop',
    });
    expect(stopIntentBodies).toEqual([
      {
        workflow_run_id: WORKFLOW_RUN_ID,
        workflow_step_id: WORKFLOW_STEP_ID,
        client_workflow_id: 'wf-2',
        client_run_id: 'run-2',
      },
    ]);
  });
});
