import { createContext, useContext } from 'react';
import { createHoverStore, useHoverSnapshot, useStableHoverStore } from './hover-store';

export interface HoveredEnzymeStore {
  subscribe: (listener: () => void) => () => void;
  getSnapshot: () => string | null;
  set: (name: string | null) => void;
}

export function createHoveredEnzymeStore(): HoveredEnzymeStore {
  return createHoverStore<string>((current, next) => current === next);
}

const HoveredEnzymeContext = createContext<HoveredEnzymeStore | null>(null);

export const HoveredEnzymeProvider = HoveredEnzymeContext.Provider;

export function useMainViewerHoveredEnzyme(): string | null {
  const store = useContext(HoveredEnzymeContext);
  return useHoverSnapshot(store);
}

export function useHoveredEnzymeStore(): HoveredEnzymeStore | null {
  return useContext(HoveredEnzymeContext);
}

export function useCreateHoveredEnzymeStore(): HoveredEnzymeStore {
  return useStableHoverStore(createHoveredEnzymeStore);
}

export function useEffectiveHoveredEnzyme(propValue: string | null | undefined): string | null {
  const store = useContext(HoveredEnzymeContext);
  const fromStore = useHoverSnapshot(store);
  if (store !== null) return fromStore;
  return propValue ?? null;
}
