import { useRef, useSyncExternalStore } from 'react';

interface HoverStore<T> {
  subscribe(listener: () => void): () => void;
  getSnapshot(): T | null;
  set(next: T | null): void;
}

export function createHoverStore<T>(
  equal: (current: T | null, next: T | null) => boolean
): HoverStore<T> {
  let current: T | null = null;
  const listeners = new Set<() => void>();
  return {
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    getSnapshot() {
      return current;
    },
    set(next) {
      if (equal(current, next)) return;
      current = next;
      for (const listener of listeners) listener();
    },
  };
}

const subscribeToNothing = () => () => {};
const getEmptySnapshot = () => null;

export function useHoverSnapshot<T>(store: HoverStore<T> | null): T | null {
  return useSyncExternalStore(
    store ? store.subscribe : subscribeToNothing,
    store ? store.getSnapshot : getEmptySnapshot
  );
}

export function useStableHoverStore<T>(create: () => T): T {
  const store = useRef<T | null>(null);
  if (store.current === null) store.current = create();
  return store.current;
}
