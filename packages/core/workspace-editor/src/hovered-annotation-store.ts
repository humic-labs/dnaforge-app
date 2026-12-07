import { createContext, useContext } from 'react';
import { createHoverStore, useHoverSnapshot, useStableHoverStore } from './hover-store';

export interface HoveredAnnotationKey {
  type: string;
  name: string;
  start: number;
  end: number;
  direction?: number;
}

function sameKey(a: HoveredAnnotationKey | null, b: HoveredAnnotationKey | null): boolean {
  if (a === b) return true;
  if (a === null || b === null) return false;
  return (
    a.type === b.type &&
    a.name === b.name &&
    a.start === b.start &&
    a.end === b.end &&
    a.direction === b.direction
  );
}

export interface HoveredAnnotationStore {
  subscribe: (listener: () => void) => () => void;
  getSnapshot: () => HoveredAnnotationKey | null;
  set: (next: HoveredAnnotationKey | null) => void;
}

export function createHoveredAnnotationStore(): HoveredAnnotationStore {
  return createHoverStore<HoveredAnnotationKey>(sameKey);
}

const HoveredAnnotationContext = createContext<HoveredAnnotationStore | null>(null);

export const HoveredAnnotationProvider = HoveredAnnotationContext.Provider;

export function useHoveredAnnotation(): HoveredAnnotationKey | null {
  const store = useContext(HoveredAnnotationContext);
  return useHoverSnapshot(store);
}

export function useHoveredAnnotationStore(): HoveredAnnotationStore | null {
  return useContext(HoveredAnnotationContext);
}

export function useCreateHoveredAnnotationStore(): HoveredAnnotationStore {
  return useStableHoverStore(createHoveredAnnotationStore);
}

export function useEffectiveHoveredAnnotation(
  localValue: HoveredAnnotationKey | null | undefined
): HoveredAnnotationKey | null {
  const store = useContext(HoveredAnnotationContext);
  const fromStore = useHoverSnapshot(store);
  if (fromStore !== null) return fromStore;
  return localValue ?? null;
}
