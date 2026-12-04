import { it, expect } from 'vitest';
import { createProteinViewMachine } from './proteinViewMachine';

it('publishes the new owner before releasing the previous drawing', () => {
  const machine = createProteinViewMachine();
  machine.dispatch({ type: 'select', id: 'first' });
  machine.getSignal()!.addEventListener('abort', () => {
    expect(machine.getSnapshot().kind).toBe('native');
    machine.dispatch({ type: 'select', id: 'newest' });
  });
  machine.dispatch({ type: 'select', id: null });
  expect(machine.getSnapshot()).toMatchObject({ kind: 'loading', id: 'newest' });
});

it('cancels a failed activation and preserves the signal of a successful drawing', () => {
  const machine = createProteinViewMachine();
  machine.dispatch({ type: 'select', id: 'first' });
  const first = machine.getSignal()!;
  machine.dispatch({ type: 'failed', revision: 1, error: 'unavailable' });
  expect(first.aborted).toBe(true);
  expect(machine.getSignal()).toBeUndefined();
  machine.dispatch({ type: 'select', id: 'second' });
  const second = machine.getSignal()!;
  machine.dispatch({ type: 'failed', revision: 1, error: 'stale' });
  machine.dispatch({ type: 'activated', revision: 2 });
  expect(second.aborted).toBe(false);
  expect(machine.getSnapshot()).toMatchObject({ kind: 'active', id: 'second' });
});
