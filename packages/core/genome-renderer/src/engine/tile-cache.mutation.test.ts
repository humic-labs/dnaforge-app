import { describe, expect, it, vi } from 'vitest';
import { TileCache } from './tile-cache';
import {
  assertByteBound,
  assertLruTouch,
  assertPinProtection,
  assertEvictAbortsPending,
  assertEvictDisposesGpu,
} from './tile-cache-assertions';
import { assertCorrectImplPasses } from './testing/mutation-harness';

type Mutation =
  | 'byte-bound-dropped'
  | 'lru-touch-dropped'
  | 'pin-guard-evict-dropped'
  | 'pin-guard-enforce-dropped'
  | 'onevict-abort-dropped'
  | 'onevict-dispose-dropped';

function mutant(mut: Mutation, maxEntries: number, maxBytes: number, disposed: unknown[] = []) {
  const cache = new TileCache({
    maxEntries,
    maxBytes: mut === 'byte-bound-dropped' ? Infinity : maxBytes,
    disposeTile:
      mut === 'onevict-dispose-dropped' ? undefined : (entry) => disposed.push(entry.gpu),
  });

  function ignoringPins<T>(operation: () => T): T {
    const guard = vi.spyOn(cache['pinned'], 'has').mockReturnValue(false);
    try {
      return operation();
    } finally {
      guard.mockRestore();
    }
  }

  switch (mut) {
    case 'lru-touch-dropped':
      cache.get = cache.peek.bind(cache);
      break;
    case 'pin-guard-evict-dropped': {
      const evict = cache.evict.bind(cache);
      cache.evict = (key) => ignoringPins(() => evict(key));
      break;
    }
    case 'pin-guard-enforce-dropped': {
      const enforce = cache['enforceBounds'].bind(cache);
      cache['enforceBounds'] = () => ignoringPins(enforce);
      break;
    }
    case 'onevict-abort-dropped': {
      const onEvict = cache['onEvict'].bind(cache);
      cache['onEvict'] = (entry) => {
        if (entry.state !== 'pending' || !entry.abort) onEvict(entry);
      };
      break;
    }
  }
  return cache;
}

function expectPropertyFailure(check: () => void): void {
  expect(check).toThrowError(expect.objectContaining({ name: 'AssertionError' }));
}

describe('engine/tile-cache — MUTATION kills', () => {
  it('byte-bound dropped (count-only) is killed by assertByteBound', () => {
    expectPropertyFailure(() => assertByteBound(mutant('byte-bound-dropped', 100, 100)));
  });
  it('LRU-touch dropped is killed by assertLruTouch', () => {
    expectPropertyFailure(() => assertLruTouch(mutant('lru-touch-dropped', 3, 1e9)));
  });
  it('pin-guard (evict) dropped is killed by assertPinProtection', () => {
    expectPropertyFailure(() => assertPinProtection(mutant('pin-guard-evict-dropped', 3, 1e9)));
  });
  it('pin-guard (enforceBounds) dropped is killed by assertPinProtection', () => {
    expectPropertyFailure(() => assertPinProtection(mutant('pin-guard-enforce-dropped', 3, 1e9)));
  });
  it('onEvict abort dropped (leak) is killed by assertEvictAbortsPending', () => {
    expectPropertyFailure(() =>
      assertEvictAbortsPending(mutant('onevict-abort-dropped', 100, 1e9))
    );
  });
  it('onEvict dispose dropped (leak) is killed by assertEvictDisposesGpu', () => {
    const disposed: unknown[] = [];
    expectPropertyFailure(() =>
      assertEvictDisposesGpu(mutant('onevict-dispose-dropped', 100, 1e9, disposed), disposed)
    );
  });

  it('CONTROL: shared blocks PASS on the real TileCache (not vacuous)', () => {
    const make = (me: number, mb: number, d: unknown[] = []) =>
      new TileCache({ maxEntries: me, maxBytes: mb, disposeTile: (e) => d.push(e.gpu) });
    assertCorrectImplPasses('byte', () => assertByteBound(make(100, 100)));
    assertCorrectImplPasses('lru', () => assertLruTouch(make(3, 1e9)));
    assertCorrectImplPasses('pin', () => assertPinProtection(make(3, 1e9)));
    assertCorrectImplPasses('abort', () => assertEvictAbortsPending(make(100, 1e9)));
    const d: unknown[] = [];
    assertCorrectImplPasses('dispose', () => assertEvictDisposesGpu(make(100, 1e9, d), d));
  });
});
