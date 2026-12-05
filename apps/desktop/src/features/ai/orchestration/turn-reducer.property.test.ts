import { describe, expect, it } from 'vitest';
import * as fc from 'fast-check';
import {
  createTurnReductionState,
  reduceTurnEvent,
  type NormalizedTurnEvent,
  type ToolLifecycleStatus,
  type TurnReductionState,
  type TurnTerminalStatus,
} from './turn-reducer';

const TERMINAL_STATUSES: readonly TurnTerminalStatus[] = [
  'completed',
  'stopped',
  'cancelled',
  'interrupted',
  'failed',
];
const TERMINAL_SET = new Set<string>(TERMINAL_STATUSES);

const TOOL_STATUSES: readonly ToolLifecycleStatus[] = [
  'requested',
  'running',
  'completed',
  'failed',
];

const TOOL_RANK: Record<ToolLifecycleStatus, number> = {
  requested: 0,
  running: 1,
  completed: 2,
  failed: 2,
};

interface TurnModel {
  turnId: string;
  status: TurnReductionState['status'];
  lastSequence: number;
  terminalSequence: number | null;
  toolCalls: Map<string, { status: ToolLifecycleStatus; sequence: number }>;
}

interface TurnReal {
  state: TurnReductionState;
}

function assertMatchesModel(state: TurnReductionState, model: TurnModel): void {
  expect(state.turnId).toBe(model.turnId);
  expect(state.status).toBe(model.status);
  expect(state.lastSequence).toBe(model.lastSequence);
  expect(state.terminalSequence).toBe(model.terminalSequence);
  expect(state.toolCalls.size).toBe(model.toolCalls.size);
  for (const [id, expected] of model.toolCalls) {
    const actual = state.toolCalls.get(id);
    expect(actual).toEqual({ id, status: expected.status, sequence: expected.sequence });
  }
}

function resolveSequence(model: TurnModel, seqMode: 'next' | 'stale' | 'same'): number {
  if (seqMode === 'next') return model.lastSequence + 1;
  if (seqMode === 'same') return model.lastSequence;
  return model.lastSequence - 1;
}

class TurnEventCommand implements fc.Command<TurnModel, TurnReal> {
  constructor(
    private readonly kind: NormalizedTurnEvent['kind'],
    private readonly seqMode: 'next' | 'stale' | 'same',
    private readonly wrongTurn: boolean,
    private readonly toolCallId: string,
    private readonly toolStatus: ToolLifecycleStatus,
    private readonly seqStep: number
  ) {}

  check(): boolean {
    return true;
  }

  run(model: TurnModel, real: TurnReal): void {
    const prevState = real.state;
    const prevToolSnapshot = new Map(prevState.toolCalls);
    const turnId = this.wrongTurn ? `${model.turnId}-other` : model.turnId;
    const sequence =
      this.seqMode === 'next'
        ? model.lastSequence + this.seqStep
        : resolveSequence(model, this.seqMode);

    let event: NormalizedTurnEvent;
    if (this.kind === 'tool') {
      event = {
        turnId,
        sequence,
        kind: 'tool',
        toolCallId: this.toolCallId,
        toolStatus: this.toolStatus,
      };
    } else if (this.kind === 'assistant-message') {
      event = { turnId, sequence, kind: 'assistant-message', messageId: `msg-${sequence}` };
    } else if (this.kind === 'running') {
      event = { turnId, sequence, kind: 'running' };
    } else {
      event = { turnId, sequence, kind: this.kind };
    }

    const nextState = reduceTurnEvent(prevState, event);

    expect(prevState.toolCalls).toEqual(prevToolSnapshot);

    const ignored =
      event.turnId !== model.turnId ||
      event.sequence <= model.lastSequence ||
      TERMINAL_SET.has(model.status);

    if (ignored) {
      expect(nextState).toBe(prevState);
    } else {
      if (event.kind === 'tool') {
        const current = model.toolCalls.get(event.toolCallId);
        if (!current || TOOL_RANK[event.toolStatus] >= TOOL_RANK[current.status]) {
          model.toolCalls.set(event.toolCallId, {
            status: event.toolStatus,
            sequence: event.sequence,
          });
        }
        model.lastSequence = event.sequence;
      } else if (TERMINAL_SET.has(event.kind)) {
        model.status = event.kind as TurnTerminalStatus;
        model.lastSequence = event.sequence;
        model.terminalSequence = event.sequence;
      } else {
        if (event.kind === 'running') {
          model.status = 'running';
        }
        model.lastSequence = event.sequence;
      }
    }

    real.state = nextState;
    assertMatchesModel(real.state, model);
  }

  toString(): string {
    return `TurnEvent(${this.kind}, ${this.seqMode}, wrongTurn=${this.wrongTurn}, tool=${this.toolCallId}:${this.toolStatus})`;
  }
}

describe('turn-reducer state-machine properties', () => {
  const commandArb = fc
    .record({
      kind: fc.constantFrom<NormalizedTurnEvent['kind']>(
        'running',
        'assistant-message',
        'tool',
        ...TERMINAL_STATUSES
      ),
      seqMode: fc.constantFrom<'next' | 'stale' | 'same'>('next', 'next', 'next', 'stale', 'same'),
      wrongTurn: fc.boolean(),
      toolCallId: fc.constantFrom('tc-1', 'tc-2', 'tc-3'),
      toolStatus: fc.constantFrom<ToolLifecycleStatus>(...TOOL_STATUSES),
      seqStep: fc.integer({ min: 1, max: 5 }),
    })
    .map(
      (spec) =>
        new TurnEventCommand(
          spec.kind,
          spec.seqMode,
          spec.wrongTurn,
          spec.toolCallId,
          spec.toolStatus,
          spec.seqStep
        )
    );

  it('satisfies full fc.commands state machine model across all turn and tool events', () => {
    fc.assert(
      fc.property(
        fc.string({ minLength: 1, maxLength: 16 }),
        fc.commands([commandArb], { maxCommands: 40 }),
        (turnId, cmds) => {
          const setup = () => ({
            model: {
              turnId,
              status: 'created' as const,
              lastSequence: -1,
              terminalSequence: null,
              toolCalls: new Map<string, { status: ToolLifecycleStatus; sequence: number }>(),
            },
            real: {
              state: createTurnReductionState(turnId),
            },
          });
          fc.modelRun(setup, cmds);
        }
      ),
      { numRuns: 150 }
    );
  });

  it('guarantees terminal states are strictly absorbing and tool-call ranks never regress', () => {
    const eventArb = (turnId: string): fc.Arbitrary<NormalizedTurnEvent> =>
      fc.oneof(
        fc.integer({ min: 0, max: 50 }).map((sequence) => ({
          turnId,
          sequence,
          kind: 'running' as const,
        })),
        fc.integer({ min: 0, max: 50 }).map((sequence) => ({
          turnId,
          sequence,
          kind: 'assistant-message' as const,
        })),
        fc
          .record({
            sequence: fc.integer({ min: 0, max: 50 }),
            toolCallId: fc.constantFrom('tc-a', 'tc-b', 'tc-c'),
            toolStatus: fc.constantFrom<ToolLifecycleStatus>(...TOOL_STATUSES),
          })
          .map((e) => ({ turnId, ...e, kind: 'tool' as const })),
        fc
          .record({
            sequence: fc.integer({ min: 0, max: 50 }),
            kind: fc.constantFrom<TurnTerminalStatus>(...TERMINAL_STATUSES),
          })
          .map((e) => ({ turnId, ...e }))
      );

    fc.assert(
      fc.property(
        fc.array(eventArb('turn-1'), { minLength: 1, maxLength: 40 }),
        (events) => {
          let state = createTurnReductionState('turn-1');
          let lockedTerminalState: TurnReductionState | null = null;
          const maxToolRank = new Map<string, number>();

          for (const event of events) {
            const prevSeq = state.lastSequence;
            state = reduceTurnEvent(state, event);

            expect(state.lastSequence).toBeGreaterThanOrEqual(prevSeq);

            for (const [toolId, reduced] of state.toolCalls) {
              const rank = TOOL_RANK[reduced.status];
              const prevRank = maxToolRank.get(toolId) ?? -1;
              expect(rank).toBeGreaterThanOrEqual(prevRank);
              maxToolRank.set(toolId, rank);
            }

            if (lockedTerminalState) {
              expect(state).toBe(lockedTerminalState);
            } else if (TERMINAL_SET.has(state.status)) {
              lockedTerminalState = state;
              expect(state.terminalSequence).toBe(state.lastSequence);
            } else {
              expect(state.terminalSequence).toBeNull();
            }
          }
        }
      ),
      { numRuns: 150 }
    );
  });
});
