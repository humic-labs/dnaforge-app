export type CorridorFloorLoaderState<TFloor, TAtlas> =
  | {
      readonly phase: 'idle';
      readonly contractGeneration: number;
    }
  | {
      readonly phase: 'loading';
      readonly abortController: AbortController;
      readonly contractGeneration: number;
    }
  | {
      readonly phase: 'ready';
      readonly floor: TFloor;
      readonly gpuAtlas: TAtlas;
      readonly contractGeneration: number;
      readonly reloadController: AbortController | null;
    }
  | {
      readonly phase: 'error';
      readonly failureReason: string;
      readonly contractGeneration: number;
    };

export type ViewportRetryGateState =
  | { readonly phase: 'active' }
  | { readonly phase: 'retry-required'; readonly planKey: string };

export interface TileLoaderState<TFloor, TAtlas, TPresentation> {
  readonly corridorFloor: CorridorFloorLoaderState<TFloor, TAtlas>;
  readonly retryGate: ViewportRetryGateState;
  readonly presentation: TPresentation | null;
}

export function createTileLoaderState<TFloor, TAtlas, TPresentation = never>(): TileLoaderState<
  TFloor,
  TAtlas,
  TPresentation
> {
  return {
    corridorFloor: { phase: 'idle', contractGeneration: 0 },
    retryGate: { phase: 'active' },
    presentation: null,
  };
}

export function activeCorridorFloorAbortController<TFloor, TAtlas, TPresentation>(
  state: TileLoaderState<TFloor, TAtlas, TPresentation>
): AbortController | null {
  if (state.corridorFloor.phase === 'loading') return state.corridorFloor.abortController;
  if (state.corridorFloor.phase === 'ready') return state.corridorFloor.reloadController;
  return null;
}

export function beginCorridorFloorLoadTransition<TFloor, TAtlas, TPresentation>(
  state: TileLoaderState<TFloor, TAtlas, TPresentation>,
  abortController: AbortController
): TileLoaderState<TFloor, TAtlas, TPresentation> {
  if (state.corridorFloor.phase === 'ready') {
    return {
      ...state,
      corridorFloor: {
        ...state.corridorFloor,
        reloadController: abortController,
      },
    };
  }
  return {
    ...state,
    corridorFloor: {
      phase: 'loading',
      abortController,
      contractGeneration: state.corridorFloor.contractGeneration,
    },
  };
}

export function completeCorridorFloorLoadTransition<TFloor, TAtlas, TPresentation>(
  state: TileLoaderState<TFloor, TAtlas, TPresentation>,
  floor: TFloor,
  gpuAtlas: TAtlas
): TileLoaderState<TFloor, TAtlas, TPresentation> {
  return {
    ...state,
    corridorFloor: {
      phase: 'ready',
      floor,
      gpuAtlas,
      contractGeneration: state.corridorFloor.contractGeneration + 1,
      reloadController: null,
    },
  };
}

export function failCorridorFloorLoadTransition<TFloor, TAtlas, TPresentation>(
  state: TileLoaderState<TFloor, TAtlas, TPresentation>,
  failureReason: string
): TileLoaderState<TFloor, TAtlas, TPresentation> {
  if (state.corridorFloor.phase === 'ready') {
    return {
      ...state,
      corridorFloor: {
        ...state.corridorFloor,
        reloadController: null,
      },
    };
  }
  return {
    ...state,
    corridorFloor: {
      phase: 'error',
      failureReason,
      contractGeneration: state.corridorFloor.contractGeneration,
    },
  };
}

export function disposeTileLoaderState<TFloor, TAtlas, TPresentation>(
  state: TileLoaderState<TFloor, TAtlas, TPresentation>
): TileLoaderState<TFloor, TAtlas, TPresentation> {
  return {
    corridorFloor: {
      phase: 'idle',
      contractGeneration: state.corridorFloor.contractGeneration,
    },
    retryGate: { phase: 'active' },
    presentation: null,
  };
}

export function markTileLoaderRetryRequired<TFloor, TAtlas, TPresentation>(
  state: TileLoaderState<TFloor, TAtlas, TPresentation>,
  planKey: string
): TileLoaderState<TFloor, TAtlas, TPresentation> {
  return {
    ...state,
    retryGate: { phase: 'retry-required', planKey },
  };
}

export function clearTileLoaderRetryGate<TFloor, TAtlas, TPresentation>(
  state: TileLoaderState<TFloor, TAtlas, TPresentation>
): TileLoaderState<TFloor, TAtlas, TPresentation> {
  if (state.retryGate.phase === 'active') return state;
  return {
    ...state,
    retryGate: { phase: 'active' },
  };
}

export function evaluateTileLoaderViewportGate<TFloor, TAtlas, TPresentation>(
  state: TileLoaderState<TFloor, TAtlas, TPresentation>,
  nextPlanKey: string
): {
  readonly allowCommit: boolean;
  readonly nextState: TileLoaderState<TFloor, TAtlas, TPresentation>;
} {
  if (state.retryGate.phase === 'retry-required') {
    if (state.retryGate.planKey === nextPlanKey) {
      return { allowCommit: false, nextState: state };
    }
    return { allowCommit: true, nextState: clearTileLoaderRetryGate(state) };
  }
  return { allowCommit: true, nextState: state };
}

export function recordTilePresentation<TFloor, TAtlas, TPresentation>(
  state: TileLoaderState<TFloor, TAtlas, TPresentation>,
  presentation: TPresentation
): TileLoaderState<TFloor, TAtlas, TPresentation> {
  return { ...state, presentation };
}

export function shouldBypassCoverageBandMemoForCorridorAtlas<TFloor, TAtlas, TPresentation>(
  state: TileLoaderState<TFloor, TAtlas, TPresentation>,
  corridorAtlasPhysicallyEligible: boolean
): boolean {
  return state.corridorFloor.phase === 'ready' && corridorAtlasPhysicallyEligible;
}
