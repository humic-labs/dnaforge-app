// @electron-lane linux
import { ELECTRON_MAIN, BUILD_ENV_LOCAL } from './helpers/electron-application-paths';
import { type ElectronApplication, type Page } from '@playwright/test';
import { createHash } from 'crypto';
import {
  encodeHostedSseEvent,
  HOSTED_TELEMETRY_ACTOR_HEADER,
  parseHostedTelemetryActorContext,
  HOSTED_REQUEST_SIZE_WARNING_BYTES,
  HostedResponsesRequestSchema,
  HOSTED_TOOL_DISCOVERY_NAME,
  HOSTED_TOOL_DISPATCH_NAME,
  hostedResponsesFunctionWireName,
  MAX_HOSTED_WHOLE_REQUEST_BYTES,
  type HostedResponsesRequest,
  type HostedStreamEvent,
} from '../../packages/core/hosted-ai-contract/src';
import { createServer, type IncomingMessage, type Server } from 'http';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'fs';
import { homedir, tmpdir } from 'os';
import { basename, dirname, join } from 'path';
import { parseSequencePackageDocument } from '../../apps/desktop/src/db/sequence-package';
import { hostedCodexStoppedAnswer } from '../../apps/desktop/src/shared/hosted-codex-stopped-answer';
import type { HostedCodexTurnJournalRecord } from '../../apps/desktop/src/main/hosted-codex/turn-journal';
import rendererToolManifest from '../../packages/core/agent-tools/renderer-tool-manifest.json';
import {
  closeAndVerifyExited,
  launchFixtureElectron,
  ELECTRON_E2E_API_PORT,
  expect,
  resolveSequenceDocumentId,
  stopFixtureOwnedSidecar,
  test,
} from './electron-fixtures';
import { e2eSessionToken } from './fixtures/session-token';
import { createDisposableScenarioTestProfile } from '../helpers/disposable-scenario-profile';
import { stopE2eOwnedElectronProcesses } from './helpers/e2e-owned-processes';
import { resolveElectronE2eSidecarRuntime } from './helpers/e2e-sidecar-runtime';
import { mountedScenarioFolder } from './helpers/mounted-scenario-folder';
import type { DesktopTestWindow } from '../helpers/desktop-test-window';
import {
  resolveMigratedFixtureSequence,
  sequenceFixtureTreeItem,
} from './helpers/workspace-file-tree-readiness';

const TEST_USERDATA_ROOT = join(homedir(), '.waypoint-test');

const ACCOUNT_ID = 'acct-hosted-e2e';
const DESKTOP_SESSION_ID = 'session-hosted-e2e';
const ACCOUNT_SETTING_ID = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const CONTRIBUTION_CHOICE_ID = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
const TERMS_VERSION_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const PRIVACY_VERSION_ID = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const TERMS_HASH = 'a'.repeat(64);
const PRIVACY_HASH = 'b'.repeat(64);
const POLICY_GENERATION = 'c'.repeat(64);
const WORKFLOW_RUN_ID = '11111111-1111-4111-8111-111111111111';
const WORKFLOW_STEP_ID = '22222222-2222-4222-8222-222222222222';
const PROVIDER_CALL_ID = 'hosted-list-files-call';
const REPLAY_ACCESSION = 'NC_000000.1';
const EXTERNAL_REPLAY_DIR = join(__dirname, '../../apps/api/tests/fixtures/external/replay');

function managedImportProductPath(workspaceRoot: string, documentId: string): string {
  const importsRoot = join(workspaceRoot, 'imports');
  for (const entry of readdirSync(importsRoot, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const packageRoot = join(importsRoot, entry.name);
    const markerPath = join(packageRoot, '.forge', 'plasmid.json');
    if (!existsSync(markerPath)) continue;
    const document = parseSequencePackageDocument(readFileSync(markerPath, 'utf8'));
    if (document.id === documentId) return join(packageRoot, document.product.file);
  }
  throw new Error(`Managed import package ${documentId} was not found.`);
}

function stubTicketId(toolCallId: string): string {
  const suffix = createHash('sha256').update(toolCallId).digest('hex').slice(0, 12);
  return `00000000-0000-4000-8000-${suffix}`;
}

function stubTicketToken(toolCallId: string): string {
  const payload = Buffer.from(JSON.stringify({ id: stubTicketId(toolCallId) }), 'utf8').toString(
    'base64url'
  );
  return `${payload}.signature`;
}

interface StubToolStepContext {
  readonly observations: readonly Record<string, unknown>[];
  readonly request: HostedResponsesRequest;
}

interface StubToolStep {
  readonly toolCallId: string;
  readonly name: string;
  readonly requiresUserApproval?: boolean;
  readonly input:
    | Record<string, unknown>
    | ((context: StubToolStepContext) => Record<string, unknown>);
}

interface StubToolTicket extends StubToolStep {
  readonly ticketId: string;
  readonly claimId: string;
}

interface StubGateway {
  readonly url: string;
  readonly startedFlowNonces: string[];
  readonly contributionChoices: Array<Record<string, unknown>>;
  readonly contributionPolicyReads: string[];
  readonly responsesRequests: HostedResponsesRequest[];
  readonly actorHeaders: Array<string | undefined>;
  readonly titleResponsesRequests: HostedResponsesRequest[];
  readonly observations: Array<Record<string, unknown>>;
  readonly toolClaims: Array<Record<string, unknown>>;
  readonly toolClaimCompletions: Array<Record<string, unknown>>;
  readonly toolClaimCancellations: Array<Record<string, unknown>>;
  readonly cancelledStreams: string[];
  readonly cancelledStreamTimes: number[];
  readonly stopIntents: Array<Record<string, unknown>>;
  readonly stopSequence: string[];
  readonly legacyRequests: string[];
  readonly releaseContributionSave: () => void;
  readonly close: () => Promise<void>;
}

interface StubGatewayOptions {
  readonly legalAcceptanceMissing?: boolean;
  readonly contributionRefusal?: 'legal_acceptance_missing' | 'contribution_policy_stale';
  readonly initialContribution?: 'unchosen' | 'joined' | 'withdrawn';
  readonly privateTrialUsed?: number;
  readonly failFirstPolicyReadAfterWithdrawal?: boolean;
  readonly holdContributionSave?: boolean;
  readonly holdFirstStream?: boolean;
  readonly heldFirstStreamText?: string;
  readonly stallStopIntent?: boolean;
  readonly toolSteps?: readonly StubToolStep[];
  readonly finalText?: string | ((context: StubToolStepContext) => string);
  readonly reasoningContinuity?: {
    readonly itemId: string;
    readonly encryptedContent?: string;
  };
  readonly terminalError?: {
    readonly stepSequence: number;
    readonly code: string;
    readonly httpStatusCode?: number;
    readonly retryable: boolean;
  };
}

function readBody(req: IncomingMessage): Promise<Record<string, unknown>> {
  return new Promise((resolve) => {
    let body = '';
    req.on('data', (chunk) => (body += String(chunk)));
    req.on('end', () => {
      try {
        resolve(JSON.parse(body || '{}') as Record<string, unknown>);
      } catch {
        resolve({});
      }
    });
  });
}

function legalChallenge() {
  return {
    terms_version_id: TERMS_VERSION_ID,
    terms_version: 'terms-2026-08-01-aaaaaaaaaaaa',
    terms_effective_at: '2026-08-01T00:00:00.000Z',
    terms_url: 'https://www.dnaforge.com/terms',
    terms_content_sha256: TERMS_HASH,
    privacy_version_id: PRIVACY_VERSION_ID,
    privacy_version: 'privacy-2026-08-01-bbbbbbbbbbbb',
    privacy_effective_at: '2026-08-01T00:00:00.000Z',
    privacy_url: 'https://www.dnaforge.com/privacy',
    privacy_content_sha256: PRIVACY_HASH,
  } as const;
}

function contributionPolicy(choice: 'unchosen' | 'joined' | 'withdrawn', privateTrialUsed = 0) {
  const joined = choice === 'joined';
  const decided = choice !== 'unchosen';
  return {
    account_plan_setting: choice !== 'withdrawn' ? 'research_contribution' : 'never_corpus',
    account_setting_id: ACCOUNT_SETTING_ID,
    plan_authority_basis: joined ? 'explicit_contribution_choice' : 'signin_default',
    choice_offered: true,
    contribution_choice: choice,
    contribution_choice_id: decided ? CONTRIBUTION_CHOICE_ID : null,
    contribution_choice_recorded_at: decided ? '2026-08-13T00:00:00.000Z' : null,
    hosted_authorized: true,
    hosted_unauthorized_reason: null,
    contribution_authority_epoch: choice === 'withdrawn' ? 2 : joined ? 1 : 0,
    show_research_contribution_notice: false,
    legal_challenge: legalChallenge(),
    contribution_policy_generation: POLICY_GENERATION,
    contribution_choice_policy_generation: decided ? POLICY_GENERATION : null,
    private_trial_limit: 3,
    private_trial_used: Math.min(3, privateTrialUsed),
    private_trial_remaining: 0,
    private_trial_eligible: false,
  } as const;
}

function contributionReceipt(choice: 'joined' | 'withdrawn') {
  const joined = choice === 'joined';
  return {
    contribution_choice_id: CONTRIBUTION_CHOICE_ID,
    receipt_choice: choice,
    current_contribution_choice: choice,
    hosted_authorized: true,
    idempotent: false,
    contribution_authority_epoch: joined ? 3 : 2,
    contribution_choice_policy_generation: POLICY_GENERATION,
    contribution_policy_generation: POLICY_GENERATION,
    account_setting_id: ACCOUNT_SETTING_ID,
  } as const;
}

function streamBase(
  request: HostedResponsesRequest,
  requestId: string,
  seq: number
): Pick<HostedStreamEvent, 'v' | 'seq' | 'requestId' | 'runId' | 'turnId' | 'stepSequence'> {
  return {
    v: 2,
    seq,
    requestId,
    runId: request.runId,
    turnId: request.turnId,
    stepSequence: request.stepSequence,
  };
}

function finishEvent(
  request: HostedResponsesRequest,
  requestId: string,
  reservationId: string,
  seq: number,
  reason: 'tool-calls' | 'stop'
): HostedStreamEvent {
  return {
    ...streamBase(request, requestId, seq),
    event: 'finish',
    reservationId,
    usageEventId: null,
    outcome: 'completed',
    usage: {
      status: 'reported',
      inputTokens: 20,
      outputTokens: 5,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
      reasoningTokens: 0,
    },
    finishReason: { unified: reason, raw: reason },
    workflowTrace:
      reason === 'tool-calls'
        ? { workflowRunId: WORKFLOW_RUN_ID, workflowStepId: WORKFLOW_STEP_ID }
        : null,
    researchContributionNotice: null,
  };
}

function sendSse(res: import('http').ServerResponse, events: readonly HostedStreamEvent[]): void {
  res.writeHead(200, {
    'content-type': 'text/event-stream; charset=utf-8',
    'cache-control': 'no-cache',
    connection: 'close',
  });
  res.end(events.map((event) => encodeHostedSseEvent(event)).join(''));
}

function responseToolNames(request: HostedResponsesRequest): string[] {
  return request.tools.flatMap((tool) => (typeof tool.name === 'string' ? [tool.name] : []));
}

const HOSTED_BASE_TOOL_NAMES = [
  hostedResponsesFunctionWireName(HOSTED_TOOL_DISCOVERY_NAME),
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
  'request_user_input',
];
const RENDERER_ACTION_WIRE_NAMES = new Set(
  rendererToolManifest.tools.map((tool) => hostedResponsesFunctionWireName(tool.name))
);

function expectProjectedHostedOffer(
  request: HostedResponsesRequest,
  discovered: readonly string[] = []
): void {
  const names = responseToolNames(request);
  expect(names).not.toContain(hostedResponsesFunctionWireName(HOSTED_TOOL_DISPATCH_NAME));
  expect(names).toEqual(
    expect.arrayContaining([
      ...HOSTED_BASE_TOOL_NAMES,
      ...discovered.map((name) => hostedResponsesFunctionWireName(name)),
    ])
  );
  const actions = names.filter((name) => !HOSTED_BASE_TOOL_NAMES.includes(name));
  expect(actions.filter((name) => !RENDERER_ACTION_WIRE_NAMES.has(name))).toEqual([]);
  expect(actions.length).toBeLessThanOrEqual(32);
}

async function startStubGateway(options: StubGatewayOptions = {}): Promise<StubGateway> {
  const startedFlowNonces: string[] = [];
  const contributionChoices: Array<Record<string, unknown>> = [];
  const contributionPolicyReads: string[] = [];
  const responsesRequests: HostedResponsesRequest[] = [];
  const actorHeaders: Array<string | undefined> = [];
  const titleResponsesRequests: HostedResponsesRequest[] = [];
  const observations: Array<Record<string, unknown>> = [];
  const toolClaims: Array<Record<string, unknown>> = [];
  const toolClaimCompletions: Array<Record<string, unknown>> = [];
  const toolClaimCancellations: Array<Record<string, unknown>> = [];
  const cancelledStreams: string[] = [];
  const cancelledStreamTimes: number[] = [];
  const stopIntents: Array<Record<string, unknown>> = [];
  const stopSequence: string[] = [];
  const legacyRequests: string[] = [];
  const toolSteps: readonly StubToolStep[] = options.toolSteps ?? [
    {
      toolCallId: PROVIDER_CALL_ID,
      name: 'list_files',
      input: { recursive: true },
    },
  ];
  const tickets = new Map<string, StubToolTicket>(
    toolSteps
      .filter((step) => step.name !== HOSTED_TOOL_DISCOVERY_NAME)
      .map((step, index) => [
        stubTicketToken(step.toolCallId),
        {
          ...step,
          ticketId: stubTicketId(step.toolCallId),
          claimId: `10000000-0000-4000-8000-${String(index + 1).padStart(12, '0')}`,
        },
      ])
  );
  const claimsById = new Map([...tickets.values()].map((ticket) => [ticket.claimId, ticket]));
  let contributionChoice = options.initialContribution ?? 'unchosen';
  let legalAcceptanceMissing = options.legalAcceptanceMissing ?? false;
  let exchanges = 0;
  let privateTrialUsed = options.privateTrialUsed ?? 0;
  let pendingPolicyReadFailures = 0;
  let releaseContributionSave = () => {};
  const contributionSave = options.holdContributionSave
    ? new Promise<void>((resolve) => {
        releaseContributionSave = resolve;
      })
    : Promise.resolve();

  const toolClaimPayload = (
    ticket: StubToolTicket,
    status: 'claimed' | 'completed' | 'canceled'
  ) => ({
    claim_id: ticket.claimId,
    status,
    tool_ticket_id: ticket.ticketId,
    tool_name: ticket.name,
    expires_at: new Date(Date.now() + 60_000).toISOString(),
    version: 1,
    already_applied: false,
  });

  const server: Server = createServer(async (req, res) => {
    res.setHeader('content-type', 'application/json');

    if (req.method === 'POST' && req.url === '/v1/hosted/workflow-stop-intent') {
      const body = await readBody(req);
      stopIntents.push(body);
      if (options.stallStopIntent) return;
      await new Promise((resolve) => setTimeout(resolve, 200));
      stopSequence.push('intent-recorded');
      res.writeHead(200).end(
        JSON.stringify({
          workflow_run_id: body.workflow_run_id,
          workflow_step_id: body.workflow_step_id,
          idempotent: false,
        })
      );
      return;
    }

    if (req.method === 'POST' && req.url?.startsWith('/api/desktop-auth/start')) {
      const body = await readBody(req);
      if (typeof body.flow_nonce === 'string') startedFlowNonces.push(body.flow_nonce);
      res
        .writeHead(200)
        .end(
          JSON.stringify({ ok: true, expires_at: new Date(Date.now() + 600_000).toISOString() })
        );
      return;
    }
    if (req.method === 'POST' && req.url?.startsWith('/api/desktop-auth/exchange')) {
      exchanges += 1;
      if (exchanges > 1) legalAcceptanceMissing = false;
      res.writeHead(200).end(
        JSON.stringify({
          access_token: 'fake.hosted.desktop.token',
          refresh_token: 'fake-hosted-refresh',
          token_type: 'Bearer',
          expires_at: new Date(Date.now() + 3_600_000).toISOString(),
          account_id: ACCOUNT_ID,
          desktop_session_id:
            exchanges > 1 ? '33333333-3333-4333-8333-333333333333' : DESKTOP_SESSION_ID,
        })
      );
      return;
    }
    if (req.method === 'GET' && req.url?.startsWith('/v1/hosted/route-availability')) {
      res
        .writeHead(200)
        .end(
          JSON.stringify(
            legalAcceptanceMissing
              ? { available: false, reason: 'sign_in_required' }
              : { available: true }
          )
        );
      return;
    }
    if (req.method === 'GET' && req.url?.startsWith('/v1/hosted/catalog')) {
      res.writeHead(200).end(
        JSON.stringify({
          version: 2,
          catalogVersion: 'e2e-stub',
          tiers: [
            { tier: 'auto', available: true },
            { tier: 'deep', available: true },
          ],
        })
      );
      return;
    }
    if (req.method === 'GET' && req.url?.startsWith('/v1/hosted/contribution-policy')) {
      if (pendingPolicyReadFailures > 0) {
        pendingPolicyReadFailures -= 1;
        contributionPolicyReads.push(`failed:${contributionChoice}`);
        res.writeHead(503).end(JSON.stringify({ error: 'transient_policy_read_failure' }));
        return;
      }
      contributionPolicyReads.push(`ok:${contributionChoice}`);
      const policy = contributionPolicy(contributionChoice, privateTrialUsed);
      res.writeHead(200).end(
        JSON.stringify(
          legalAcceptanceMissing
            ? {
                ...policy,
                hosted_authorized: false,
                hosted_unauthorized_reason: 'legal_acceptance_missing',
                private_trial_eligible: false,
                private_trial_remaining: 0,
              }
            : policy
        )
      );
      return;
    }
    if (req.method === 'POST' && req.url?.startsWith('/v1/hosted/contribution-policy')) {
      const body = await readBody(req);
      contributionChoices.push(body);
      if (options.contributionRefusal) {
        res.writeHead(409).end(JSON.stringify({ error: options.contributionRefusal }));
        return;
      }
      if (body.choice !== 'joined' && body.choice !== 'withdrawn') {
        res.writeHead(400).end(JSON.stringify({ error: 'invalid_contribution_choice' }));
        return;
      }
      await contributionSave;
      contributionChoice = body.choice;
      if (body.choice === 'withdrawn' && options.failFirstPolicyReadAfterWithdrawal) {
        pendingPolicyReadFailures = 1;
      }
      res.writeHead(200).end(JSON.stringify(contributionReceipt(body.choice)));
      return;
    }
    if (req.method === 'POST' && req.url?.startsWith('/v1/hosted/responses')) {
      const parsed = HostedResponsesRequestSchema.safeParse(await readBody(req));
      const requestId = req.headers['x-request-id'];
      if (!parsed.success || typeof requestId !== 'string') {
        console.error('[HostedE2E] Responses contract refusal:', {
          requestIdType: typeof requestId,
          issues: parsed.success
            ? []
            : parsed.error.issues.map(({ code, message, path }) => ({ code, message, path })),
        });
        res.writeHead(400).end(JSON.stringify({ error: 'invalid_request' }));
        return;
      }
      const request = parsed.data;
      const titleRequest = request.input.some(
        (item) =>
          item !== null &&
          typeof item === 'object' &&
          !Array.isArray(item) &&
          item.role === 'developer' &&
          JSON.stringify(item.content).includes('Name this conversation for a chat history list.')
      );
      (titleRequest ? titleResponsesRequests : responsesRequests).push(request);
      if (!titleRequest) {
        const actorHeader = req.headers[HOSTED_TELEMETRY_ACTOR_HEADER];
        actorHeaders.push(typeof actorHeader === 'string' ? actorHeader : undefined);
      }
      if (contributionChoice === 'unchosen' && request.stepSequence === 0) {
        privateTrialUsed += 1;
      }
      const reservationId =
        request.stepSequence === 0
          ? '44444444-4444-4444-8444-444444444444'
          : '55555555-5555-4555-8555-555555555555';
      const accepted: HostedStreamEvent = {
        ...streamBase(request, requestId, 0),
        event: 'accepted',
        reservationId,
        tier: request.tier,
        catalogVersion: 'e2e-stub',
        rateCardVersion: 'e2e-rate-v1',
        workflowTrace: { workflowRunId: WORKFLOW_RUN_ID, workflowStepId: WORKFLOW_STEP_ID },
      };
      if (titleRequest) {
        sendSse(res, [
          accepted,
          {
            ...streamBase(request, requestId, 1),
            event: 'text_delta',
            delta: 'Inspect workspace files',
          },
          finishEvent(request, requestId, reservationId, 2, 'stop'),
        ]);
        return;
      }
      if (options.terminalError?.stepSequence === request.stepSequence) {
        const error: HostedStreamEvent = {
          ...streamBase(request, requestId, 1),
          event: 'error',
          reservationId,
          code: options.terminalError.code,
          message: 'The provider request ended with a safe classified failure.',
          ...(options.terminalError.httpStatusCode
            ? { httpStatusCode: options.terminalError.httpStatusCode }
            : {}),
          retryable: options.terminalError.retryable,
          reservationDisposition: 'settled',
        };
        sendSse(res, [accepted, error]);
        return;
      }
      if (options.holdFirstStream && request.stepSequence === 0) {
        res.writeHead(200, {
          'content-type': 'text/event-stream; charset=utf-8',
          'cache-control': 'no-cache',
          connection: 'close',
        });
        res.write(encodeHostedSseEvent(accepted));
        if (options.heldFirstStreamText) {
          res.write(
            encodeHostedSseEvent({
              ...streamBase(request, requestId, 1),
              event: 'text_delta',
              delta: options.heldFirstStreamText,
            })
          );
        }
        res.once('close', () => {
          cancelledStreams.push(requestId);
          cancelledStreamTimes.push(Date.now());
          stopSequence.push('stream-closed');
        });
        return;
      }
      const scriptedStep = toolSteps[request.stepSequence];
      if (scriptedStep) {
        const input =
          typeof scriptedStep.input === 'function'
            ? scriptedStep.input({ observations, request })
            : scriptedStep.input;
        const reasoningEvents: HostedStreamEvent[] = options.reasoningContinuity
          ? [
              {
                ...streamBase(request, requestId, 1),
                event: 'reasoning_delta',
                summary: true,
                delta: 'Inspecting the workspace.',
              },
              ...(options.reasoningContinuity.encryptedContent
                ? [
                    {
                      ...streamBase(request, requestId, 2),
                      event: 'reasoning_continuation' as const,
                      itemId: options.reasoningContinuity.itemId,
                      encryptedContent: options.reasoningContinuity.encryptedContent,
                    },
                  ]
                : []),
            ]
          : [];
        const toolCall: HostedStreamEvent =
          scriptedStep.name === HOSTED_TOOL_DISCOVERY_NAME
            ? {
                ...streamBase(request, requestId, reasoningEvents.length + 1),
                event: 'child_tool_call',
                toolCallId: scriptedStep.toolCallId,
                name: hostedResponsesFunctionWireName(HOSTED_TOOL_DISCOVERY_NAME),
                input,
              }
            : {
                ...streamBase(request, requestId, reasoningEvents.length + 1),
                event: 'tool_call',
                toolCallId: scriptedStep.toolCallId,
                name: scriptedStep.name,
                input,
                ticket: {
                  token: stubTicketToken(scriptedStep.toolCallId),
                  expiresAt: new Date(Date.now() + 60_000).toISOString(),
                  providerCallId: scriptedStep.toolCallId,
                  toolName: scriptedStep.name,
                  requiresUserApproval: scriptedStep.requiresUserApproval ?? false,
                },
              };
        sendSse(res, [
          accepted,
          ...reasoningEvents,
          toolCall,
          finishEvent(request, requestId, reservationId, reasoningEvents.length + 2, 'tool-calls'),
        ]);
        return;
      }
      const observedText = JSON.stringify(observations.at(-1) ?? {});
      const observedGenBankName =
        observedText.match(/[^"/]+\.gb/)?.[0] ??
        observedSequenceDocumentName(observations.at(-1)) ??
        'NO_GENBANK_FILE';
      const finalText =
        typeof options.finalText === 'function'
          ? options.finalText({ observations, request })
          : (options.finalText ??
            `Hosted inspected the workspace and found ${observedGenBankName}.`);
      const text: HostedStreamEvent = {
        ...streamBase(request, requestId, 1),
        event: 'text_delta',
        delta: finalText,
      };
      sendSse(res, [accepted, text, finishEvent(request, requestId, reservationId, 2, 'stop')]);
      return;
    }
    if (req.method === 'POST' && req.url?.startsWith('/v1/hosted/tool-claim/complete')) {
      const body = await readBody(req);
      toolClaimCompletions.push(body);
      const ticket = typeof body.claim_id === 'string' ? claimsById.get(body.claim_id) : undefined;
      if (!ticket) {
        res.writeHead(400).end(JSON.stringify({ error: 'invalid_claim' }));
        return;
      }
      res.writeHead(200).end(JSON.stringify(toolClaimPayload(ticket, 'completed')));
      return;
    }
    if (req.method === 'POST' && req.url?.startsWith('/v1/hosted/tool-claim/cancel')) {
      const body = await readBody(req);
      toolClaimCancellations.push(body);
      const ticket = typeof body.claim_id === 'string' ? claimsById.get(body.claim_id) : undefined;
      if (!ticket) {
        res.writeHead(400).end(JSON.stringify({ error: 'invalid_claim' }));
        return;
      }
      res.writeHead(200).end(JSON.stringify(toolClaimPayload(ticket, 'canceled')));
      return;
    }
    if (req.method === 'POST' && req.url === '/v1/hosted/tool-claim') {
      const body = await readBody(req);
      toolClaims.push(body);
      const ticket =
        typeof body.tool_ticket === 'string' ? tickets.get(body.tool_ticket) : undefined;
      if (!ticket) {
        res.writeHead(400).end(JSON.stringify({ error: 'invalid_ticket' }));
        return;
      }
      res.writeHead(200).end(JSON.stringify(toolClaimPayload(ticket, 'claimed')));
      return;
    }
    if (req.method === 'POST' && req.url?.startsWith('/v1/hosted/tool-observation')) {
      const observation = await readBody(req);
      observations.push(observation);
      const ticket =
        typeof observation.tool_ticket === 'string'
          ? tickets.get(observation.tool_ticket)
          : undefined;
      if (!ticket) {
        res.writeHead(400).end(JSON.stringify({ error: 'invalid_ticket' }));
        return;
      }
      res.writeHead(200).end(
        JSON.stringify({
          ticket_id: ticket.ticketId,
          workflow_run_id: WORKFLOW_RUN_ID,
          workflow_step_id: WORKFLOW_STEP_ID,
          provider_call_id: ticket.toolCallId,
          tool_name: ticket.name,
        })
      );
      return;
    }
    if (req.method === 'POST' && req.url?.startsWith('/v1/hosted/workflow-terminal')) {
      res.writeHead(200).end(
        JSON.stringify({
          workflow_run_id: WORKFLOW_RUN_ID,
          workflow_step_id: WORKFLOW_STEP_ID,
          canary_lease_id: '66666666-6666-4666-8666-666666666666',
          final_status: 'cancelled',
          idempotent: false,
        })
      );
      return;
    }
    if (req.url?.startsWith('/v1/hosted/agent/')) {
      legacyRequests.push(req.url);
      res.writeHead(404).end(JSON.stringify({ error: 'legacy_hosted_route_disabled' }));
      return;
    }
    res.writeHead(404).end(JSON.stringify({ error: 'not_found' }));
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = (server.address() as { port: number }).port;
  return {
    url: `http://127.0.0.1:${port}`,
    startedFlowNonces,
    contributionChoices,
    contributionPolicyReads,
    responsesRequests,
    actorHeaders,
    titleResponsesRequests,
    observations,
    toolClaims,
    toolClaimCompletions,
    toolClaimCancellations,
    cancelledStreams,
    cancelledStreamTimes,
    stopIntents,
    stopSequence,
    legacyRequests,
    releaseContributionSave,
    close: () =>
      new Promise<void>((resolve) => {
        releaseContributionSave();
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
}

function launchEnv(gatewayUrl: string): NodeJS.ProcessEnv {
  const { DESKTOP_DEV_PORT: _devPort, ELECTRON_RUN_AS_NODE: _asNode, ...rest } = process.env;
  const replayDir = rest.EXTERNAL_REPLAY_DIR ?? EXTERNAL_REPLAY_DIR;
  if (!existsSync(replayDir)) {
    throw new Error(`Hosted external-tool replay directory is missing: ${replayDir}`);
  }
  return {
    ...rest,
    EXTERNAL_REPLAY_DIR: replayDir,
    WAYPOINT_ENVIRONMENT: rest.WAYPOINT_ENVIRONMENT ?? 'test',
    NCBI_API_KEY: '',
    NCBI_TOOL_EMAIL: '',
    DNAFORGE_HOSTED_AI_GATEWAY_URL: gatewayUrl,
    DNAFORGE_TELEMETRY_ACTOR: 'ci',
    DNAFORGE_TELEMETRY_CI_RUN_ID: rest.GITHUB_RUN_ID || '3782',
    WAYPOINT_WEB_BASE_URL: gatewayUrl,
    ELECTRON_DISABLE_GPU: '1',
    DNAFORGE_MCP_SESSION_TOKEN: e2eSessionToken(),
    HOSTED_E2E_DIAGNOSTICS: rest.HOSTED_E2E_DIAGNOSTICS === '1' || rest.CI ? '1' : undefined,
    NODE_ENV: 'test',
    WAYPOINT_TEST: '1',
  };
}

const HOSTED_SIDECAR_PORT = resolveElectronE2eSidecarRuntime({
  env: process.env,
  defaultPort: ELECTRON_E2E_API_PORT,
  ownership: 'electron',
}).apiPort;

async function launchHostedApp(
  gatewayUrl: string,
  workspaceDir: string,
  userDataDir: string
): Promise<ElectronApplication> {
  await stopE2eOwnedElectronProcesses(ELECTRON_MAIN, HOSTED_SIDECAR_PORT);
  await test.step('Stop the fixture-owned sidecar before Hosted launch', () =>
    stopFixtureOwnedSidecar());
  await expect
    .poll(
      () =>
        fetch(`http://127.0.0.1:${HOSTED_SIDECAR_PORT}/health`)
          .then(() => false)
          .catch(() => true),
      {
        timeout: 30_000,
        message: `waiting for the previous app-owned sidecar on :${HOSTED_SIDECAR_PORT} to exit`,
      }
    )
    .toBe(true);
  writeFileSync(BUILD_ENV_LOCAL, `API_PORT=${HOSTED_SIDECAR_PORT}\n`);
  const app = await launchFixtureElectron(userDataDir, {
    args: [
      '--password-store=basic',
      ...(process.env.CI ? ['--no-sandbox'] : []),
      ELECTRON_MAIN,
      '--e2e',
      `--e2e-owned-sidecar-port=${HOSTED_SIDECAR_PORT}`,
      `--workspace=${workspaceDir}`,
      `--user-data-dir=${userDataDir}`,
    ],
    env: launchEnv(gatewayUrl),
    timeout: 30_000,
  });
  if (process.env.HOSTED_E2E_DIAGNOSTICS === '1' || process.env.CI) {
    app.process().stdout?.on('data', (chunk: Buffer | string) => process.stdout.write(chunk));
    app.process().stderr?.on('data', (chunk: Buffer | string) => process.stderr.write(chunk));
  }
  let page: Page | undefined;
  const rendererFailures: string[] = [];
  try {
    page = await app.firstWindow();
    page.on('pageerror', (error) => rendererFailures.push(error.message));
    page.on('requestfailed', (request) => {
      rendererFailures.push(`${request.url()}: ${request.failure()?.errorText ?? 'unknown'}`);
    });
    await mountHostedWorkspace(page, workspaceDir);
    await waitForHostedSidecar(page);
    return app;
  } catch (error) {
    const windows = await app
      .evaluate(({ BrowserWindow }) =>
        BrowserWindow.getAllWindows().map((window) => ({
          id: window.id,
          url: window.webContents.getURL(),
          loading: window.webContents.isLoading(),
          loadingMainFrame: window.webContents.isLoadingMainFrame(),
          rendererPid: window.webContents.getOSProcessId(),
          crashed: window.webContents.isCrashed(),
        }))
      )
      .catch((failure: unknown) => String(failure));
    const renderer = await page
      ?.evaluate(() => ({
        url: location.href,
        readyState: document.readyState,
        title: document.title,
        body: document.body?.innerText.slice(0, 4_000),
        scripts: Array.from(document.scripts, (script) => script.src),
        bridge: typeof (window as unknown as { __test?: unknown }).__test,
      }))
      .catch((failure: unknown) => String(failure));
    const bootLogPath = join(userDataDir, 'logs', 'main-boot.log');
    const diagnostics = JSON.stringify(
      {
        phase: 'before Hosted startup failure teardown',
        windows,
        renderer,
        rendererFailures,
        bootLog: existsSync(bootLogPath)
          ? readFileSync(bootLogPath, 'utf8').slice(-32_000)
          : 'not created',
      },
      null,
      2
    );
    console.error(`[hosted-startup-diagnostics] ${diagnostics}`);
    await test.info().attach('hosted-startup-diagnostics', {
      body: diagnostics,
      contentType: 'application/json',
    });
    await closeHostedApp(app);
    throw error;
  }
}

async function closeHostedApp(app: ElectronApplication | undefined): Promise<void> {
  if (app) await closeAndVerifyExited(app);
  await stopFixtureOwnedSidecar();
}

async function mountHostedWorkspace(page: Page, workspaceDir: string): Promise<void> {
  await page.waitForFunction(
    () =>
      typeof (
        window as unknown as {
          __test?: { mountFolderInPlace?: unknown };
        }
      ).__test?.mountFolderInPlace === 'function',
    null,
    { timeout: 30_000 }
  );

  const isMounted = await page.evaluate((path) => {
    const bridge = (
      window as unknown as {
        __test?: { getWorkspaceRootPaths?: () => string[] };
      }
    ).__test;
    return bridge?.getWorkspaceRootPaths?.().includes(path) ?? false;
  }, workspaceDir);
  if (!isMounted) {
    await page.evaluate(async (path) => {
      const bridge = (
        window as unknown as {
          __test: { mountFolderInPlace: (workspacePath: string) => Promise<void> };
        }
      ).__test;
      await bridge.mountFolderInPlace(path);
    }, workspaceDir);
  }

  await page.waitForFunction(
    (path) => {
      const bridge = (
        window as unknown as {
          __test?: { getWorkspaceRootPaths?: () => string[] };
        }
      ).__test;
      return bridge?.getWorkspaceRootPaths?.().includes(path) ?? false;
    },
    workspaceDir,
    { timeout: 30_000 }
  );
}

async function waitForWorkspaceFile(page: Page, filePath: string): Promise<void> {
  const fileTreeItem = page
    .locator(`[data-testid="file-tree-item"][data-entry-path=${JSON.stringify(filePath)}]`)
    .first();
  try {
    await fileTreeItem.waitFor({ state: 'visible', timeout: 15_000 });
  } catch {
    if ((await page.getByTestId('files-sidebar').getAttribute('aria-hidden')) === 'true') {
      await page.getByTestId('files-button').click();
    }
    await fileTreeItem.waitFor({ state: 'visible', timeout: 30_000 });
  }
}

async function signIn(
  app: ElectronApplication,
  page: Page,
  gateway: StubGateway,
  start?: () => Promise<void>
): Promise<void> {
  const previousFlows = gateway.startedFlowNonces.length;
  const previousSessionId = await page.evaluate(async () =>
    window.electronAPI.auth.getActiveSession().then((session) => session?.desktopSessionId ?? null)
  );
  if (start) await start();
  else await page.evaluate(() => window.electronAPI.auth.startSignIn());
  await expect
    .poll(() => gateway.startedFlowNonces.length, { timeout: 15_000 })
    .toBeGreaterThan(previousFlows);
  await expect
    .poll(() => page.evaluate(async () => (await window.electronAPI.auth.getState()).status))
    .toBe('choosing');
  const flowNonce = gateway.startedFlowNonces.at(-1);
  expect(flowNonce).toBeTruthy();
  await app.evaluate(({ app: electronApp }, url) => {
    electronApp.emit('open-url', { preventDefault() {} }, url);
  }, `dnaforge-dev://auth-callback?code=fake-code&flow_nonce=${flowNonce}`);
  await expect
    .poll(
      () =>
        page.evaluate(async (previousId) => {
          const session = await window.electronAPI.auth.getActiveSession();
          return session?.desktopSessionId !== previousId ? (session?.accountId ?? null) : null;
        }, previousSessionId),
      { timeout: 15_000 }
    )
    .toBe(ACCOUNT_ID);
}

async function selectHostedAuto(page: Page): Promise<void> {
  await page.getByTestId('ai-tools-button').click();
  await expect(page.getByTestId('chat-composer')).toBeVisible({ timeout: 10_000 });
  await page.getByTestId('model-selector-button').click();
  await page.getByTestId('chat-assistant-route-option-dnaforge-hosted-auto').click();
  await expect(page.getByTestId('model-selector-button')).toContainText('Auto');
}

interface ExternalImportResult {
  readonly imported?: boolean;
  readonly documentId?: string;
  readonly resourceUri?: string;
  readonly source?: {
    readonly kind?: string;
    readonly provenance?: { readonly provider?: string; readonly fetchedVia?: string };
  };
}

interface RoutedToolBody {
  readonly ok?: boolean;
  readonly jobId?: string;
  readonly status?: string;
  readonly result?: {
    readonly ok?: boolean;
    readonly result?: ExternalImportResult;
  };
  readonly error?: unknown;
}

async function waitForHostedSidecar(page: Page): Promise<string> {
  const apiUrl = `http://127.0.0.1:${HOSTED_SIDECAR_PORT}`;
  await expect
    .poll(() => page.evaluate(() => window.electronAPI.config.getSidecarStatus()), {
      timeout: 60_000,
      message: 'waiting for Electron to authorize the Hosted parity sidecar',
    })
    .toBe('ready');
  await expect
    .poll(
      async () => {
        try {
          return (await fetch(`${apiUrl}/health`)).status;
        } catch {
          return 0;
        }
      },
      { timeout: 60_000, message: 'waiting for the Hosted parity sidecar' }
    )
    .toBe(200);
  return apiUrl;
}

async function completedExternalImport(
  response: Response,
  jobRoute: { readonly url: string; readonly headers: Record<string, string> }
): Promise<ExternalImportResult> {
  let body = (await response.json()) as RoutedToolBody;
  if (response.status === 202) {
    const jobId = body.jobId;
    expect(jobId, JSON.stringify(body)).toEqual(expect.any(String));
    expect(['queued', 'running'], JSON.stringify(body)).toContain(body.status);
    await expect
      .poll(
        async () => {
          const job = await fetch(`${jobRoute.url}/${encodeURIComponent(jobId ?? '')}`, {
            headers: jobRoute.headers,
          });
          body = (await job.json()) as RoutedToolBody;
          expect(job.status, JSON.stringify(body)).toBe(200);
          expect(body.jobId, JSON.stringify(body)).toBe(jobId);
          return body.status;
        },
        { timeout: 60_000, message: `waiting for routed import job ${jobId}` }
      )
      .toMatch(/^(?:completed|failed|canceled)$/u);
  } else {
    expect(response.status, JSON.stringify(body)).toBe(200);
  }
  expect(body, JSON.stringify(body)).toMatchObject({
    status: 'completed',
    result: { ok: true, result: { imported: true } },
  });
  return body.result?.result ?? {};
}

async function waitForPackagedFixtureSequence(
  workspaceRoot: string,
  sourcePath: string
): Promise<string> {
  await expect
    .poll(
      () => {
        try {
          const product = resolveMigratedFixtureSequence(workspaceRoot, sourcePath);
          const root = dirname(product);
          return root !== workspaceRoot && existsSync(join(root, '.forge', 'plasmid.json'))
            ? product
            : null;
        } catch {
          return null;
        }
      },
      { message: `waiting for ${sourcePath} to become a sequence package`, timeout: 60_000 }
    )
    .not.toBeNull();
  return resolveMigratedFixtureSequence(workspaceRoot, sourcePath);
}

function createUserDataDir(prefix: string): string {
  mkdirSync(TEST_USERDATA_ROOT, { recursive: true });
  const userDataDir = mkdtempSync(join(TEST_USERDATA_ROOT, prefix));
  writeFileSync(join(userDataDir, '.welcome-seen'), new Date().toISOString());
  return userDataDir;
}

function observedSequenceDocumentName(value: unknown): string | null {
  if (typeof value === 'string') {
    try {
      return observedSequenceDocumentName(JSON.parse(value));
    } catch {
      return null;
    }
  }
  if (Array.isArray(value)) {
    for (const item of value) {
      const name = observedSequenceDocumentName(item);
      if (name) return name;
    }
    return null;
  }
  if (!value || typeof value !== 'object') return null;
  const record = value as Record<string, unknown>;
  if (record.type === 'sequence-document' && typeof record.name === 'string') return record.name;
  for (const item of Object.values(record)) {
    const name = observedSequenceDocumentName(item);
    if (name) return name;
  }
  return null;
}

function recordedObservation(body: Record<string, unknown>): Record<string, unknown> | undefined {
  const observation = body.observation;
  return observation && typeof observation === 'object' && !Array.isArray(observation)
    ? (observation as Record<string, unknown>)
    : undefined;
}

function recordedResult(body: Record<string, unknown>): Record<string, unknown> | undefined {
  const result = recordedObservation(body)?.result;
  return result && typeof result === 'object' && !Array.isArray(result)
    ? (result as Record<string, unknown>)
    : undefined;
}

function nestedJsonObjects(value: unknown): Record<string, unknown>[] {
  if (typeof value === 'string') {
    try {
      return nestedJsonObjects(JSON.parse(value));
    } catch {
      return [];
    }
  }
  if (Array.isArray(value)) return value.flatMap(nestedJsonObjects);
  if (value !== null && typeof value === 'object') {
    return [value as Record<string, unknown>, ...Object.values(value).flatMap(nestedJsonObjects)];
  }
  return [];
}

test('real Electron offers the DNAForge Hosted tiers in the composer route picker', async ({
  workspace,
}) => {
  const userDataDir = createUserDataDir('hosted-reachability-');
  const gateway = await startStubGateway({ initialContribution: 'joined' });
  let app: ElectronApplication | undefined;

  try {
    app = await launchHostedApp(gateway.url, workspace.dir, userDataDir);
    const page = await app.firstWindow();

    const configured = await page.evaluate(async () => {
      const hostedAi = (
        window as unknown as {
          electronAPI?: { hostedAi?: { getRouteAvailability(): Promise<{ code?: string }> } };
        }
      ).electronAPI?.hostedAi;
      if (!hostedAi) return 'no-bridge';
      return (await hostedAi.getRouteAvailability()).code ?? 'ok';
    });
    expect(configured).not.toBe('not_configured');
    expect(configured).not.toBe('no-bridge');

    await page.getByTestId('ai-tools-button').click();
    await expect(page.getByTestId('chat-composer')).toBeVisible({ timeout: 10_000 });
    await page.getByTestId('model-selector-button').click();
    await expect(
      page.getByTestId('chat-assistant-route-option-dnaforge-hosted-auto')
    ).toBeVisible();
    await expect(
      page.getByTestId('chat-assistant-route-option-dnaforge-hosted-deep')
    ).toBeVisible();
  } finally {
    await closeHostedApp(app);
    await gateway.close();
    rmSync(BUILD_ENV_LOCAL, { force: true });
    rmSync(userDataDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test('@evidence bounded Hosted tool offer reaches the first provider request', async ({
  workspace,
}) => {
  const userDataDir = createUserDataDir('hosted-bounded-offer-');
  const gateway = await startStubGateway({ privateTrialUsed: 3 });
  let app: ElectronApplication | undefined;

  try {
    app = await launchHostedApp(gateway.url, workspace.dir, userDataDir);
    const page = await app.firstWindow();
    await signIn(app, page, gateway);
    await selectHostedAuto(page);

    await page.getByTestId('ai-input').fill('List the files in this workspace.');
    await page.getByTestId('chat-send-button').click();

    await expect
      .poll(() => gateway.responsesRequests.length, { timeout: 30_000 })
      .toBeGreaterThan(0);
    const names = responseToolNames(gateway.responsesRequests[0]);
    expect(names.length).toBeLessThanOrEqual(128);
    expect(names).toHaveLength(HOSTED_BASE_TOOL_NAMES.length);
    expectProjectedHostedOffer(gateway.responsesRequests[0]);
    expect(names).not.toContain('NotebookEdit');
  } finally {
    await closeHostedApp(app);
    await gateway.close();
    rmSync(BUILD_ENV_LOCAL, { force: true });
    rmSync(userDataDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test('@evidence Hosted discovers the exact list_files contract and executes the original read action', async ({
  workspace,
}, testInfo) => {
  const userDataDir = createUserDataDir('hosted-tool-discovery-');
  const discoveryCallId = 'hosted-discovery-call';
  const gateway = await startStubGateway({
    toolSteps: [
      {
        toolCallId: discoveryCallId,
        name: HOSTED_TOOL_DISCOVERY_NAME,
        input: { query: 'list_files' },
      },
      {
        toolCallId: 'hosted-discovered-list-files',
        name: 'list_files',
        input: { recursive: true },
      },
    ],
  });
  let app: ElectronApplication | undefined;
  try {
    app = await launchHostedApp(gateway.url, workspace.dir, userDataDir);
    const page = await app.firstWindow();
    await signIn(app, page, gateway);
    const product = await waitForPackagedFixtureSequence(workspace.dir, workspace.gbFile);
    const packageName = basename(dirname(product));
    const before = readFileSync(product);
    await selectHostedAuto(page);
    await page
      .getByTestId('ai-input')
      .fill('Find the action that lists workspace files, then use it.');
    await page.getByTestId('chat-send-button').click();
    await expect.poll(() => gateway.responsesRequests.length, { timeout: 30_000 }).toBe(3);
    await expect.poll(() => gateway.observations.length, { timeout: 30_000 }).toBe(1);
    expect(gateway.toolClaims).toEqual([]);
    expect(gateway.observations[0]).toMatchObject({
      tool_ticket: stubTicketToken('hosted-discovered-list-files'),
    });
    expect(recordedObservation(gateway.observations[0])).toMatchObject({ ok: true });
    expect(observedSequenceDocumentName(recordedResult(gateway.observations[0]))).toBe(packageName);
    expect(responseToolNames(gateway.responsesRequests[0])).toHaveLength(
      HOSTED_BASE_TOOL_NAMES.length
    );
    for (const request of gateway.responsesRequests.slice(1)) {
      expectProjectedHostedOffer(request, ['list_files']);
    }
    for (const request of gateway.titleResponsesRequests) {
      expectProjectedHostedOffer(request);
    }
    const continuation = gateway.responsesRequests[1].input as Array<Record<string, unknown>>;
    const result = continuation.find(
      (item) => item.type === 'function_call_output' && item.call_id === discoveryCallId
    );
    expect(result).toBeDefined();
    const original = rendererToolManifest.tools.find((tool) => tool.name === 'list_files');
    if (!original) throw new Error('The canonical list_files action is missing');
    expect(nestedJsonObjects(result?.output)).toContainEqual(
      expect.objectContaining({
        name: original.name,
        inputSchema: original.inputSchema,
        effects: original.effects,
      })
    );
    expect(readFileSync(product)).toEqual(before);
    await expect(page.getByTestId('assistant-message').last()).toContainText(packageName);
    await expect(page.getByTestId('assistant-message').last()).not.toContainText(
      /tool failed|turn failed|permission denied/i
    );
  } finally {
    await testInfo.attach('hosted-discovery-exchange', {
      body: JSON.stringify(
        {
          requests: gateway.responsesRequests,
          titleRequests: gateway.titleResponsesRequests,
          observations: gateway.observations,
          claims: gateway.toolClaims,
        },
        null,
        2
      ),
      contentType: 'application/json',
    });
    await closeHostedApp(app);
    await gateway.close();
    rmSync(BUILD_ENV_LOCAL, { force: true });
    rmSync(userDataDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

for (const restoreDecision of ['approved', 'denied', 'mismatched-preview'] as const) {
  test(`@evidence integrated Hosted History and Restore: ${restoreDecision}`, async ({
    workspace,
  }, testInfo) => {
    test.setTimeout(120_000);
    const profileRoot = join(tmpdir(), 'dnaforge-electron-test-profiles');
    mkdirSync(profileRoot, { recursive: true });
    const userDataDir = createDisposableScenarioTestProfile(profileRoot, 'hosted-history-restore-');
    writeFileSync(join(userDataDir, '.welcome-seen'), new Date().toISOString());
    let documentId = '';
    let selectedRevisionId = '';
    let markerPath = '';
    let productPath = '';
    let productBefore = '';
    let savedMarker = '';
    let savedProduct = '';
    let savedHeadId = '';
    const pageErrors: string[] = [];
    const finalText =
      restoreDecision === 'approved'
        ? 'Restored the earlier sequence as a new package version.'
        : 'Restore was refused and the current sequence remains unchanged.';
    const prompt =
      'Inspect this sequence package history, preview its earlier product, and restore that reviewed product.';
    const restoreSelections = () => [{ itemId: 'product', revisionId: selectedRevisionId }];
    const gateway = await startStubGateway({
      initialContribution: 'joined',
      toolSteps: [
        {
          toolCallId: 'discover-package-history',
          name: HOSTED_TOOL_DISCOVERY_NAME,
          input: { query: 'get_sequence_package_history' },
        },
        {
          toolCallId: 'read-package-history',
          name: 'get_sequence_package_history',
          input: () => ({ documentId }),
        },
        {
          toolCallId: 'discover-package-restore',
          name: HOSTED_TOOL_DISCOVERY_NAME,
          input: { query: 'sequence_package_restore' },
        },
        {
          toolCallId: 'preview-package-restore',
          name: 'preview_sequence_package_restore',
          input: ({ observations }) => {
            const history = recordedResult(observations[0]);
            const revisions = history?.revisions as Array<{ revisionId: string; kind: string }>;
            selectedRevisionId =
              revisions.find((revision) => revision.kind === 'adopted')?.revisionId ?? '';
            if (!selectedRevisionId)
              throw new Error('Real History did not expose the original adopted product');
            return { documentId, selections: restoreSelections() };
          },
        },
        {
          toolCallId: 'apply-package-restore',
          name: 'apply_sequence_package_restore',
          requiresUserApproval: true,
          input: ({ observations }) => {
            const preview = recordedResult(observations[1]);
            if (typeof preview?.previewFingerprint !== 'string')
              throw new Error('Real Restore preview supplied no fingerprint');
            return {
              documentId,
              selections: restoreSelections(),
              previewFingerprint:
                restoreDecision === 'mismatched-preview'
                  ? `sha256:${(preview.previewFingerprint === `sha256:${'0'.repeat(64)}` ? '1' : '0').repeat(64)}`
                  : preview.previewFingerprint,
              operationId: `E2E-3186-${restoreDecision}-product-restore`,
            };
          },
        },
      ],
      finalText,
    });
    let app: ElectronApplication | undefined;
    try {
      app = await launchHostedApp(gateway.url, workspace.dir, userDataDir);
      const page = await app.firstWindow();
      page.on('pageerror', (error) => pageErrors.push(error.message));
      await page.waitForFunction(() => Boolean(window.__scenarios?.applyDevScenarioPreset));
      await page.evaluate(async () => {
        await window.__scenarios.applyDevScenarioPreset('sequence-package-metadata');
      });
      const root = (await mountedScenarioFolder(page, 'sequence-metadata')).path;
      const drawer = page.getByTestId('sequence-metadata-drawer');
      await expect(page.getByTestId('sequence-loaded')).toBeVisible();
      await expect(drawer).toBeVisible();
      await page.evaluate(() => window.__scenarios.cancelSequenceDrawerToolbarRetry());
      await drawer.getByRole('button', { name: 'Close metadata' }).click();
      await expect(drawer).toHaveCount(0);
      markerPath = join(root, 'sequences', 'pUC19-package', '.forge', 'plasmid.json');
      const initial = parseSequencePackageDocument(readFileSync(markerPath, 'utf8'));
      documentId = initial.id;
      await expect
        .poll(() =>
          page.evaluate(async (id) => {
            const [entity] = await window.electronAPI.lims.queryEntities({ id, limit: 1 });
            return entity;
          }, documentId)
        )
        .toMatchObject({ id: documentId, registryId: expect.stringMatching(/\S/) });
      productPath = join(root, 'sequences', 'pUC19-package', initial.product.file);
      productBefore = readFileSync(productPath, 'utf8');
      await page.getByTestId('sequence-edit-button').click();
      await expect(page.getByTestId('edit-mode-bar')).toBeVisible();
      await page
        .locator('[data-testid="sequence-viewer-container"] canvas')
        .first()
        .click({ position: { x: 100, y: 50 }, force: true });
      await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur?.());
      await page.evaluate((id) => {
        (window as unknown as DesktopTestWindow).__test
          .getSequenceStore()
          .dispatchEdit(id, { type: 'SET_CURSOR', position: 0 });
      }, documentId);
      await page.keyboard.type('T');
      await expect
        .poll(() =>
          page.evaluate(
            (id) =>
              (window as unknown as DesktopTestWindow).__test.getSequenceStore().dirtyPaths[id] ===
              true,
            documentId
          )
        )
        .toBe(true);
      await page.getByTestId('edit-mode-save-btn').click();
      await expect(page.getByTestId('edit-mode-bar')).toHaveCount(0);
      await expect
        .poll(
          () =>
            parseSequencePackageDocument(readFileSync(markerPath, 'utf8')).versionHistory.revisions
              .length
        )
        .toBe(2);
      const saved = parseSequencePackageDocument(readFileSync(markerPath, 'utf8'));
      savedHeadId = saved.versionHistory.headId ?? '';
      savedMarker = readFileSync(markerPath, 'utf8');
      savedProduct = readFileSync(productPath, 'utf8');
      expect(savedProduct).not.toBe(productBefore);
      await signIn(app, page, gateway);
      await selectHostedAuto(page);
      await page.getByTestId('ai-input').fill(prompt);
      await page.getByTestId('chat-send-button').click();

      const approval = page.getByTestId('agent-confirm-inline');
      await expect(approval).toBeVisible({ timeout: 30_000 });
      await expect(approval).toContainText('Apply sequence package restore');
      expect(gateway.observations).toHaveLength(2);
      expect(gateway.toolClaims).toHaveLength(0);
      expect(readFileSync(markerPath, 'utf8')).toBe(savedMarker);
      expect(readFileSync(productPath, 'utf8')).toBe(savedProduct);
      expect(recordedResult(gateway.observations[0])).toMatchObject({
        documentId,
        currentHeadId: savedHeadId,
        totalRevisionCount: 2,
      });
      expect(recordedResult(gateway.observations[1])).toMatchObject({
        documentId,
        currentHeadId: savedHeadId,
        changedItems: ['product'],
        blockers: [],
      });
      await page
        .getByTestId(restoreDecision === 'denied' ? 'agent-confirm-deny' : 'agent-confirm-allow')
        .click();
      await expect.poll(() => gateway.observations.length, { timeout: 30_000 }).toBe(3);
      await expect(page.getByTestId('assistant-message').last()).toContainText(finalText);
      const restored = parseSequencePackageDocument(readFileSync(markerPath, 'utf8'));
      expect(restored.id).toBe(documentId);
      if (restoreDecision === 'approved') {
        expect(gateway.toolClaimCompletions).toHaveLength(1);
        expect(restored.versionHistory.revisions).toHaveLength(3);
        expect(restored.versionHistory.revisions.at(-1)).toMatchObject({
          kind: 'restore',
          parentId: savedHeadId,
          sources: { product: { revisionId: selectedRevisionId } },
        });
        expect(readFileSync(productPath, 'utf8')).toBe(productBefore);
        expect(recordedObservation(gateway.observations[2])).toMatchObject({ ok: true });
        expect(recordedResult(gateway.observations[2])).toMatchObject({
          documentId,
          revisionId: restored.versionHistory.headId,
          alreadyPublished: false,
          durableStage: 'package-revision-published',
          delivery: { registry: 'completed' },
        });
        expect(gateway.toolClaimCancellations).toEqual([]);
      } else {
        expect(readFileSync(markerPath, 'utf8')).toBe(savedMarker);
        expect(readFileSync(productPath, 'utf8')).toBe(savedProduct);
        expect(restored.versionHistory.revisions).toHaveLength(2);
        expect(restored.versionHistory.headId).toBe(savedHeadId);
        expect(recordedObservation(gateway.observations[2])).toMatchObject({
          ok: false,
          error: { code: restoreDecision === 'denied' ? 'USER_DECLINED' : 'RESTORE_STALE_PREVIEW' },
        });
        expect(gateway.toolClaimCompletions).toEqual([]);
        if (restoreDecision === 'denied') {
          expect(gateway.toolClaims).toEqual([]);
          expect(gateway.toolClaimCancellations).toEqual([]);
        } else {
          expect(gateway.toolClaimCancellations).toHaveLength(1);
          expect(gateway.toolClaimCancellations[0]).toMatchObject({ reason: 'pre_effect_failure' });
        }
      }
      if (restoreDecision !== 'denied')
        expect(gateway.toolClaims[0]).toMatchObject({
          tool_ticket: stubTicketToken('apply-package-restore'),
          idempotency_key: 'hosted-codex-claim:apply-package-restore',
          approval_receipt_ref: expect.stringMatching(/^user-approved:/),
        });
      expect(gateway.observations[2]).toMatchObject({
        tool_ticket: stubTicketToken('apply-package-restore'),
        arguments: expect.objectContaining({ documentId, selections: restoreSelections() }),
      });
      expect(responseToolNames(gateway.responsesRequests[0])).toHaveLength(
        HOSTED_BASE_TOOL_NAMES.length
      );
      for (const request of [...gateway.responsesRequests, ...gateway.titleResponsesRequests]) {
        expectProjectedHostedOffer(request);
      }
      const contracts = gateway.responsesRequests.flatMap((request) =>
        nestedJsonObjects(
          request.input.filter(
            (item) =>
              item !== null &&
              typeof item === 'object' &&
              !Array.isArray(item) &&
              item.type === 'function_call_output'
          )
        )
      );
      for (const name of [
        'get_sequence_package_history',
        'preview_sequence_package_restore',
        'apply_sequence_package_restore',
      ]) {
        const original = rendererToolManifest.tools.find((tool) => tool.name === name);
        if (!original) throw new Error('Integrated canonical Registry action is missing');
        expect(contracts).toContainEqual(
          expect.objectContaining({
            name,
            inputSchema: original.inputSchema,
            effects: original.effects,
          })
        );
      }
      const rows = await page.evaluate(
        async (userPrompt) =>
          window.electronAPI.db.select(
            `SELECT tool_name AS toolName FROM messages WHERE conversation_id = (SELECT conversation_id FROM messages WHERE role = 'user' AND content = ? ORDER BY created_at DESC LIMIT 1) AND tool_name IS NOT NULL ORDER BY created_at`,
            [userPrompt]
          ),
        prompt
      );
      expect((rows as Array<{ toolName: string }>).map((row) => row.toolName)).toEqual(
        expect.arrayContaining([
          'get_sequence_package_history',
          'preview_sequence_package_restore',
          ...(restoreDecision === 'denied' ? [] : ['apply_sequence_package_restore']),
        ])
      );
      if (restoreDecision === 'denied') {
        expect((rows as Array<{ toolName: string }>).map((row) => row.toolName)).not.toContain(
          'apply_sequence_package_restore'
        );
      }
      const sequenceTabId = await page.evaluate(
        (id) => window.__canvasStore.getState().findTab('sequence', id)?.tabId,
        documentId
      );
      expect(sequenceTabId).toBeTruthy();
      await page.getByTestId(`tab-${sequenceTabId}`).click();
      await expect(page.getByTestId('sequence-loaded')).toBeVisible();
      await page.getByTestId('toolbar-git-history').click();
      const history = page.getByTestId('sequence-package-history');
      await expect(
        history.getByTestId(`history-revision-${restored.versionHistory.headId}`)
      ).toBeVisible();
      await history.getByTestId(`history-revision-${restored.versionHistory.headId}`).click();
      await expect(history.getByTestId('history-selected-details')).toBeVisible();
      expect(pageErrors).toEqual([]);
      await testInfo.attach('hosted-history-durable-receipt', {
        body: JSON.stringify(
          {
            restoreDecision,
            documentId,
            selectedRevisionId,
            savedHeadId,
            restoredHeadId: restored.versionHistory.headId,
            revisionKinds: restored.versionHistory.revisions.map((revision) => revision.kind),
            restoredProductSha256: createHash('sha256')
              .update(readFileSync(productPath))
              .digest('hex'),
            originalProductSha256: createHash('sha256').update(productBefore).digest('hex'),
            originalActionRows: rows,
            claims: gateway.toolClaims,
            completion: gateway.toolClaimCompletions,
            cancellations: gateway.toolClaimCancellations,
            observations: gateway.observations,
            requestFunctionCounts: gateway.responsesRequests.map((request) => request.tools.length),
            pageErrors,
          },
          null,
          2
        ),
        contentType: 'application/json',
      });
    } finally {
      await testInfo.attach('hosted-history-exchange', {
        body: JSON.stringify(
          {
            requests: gateway.responsesRequests,
            titleRequests: gateway.titleResponsesRequests,
            observations: gateway.observations,
            claims: gateway.toolClaims,
            completions: gateway.toolClaimCompletions,
            cancellations: gateway.toolClaimCancellations,
            pageErrors,
            markerChanged:
              Boolean(markerPath && existsSync(markerPath)) &&
              readFileSync(markerPath, 'utf8') !== savedMarker,
            productChanged:
              Boolean(productPath && existsSync(productPath)) &&
              readFileSync(productPath, 'utf8') !== savedProduct,
          },
          null,
          2
        ),
        contentType: 'application/json',
      });
      await closeHostedApp(app);
      await gateway.close();
      rmSync(BUILD_ENV_LOCAL, { force: true });
      rmSync(userDataDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    }
  });
}

test('first signed-in Hosted send streams and executes list_files without a participation popup', async ({
  workspace,
}) => {
  const userDataDir = createUserDataDir('hosted-first-session-');
  const gateway = await startStubGateway({
    privateTrialUsed: 3,
    reasoningContinuity: {
      itemId: 'rs_provider_1',
      encryptedContent: 'encrypted-provider-reasoning',
    },
  });
  let app: ElectronApplication | undefined;

  try {
    app = await launchHostedApp(gateway.url, workspace.dir, userDataDir);
    const runningApp = app;
    const page = await runningApp.firstWindow();
    await signIn(runningApp, page, gateway);

    const packageRoot = dirname(
      await waitForPackagedFixtureSequence(workspace.dir, workspace.gbFile)
    );
    const expectedFile = basename(packageRoot);
    await waitForWorkspaceFile(page, packageRoot);
    await page.getByTestId('ai-tools-button').click();
    await expect(page.getByTestId('chat-composer')).toBeVisible();
    await expect(page.getByTestId('model-selector-button')).toContainText('Auto');

    await page.getByTestId('ai-input').fill('List the files in this workspace.');
    await page.getByTestId('chat-send-button').click();

    await expect(page.getByTestId('hosted-contribution-dialog')).toHaveCount(0);
    expect(gateway.contributionChoices).toEqual([]);

    await expect.poll(() => gateway.responsesRequests.length, { timeout: 30_000 }).toBe(2);
    await expect.poll(() => gateway.observations.length, { timeout: 30_000 }).toBe(1);
    expect(JSON.stringify(gateway.observations[0])).toContain(expectedFile);
    await expect(page.getByTestId('assistant-message').last()).toContainText(expectedFile, {
      timeout: 30_000,
    });

    expect(gateway.responsesRequests).toHaveLength(2);
    expect(gateway.responsesRequests.map((request) => request.stepSequence)).toEqual([0, 1]);
    expect(gateway.actorHeaders).toHaveLength(2);
    const appVersion = await runningApp.evaluate(({ app }) => app.getVersion());
    for (const header of gateway.actorHeaders) {
      expect(parseHostedTelemetryActorContext(header)).toMatchObject({
        actor: 'ci',
        ciRunId: process.env.GITHUB_RUN_ID || '3782',
        appVersion,
      });
    }
    expect(gateway.responsesRequests[0].version).toBe(2);
    expectProjectedHostedOffer(gateway.responsesRequests[0]);
    const firstRequestMessages = gateway.responsesRequests[0].input.filter(
      (item): item is { type: 'message'; role: string; content: unknown } =>
        item !== null &&
        typeof item === 'object' &&
        item.type === 'message' &&
        typeof item.role === 'string'
    );
    const developerMessage = firstRequestMessages.find((message) => message.role === 'developer');
    const userMessage = firstRequestMessages.find(
      (message) =>
        message.role === 'user' &&
        JSON.stringify(message.content).includes('List the files in this workspace.')
    );
    if (!developerMessage || !userMessage) {
      throw new Error(
        `Hosted authority roles missing from first provider request: ${JSON.stringify(
          gateway.responsesRequests[0].input
        ).slice(0, 12_000)}`
      );
    }
    expect(JSON.stringify(developerMessage.content)).toContain('Hosted turn authority');
    expect(JSON.stringify(developerMessage.content)).not.toContain(
      'List the files in this workspace.'
    );
    expect(JSON.stringify(userMessage.content)).toContain('List the files in this workspace.');
    expect(JSON.stringify(gateway.responsesRequests[1].input)).toContain(expectedFile);
    expect(
      gateway.responsesRequests[1].input.find(
        (item) => item && typeof item === 'object' && item.type === 'reasoning'
      )
    ).toMatchObject({
      id: 'rs_provider_1',
      type: 'reasoning',
      encrypted_content: 'encrypted-provider-reasoning',
    });
    const journalPath = join(userDataDir, 'logs', 'hosted-codex-turns.jsonl');
    const turnId = gateway.responsesRequests[0].turnId;
    const readTurnJournal = (): HostedCodexTurnJournalRecord | undefined => {
      if (!existsSync(journalPath)) return undefined;
      return readFileSync(journalPath, 'utf8')
        .trim()
        .split('\n')
        .filter(Boolean)
        .map((line) => JSON.parse(line) as HostedCodexTurnJournalRecord)
        .find((row) => row.identity.turnId === turnId);
    };
    await expect.poll(readTurnJournal, { timeout: 10_000 }).toBeDefined();
    const journal = readTurnJournal();
    expect(journal?.identity.turnId).toBe(turnId);
    expect(journal?.transport.requestSizes).toHaveLength(2);
    expect(journal?.transport.requestSizes.map((trace) => trace.phase)).toEqual([
      'initial',
      'continuation',
    ]);
    for (const trace of journal?.transport.requestSizes ?? []) {
      expect(trace).toMatchObject({
        warningBytes: HOSTED_REQUEST_SIZE_WARNING_BYTES,
        maximumBytes: MAX_HOSTED_WHOLE_REQUEST_BYTES,
        disposition: 'accepted',
        gatewayAttempted: true,
      });
      expect(trace.measuredBytes).toBeGreaterThan(0);
      expect(trace.measuredBytes).toBeLessThan(HOSTED_REQUEST_SIZE_WARNING_BYTES);
    }
    expect(gateway.legacyRequests).toEqual([]);
  } finally {
    const journalPath = join(userDataDir, 'logs', 'hosted-codex-turns.jsonl');
    if (existsSync(journalPath)) {
      const output = test.info().outputPath('signed-in-turn-journal.jsonl');
      writeFileSync(output, readFileSync(journalPath));
      await test.info().attach('signed-in-turn-journal', {
        path: output,
        contentType: 'application/x-ndjson',
      });
    }
    await closeHostedApp(app);
    await gateway.close();
    rmSync(BUILD_ENV_LOCAL, { force: true });
    rmSync(userDataDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test('loopback missing provider continuity fails before a local tool or second Hosted request', async ({
  workspace,
}) => {
  const userDataDir = createUserDataDir('hosted-missing-provider-continuity-');
  const gateway = await startStubGateway({
    initialContribution: 'joined',
    reasoningContinuity: { itemId: 'rs_provider_missing_continuity' },
  });
  let app: ElectronApplication | undefined;

  try {
    app = await launchHostedApp(gateway.url, workspace.dir, userDataDir);
    const runningApp = app;
    const page = await runningApp.firstWindow();
    await signIn(runningApp, page, gateway);
    await selectHostedAuto(page);

    await page.getByTestId('ai-input').fill('List the files in this workspace.');
    await page.getByTestId('chat-send-button').click();

    await expect(page.getByTestId('ai-error')).toBeVisible({ timeout: 30_000 });
    await expect(page.getByTestId('ai-error')).toContainText(
      'DNAForge AI received a response format it could not safely continue.'
    );
    await expect(page.getByTestId('ai-error')).not.toContainText(
      'STREAM_PROVIDER_CONTINUITY_MISSING'
    );
    const journalPath = join(userDataDir, 'logs', 'hosted-codex-turns.jsonl');
    const turnId = gateway.responsesRequests[0].turnId;
    const readTurnJournal = (): HostedCodexTurnJournalRecord | undefined => {
      if (!existsSync(journalPath)) return undefined;
      return readFileSync(journalPath, 'utf8')
        .trim()
        .split('\n')
        .filter(Boolean)
        .map((line) => JSON.parse(line) as HostedCodexTurnJournalRecord)
        .find((row) => row.identity.turnId === turnId);
    };
    await expect.poll(readTurnJournal, { timeout: 10_000 }).toBeDefined();
    const journal = readTurnJournal();
    expect(journal?.identity.turnId).toBe(turnId);
    expect(journal?.transport.responseStreams?.[0]).toMatchObject({
      outcome: 'translation_error',
      errorCode: 'stream_provider_continuity_missing',
      gatewayEvents: [{ type: 'accepted' }, { type: 'reasoning_delta' }, { type: 'tool_call' }],
    });
    expect(journal?.transport.responseStreams?.[0]?.responsesEvents?.at(-1)).toMatchObject({
      type: 'error',
    });
    expect(gateway.responsesRequests).toHaveLength(1);
    expect(gateway.observations).toEqual([]);
    expect(gateway.toolClaims).toEqual([]);
    expect(gateway.toolClaimCompletions).toEqual([]);
    await expect(page.getByTestId('assistant-message')).toHaveCount(0);
  } finally {
    const journalPath = join(userDataDir, 'logs', 'hosted-codex-turns.jsonl');
    if (existsSync(journalPath)) {
      const output = test.info().outputPath('continuity-turn-journal.jsonl');
      writeFileSync(output, readFileSync(journalPath));
      await test.info().attach('continuity-turn-journal', {
        path: output,
        contentType: 'application/x-ndjson',
      });
    }
    await closeHostedApp(app);
    await gateway.close();
    rmSync(BUILD_ENV_LOCAL, { force: true });
    rmSync(userDataDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test('failed Hosted continuation keeps the safe gateway cause in the visible diagnostic', async ({
  workspace,
}) => {
  const userDataDir = createUserDataDir('hosted-safe-terminal-diagnostic-');
  const gateway = await startStubGateway({
    initialContribution: 'joined',
    terminalError: {
      stepSequence: 1,
      code: 'provider_service_unavailable',
      httpStatusCode: 503,
      retryable: true,
    },
  });
  let app: ElectronApplication | undefined;

  try {
    app = await launchHostedApp(gateway.url, workspace.dir, userDataDir);
    const runningApp = app;
    const page = await runningApp.firstWindow();
    await signIn(runningApp, page, gateway);
    await selectHostedAuto(page);

    await page.getByTestId('ai-input').fill('List the files in this workspace.');
    await page.getByTestId('chat-send-button').click();

    await expect.poll(() => gateway.responsesRequests.length, { timeout: 30_000 }).toBe(2);
    await expect.poll(() => gateway.observations.length, { timeout: 30_000 }).toBe(1);
    const diagnostic = page.getByTestId('ai-error');
    await expect(diagnostic).toContainText(
      'The AI service is overloaded right now. Wait a moment, then retry this message.',
      { timeout: 30_000 }
    );
    await expect(diagnostic).not.toContainText('PROVIDER_SERVICE_UNAVAILABLE');
    await expect(diagnostic).not.toContainText('HTTP status: 503');
    expect(gateway.responsesRequests.map((request) => request.stepSequence)).toEqual([0, 1]);
    expect(gateway.legacyRequests).toEqual([]);
  } finally {
    await closeHostedApp(app);
    await gateway.close();
    rmSync(BUILD_ENV_LOCAL, { force: true });
    rmSync(userDataDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test('exhausted staging campaign tells the user that retry cannot help', async ({ workspace }) => {
  const userDataDir = createUserDataDir('hosted-exhausted-staging-campaign-');
  const gateway = await startStubGateway({
    initialContribution: 'joined',
    terminalError: {
      stepSequence: 1,
      code: 'provider_start_budget_exhausted',
      retryable: false,
    },
  });
  let app: ElectronApplication | undefined;

  try {
    app = await launchHostedApp(gateway.url, workspace.dir, userDataDir);
    const runningApp = app;
    const page = await runningApp.firstWindow();
    await signIn(runningApp, page, gateway);
    await selectHostedAuto(page);

    await page.getByTestId('ai-input').fill('List the files in this workspace.');
    await page.getByTestId('chat-send-button').click();

    await expect.poll(() => gateway.responsesRequests.length, { timeout: 30_000 }).toBe(2);
    await expect.poll(() => gateway.observations.length, { timeout: 30_000 }).toBe(1);
    const diagnostic = page.getByTestId('ai-error');
    await expect(diagnostic).toContainText(
      'This response reached its safety limit for model steps or tool calls.',
      { timeout: 30_000 }
    );
    await expect(diagnostic).not.toContainText(
      /staging|campaign|PROVIDER_START_BUDGET_EXHAUSTED/iu
    );
    expect(gateway.responsesRequests.map((request) => request.stepSequence)).toEqual([0, 1]);
    expect(gateway.legacyRequests).toEqual([]);
  } finally {
    await closeHostedApp(app);
    await gateway.close();
    rmSync(BUILD_ENV_LOCAL, { force: true });
    rmSync(userDataDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test('exhausted staging spend ceiling names the run budget and disables retry', async ({
  workspace,
}) => {
  const userDataDir = createUserDataDir('hosted-exhausted-staging-spend-');
  const gateway = await startStubGateway({
    initialContribution: 'joined',
    terminalError: {
      stepSequence: 1,
      code: 'provider_spend_budget_exhausted',
      retryable: false,
    },
  });
  let app: ElectronApplication | undefined;

  try {
    app = await launchHostedApp(gateway.url, workspace.dir, userDataDir);
    const runningApp = app;
    const page = await runningApp.firstWindow();
    await signIn(runningApp, page, gateway);
    await selectHostedAuto(page);

    await page.getByTestId('ai-input').fill('List the files in this workspace.');
    await page.getByTestId('chat-send-button').click();

    await expect.poll(() => gateway.responsesRequests.length, { timeout: 30_000 }).toBe(2);
    await expect.poll(() => gateway.observations.length, { timeout: 30_000 }).toBe(1);
    const diagnostic = page.getByTestId('ai-error');
    await expect(diagnostic).toContainText(
      'This response reached its safety limit for model steps or tool calls.',
      { timeout: 30_000 }
    );
    await expect(diagnostic).not.toContainText(
      /staging|campaign|PROVIDER_SPEND_BUDGET_EXHAUSTED/iu
    );
    expect(gateway.responsesRequests.map((request) => request.stepSequence)).toEqual([0, 1]);
    expect(gateway.legacyRequests).toEqual([]);
  } finally {
    await closeHostedApp(app);
    await gateway.close();
    rmSync(userDataDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test('a missing sign-in acceptance is repaired from the native Host row without a policy popup', async ({
  workspace,
}) => {
  const userDataDir = createUserDataDir('hosted-signin-recovery-');
  const gateway = await startStubGateway({
    legalAcceptanceMissing: true,
    toolSteps: [],
    finalText: 'The native agent works after refreshing sign-in.',
  });
  let app: ElectronApplication | undefined;
  try {
    app = await launchHostedApp(gateway.url, workspace.dir, userDataDir);
    const page = await app.firstWindow();
    await signIn(app, page, gateway);
    await page.getByTestId('settings-button').click();
    await page.getByRole('tab', { name: /DNAForge agent/ }).click();
    const host = page.getByTestId('dnaforge-agent-host');
    await expect(host.getByRole('button', { name: 'Sign in', exact: true })).toBeEnabled();
    await expect(host).not.toContainText('Account not enabled');
    expect(gateway.responsesRequests).toEqual([]);
    await signIn(app, page, gateway, () =>
      host.getByRole('button', { name: 'Sign in', exact: true }).click()
    );
    await expect(host).toContainText('Ready');
    await page.getByTestId('ai-tools-button').click();
    await expect(page.getByTestId('model-selector-button')).toContainText('Auto');
    await page.getByTestId('ai-input').fill('Continue after refreshing sign-in.');
    await page.getByTestId('chat-send-button').click();
    await expect(page.getByTestId('assistant-message').last()).toContainText(
      'works after refreshing sign-in',
      { timeout: 30_000 }
    );
    await expect(page.getByTestId('hosted-contribution-dialog')).toHaveCount(0);
    expect(gateway.contributionChoices).toEqual([]);
    expect(gateway.responsesRequests).toHaveLength(1);
  } finally {
    await closeHostedApp(app);
    await gateway.close();
    rmSync(BUILD_ENV_LOCAL, { force: true });
    rmSync(userDataDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test('signed-in private Hosted access continues after the old trial limit without requiring contribution', async ({
  workspace,
}) => {
  const userDataDir = createUserDataDir('hosted-signin-default-');
  const gateway = await startStubGateway({
    initialContribution: 'withdrawn',
    privateTrialUsed: 3,
    toolSteps: [],
    finalText: 'Private Hosted response.',
  });
  let app: ElectronApplication | undefined;
  try {
    app = await launchHostedApp(gateway.url, workspace.dir, userDataDir);
    const page = await app.firstWindow();
    await signIn(app, page, gateway);
    await selectHostedAuto(page);
    for (let number = 1; number <= 5; number += 1) {
      await page.getByTestId('ai-input').fill(`Private prompt ${number}.`);
      await page.getByTestId('chat-send-button').click();
      await expect.poll(() => gateway.responsesRequests.length, { timeout: 30_000 }).toBe(number);
      await expect(page.getByTestId('assistant-message')).toHaveCount(number, { timeout: 30_000 });
      await expect(page.getByTestId('hosted-contribution-dialog')).toHaveCount(0);
    }
    expect(JSON.stringify(gateway.responsesRequests[4].input)).toContain('Private prompt 1.');
    expect(JSON.stringify(gateway.responsesRequests[4].input)).toContain('Private prompt 5.');
    expect(gateway.contributionChoices).toEqual([]);
  } finally {
    await closeHostedApp(app);
    await gateway.close();
    rmSync(BUILD_ENV_LOCAL, { force: true });
    rmSync(userDataDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test('@tripwire Hosted, MCP, and raw API keys execute the same external NCBI import', async ({
  workspace,
}) => {
  test.setTimeout(120_000);

  const userDataDir = createUserDataDir('hosted-external-tool-parity-');
  const gateway = await startStubGateway({
    initialContribution: 'joined',
    toolSteps: [
      {
        toolCallId: 'hosted-ncbi-import-call',
        name: 'import_sequence',
        input: {
          source: { kind: 'ncbi', accession: REPLAY_ACCESSION },
          open: true,
          overwrite: false,
        },
      },
    ],
    finalText: ({ observations }) => {
      const observedText = JSON.stringify(observations.at(-1) ?? {});
      const observedGenBankName = observedText.match(/[^"/]+\.gb/)?.[0] ?? 'NO_GENBANK_FILE';
      return `Hosted imported ${observedGenBankName} from NCBI.`;
    },
  });
  let app: ElectronApplication | undefined;

  try {
    app = await launchHostedApp(gateway.url, workspace.dir, userDataDir);
    const runningApp = app;
    const page = await runningApp.firstWindow();
    await signIn(runningApp, page, gateway);
    const apiUrl = await waitForHostedSidecar(page);
    await selectHostedAuto(page);

    await page
      .getByTestId('ai-input')
      .fill(`Import NCBI nucleotide accession ${REPLAY_ACCESSION}.`);
    await page.getByTestId('chat-send-button').click();

    await expect
      .poll(() => gateway.responsesRequests.length, { timeout: 15_000 })
      .toBeGreaterThan(0);
    const importApproval = page.getByTestId('agent-confirm-inline');
    await expect(importApproval).toBeVisible({ timeout: 30_000 });
    await expect(importApproval).toContainText('Import sequence');
    await page.getByTestId('agent-confirm-allow').click();
    await expect(importApproval).toBeHidden();
    await expect
      .poll(() => gateway.toolClaims.length > 0 || gateway.responsesRequests.length > 1, {
        timeout: 30_000,
      })
      .toBe(true);
    if (gateway.toolClaims.length === 0) {
      throw new Error(
        `Hosted continued without claiming import_sequence: ${JSON.stringify(
          gateway.responsesRequests[1]?.input ?? []
        )}`
      );
    }
    await expect.poll(() => gateway.toolClaimCompletions.length, { timeout: 60_000 }).toBe(1);
    await expect.poll(() => gateway.observations.length, { timeout: 60_000 }).toBe(1);
    await expect.poll(() => gateway.responsesRequests.length, { timeout: 30_000 }).toBe(2);

    const hostedImport = recordedResult(gateway.observations[0]);
    expect(hostedImport).toMatchObject({
      imported: true,
      documentId: expect.any(String),
      resourceUri: expect.stringMatching(/^waypoint:\/\/sequence\//),
      source: {
        kind: 'ncbi',
        provenance: { provider: 'ncbi-nuccore', fetchedVia: 'sidecar' },
      },
    });
    const hostedDocumentId = hostedImport?.documentId;
    const hostedResourceUri = hostedImport?.resourceUri;
    if (typeof hostedDocumentId !== 'string' || typeof hostedResourceUri !== 'string') {
      throw new Error(`Hosted import returned no stable identity: ${JSON.stringify(hostedImport)}`);
    }
    expect(JSON.stringify(gateway.responsesRequests[1].input)).toContain(hostedResourceUri);
    const managedProductPath = managedImportProductPath(workspace.dir, hostedDocumentId);
    expect(existsSync(managedProductPath)).toBe(true);
    expect(readFileSync(managedProductPath, 'utf8')).toContain('LOCUS');
    expect(gateway.responsesRequests).toHaveLength(2);
    expectProjectedHostedOffer(gateway.responsesRequests[0]);
    expect(responseToolNames(gateway.responsesRequests[1])).toContain(
      hostedResponsesFunctionWireName(HOSTED_TOOL_DISCOVERY_NAME)
    );
    const hostedToolNames = gateway.responsesRequests.flatMap(responseToolNames);
    expect(hostedToolNames).not.toContain('external.fetch');
    expect(hostedToolNames).not.toContain('external_fetch');
    expect(gateway.toolClaims).toHaveLength(1);
    expect(gateway.toolClaims[0]).toMatchObject({
      tool_ticket: stubTicketToken('hosted-ncbi-import-call'),
      idempotency_key: 'hosted-codex-claim:hosted-ncbi-import-call',
    });
    expect(gateway.toolClaims[0].approval_receipt_ref).toMatch(/^user-approved:/);
    expect(gateway.toolClaimCompletions[0]).toMatchObject({
      idempotency_key: 'hosted-codex-claim:hosted-ncbi-import-call',
    });
    expect(typeof gateway.toolClaimCompletions[0].effect_receipt_ref).toBe('string');

    const mcpHeaders = {
      'content-type': 'application/json',
      'X-DNAForge-Session': e2eSessionToken(),
      'X-DNAForge-Agent-Identity': 'local-in-app-chat',
      'X-DNAForge-Agent-Capabilities': '*',
    };
    const mcpResponse = await fetch(`${apiUrl}/mcp/call`, {
      method: 'POST',
      headers: { ...mcpHeaders, Prefer: 'respond-async' },
      body: JSON.stringify({
        name: 'import_sequence',
        arguments: {
          source: { kind: 'ncbi', accession: REPLAY_ACCESSION },
          overwrite: true,
          open: false,
        },
      }),
    });
    const mcpImport = await completedExternalImport(mcpResponse, {
      url: `${apiUrl}/mcp/jobs`,
      headers: mcpHeaders,
    });
    expect(mcpImport.documentId).toBe(hostedDocumentId);
    expect(mcpImport.resourceUri).toBe(hostedResourceUri);
    expect(mcpImport.source).toMatchObject({
      kind: 'ncbi',
      provenance: { provider: 'ncbi-nuccore', fetchedVia: 'sidecar' },
    });

    const grantResponse = await page.evaluate(async (url) => {
      const response = await fetch(`${url}/agent-grants/api-keys`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ label: 'E2E-2307 broad external route' }),
      });
      return { status: response.status, body: (await response.json()) as unknown };
    }, apiUrl);
    const grantBody = grantResponse.body as {
      readonly ok?: boolean;
      readonly apiKey?: string;
      readonly grant?: { readonly scopes?: readonly string[] };
    };
    expect(grantResponse.status, JSON.stringify(grantBody)).toBe(200);
    expect(grantBody.ok).toBe(true);
    expect(grantBody.apiKey).toMatch(/^dna_key_/);
    expect(grantBody.grant?.scopes).toEqual(
      expect.arrayContaining([
        'external-fetch:annotation',
        'external-fetch:xref-resolution',
        'external-compute:tm',
      ])
    );

    const rawApiHeaders = {
      'content-type': 'application/json',
      'X-DNAForge-API-Key': grantBody.apiKey ?? '',
    };
    const rawApiResponse = await fetch(`${apiUrl}/api/tools/import_sequence/execute`, {
      method: 'POST',
      headers: rawApiHeaders,
      body: JSON.stringify({
        source: { kind: 'ncbi', accession: REPLAY_ACCESSION },
        overwrite: true,
        open: false,
      }),
    });
    const rawApiImport = await completedExternalImport(rawApiResponse, {
      url: `${apiUrl}/jobs`,
      headers: rawApiHeaders,
    });
    expect(rawApiImport.documentId).toBe(hostedDocumentId);
    expect(rawApiImport.resourceUri).toBe(hostedResourceUri);
    expect(rawApiImport.source).toMatchObject({
      kind: 'ncbi',
      provenance: { provider: 'ncbi-nuccore', fetchedVia: 'sidecar' },
    });
    expect(existsSync(managedProductPath)).toBe(true);
    expect(gateway.legacyRequests).toEqual([]);
  } finally {
    await closeHostedApp(app);
    await gateway.close();
    rmSync(BUILD_ENV_LOCAL, { force: true });
    rmSync(userDataDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test('Account Privacy starts checked by default and withdrawal preserves the next Hosted send', async ({
  workspace,
}, testInfo) => {
  const userDataDir = createUserDataDir('hosted-inline-withdraw-');
  const gateway = await startStubGateway({
    initialContribution: 'unchosen',
    failFirstPolicyReadAfterWithdrawal: true,
    holdContributionSave: true,
    toolSteps: [],
    finalText: 'Hosted remains available after withdrawal.',
  });
  let app: ElectronApplication | undefined;
  try {
    app = await launchHostedApp(gateway.url, workspace.dir, userDataDir);
    const page = await app.firstWindow();
    await signIn(app, page, gateway);
    await expect.poll(() => gateway.contributionPolicyReads.length).toBeGreaterThan(0);
    await page.getByTestId('settings-button').click();
    await page.getByRole('tab', { name: /DNAForge agent/ }).click();
    const host = page.getByTestId('dnaforge-agent-host');
    await expect(host).toBeVisible();
    await expect(host).toContainText('DNAForge agent');
    await expect(host).toContainText('Ready');
    await expect(page.getByRole('button', { name: 'Manage Hosted AI participation' })).toHaveCount(
      0
    );
    await expect(page.getByTestId('settings-ai-research-contribution')).toHaveCount(0);
    await expect(host.getByRole('button', { name: 'Options' })).toHaveCount(0);
    await expect(host.getByTestId('hosted-contribution-settings')).toHaveCount(0);
    await expect(page.getByTestId('hosted-contribution-settings')).toHaveCount(0);
    await page.getByTestId('settings-nav-privacy').click();
    const privacy = page.getByTestId('settings-section-account-privacy');
    await expect(privacy).toBeVisible();
    const contribution = privacy.getByRole('checkbox', { name: /Contribute AI workflows/ });
    await expect(contribution).toBeChecked();
    await expect(contribution).toBeEnabled();
    expect(gateway.contributionChoices).toHaveLength(0);
    await contribution.click();
    expect(
      await contribution.evaluate((input) => ({
        checked: (input as HTMLInputElement).checked,
        disabled: (input as HTMLInputElement).disabled,
      }))
    ).toEqual({ checked: false, disabled: false });
    await expect(page.getByText('Saving or loading settings…')).toHaveCount(0);
    await expect(contribution).not.toBeChecked();
    await expect(contribution).toBeEnabled();
    await expect
      .poll(() => gateway.contributionChoices.map((choice) => choice.choice))
      .toEqual(['withdrawn']);
    await expect(page.getByTestId('hosted-contribution-dialog')).toHaveCount(0);
    if (!process.env.CI) {
      await page.screenshot({ path: testInfo.outputPath('account-privacy-settings.png') });
    }
    await page.getByTestId('settings-nav-ai').click();
    await expect(page.getByTestId('hosted-contribution-settings')).toHaveCount(0);
    await page.getByTestId('settings-nav-privacy').click();
    await expect(contribution).not.toBeChecked();
    await expect(contribution).toBeEnabled();
    gateway.releaseContributionSave();
    await page.getByTestId('settings-nav-ai').click();
    await host.getByRole('combobox', { name: 'DNAForge agent mode' }).click();
    await page.getByRole('option', { name: 'Deep', exact: true }).click();
    const useButton = host.getByTestId('dnaforge-agent-default');
    if ((await useButton.getAttribute('aria-pressed')) === 'false') await useButton.click();
    if (!process.env.CI) {
      await page.screenshot({ path: testInfo.outputPath('dnaforge-agent-inline-settings.png') });
    }
    await page.getByTestId('ai-tools-button').click();
    await expect(page.getByTestId('model-selector-button')).toContainText('Deep');
    await page.getByTestId('ai-input').fill('Continue using the agent after withdrawal.');
    await page.getByTestId('chat-send-button').click();
    await expect(page.getByTestId('assistant-message').last()).toContainText('remains available', {
      timeout: 30_000,
    });
    expect(gateway.responsesRequests).toHaveLength(1);
    expect(gateway.responsesRequests[0].tier).toBe('deep');
    expect(gateway.contributionChoices.map((choice) => choice.choice)).toEqual(['withdrawn']);
    expect(gateway.contributionPolicyReads).toContain('failed:withdrawn');
    await expect(page.getByTestId('hosted-contribution-dialog')).toHaveCount(0);
  } finally {
    await closeHostedApp(app);
    await gateway.close();
    rmSync(BUILD_ENV_LOCAL, { force: true });
    rmSync(userDataDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test('fixed Hosted App Server route offers, approves, and receipts native Write', async ({
  workspace,
}) => {
  const userDataDir = createUserDataDir('hosted-native-write-');
  const target = join(workspace.dir, 'e2e2001-sealed-case.txt');
  const content = 'E2E-2001 sealed case\n';
  const gateway = await startStubGateway({
    initialContribution: 'joined',
    toolSteps: [
      {
        toolCallId: 'hosted-native-write-call',
        name: 'Write',
        input: { file_path: 'e2e2001-sealed-case.txt', content },
      },
    ],
    finalText: 'Created the E2E-2001 sealed case file.',
  });
  let app: ElectronApplication | undefined;

  try {
    app = await launchHostedApp(gateway.url, workspace.dir, userDataDir);
    const runningApp = app;
    const page = await runningApp.firstWindow();
    await signIn(runningApp, page, gateway);
    await selectHostedAuto(page);

    expect(existsSync(target)).toBe(false);
    await page
      .getByTestId('ai-input')
      .fill('Create e2e2001-sealed-case.txt with exactly: E2E-2001 sealed case');
    await page.getByTestId('chat-send-button').click();

    const approval = page.getByTestId('agent-confirm-inline');
    await expect(approval).toBeVisible({ timeout: 30_000 });
    await expect(approval).toContainText('Create file');
    await expect(approval.getByTestId('agent-confirm-path')).toHaveText(target);
    await page.getByTestId('agent-confirm-allow').click();
    await expect(approval).toBeHidden();
    await expect.poll(() => gateway.toolClaimCompletions.length, { timeout: 30_000 }).toBe(1);
    await expect.poll(() => gateway.observations.length, { timeout: 30_000 }).toBe(1);
    await expect(page.getByTestId('assistant-message').last()).toContainText(
      'Created the E2E-2001 sealed case file.',
      { timeout: 30_000 }
    );

    expect(readFileSync(target, 'utf8')).toBe(content);
    expect(gateway.responsesRequests).toHaveLength(2);
    expect(responseToolNames(gateway.responsesRequests[0])).toContain('Write');
    expect(gateway.toolClaims).toHaveLength(1);
    expect(gateway.toolClaims[0]).toMatchObject({
      tool_ticket: stubTicketToken('hosted-native-write-call'),
      idempotency_key: 'hosted-codex-claim:hosted-native-write-call',
    });
    expect(gateway.toolClaims[0].approval_receipt_ref).toMatch(/^user-approved:/);
    expect(gateway.toolClaimCompletions).toHaveLength(1);
    expect(gateway.toolClaimCompletions[0]).toMatchObject({
      idempotency_key: 'hosted-codex-claim:hosted-native-write-call',
    });
    expect(gateway.toolClaimCompletions[0].effect_receipt_ref).toMatch(/^native:/);
    expect(gateway.toolClaimCancellations).toEqual([]);
    expect(recordedResult(gateway.observations[0])).toMatchObject({
      bytes_written: Buffer.byteLength(content),
      pre_write_existed: false,
      created: true,
      observed_byte_count: Buffer.byteLength(content),
      observed_content_sha256: createHash('sha256').update(content).digest('hex'),
    });
    expect(gateway.legacyRequests).toEqual([]);
  } finally {
    await closeHostedApp(app);
    await gateway.close();
    rmSync(BUILD_ENV_LOCAL, { force: true });
    rmSync(userDataDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test('Hosted resolves one open basename across multiple roots, writes, and reloads exact evidence', async ({
  workspace,
}) => {
  test.setTimeout(120_000);
  const userDataDir = createUserDataDir('hosted-sidecar-design-reload-');
  const secondaryRoot = mkdtempSync(join(TEST_USERDATA_ROOT, 'hosted-secondary-root-'));
  writeFileSync(join(secondaryRoot, 'unrelated.txt'), 'second mounted user root\n');
  let sourceDocumentId: string | null = null;
  const prompt = 'Design one primer pair, create a design, and retain a reference to the source.';
  const finalText = 'Hosted completed the sidecar design calculation and retained both writes.';
  const gateway = await startStubGateway({
    initialContribution: 'joined',
    toolSteps: [
      {
        toolCallId: 'hosted-design-primers-call',
        name: 'design_primers',
        input: () => {
          if (!sourceDocumentId) throw new Error('source document identity is not ready');
          return {
            documentId: sourceDocumentId,
            target: { start: 500, end: 700 },
            application: 'pcr',
            numReturn: 1,
          };
        },
      },
      {
        toolCallId: 'hosted-create-design-call',
        name: 'create_design',
        input: {
          name: 'Hosted parity design',
          assemblyMethod: 'gibson',
          destinationProject: basename(workspace.dir),
          open: true,
        },
      },
      {
        toolCallId: 'hosted-create-reference-call',
        name: 'create_reference',
        input: {
          entityType: 'sequence',
          displayLabel: 'Hosted source reference',
          filePath: 'pUC19.gb',
        },
      },
    ],
    finalText,
  });
  let app: ElectronApplication | undefined;

  try {
    app = await launchHostedApp(gateway.url, workspace.dir, userDataDir);
    const runningApp = app;
    const page = await runningApp.firstWindow();
    await signIn(runningApp, page, gateway);
    await waitForHostedSidecar(page);
    await mountHostedWorkspace(page, secondaryRoot);

    const mountedRoots = await page.evaluate(() =>
      (
        window as unknown as {
          __test: { getWorkspaceRootPaths: () => string[] };
        }
      ).__test.getWorkspaceRootPaths()
    );
    expect(mountedRoots).toEqual(expect.arrayContaining([workspace.dir, secondaryRoot]));

    workspace.gbFile = await waitForPackagedFixtureSequence(workspace.dir, workspace.gbFile);
    const sourceRow = sequenceFixtureTreeItem(page, workspace.dir, workspace.gbFile);
    if ((await page.getByTestId('files-sidebar').getAttribute('aria-hidden')) === 'true') {
      await page.getByTestId('files-button').click();
    }
    await expect(sourceRow).toHaveCount(1, { timeout: 30_000 });
    await expect(sourceRow).toBeVisible({ timeout: 30_000 });
    await sourceRow.dblclick();
    sourceDocumentId = await resolveSequenceDocumentId(page, workspace.gbFile, 'registered');
    const sourceTabContent = page.getByTestId(`tab-content-container-${sourceDocumentId}`);
    await expect(sourceTabContent).toBeVisible({ timeout: 30_000 });
    await expect(sourceTabContent.getByTestId('sequence-viewer-container')).toBeVisible({
      timeout: 30_000,
    });
    await selectHostedAuto(page);

    await page.getByTestId('ai-input').fill(prompt);
    await page.getByTestId('chat-send-button').click();

    const mutationApproval = page.getByTestId('agent-confirm-inline');
    await expect(mutationApproval).toBeVisible({ timeout: 60_000 });
    await expect(mutationApproval).toContainText('Create design');
    await page.getByTestId('agent-confirm-allow').click();
    await expect.poll(() => gateway.observations.length, { timeout: 30_000 }).toBe(2);

    await expect(mutationApproval).toBeVisible({ timeout: 30_000 });
    await expect(mutationApproval).toContainText('Create reference');
    await page.getByTestId('agent-confirm-allow').click();
    await expect.poll(() => gateway.observations.length, { timeout: 30_000 }).toBe(3);
    await expect(page.getByTestId('assistant-message').last()).toContainText(finalText, {
      timeout: 30_000,
    });
    await expect(page.getByTestId('agent-confirm-inline')).toHaveCount(0);

    const primerResult = recordedResult(gateway.observations[0]);
    expect(primerResult).toMatchObject({
      designed: true,
      application: 'pcr',
      pairs: [
        expect.objectContaining({
          forward: expect.objectContaining({ candidateId: expect.any(String) }),
          reverse: expect.objectContaining({ candidateId: expect.any(String) }),
        }),
      ],
    });
    expect(primerResult?.designId).toMatch(/^sha256:[a-f0-9]{64}$/);

    const designResult = recordedResult(gateway.observations[1]);
    expect(designResult).toMatchObject({
      name: 'Hosted parity design',
      assemblyMethod: 'gibson',
      opened: true,
      mutation: expect.objectContaining({ changed: true }),
    });
    const designId = designResult?.designId;
    expect(typeof designId).toBe('string');

    const referenceResult = recordedResult(gateway.observations[2]);
    const referenceId = referenceResult?.referenceId;
    expect(typeof referenceId).toBe('string');
    const referenceChip = page.getByTestId(`ref-chip-${String(referenceId)}`);
    await expect(referenceChip).toBeVisible();
    await referenceChip.click();
    await expect(sourceTabContent).toBeVisible({ timeout: 30_000 });
    await expect(sourceTabContent.getByTestId('sequence-viewer-container')).toBeVisible({
      timeout: 30_000,
    });

    expect(gateway.responsesRequests.map((request) => request.stepSequence)).toEqual([0, 1, 2, 3]);
    expect(gateway.toolClaims).toHaveLength(2);
    expect(gateway.toolClaims.map((claim) => claim.approval_receipt_ref)).toEqual([
      expect.stringMatching(/^user-approved:/),
      expect.stringMatching(/^user-approved:/),
    ]);
    expect(gateway.toolClaimCompletions).toHaveLength(2);
    expect(gateway.toolClaimCancellations).toEqual([]);
    expect(gateway.legacyRequests).toEqual([]);

    await expect
      .poll(
        () =>
          page.evaluate((id) => {
            const state = (
              window as unknown as {
                __test?: {
                  getDesignStore?: () => {
                    designs: Record<string, { name?: string; assemblyMethod?: string }>;
                  };
                };
              }
            ).__test?.getDesignStore?.();
            return id && state?.designs[id]
              ? {
                  name: state.designs[id].name,
                  assemblyMethod: state.designs[id].assemblyMethod,
                }
              : null;
          }, designId),
        { timeout: 15_000 }
      )
      .toEqual({ name: 'Hosted parity design', assemblyMethod: 'gibson' });

    const persistedBeforeReload = await page.evaluate(
      async ({ userPrompt, expectedReferenceId }) => {
        const rows = (await window.electronAPI.db.select(
          `SELECT m.id, m.role, m.tool_name AS toolName, m.content, m.created_at AS createdAt
             FROM messages m
            WHERE m.conversation_id = (
              SELECT conversation_id
                FROM messages
               WHERE role = 'user' AND content = ?
               ORDER BY created_at DESC
               LIMIT 1
            )
            ORDER BY m.created_at ASC, m.id ASC`,
          [userPrompt]
        )) as Array<{
          id: string;
          role: string;
          toolName: string | null;
          content: string;
          createdAt: number;
        }>;
        const referenceRows = (await window.electronAPI.db.select(
          `SELECT mr.reference_id AS referenceId
             FROM message_references mr
             JOIN messages m ON m.id = mr.message_id
            WHERE m.tool_name = 'create_reference'
              AND m.conversation_id = (
                SELECT conversation_id
                  FROM messages
                 WHERE role = 'user' AND content = ?
                 ORDER BY created_at DESC
                 LIMIT 1
              )`,
          [userPrompt]
        )) as Array<{ referenceId: string }>;
        return {
          rows,
          hasReference: referenceRows.some((row) => row.referenceId === expectedReferenceId),
        };
      },
      { userPrompt: prompt, expectedReferenceId: referenceId }
    );
    const persistedOrder = persistedBeforeReload.rows.map((row) => row.toolName ?? row.role);
    expect(persistedOrder.indexOf('user')).toBeLessThan(persistedOrder.indexOf('design_primers'));
    expect(persistedOrder.indexOf('design_primers')).toBeLessThan(
      persistedOrder.indexOf('create_design')
    );
    expect(persistedOrder.indexOf('create_design')).toBeLessThan(
      persistedOrder.indexOf('create_reference')
    );
    expect(persistedOrder.indexOf('create_reference')).toBeLessThan(
      persistedBeforeReload.rows.findIndex(
        (row) => row.role === 'assistant' && row.content.includes(finalText)
      )
    );
    expect(persistedBeforeReload.hasReference).toBe(true);

    await page.reload();
    await page.waitForLoadState('domcontentloaded');
    await app?.evaluate(({ BrowserWindow }) => {
      for (const window of BrowserWindow.getAllWindows()) {
        if (!window.isVisible()) window.showInactive();
      }
    });
    await expect(page.getByTestId('ai-input')).toBeVisible({ timeout: 30_000 });
    await expect(
      page.locator('[data-testid="user-message"]').filter({ hasText: prompt })
    ).toBeVisible({
      timeout: 30_000,
    });
    await expect(
      page.locator('[data-testid="assistant-message"]').filter({ hasText: finalText })
    ).toBeVisible({ timeout: 30_000 });
    const restoredProcess = page.getByTestId('agent-trace-group-toggle');
    await expect(restoredProcess).toContainText('steps');
    await restoredProcess.click();
    await expect(restoredProcess).toContainText('Hide process');
    for (const toolName of ['design_primers', 'create_design']) {
      await expect(
        page.locator(`[data-testid="tool-result"][data-tool-name="${toolName}"]`)
      ).toHaveAttribute('data-tool-status', 'completed');
    }
    const restoredReferenceChip = page.getByTestId(`ref-chip-${String(referenceId)}`);
    await expect(restoredReferenceChip).toBeVisible();
    await restoredReferenceChip.click();
    await expect(sourceTabContent).toBeVisible({ timeout: 30_000 });
    await expect(sourceTabContent.getByTestId('sequence-viewer-container')).toBeVisible({
      timeout: 30_000,
    });
    await expect
      .poll(
        () =>
          page.evaluate((id) => {
            const state = (
              window as unknown as {
                __test?: {
                  getDesignStore?: () => { designs: Record<string, { name?: string }> };
                };
              }
            ).__test?.getDesignStore?.();
            return id ? (state?.designs[id]?.name ?? null) : null;
          }, designId),
        { timeout: 15_000 }
      )
      .toBe('Hosted parity design');
  } finally {
    await closeHostedApp(app);
    await gateway.close();
    rmSync(BUILD_ENV_LOCAL, { force: true });
    rmSync(userDataDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    rmSync(secondaryRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

for (const stallStopIntent of [false, true]) {
  test(`Stop aborts an in-flight Hosted stream and persists a stopped turn${stallStopIntent ? ' when intent stalls' : ''}`, async ({
    workspace,
  }, testInfo) => {
    const partialText = 'Qualification partial output persisted before Stop.';
    const userDataDir = createUserDataDir('hosted-stop-');
    const gateway = await startStubGateway({
      initialContribution: 'joined',
      holdFirstStream: true,
      heldFirstStreamText: partialText,
      stallStopIntent,
    });
    let app: ElectronApplication | undefined;

    try {
      app = await launchHostedApp(gateway.url, workspace.dir, userDataDir);
      const runningApp = app;
      const page = await runningApp.firstWindow();
      await signIn(runningApp, page, gateway);
      await selectHostedAuto(page);

      await page.getByTestId('ai-input').fill('Keep streaming until I press Stop.');
      await page.getByTestId('chat-send-button').click();
      await expect.poll(() => gateway.responsesRequests.length, { timeout: 15_000 }).toBe(1);
      await expect(page.getByTestId('ai-stop-button')).toBeVisible({ timeout: 15_000 });
      await expect(page.getByTestId('chat-transcript-rail')).toContainText(partialText);
      const stopButton = page.getByTestId('ai-stop-button');
      await stopButton.evaluate((button) => {
        button.addEventListener(
          'click',
          () => {
            document.documentElement.dataset.hostedStopClickedAt = String(Date.now());
          },
          { once: true, capture: true }
        );
      });
      await stopButton.click();
      const stopStartedAt = await page.evaluate(() =>
        Number(document.documentElement.dataset.hostedStopClickedAt)
      );
      expect(Number.isFinite(stopStartedAt)).toBe(true);
      expect(stopStartedAt).toBeGreaterThan(0);

      await expect.poll(() => gateway.cancelledStreams.length, { timeout: 5_000 }).toBe(1);
      expect(gateway.cancelledStreamTimes).toHaveLength(1);
      const cancellationElapsedMs = gateway.cancelledStreamTimes[0] - stopStartedAt;
      console.info('[Hosted Stop timing]', { stallStopIntent, cancellationElapsedMs });
      expect(cancellationElapsedMs).toBeGreaterThanOrEqual(0);
      expect(cancellationElapsedMs).toBeLessThan(5_000);
      await expect
        .poll(() => gateway.stopSequence)
        .toEqual(stallStopIntent ? ['stream-closed'] : ['intent-recorded', 'stream-closed']);
      expect(gateway.stopIntents).toEqual([
        {
          workflow_run_id: WORKFLOW_RUN_ID,
          workflow_step_id: WORKFLOW_STEP_ID,
          client_workflow_id: gateway.responsesRequests[0].workflowId,
          client_run_id: gateway.responsesRequests[0].runId,
        },
      ]);
      await expect(page.getByTestId('ai-stop-button')).toHaveCount(0, { timeout: 15_000 });
      await expect(page.getByTestId('assistant-message').last()).toContainText(
        '[Stopped. Send a follow-up to resume.]',
        { timeout: 15_000 }
      );
      const turnId = gateway.responsesRequests[0].turnId;
      const readStoppedAnswer = () =>
        page.evaluate(async (id) => {
          const api = (
            window as unknown as {
              electronAPI: { db: { select: (sql: string, params: unknown[]) => Promise<unknown> } };
            }
          ).electronAPI;
          return (await api.db.select(
            `SELECT t.status, m.content FROM chat_turns t JOIN messages m ON m.turn_id=t.id
           WHERE t.id=? AND m.role='assistant' ORDER BY m.created_at,m.id`,
            [id]
          )) as Array<{ status: string; content: string }>;
        }, turnId);
      await expect
        .poll(readStoppedAnswer)
        .toEqual([{ status: 'stopped', content: hostedCodexStoppedAnswer(partialText) }]);
      const persisted = await readStoppedAnswer();
      const answerSha256 = createHash('sha256').update(persisted[0].content, 'utf8').digest('hex');
      const journalPath = join(userDataDir, 'logs', 'hosted-codex-turns.jsonl');
      await expect
        .poll(() => {
          if (!existsSync(journalPath)) return null;
          return readFileSync(journalPath, 'utf8')
            .trim()
            .split('\n')
            .map((line) => JSON.parse(line))
            .find((row) => row.identity.turnId === turnId)?.answerSha256;
        })
        .toBe(answerSha256);
      expect(answerSha256).not.toBe(createHash('sha256').update(partialText, 'utf8').digest('hex'));
      writeFileSync(testInfo.outputPath('stopped-transcript.json'), JSON.stringify(persisted));
      expect(gateway.responsesRequests).toHaveLength(1);
      expect(gateway.observations).toEqual([]);
      expect(gateway.legacyRequests).toEqual([]);
    } finally {
      const journalPath = join(userDataDir, 'logs', 'hosted-codex-turns.jsonl');
      if (existsSync(journalPath)) {
        writeFileSync(testInfo.outputPath('stop-journal.jsonl'), readFileSync(journalPath));
      }
      await closeHostedApp(app);
      await gateway.close();
      rmSync(BUILD_ENV_LOCAL, { force: true });
      rmSync(userDataDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    }
  });
}

test('LIVE: three private staging turns precede the fourth-turn contribution gate', async () => {
  test.skip(
    process.env.LIVE_HOSTED_E2E !== '1',
    'Requires an isolated real desktop session, deployed staging gateway, and an explicitly authorized paid provider call.'
  );
  throw new Error(
    'LIVE_HOSTED_E2E requires an isolated fresh account, exact deployed candidate, trial/provenance readback, four acknowledged provider turns, and the staging canary harness.'
  );
});
