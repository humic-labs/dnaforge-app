import { testEngineMutations } from './testing/mutation-harness';
import { buildAssembly } from '../assembly-layout';
import {
  assertBaseLevel,
  assertHysteresis,
  assertPrefetch,
  assertVisibleTilesBounds,
  assertVisibleTilesEndExclusive,
  assertVisibleTilesLeftClamp,
} from './lod-assertions';

const assembly = buildAssembly('test', 'test', [
  { id: 'chr1', displayName: 'chr1', length: 10_000, cytobands: [] },
  { id: 'chr2', displayName: 'chr2', length: 8_000, cytobands: [] },
]);
type Engine = typeof import('./lod');
testEngineMutations<Engine>(new URL('./lod.ts', import.meta.url), [
  [
    'baseLevel ceil→floor is killed by assertBaseLevel',
    { before: 'Math.ceil(Math.log', after: 'Math.floor(Math.log' },
    assertBaseLevel,
  ],
  [
    'baseLevel spurious +1 is killed by assertBaseLevel',
    { before: 'const raw = Math.ceil', after: 'const raw = 1 + Math.ceil' },
    assertBaseLevel,
  ],
  [
    'pickLevel drop-hysteresis is killed by assertHysteresis',
    { before: 'if (lastLevel === null) return base;', after: 'return base;' },
    assertHysteresis,
  ],
  [
    'pickLevel down-edge `>`→`>=` is killed by assertHysteresis',
    { before: 'bpp > HYSTERESIS_DOWN_FRACTION', after: 'bpp >= HYSTERESIS_DOWN_FRACTION' },
    assertHysteresis,
  ],
  [
    'prefetch 0.7→1.0 is killed by assertPrefetch',
    { before: 'PREFETCH_FRACTION = 0.7', after: 'PREFETCH_FRACTION = 1.0' },
    assertPrefetch,
  ],
  [
    'prefetch `>`→`>=` is killed by assertPrefetch (boundary at the threshold)',
    { before: 'bpPerPx(view) > PREFETCH_FRACTION', after: 'bpPerPx(view) >= PREFETCH_FRACTION' },
    assertPrefetch,
  ],
  [
    'finer prefetch 2.0→1.0 is killed by assertPrefetch',
    { before: 'PREFETCH_FINER_FRACTION = 2.0', after: 'PREFETCH_FINER_FRACTION = 1.0' },
    assertPrefetch,
  ],
  [
    'finer prefetch `<`→`<=` is killed by assertPrefetch (boundary at the threshold)',
    {
      before: 'bpPerPx(view) < PREFETCH_FINER_FRACTION',
      after: 'bpPerPx(view) <= PREFETCH_FINER_FRACTION',
    },
    assertPrefetch,
  ],
  [
    'visibleTiles drop-margin is killed by assertVisibleTilesBounds',
    { before: 'marginTiles = PREFETCH_MARGIN_TILES', after: 'marginTiles = 0' },
    (engine) => assertVisibleTilesBounds(engine, assembly),
  ],
  [
    'visibleTiles inclusive-end (off-by-one) is killed by the end-exclusive block',
    { before: 'tileIndex(view.globalEnd - 1, level)', after: 'tileIndex(view.globalEnd, level)' },
    (engine) => assertVisibleTilesEndExclusive(engine, assembly),
  ],
  [
    'visibleTiles no-left-clamp (negative indices) is killed by the left-clamp block',
    { before: 'i0 = Math.max(0, i0);', after: '' },
    (engine) => assertVisibleTilesLeftClamp(engine, assembly),
  ],
]);
