export function createTrackViewAutosave<T>(
  write: (snapshot: T) => Promise<void>,
  onError?: (error: unknown) => void
) {
  let queued: { value: T } | undefined;
  let running: Promise<boolean> | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let generation = 0;

  function clearTimer() {
    clearTimeout(timer);
    timer = undefined;
  }

  async function drain(): Promise<boolean> {
    while (queued) {
      const request = queued;
      const requestGeneration = generation;
      queued = undefined;
      try {
        await write(request.value);
      } catch (error) {
        if (requestGeneration === generation && !queued) queued = request;
        onError?.(error);
        return false;
      }
    }
    return true;
  }

  function flush(): Promise<boolean> {
    clearTimer();
    if (!running) {
      running = Promise.resolve()
        .then(drain)
        .finally(() => {
          running = undefined;
        });
    }
    return running;
  }

  return {
    commit(value: T) {
      queued = { value };
      clearTimer();
      timer = setTimeout(() => void flush(), 200);
    },
    flush,
    cancel() {
      generation++;
      clearTimer();
      queued = undefined;
    },
    get pending() {
      return Boolean(queued || running);
    },
  };
}
