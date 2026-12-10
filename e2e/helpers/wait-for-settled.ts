import { expect, type Page } from '@playwright/test';

const DEFAULT_TIMEOUT_MS = 15_000;

const MAX_FRAME_WAIT_MS = 250;

export async function waitForCanvasContent(
  page: Page,
  opts: { timeout?: number } = {}
): Promise<void> {
  await page.waitForFunction(
    () => {
      const report = (window as unknown as { __canvasContentReport?: { hasContent?: boolean } })
        .__canvasContentReport;
      return Boolean(report && report.hasContent === true);
    },
    undefined,
    { timeout: opts.timeout ?? DEFAULT_TIMEOUT_MS }
  );
}

export async function waitForStable(
  page: Page,
  probe: () => number,
  opts: { stableFrames?: number; timeout?: number } = {}
): Promise<void> {
  const stableFrames = opts.stableFrames ?? 5;
  const timeout = opts.timeout ?? DEFAULT_TIMEOUT_MS;
  const start = Date.now();
  let last = Number.NaN;
  let stable = 0;
  // eslint-disable-next-line no-constant-condition
  while (true) {
    const value = await page.evaluate(probe);
    if (Object.is(value, last)) {
      stable += 1;
      if (stable >= stableFrames) return;
    } else {
      last = value;
      stable = 0;
    }
    const remaining = timeout - (Date.now() - start);
    if (remaining <= 0) {
      throw new Error(
        `waitForStable: probe did not settle within ${timeout}ms (last=${String(last)}, ` +
          `${stable}/${stableFrames} stable frames)`
      );
    }
    await page.evaluate(
      (budgetMs) =>
        new Promise<void>((resolve) => {
          let settled = false;
          const finish = (): void => {
            if (settled) return;
            settled = true;
            resolve();
          };
          requestAnimationFrame(finish);
          setTimeout(finish, budgetMs);
        }),
      Math.min(remaining, MAX_FRAME_WAIT_MS)
    );
  }
}

export async function waitForPaintFlush(page: Page, frames = 2): Promise<void> {
  await page.evaluate(
    ({ count, maxStepMs }) =>
      new Promise<void>((resolve) => {
        let remaining = Math.max(1, count);
        const step = (): void => {
          let settled = false;
          const finish = (): void => {
            if (settled) return;
            settled = true;
            remaining -= 1;
            if (remaining <= 0) resolve();
            else step();
          };
          requestAnimationFrame(finish);
          setTimeout(finish, maxStepMs);
        };
        step();
      }),
    { count: frames, maxStepMs: MAX_FRAME_WAIT_MS }
  );
}

export async function waitForAnimationWindow(
  page: Page,
  opts: { minFrames?: number; minDurationMs: number }
): Promise<void> {
  const minFrames = Math.max(1, opts.minFrames ?? 2);
  const minDurationMs = Math.max(0, opts.minDurationMs);
  await page.evaluate(
    ({ targetFrames, targetMs, maxStepMs }) =>
      new Promise<void>((resolve) => {
        const startedAt = performance.now();
        let frames = 0;
        const tick = (): void => {
          let settled = false;
          const finish = (): void => {
            if (settled) return;
            settled = true;
            frames += 1;
            const elapsed = performance.now() - startedAt;
            if (frames >= targetFrames && elapsed >= targetMs) {
              resolve();
              return;
            }
            tick();
          };
          requestAnimationFrame(finish);
          setTimeout(
            finish,
            Math.min(maxStepMs, Math.max(16, targetMs - (performance.now() - startedAt)))
          );
        };
        tick();
      }),
    { targetFrames: minFrames, targetMs: minDurationMs, maxStepMs: MAX_FRAME_WAIT_MS }
  );
}

export function expectSettled<T>(
  page: Page,
  read: () => Promise<T> | T,
  opts: { timeout?: number; intervals?: number[] } = {}
) {
  return expect.poll(async () => read(), {
    timeout: opts.timeout ?? DEFAULT_TIMEOUT_MS,
    intervals: opts.intervals ?? [100, 250, 500, 1000],
  });
}
