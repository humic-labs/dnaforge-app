export function createPublicationQueue(normalizeKey = (path: string) => path) {
  const tails = new Map<string, Promise<void>>();

  async function publish<T>(path: string, operation: () => T | Promise<T>): Promise<T> {
    const key = normalizeKey(path);
    const previous = tails.get(key) ?? Promise.resolve();
    const result = previous.then(() => operation());
    const tail = result.then(
      () => undefined,
      () => undefined
    );
    tails.set(key, tail);
    try {
      return await result;
    } finally {
      if (tails.get(key) === tail) tails.delete(key);
    }
  }

  return Object.assign(publish, {
    async waitForPending(path?: string): Promise<void> {
      if (path === undefined) await Promise.all(tails.values());
      else await tails.get(normalizeKey(path));
    },
  });
}
