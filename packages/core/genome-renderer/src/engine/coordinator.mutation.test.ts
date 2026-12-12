import { testEngineMutations } from './testing/mutation-harness';
import { buildAssembly } from '../assembly-layout';
import {
  assertUnconditionalEpochBump,
  assertStaleResolutionDoesNotClearCurrentFetch,
  assertStaleRejectionDoesNotClearCurrentFetch,
  assertCurrentArrivalEmitted,
  assertAbortOnLeave,
  assertPendingNotRefetched,
  makeHarness,
} from './coordinator-assertions';

const assembly = buildAssembly('test', 'test', [
  { id: 'chr1', displayName: 'chr1', length: 200_000, cytobands: [] },
  { id: 'chr2', displayName: 'chr2', length: 200_000, cytobands: [] },
]);
type Engine = typeof import('./coordinator');

function checkWithCoordinator(check: typeof assertUnconditionalEpochBump) {
  return ({ TileCoordinator }: Engine) =>
    check(assembly, (a, s) => makeHarness(a, s, TileCoordinator));
}

testEngineMutations<Engine>(new URL('./coordinator.ts', import.meta.url), [
  [
    'epoch-bump dropped is killed by the unconditional-epoch-bump block',
    { before: 'this.currentEpoch++;', after: '' },
    checkWithCoordinator(assertUnconditionalEpochBump),
  ],
  [
    'stale-guard `!==`→`===` is killed by the current-arrival-emitted block',
    {
      method: 'onResolve',
      before: 'if (!entry || entry.epoch !== stampedEpoch) return;',
      after: 'if (!entry || entry.epoch === stampedEpoch) return;',
    },
    checkWithCoordinator(assertCurrentArrivalEmitted),
  ],
  [
    'a replaced tile ignores a previous fetch completion',
    {
      method: 'onResolve',
      before: 'if (!entry || entry.epoch !== stampedEpoch) return;',
      after: 'if (!entry) return;',
    },
    checkWithCoordinator(assertStaleResolutionDoesNotClearCurrentFetch),
  ],
  [
    'a replaced tile ignores a previous fetch rejection',
    {
      method: 'onReject',
      before: 'if (!entry || entry.epoch !== stampedEpoch) return;',
      after: 'if (!entry) return;',
    },
    checkWithCoordinator(assertStaleRejectionDoesNotClearCurrentFetch),
  ],
  [
    'stale resolve deleting the controller before the guard is killed',
    {
      method: 'onResolve',
      before: 'if (this.controllers.get(ks) === controller) this.controllers.delete(ks);',
      after: 'this.controllers.delete(ks);',
    },
    checkWithCoordinator(assertStaleResolutionDoesNotClearCurrentFetch),
  ],
  [
    'stale reject deleting the controller before the guard is killed',
    {
      method: 'onReject',
      before: 'if (this.controllers.get(ks) === controller) this.controllers.delete(ks);',
      after: 'this.controllers.delete(ks);',
    },
    checkWithCoordinator(assertStaleRejectionDoesNotClearCurrentFetch),
  ],
  [
    'abort-on-leave dropped is killed by the abort-on-leave block',
    { before: 'this.cache.evict(entry.key);', after: '' },
    checkWithCoordinator(assertAbortOnLeave),
  ],
  [
    'pending re-enqueued is killed by the pending-not-refetched block',
    { before: "if (existing.state === 'pending') {", after: 'if (false) {' },
    checkWithCoordinator(assertPendingNotRefetched),
  ],
]);
