import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';

export const NATIVE_JOURNEY_COMMAND_TIMEOUT_MS = 600_000;

export async function waitForInitialWorkspaceIndexing(page, paths) {
  assert.ok(paths.length > 0, 'Workspace setup requires an initial project');
  await page.evaluate(async (roots) => {
    const wait = window.__test?.waitForWorkspaceReconcileIdle;
    if (typeof wait !== 'function')
      throw new Error('Workspace reconciliation readiness observation is unavailable');
    await window.__test.waitForNativeDocumentReadiness();
    await Promise.all(roots.map((root) => wait(root)));
  }, paths);
}

export async function reloadNativePage(
  page,
  { timeoutMs = 60000, observe = () => {}, watchMain } = {}
) {
  assert.ok(Number.isFinite(timeoutMs) && timeoutMs > 0, 'Reload needs a finite deadline');
  const startedAtMs = Date.now();
  const deadline = startedAtMs + timeoutMs;
  const remaining = () => {
    const timeout = deadline - Date.now();
    assert.ok(timeout > 0, 'Native reload readiness timed out');
    return timeout;
  };
  let timer;
  const expired = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error('Native reload readiness timed out')), timeoutMs);
  });
  let lastReadElapsedMs = null;
  const read = async () => {
    const state = await Promise.race([
      page.evaluate(() => window.electronAPI?.startup?.getState?.()),
      expired,
    ]);
    lastReadElapsedMs = Date.now() - startedAtMs;
    return state;
  };
  let startup = null;
  let main;
  const controller = new AbortController();
  try {
    startup = await read();
    const previousLoadId = startup?.loadId;
    assert.ok(
      typeof previousLoadId === 'string' && previousLoadId.length > 0,
      'Native reload needs the current load identity'
    );
    await observe({ phase: 'before', startup });
    main = watchMain?.({ previousLoadId, startedAtMs, deadline });
    await page.reload({ waitUntil: 'commit', timeout: remaining() });
    const pollRenderer = async () => {
      while (!controller.signal.aborted) {
        remaining();
        const snapshot = await read();
        if (controller.signal.aborted) return;
        startup = snapshot;
        remaining();
        if (
          typeof startup?.loadId === 'string' &&
          startup.loadId.length > 0 &&
          startup.loadId !== previousLoadId &&
          startup.pageLoaded === true &&
          startup.shellReady === true
        )
          return { startup };
        main?.expectLoad(startup?.loadId);
        await delay(Math.min(50, remaining()), undefined, { signal: controller.signal });
      }
    };
    const observations = [pollRenderer(), expired];
    if (main) observations.push(main.ready);
    const result = await Promise.race(observations);
    remaining();
    await observe({ phase: 'after', ...result });
    return result.startup;
  } catch (error) {
    await observe({
      phase: 'failed',
      startup,
      startedAtMs,
      lastReadElapsedMs,
      failedElapsedMs: Date.now() - startedAtMs,
    });
    throw error;
  } finally {
    controller.abort();
    main?.close();
    clearTimeout(timer);
  }
}
