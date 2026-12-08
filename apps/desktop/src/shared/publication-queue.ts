export function createPublicationQueue(normalizeKey = (path: string) => path) {
  const tails = new Map<string, Promise<void>>();

  return async function publish<T>(path: string, operation: () => Promise<T>): Promise<T> {
    const key = normalizeKey(path);
    const previous = tails.get(key) ?? Promise.resolve();
    let release!: () => void;
    const turn = new Promise<void>((resolve) => {
      release = resolve;
    });
    const tail = previous.catch(() => undefined).then(() => turn);
    tails.set(key, tail);
    await previous.catch(() => undefined);
    try {
      return await operation();
    } finally {
      release();
      if (tails.get(key) === tail) tails.delete(key);
    }
  };
}
