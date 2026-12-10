import type { LimsRegistrySummaryPage } from '@waypoint/scientific-artifacts/shared/lims';
import { createStore } from 'zustand/vanilla';

export type RegistryPagePhase = 'idle' | 'replacing' | 'appending';
type RegistryPageState = {
  readonly phase: RegistryPagePhase;
  readonly page: Readonly<LimsRegistrySummaryPage>;
};
type RegistryPageRequest = RegistryPageState & { readonly phase: 'replacing' | 'appending' };

export function createRegistryPagination(limit: number) {
  const state = createStore<RegistryPageState>(() => ({
    phase: 'idle',
    page: { summaries: [], totalCount: 0, limit, offset: 0 },
  }));
  function begin(phase: RegistryPageRequest['phase']): RegistryPageRequest {
    const request = { phase, page: state.getState().page };
    state.setState(request, true);
    return request;
  }
  const isCurrent = (request: RegistryPageRequest) => state.getState() === request;
  return {
    getState: state.getState,
    getInitialState: state.getInitialState,
    subscribe: state.subscribe,
    isCurrent,
    replace: () => begin('replacing'),
    append() {
      const { phase, page } = state.getState();
      if (phase !== 'idle' || page.summaries.length >= page.totalCount) return null;
      return begin('appending');
    },
    finish(request: RegistryPageRequest, result?: LimsRegistrySummaryPage) {
      if (!isCurrent(request)) return false;
      let page = result ?? request.page;
      if (result && request.phase === 'appending') {
        const seen = new Set(request.page.summaries.map((summary) => summary.id));
        page = {
          ...result,
          summaries: [
            ...request.page.summaries,
            ...result.summaries.filter((summary) => !seen.has(summary.id)),
          ],
        };
      }
      state.setState({ phase: 'idle', page }, true);
      return true;
    },
  };
}
