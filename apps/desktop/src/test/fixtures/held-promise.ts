export function heldPromise<T>(): { promise: Promise<T>; resolve: (value: T) => void } {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((accept) => {
    resolve = accept;
  });
  return { promise, resolve };
}

export function heldVoidPromise(): { promise: Promise<void>; resolve: () => void } {
  return heldPromise<void>();
}
