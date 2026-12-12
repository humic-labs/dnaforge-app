import { testEngineMutations } from './testing/mutation-harness';
import {
  assertBinBp,
  assertTileSpanBp,
  assertTileIndexFloorEndExclusive,
  assertRoundTrip,
  assertContiguousEndExclusive,
  assertMaxLevel,
} from './constants-assertions';

type Engine = typeof import('./constants');
testEngineMutations<Engine>(new URL('./constants.ts', import.meta.url), [
  [
    'binBp exp→mul (`L_FACTOR ** L` → `L_FACTOR * L`) is killed by assertBinBp',
    { before: 'LEVEL_FACTOR ** level', after: 'LEVEL_FACTOR * level' },
    assertBinBp,
  ],
  [
    'tileSpanBp mul→add (`TILE_PX * binBp` → `TILE_PX + binBp`) is killed by assertTileSpanBp',
    { before: 'TILE_PX * binBp(level)', after: 'TILE_PX + binBp(level)' },
    assertTileSpanBp,
  ],
  [
    'tileIndex floor→ceil is killed by assertTileIndexFloorEndExclusive',
    { before: 'Math.floor(globalBp', after: 'Math.ceil(globalBp' },
    assertTileIndexFloorEndExclusive,
  ],
  [
    'tileIndex floor→ceil is ALSO caught by the round-trip block',
    { before: 'Math.floor(globalBp', after: 'Math.ceil(globalBp' },
    assertRoundTrip,
  ],
  [
    'tileGlobalEnd +1→+0 (`(i+1)*span` → `i*span`) is killed by the contiguity block',
    { before: '(index + 1) * tileSpanBp', after: 'index * tileSpanBp' },
    assertContiguousEndExclusive,
  ],
  [
    'maxLevelForLength ceil→floor is killed by assertMaxLevel',
    { before: 'Math.ceil(Math.log', after: 'Math.floor(Math.log' },
    assertMaxLevel,
  ],
]);
