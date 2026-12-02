import { describe, expect, it, vi } from 'vitest';
import { BUILT_IN_AGENT_PERMISSIONS } from '../../../shared/agent-permissions';
import {
  createAgentTurnEngine,
  createIsolatedTurnEventQueue,
  resolveAgentTurnEngineId,
  type AgentTurnCommonContext,
  type AgentTurnExecutionRequest,
} from './agent-turn-engine';

function commonContext(): AgentTurnCommonContext {
  return {
    set: vi.fn(),
    get: vi.fn() as unknown as AgentTurnCommonContext['get'],
    conversationId: 'conv-engine',
    turnId: 'turn-engine',
    folders: [],
    content: 'Analyze pUC19',
    expandedMessages: [],
    allowedExistingReferenceIds: [],
    workspaceScope: null,
    isWorkspaceScopeCurrent: () => true,
    workspacePath: '/workspace',
    controller: new AbortController(),
    queueTerminalMessage: vi.fn(),
    queueProposedEntityReference: vi.fn(),
    queueMaterializedEntityReference: vi.fn(),
    finishTurn: vi.fn().mockResolvedValue(undefined),
  };
}

describe('AgentTurnEngine', () => {
  it('resolves distinct engine IDs across Claude SDK, Local Codex, Grok ACP, Hosted Codex, and BYOK', () => {
    const common = commonContext();
    const cases: Array<[AgentTurnExecutionRequest, string]> = [
      [
        {
          kind: 'cli',
          common,
          transport: 'claude-agent-sdk',
          permissionMode: 'native-cli',
          permissions: BUILT_IN_AGENT_PERMISSIONS,
          stagedReferenceIds: [],
        },
        'claude-agent-sdk',
      ],
      [
        {
          kind: 'cli',
          common,
          transport: 'codex-sdk',
          permissionMode: 'native-cli',
          permissions: BUILT_IN_AGENT_PERMISSIONS,
          stagedReferenceIds: [],
        },
        'codex-sdk',
      ],
      [
        {
          kind: 'cli',
          common,
          transport: 'grok-acp',
          permissionMode: 'native-cli',
          permissions: BUILT_IN_AGENT_PERMISSIONS,
          stagedReferenceIds: [],
        },
        'grok-acp',
      ],
      [
        {
          kind: 'hosted-codex',
          common,
          bridge: {} as never,
          tier: 'auto',
          permissions: BUILT_IN_AGENT_PERMISSIONS,
          currentUserMessageId: 'user-1',
          stagedReferenceIds: [],
        },
        'hosted-codex',
      ],
      [
        {
          kind: 'byok',
          common,
          provider: 'anthropic',
          modelName: 'claude-sonnet-4-6',
          apiKey: 'sk-test',
          modelMessages: [],
          trackShadowLedgerAppend: vi.fn(),
        },
        'byok-provider',
      ],
    ];

    for (const [request, expectedId] of cases) {
      expect(resolveAgentTurnEngineId(request)).toBe(expectedId);
    }
  });

  it('dispatches each route family through its unified adapter and returns engine metadata', async () => {
    const cliExecute = vi.fn().mockResolvedValue('completed');
    const hostedCodexExecute = vi.fn().mockResolvedValue('stopped');
    const byokExecute = vi.fn().mockResolvedValue('completed');
    const engine = createAgentTurnEngine({
      cli: { kind: 'cli', executeTurn: cliExecute },
      'hosted-codex': { kind: 'hosted-codex', executeTurn: hostedCodexExecute },
      byok: { kind: 'byok', executeTurn: byokExecute },
    });
    const common = commonContext();

    const cliResult = await engine.executeTurn({
      kind: 'cli',
      common,
      transport: 'codex-sdk',
      permissionMode: 'native-cli',
      permissions: BUILT_IN_AGENT_PERMISSIONS,
      stagedReferenceIds: [],
    });
    expect(cliResult).toEqual({ engineId: 'codex-sdk', disposition: 'completed' });
    expect(cliExecute).toHaveBeenCalledTimes(1);

    const hostedResult = await engine.executeTurn({
      kind: 'hosted-codex',
      common,
      bridge: {} as never,
      tier: 'deep',
      permissions: BUILT_IN_AGENT_PERMISSIONS,
      currentUserMessageId: 'u-1',
      stagedReferenceIds: [],
    });
    expect(hostedResult).toEqual({ engineId: 'hosted-codex', disposition: 'stopped' });
    expect(hostedCodexExecute).toHaveBeenCalledTimes(1);

    const byokResult = await engine.executeTurn({
      kind: 'byok',
      common,
      provider: 'openai',
      modelName: 'gpt-5',
      apiKey: 'sk-openai',
      modelMessages: [],
      trackShadowLedgerAppend: vi.fn(),
    });
    expect(byokResult).toEqual({ engineId: 'byok-provider', disposition: 'completed' });
    expect(byokExecute).toHaveBeenCalledTimes(1);
  });

  it('isolates per-event errors while preserving strict FIFO order in createIsolatedTurnEventQueue', async () => {
    const seen: string[] = [];
    const errors: unknown[] = [];
    const queue = createIsolatedTurnEventQueue((error) => errors.push(error));

    queue.enqueue(async () => {
      await Promise.resolve();
      seen.push('first');
    });
    queue.enqueue(async () => {
      throw new Error('transient event failure');
    });
    queue.enqueue(async () => {
      seen.push('third');
    });

    await queue.drain();

    expect(seen).toEqual(['first', 'third']);
    expect(errors).toHaveLength(1);
    expect((errors[0] as Error).message).toBe('transient event failure');
  });
});
