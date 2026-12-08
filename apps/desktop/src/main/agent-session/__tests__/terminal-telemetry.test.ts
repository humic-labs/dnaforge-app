import { describe, expect, it } from 'vitest';
import { CLOSED_BETA_EVENT_PROPERTIES } from '../../../shared/analytics-registry.generated';
import { sanitizeClosedBetaProperties } from '../../../shared/analytics-allowlist';
import {
  buildDirectApiAiTurnFinished,
  buildLocalAiTurnFinished,
  directApiAiTurnFinishedEventId,
  localAiTurnFinishedEventId,
} from '../terminal-telemetry';

const base = {
  sessionId: 'session-1',
  provider: 'codex-sdk' as const,
  durationMs: 7_000,
  visibleAssistantText: '',
  toolCallCount: 0,
  completedWorkspaceToolCount: 0,
  hadWorkspaceContext: false,
  continuation: false,
};

describe('local AI terminal telemetry', () => {
  it('projects a successful Codex answer without including content', () => {
    const event = buildLocalAiTurnFinished({
      ...base,
      status: 'completed',
      visibleAssistantText: 'private scientific answer',
    });
    expect(event).toEqual({
      route: 'local_codex',
      outcome: 'completed',
      value_delivered: true,
      qualification_basis: 'completed_response',
      initiated_by: 'provider',
      stage: 'finalization',
      reason_code: 'completed',
      failure_class: 'none',
      effect_state: 'none',
      trace_state: 'not_applicable',
      settlement_state: 'not_applicable',
      duration_bucket: '5_30s',
      provider_attempt_count_bucket: 'not_applicable',
      tool_call_count_bucket: 'zero',
      workspace_tool_count_bucket: 'zero',
      had_workspace_context: false,
      continuation: false,
      $insert_id: localAiTurnFinishedEventId('session-1'),
    });
    expect(event.$insert_id).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-a[0-9a-f]{3}-[0-9a-f]{12}$/
    );
    expect(JSON.stringify(event)).not.toContain('private scientific answer');
  });

  it('does not label an unconfirmed Stop as acknowledged or qualify partial output', () => {
    expect(
      buildLocalAiTurnFinished({
        ...base,
        provider: 'claude-agent-sdk',
        status: 'stop_unconfirmed',
        visibleAssistantText: 'useful partial answer',
        toolCallCount: 3,
        completedWorkspaceToolCount: 1,
        hadWorkspaceContext: true,
        continuation: true,
      })
    ).toMatchObject({
      route: 'local_claude',
      outcome: 'interrupted',
      value_delivered: false,
      qualification_basis: 'none',
      initiated_by: 'user',
      reason_code: 'stop_unconfirmed',
      tool_call_count_bucket: 'two_to_five',
      workspace_tool_count_bucket: 'one',
      effect_state: 'unknown',
    });
  });

  it('correlates only a real opaque chat turn and does not qualify failed or cancelled prose', () => {
    const actionId = '11111111-1111-4111-8111-111111111111';
    expect(buildLocalAiTurnFinished({ ...base, status: 'completed', actionId })).toHaveProperty(
      'action_id',
      actionId
    );
    expect(
      buildLocalAiTurnFinished({ ...base, status: 'completed', actionId: 'private-path-or-name' })
    ).not.toHaveProperty('action_id');
    for (const status of ['failed', 'cancelled', 'interrupted'] as const) {
      expect(
        buildLocalAiTurnFinished({ ...base, status, visibleAssistantText: 'partial failed prose' })
      ).toMatchObject({ value_delivered: false, qualification_basis: 'none' });
    }
  });

  it('recovers a durable stop intent as interrupted and unconfirmed', () => {
    expect(
      buildLocalAiTurnFinished({
        ...base,
        status: 'stop_unconfirmed',
        recovered: true,
        durationMs: 45_000,
      })
    ).toMatchObject({
      outcome: 'interrupted',
      initiated_by: 'user',
      stage: 'recovery',
      reason_code: 'stop_unconfirmed',
      failure_class: 'interruption',
      value_delivered: false,
    });
  });

  it('fails closed on unclassified provider errors and never emits raw error text', () => {
    const event = buildLocalAiTurnFinished({ ...base, status: 'failed' });
    expect(event).toMatchObject({
      outcome: 'failed',
      reason_code: 'unknown',
      failure_class: 'unknown',
      initiated_by: 'unknown',
    });
    expect(event).not.toHaveProperty('error');
    expect(event).not.toHaveProperty('prompt');
    expect(event).not.toHaveProperty('response');
  });
});

describe('direct API terminal telemetry', () => {
  const turnId = '33333333-3333-4333-8333-333333333333';

  it('projects a completed direct API turn matching the generated analytics contract', () => {
    const event = buildDirectApiAiTurnFinished({
      turnId,
      status: 'completed',
      terminalReason: 'completed',
      durationMs: 3_200,
      visibleAssistantText: 'private scientific answer',
      toolCallCount: 2,
      hadWorkspaceContext: true,
      continuation: true,
    });
    expect(event).toEqual({
      action_id: turnId,
      route: 'direct_api',
      outcome: 'completed',
      value_delivered: true,
      qualification_basis: 'completed_response',
      initiated_by: 'provider',
      stage: 'finalization',
      reason_code: 'completed',
      failure_class: 'none',
      effect_state: 'unknown',
      trace_state: 'not_applicable',
      settlement_state: 'not_applicable',
      duration_bucket: '1_5s',
      provider_attempt_count_bucket: 'not_applicable',
      tool_call_count_bucket: 'two_to_five',
      workspace_tool_count_bucket: 'not_applicable',
      had_workspace_context: true,
      continuation: true,
      $insert_id: directApiAiTurnFinishedEventId(turnId),
    });
    expect(JSON.stringify(event)).not.toContain('private scientific answer');
    const registryKeys = new Set<string>(CLOSED_BETA_EVENT_PROPERTIES.ai_turn_finished);
    for (const key of Object.keys(event)) {
      if (key === '$insert_id') continue;
      expect(registryKeys.has(key)).toBe(true);
    }
    expect(sanitizeClosedBetaProperties(event as unknown as Record<string, unknown>)).toEqual(
      event
    );
  });

  it('distinguishes partial prose before stop from a bare stop notice', () => {
    expect(
      buildDirectApiAiTurnFinished({
        turnId,
        status: 'stopped',
        terminalReason: 'user_requested',
        durationMs: 900,
        visibleAssistantText: '*[Stopped. Send a follow-up to resume.]*',
        toolCallCount: 0,
        hadWorkspaceContext: false,
        continuation: false,
      })
    ).toMatchObject({
      outcome: 'stopped',
      initiated_by: 'user',
      reason_code: 'user_stop_acknowledged',
      value_delivered: false,
      qualification_basis: 'none',
      effect_state: 'none',
    });

    expect(
      buildDirectApiAiTurnFinished({
        turnId,
        status: 'stopped',
        terminalReason: 'user_requested',
        durationMs: 900,
        visibleAssistantText: 'Partial answer\n\n*[Stopped. Send a follow-up to resume.]*',
        toolCallCount: 0,
        hadWorkspaceContext: false,
        continuation: false,
      })
    ).toMatchObject({
      outcome: 'stopped',
      value_delivered: true,
      qualification_basis: 'partial_response_before_stop',
    });
  });

  it('classifies direct API failures into bounded reason codes without leaking error text', () => {
    expect(
      buildDirectApiAiTurnFinished({
        turnId: 'not-a-uuid',
        status: 'failed',
        terminalReason: 'missing_api_key',
        durationMs: 25,
        visibleAssistantText: '',
        toolCallCount: 0,
        hadWorkspaceContext: false,
        continuation: false,
      })
    ).toMatchObject({
      outcome: 'failed',
      initiated_by: 'desktop',
      stage: 'admission',
      reason_code: 'authentication_required',
      failure_class: 'authentication',
      value_delivered: false,
    });

    const rateLimited = buildDirectApiAiTurnFinished({
      turnId,
      status: 'failed',
      terminalReason: 'HTTP 429 rate limit exceeded for sk-secret',
      durationMs: 1_500,
      visibleAssistantText: 'ignored partial prose',
      toolCallCount: 0,
      hadWorkspaceContext: false,
      continuation: false,
    });
    expect(rateLimited).toMatchObject({
      outcome: 'failed',
      reason_code: 'provider_capacity',
      failure_class: 'provider',
      value_delivered: false,
      qualification_basis: 'none',
    });
    expect(JSON.stringify(rateLimited)).not.toContain('sk-secret');
  });
});
