export async function forEachAtFixedConcurrency<T>(
  items: readonly T[],
  concurrency: number,
  visit: (item: T, index: number) => Promise<void>
): Promise<void> {
  let nextIndex = 0;
  async function runWorker(): Promise<void> {
    while (nextIndex < items.length) {
      const index = nextIndex++;
      await visit(items[index], index);
    }
  }
  await Promise.all(Array.from({ length: Math.min(concurrency, items.length) }, runWorker));
}

export async function mapAtFixedConcurrency<T, R>(
  items: readonly T[],
  concurrency: number,
  mapper: (item: T, index: number) => Promise<R>
): Promise<R[]> {
  const results = new Array<R>(items.length);
  await forEachAtFixedConcurrency(items, concurrency, async (item, index) => {
    results[index] = await mapper(item, index);
  });
  return results;
}
