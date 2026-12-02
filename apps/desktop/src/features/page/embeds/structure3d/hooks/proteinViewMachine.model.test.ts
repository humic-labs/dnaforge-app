import assert from 'node:assert/strict';
import { it } from 'vitest';
import {
  initialProteinView,
  transitionProteinView,
  type ProteinViewEvent,
  type ProteinViewState,
} from './proteinViewMachine';

const selections = [null, 'extension-a', 'extension-b'] as const;
const maxEvents = 8;

function events(revision: number): ProteinViewEvent[] {
  const choices: ProteinViewEvent[] = selections.map((id) => ({ type: 'select', id }));
  for (let request = 0; request <= revision + 1; request++) {
    choices.push({ type: 'activated', revision: request });
    choices.push({ type: 'failed', revision: request, error: 'Failed request ' + request });
  }
  return choices;
}

function expectedFromHistory(history: ProteinViewEvent[]): ProteinViewState {
  const choices = history.filter((event) => event.type === 'select');
  const revision = choices.length;
  const latest = choices.at(-1);
  if (!latest || latest.id === null) return { kind: 'native', revision };

  const reply = history
    .slice(history.lastIndexOf(latest) + 1)
    .find((event) => event.type !== 'select' && event.revision === revision);
  if (reply?.type === 'failed')
    return { kind: 'failed', revision, id: latest.id, error: reply.error };
  return { kind: reply ? 'active' : 'loading', revision, id: latest.id };
}

it('obeys the latest view choice and its first matching reply for every bounded event ordering', () => {
  const start = { state: initialProteinView, history: [] as ProteinViewEvent[] };
  const visited = new Set([JSON.stringify(start.state)]);
  let frontier = [start];
  assert.deepStrictEqual(start.state, expectedFromHistory([]));

  for (let depth = 1; depth <= maxEvents; depth++) {
    const next: typeof frontier = [];
    for (const { state, history } of frontier) {
      for (const event of events(state.revision)) {
        const trace = [...history, event];
        const actual = transitionProteinView(state, event);
        assert.deepStrictEqual(actual, expectedFromHistory(trace), JSON.stringify(trace));
        const key = JSON.stringify(actual);
        if (visited.has(key)) continue;
        visited.add(key);
        next.push({ state: actual, history: trace });
      }
    }
    frontier = next;
  }
});
