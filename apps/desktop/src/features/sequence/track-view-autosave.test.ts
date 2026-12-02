import { afterEach, expect, it, vi } from 'vitest';
import { createTrackViewAutosave } from './track-view-autosave';

afterEach(() => vi.useRealTimers());

it('writes only commits and coalesces later edits behind the first create', async () => {
  vi.useFakeTimers();
  const first = Promise.withResolvers<void>();
  const write = vi.fn(async (_value: number) => {});
  write.mockReturnValueOnce(first.promise);
  const saves = createTrackViewAutosave(write);
  expect(saves.pending).toBe(false);
  saves.commit(1);
  saves.commit(2);
  await vi.advanceTimersByTimeAsync(200);
  saves.commit(3);
  saves.commit(4);
  const closed = saves.flush();
  expect(write.mock.calls).toEqual([[2]]);
  first.resolve();
  expect(await closed).toBe(true);
  expect(write.mock.calls).toEqual([[2], [4]]);
  expect(saves.pending).toBe(false);
});
it('retains the newest edit after an error and retries on flush', async () => {
  const write = vi.fn(async (_value: number) => {});
  const failure = Promise.withResolvers<void>();
  write.mockReturnValueOnce(failure.promise);
  const errors = vi.fn();
  const saves = createTrackViewAutosave(write, errors);
  saves.commit(1);
  const first = saves.flush();
  await Promise.resolve();
  saves.commit(2);
  const error = new Error('disk unavailable');
  failure.reject(error);
  expect(await first).toBe(false);
  expect(errors).toHaveBeenCalledWith(error);
  expect(saves.pending).toBe(true);
  expect(await saves.flush()).toBe(true);
  expect(write.mock.calls).toEqual([[1], [2]]);
});
