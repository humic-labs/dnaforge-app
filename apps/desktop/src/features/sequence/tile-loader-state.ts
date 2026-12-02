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

export type CorridorAtlasPresentationKind = 'active' | 'standby' | 'handoff-hold' | undefined;

export type TileLoaderPresentationState<TOwnerKind extends string> =
  | {
      readonly owner: 'none';
      readonly fullAssemblyInteractionCorridorReady: boolean | null;
      readonly corridorAtlasAuthorityKey: string | null;
      readonly corridorAtlasPresentation: undefined;
      readonly ownerPresentationKind: null;
    }
  | {
      readonly owner: 'corridor-atlas';
      readonly fullAssemblyInteractionCorridorReady: boolean;
      readonly corridorAtlasAuthorityKey: string;
      readonly corridorAtlasPresentation: 'active';
      readonly ownerPresentationKind: TOwnerKind;
    }
  | {
      readonly owner: 'composed';
      readonly fullAssemblyInteractionCorridorReady: boolean;
      readonly corridorAtlasAuthorityKey: string | null;
      readonly corridorAtlasPresentation: 'standby' | 'handoff-hold' | undefined;
      readonly ownerPresentationKind: TOwnerKind;
    };

export interface TileLoaderState<TFloor, TAtlas, TOwnerKind extends string> {
  readonly corridorFloor: CorridorFloorLoaderState<TFloor, TAtlas>;
  readonly retryGate: ViewportRetryGateState;
  readonly presentation: TileLoaderPresentationState<TOwnerKind>;
}

function emptyPresentationState<
  TOwnerKind extends string,
>(): TileLoaderPresentationState<TOwnerKind> {
  return {
    owner: 'none',
    fullAssemblyInteractionCorridorReady: null,
    corridorAtlasAuthorityKey: null,
    corridorAtlasPresentation: undefined,
    ownerPresentationKind: null,
  };
}

export function createTileLoaderState<TFloor, TAtlas, TOwnerKind extends string>(): TileLoaderState<
  TFloor,
  TAtlas,
  TOwnerKind
> {
  return {
    corridorFloor: { phase: 'idle', contractGeneration: 0 },
    retryGate: { phase: 'active' },
    presentation: emptyPresentationState<TOwnerKind>(),
  };
}

export function activeCorridorFloorAbortController<TFloor, TAtlas, TOwnerKind extends string>(
  state: TileLoaderState<TFloor, TAtlas, TOwnerKind>
): AbortController | null {
  if (state.corridorFloor.phase === 'loading') return state.corridorFloor.abortController;
  if (state.corridorFloor.phase === 'ready') return state.corridorFloor.reloadController;
  return null;
}

export function beginCorridorFloorLoadTransition<TFloor, TAtlas, TOwnerKind extends string>(
  state: TileLoaderState<TFloor, TAtlas, TOwnerKind>,
  abortController: AbortController
): TileLoaderState<TFloor, TAtlas, TOwnerKind> {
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

export function completeCorridorFloorLoadTransition<TFloor, TAtlas, TOwnerKind extends string>(
  state: TileLoaderState<TFloor, TAtlas, TOwnerKind>,
  floor: TFloor,
  gpuAtlas: TAtlas
): TileLoaderState<TFloor, TAtlas, TOwnerKind> {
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

export function failCorridorFloorLoadTransition<TFloor, TAtlas, TOwnerKind extends string>(
  state: TileLoaderState<TFloor, TAtlas, TOwnerKind>,
  failureReason: string
): TileLoaderState<TFloor, TAtlas, TOwnerKind> {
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

export function disposeTileLoaderState<TFloor, TAtlas, TOwnerKind extends string>(
  state: TileLoaderState<TFloor, TAtlas, TOwnerKind>
): TileLoaderState<TFloor, TAtlas, TOwnerKind> {
  return {
    corridorFloor: {
      phase: 'idle',
      contractGeneration: state.corridorFloor.contractGeneration,
    },
    retryGate: { phase: 'active' },
    presentation: emptyPresentationState<TOwnerKind>(),
  };
}

export function markTileLoaderRetryRequired<TFloor, TAtlas, TOwnerKind extends string>(
  state: TileLoaderState<TFloor, TAtlas, TOwnerKind>,
  planKey: string
): TileLoaderState<TFloor, TAtlas, TOwnerKind> {
  return {
    ...state,
    retryGate: { phase: 'retry-required', planKey },
  };
}

export function clearTileLoaderRetryGate<TFloor, TAtlas, TOwnerKind extends string>(
  state: TileLoaderState<TFloor, TAtlas, TOwnerKind>
): TileLoaderState<TFloor, TAtlas, TOwnerKind> {
  if (state.retryGate.phase === 'active') return state;
  return {
    ...state,
    retryGate: { phase: 'active' },
  };
}

export function evaluateTileLoaderViewportGate<TFloor, TAtlas, TOwnerKind extends string>(
  state: TileLoaderState<TFloor, TAtlas, TOwnerKind>,
  nextPlanKey: string
): {
  readonly allowCommit: boolean;
  readonly nextState: TileLoaderState<TFloor, TAtlas, TOwnerKind>;
} {
  if (state.retryGate.phase === 'retry-required') {
    if (state.retryGate.planKey === nextPlanKey) {
      return { allowCommit: false, nextState: state };
    }
    return { allowCommit: true, nextState: clearTileLoaderRetryGate(state) };
  }
  return { allowCommit: true, nextState: state };
}

export function recordCorridorAtlasPresentation<TFloor, TAtlas, TOwnerKind extends string>(
  state: TileLoaderState<TFloor, TAtlas, TOwnerKind>,
  args: {
    readonly atlasAuthorityKey: string;
    readonly fullAssemblyInteractionCorridorReady: boolean;
    readonly ownerPresentationKind: TOwnerKind;
  }
): TileLoaderState<TFloor, TAtlas, TOwnerKind> {
  return {
    ...state,
    presentation: {
      owner: 'corridor-atlas',
      corridorAtlasAuthorityKey: args.atlasAuthorityKey,
      corridorAtlasPresentation: 'active',
      fullAssemblyInteractionCorridorReady: args.fullAssemblyInteractionCorridorReady,
      ownerPresentationKind: args.ownerPresentationKind,
    },
  };
}

export function recordComposedFeedPresentation<TFloor, TAtlas, TOwnerKind extends string>(
  state: TileLoaderState<TFloor, TAtlas, TOwnerKind>,
  args: {
    readonly ownerPresentationKind: TOwnerKind;
    readonly corridorAtlasAuthorityKey: string | null;
    readonly corridorAtlasPresentation: 'standby' | 'handoff-hold' | undefined;
    readonly fullAssemblyInteractionCorridorReady: boolean;
  }
): TileLoaderState<TFloor, TAtlas, TOwnerKind> {
  return {
    ...state,
    presentation: {
      owner: 'composed',
      ownerPresentationKind: args.ownerPresentationKind,
      corridorAtlasAuthorityKey: args.corridorAtlasAuthorityKey,
      corridorAtlasPresentation: args.corridorAtlasPresentation,
      fullAssemblyInteractionCorridorReady: args.fullAssemblyInteractionCorridorReady,
    },
  };
}

export function shouldBypassCoverageBandMemoForCorridorAtlas<
  TFloor,
  TAtlas,
  TOwnerKind extends string,
>(
  state: TileLoaderState<TFloor, TAtlas, TOwnerKind>,
  corridorAtlasPhysicallyEligible: boolean
): boolean {
  return state.corridorFloor.phase === 'ready' && corridorAtlasPhysicallyEligible;
}
