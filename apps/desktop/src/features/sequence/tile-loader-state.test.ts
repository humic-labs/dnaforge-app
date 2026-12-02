import { describe, expect, it } from 'vitest';
import {
  activeCorridorFloorAbortController,
  beginCorridorFloorLoadTransition,
  clearTileLoaderRetryGate,
  completeCorridorFloorLoadTransition,
  createTileLoaderState,
  disposeTileLoaderState,
  evaluateTileLoaderViewportGate,
  failCorridorFloorLoadTransition,
  markTileLoaderRetryRequired,
  recordComposedFeedPresentation,
  recordCorridorAtlasPresentation,
  shouldBypassCoverageBandMemoForCorridorAtlas,
} from './tile-loader-state';

describe('tile-loader-state', () => {
  it('transitions corridor floor through loading, ready, preserved-ready reload error, and dispose', () => {
    const controller1 = new AbortController();
    let state = createTileLoaderState<{ id: string }, { authorityKey: string }, 'coverage' | 'reads'>();
    expect(state.corridorFloor.phase).toBe('idle');
    expect(activeCorridorFloorAbortController(state)).toBeNull();

    state = beginCorridorFloorLoadTransition(state, controller1);
    expect(state.corridorFloor.phase).toBe('loading');
    expect(activeCorridorFloorAbortController(state)).toBe(controller1);

    state = completeCorridorFloorLoadTransition(
      state,
      { id: 'floor-1' },
      { authorityKey: 'atlas-1' }
    );
    expect(state.corridorFloor).toEqual({
      phase: 'ready',
      floor: { id: 'floor-1' },
      gpuAtlas: { authorityKey: 'atlas-1' },
      contractGeneration: 1,
      reloadController: null,
    });

    const controller2 = new AbortController();
    state = beginCorridorFloorLoadTransition(state, controller2);
    expect(state.corridorFloor.phase).toBe('ready');
    expect(activeCorridorFloorAbortController(state)).toBe(controller2);

    state = failCorridorFloorLoadTransition(state, 'reload-error');
    expect(state.corridorFloor.phase).toBe('ready');
    if (state.corridorFloor.phase === 'ready') {
      expect(state.corridorFloor.floor.id).toBe('floor-1');
      expect(state.corridorFloor.reloadController).toBeNull();
    }

    state = disposeTileLoaderState(state);
    expect(state.corridorFloor).toEqual({ phase: 'idle', contractGeneration: 1 });
    expect(state.retryGate).toEqual({ phase: 'active' });
    expect(state.presentation.owner).toBe('none');
  });

  it('transitions loading directly to error when no ready corridor floor exists', () => {
    let state = createTileLoaderState<string, string, 'coverage'>();
    state = beginCorridorFloorLoadTransition(state, new AbortController());
    state = failCorridorFloorLoadTransition(state, 'loader-returned-no-candidate');
    expect(state.corridorFloor).toEqual({
      phase: 'error',
      failureReason: 'loader-returned-no-candidate',
      contractGeneration: 0,
    });
  });

  it('gates matching retry-required viewport plans and clears on a different plan or explicit clear', () => {
    let state = createTileLoaderState<string, string, 'coverage'>();
    state = markTileLoaderRetryRequired(state, 'L0|core:0-1|reads:L0:0-1');

    const samePlan = evaluateTileLoaderViewportGate(state, 'L0|core:0-1|reads:L0:0-1');
    expect(samePlan.allowCommit).toBe(false);
    expect(samePlan.nextState).toBe(state);

    const movedPlan = evaluateTileLoaderViewportGate(state, 'L0|core:5-6|reads:L0:5-6');
    expect(movedPlan.allowCommit).toBe(true);
    expect(movedPlan.nextState.retryGate).toEqual({ phase: 'active' });

    const explicitlyCleared = clearTileLoaderRetryGate(state);
    expect(explicitlyCleared.retryGate).toEqual({ phase: 'active' });
  });

  it('bypasses coverage band memoization whenever a ready corridor atlas is physically eligible', () => {
    let state = createTileLoaderState<string, string, 'coverage' | 'reads'>();
    expect(shouldBypassCoverageBandMemoForCorridorAtlas(state, true)).toBe(false);

    state = completeCorridorFloorLoadTransition(state, 'floor', 'atlas');
    state = recordComposedFeedPresentation(state, {
      ownerPresentationKind: 'coverage',
      corridorAtlasAuthorityKey: 'atlas',
      corridorAtlasPresentation: 'standby',
      fullAssemblyInteractionCorridorReady: true,
    });
    expect(state.presentation.owner).toBe('composed');
    expect(shouldBypassCoverageBandMemoForCorridorAtlas(state, false)).toBe(false);
    expect(shouldBypassCoverageBandMemoForCorridorAtlas(state, true)).toBe(true);

    state = recordCorridorAtlasPresentation(state, {
      atlasAuthorityKey: 'atlas',
      fullAssemblyInteractionCorridorReady: true,
      ownerPresentationKind: 'coverage',
    });
    expect(state.presentation.owner).toBe('corridor-atlas');
    expect(state.presentation.corridorAtlasPresentation).toBe('active');
    expect(shouldBypassCoverageBandMemoForCorridorAtlas(state, true)).toBe(true);
  });
});
