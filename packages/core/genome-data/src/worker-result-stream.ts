export function createWorkerResultStream<T extends object>(
  onReturn: () => void,
  cleanup: () => void
) {
  const queue: T[] = [];
  const waiters: Array<{
    resolve: (value: IteratorResult<T>) => void;
    reject: (err: Error) => void;
  }> = [];
  let done = false;
  let failure: Error | null = null;

  function finish() {
    done = true;
    cleanup();
    for (const waiter of waiters.splice(0)) waiter.resolve({ value: undefined, done: true });
  }

  const iterable: AsyncIterable<T> = {
    [Symbol.asyncIterator]: () => ({
      next(): Promise<IteratorResult<T>> {
        if (failure) return Promise.reject(failure);
        const value = queue.shift();
        if (value) return Promise.resolve({ value, done: false });
        if (done) return Promise.resolve({ value: undefined, done: true });
        return new Promise((resolve, reject) => waiters.push({ resolve, reject }));
      },
      return(): Promise<IteratorResult<T>> {
        if (!done) onReturn();
        queue.length = 0;
        finish();
        return Promise.resolve({ value: undefined, done: true });
      },
    }),
  };

  return {
    iterable,
    get done() {
      return done;
    },
    push(value: T) {
      if (done) return;
      const waiter = waiters.shift();
      if (waiter) waiter.resolve({ value, done: false });
      else queue.push(value);
    },
    finish,
    fail(err: Error) {
      failure = err;
      done = true;
      queue.length = 0;
      cleanup();
      for (const waiter of waiters.splice(0)) waiter.reject(err);
    },
  };
}
