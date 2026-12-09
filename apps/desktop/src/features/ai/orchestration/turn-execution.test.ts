import { expect, it } from 'vitest';
import { createIsolatedTurnEventQueue } from './turn-execution';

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
