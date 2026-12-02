export type ProteinViewState =
  | { kind: 'native'; revision: number }
  | { kind: 'loading' | 'active'; id: string; revision: number }
  | { kind: 'failed'; id: string; revision: number; error: string };

export type ProteinViewEvent =
  | { type: 'select'; id: string | null }
  | { type: 'activated'; revision: number }
  | { type: 'failed'; revision: number; error: string };

export const initialProteinView: ProteinViewState = { kind: 'native', revision: 0 };

export function transitionProteinView(
  state: ProteinViewState,
  event: ProteinViewEvent
): ProteinViewState {
  switch (event.type) {
    case 'select': {
      const revision = state.revision + 1;
      return event.id === null
        ? { kind: 'native', revision }
        : { kind: 'loading', id: event.id, revision };
    }
    case 'activated':
    case 'failed':
      if (state.kind !== 'loading' || state.revision !== event.revision) return state;
      return event.type === 'activated'
        ? { kind: 'active', id: state.id, revision: state.revision }
        : { kind: 'failed', id: state.id, revision: state.revision, error: event.error };
    default:
      return event satisfies never;
  }
}

export function createProteinViewMachine() {
  let state = initialProteinView;
  let activation: AbortController | null = null;
  const listeners = new Set<() => void>();
  function dispatch(event: ProteinViewEvent) {
    const next = transitionProteinView(state, event);
    if (next === state) return;
    state = next;
    if (event.type === 'select' || next.kind === 'failed') {
      const previous = activation;
      activation = next.kind === 'loading' ? new AbortController() : null;
      previous?.abort();
    }
    for (const listener of listeners) listener();
  }
  return {
    getSnapshot: () => state,
    getSignal: () => activation?.signal,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    dispatch,
  };
}

export function applyNativeProteinView(
  extension: { select(id: null): void } | undefined,
  apply: () => void
) {
  extension?.select(null);
  apply();
}
