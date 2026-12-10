interface Frame {
  completed: number;
  generation: number;
  content: number;
}

export async function captureWithoutRepaint<
  T extends { rawBefore: { after: Frame }; rawAfter: { before: Frame } },
>(capture: () => Promise<T>, retain: (capture: T, attempt: number) => Promise<void>): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    const sample = await capture();
    const first = sample.rawBefore.after;
    const last = sample.rawAfter.before;
    if (
      first.completed === last.completed ||
      first.generation !== last.generation ||
      first.content !== last.content ||
      attempt === 3
    ) {
      return sample;
    }
    await retain(sample, attempt);
  }
}
