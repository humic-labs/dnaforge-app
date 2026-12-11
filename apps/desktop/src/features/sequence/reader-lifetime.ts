export function createReaderLifetime(close: () => Promise<void>) {
  const controller = new AbortController();
  let completion: Promise<void> | undefined;
  return {
    signal: controller.signal,
    dispose(): Promise<void> {
      if (!completion) {
        completion = new Promise<void>((resolve) => {
          controller.signal.addEventListener('abort', () => resolve(close()), { once: true });
        });
        controller.abort();
      }
      return completion;
    },
  };
}
