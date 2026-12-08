export function heldPromise<T>(): { promise: Promise<T>; resolve: (value: T) => void } {
  const { promise, resolve } = Promise.withResolvers<T>();
  return { promise, resolve };
}

export function heldVoidPromise(): { promise: Promise<void>; resolve: () => void } {
  return heldPromise<void>();
}
