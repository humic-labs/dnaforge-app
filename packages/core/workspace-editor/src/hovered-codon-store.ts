import { createContext, useContext } from 'react';
import { createHoverStore, useHoverSnapshot, useStableHoverStore } from './hover-store';

export interface HoveredCodonKey {
  start: number;
  end: number;
  strand: 1 | -1;
  source?: 'sequence' | 'structure';
}

function sameKey(a: HoveredCodonKey | null, b: HoveredCodonKey | null): boolean {
  if (a === b) return true;
  if (a === null || b === null) return false;
  return a.start === b.start && a.end === b.end && a.strand === b.strand && a.source === b.source;
}

export interface HoveredCodonStore {
  subscribe: (listener: () => void) => () => void;
  getSnapshot: () => HoveredCodonKey | null;
  set: (next: HoveredCodonKey | null) => void;
}

export function createHoveredCodonStore(): HoveredCodonStore {
  return createHoverStore<HoveredCodonKey>(sameKey);
}

const HoveredCodonContext = createContext<HoveredCodonStore | null>(null);

export const HoveredCodonProvider = HoveredCodonContext.Provider;

export function useHoveredCodon(): HoveredCodonKey | null {
  const store = useContext(HoveredCodonContext);
  return useHoverSnapshot(store);
}

export function useHoveredCodonStore(): HoveredCodonStore | null {
  return useContext(HoveredCodonContext);
}

export function useCreateHoveredCodonStore(): HoveredCodonStore {
  return useStableHoverStore(createHoveredCodonStore);
}

export function useEffectiveHoveredCodon(
  localValue: HoveredCodonKey | null | undefined
): HoveredCodonKey | null {
  const store = useContext(HoveredCodonContext);
  const fromStore = useHoverSnapshot(store);
  if (fromStore !== null) return fromStore;
  return localValue ?? null;
}
