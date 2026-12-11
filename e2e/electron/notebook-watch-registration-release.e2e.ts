// @electron-lane linux
import { jsonAttachment } from '../helpers/test-attachments';
import { notebookPackagePaths } from '../../apps/desktop/src/db/notebook-package';
import { expect, test } from './electron-fixtures';

type WatchStep = 'pending' | 'registered' | 'released';
type WatchEvent = { path: string; step: WatchStep };

test('closing a notebook releases a watch whose registration was pending', async ({
  electronApp,
  page,
  workspace,
}, info) => {
  const title = 'Pending watch notebook';
  const key = 'notebook-watch-registration-proof';
  await electronApp.evaluate(({ ipcMain }, key) => {
    const watch = 'fs:watchFile';
    const unwatch = 'fs:unwatchFile';
    type Handler = Parameters<typeof ipcMain.handle>[1];
    const handlers = Reflect.get(ipcMain, '_invokeHandlers');
    if (!(handlers instanceof Map)) throw new Error('File watch IPC registry is unavailable');
    const originalWatch: Handler = handlers.get(watch);
    const originalUnwatch: Handler = handlers.get(unwatch);
    if (typeof originalWatch !== 'function' || typeof originalUnwatch !== 'function') {
      throw new Error('File watch IPC handlers are unavailable');
    }
    let held: { path: string; gate: PromiseWithResolvers<void> } | null = null;
    const inFlight = new Set<Promise<void>>();
    const events: WatchEvent[] = [];
    ipcMain.removeHandler(watch);
    ipcMain.handle(watch, async (event, requestedPath) => {
      const gate = held !== null && held.path === requestedPath ? held.gate : null;
      if (!gate) {
        const result = await originalWatch(event, requestedPath);
        events.push({ path: requestedPath, step: 'registered' });
        return result;
      }
      const settled = Promise.withResolvers<void>();
      inFlight.add(settled.promise);
      events.push({ path: requestedPath, step: 'pending' });
      try {
        await gate.promise;
        const result = await originalWatch(event, requestedPath);
        events.push({ path: requestedPath, step: 'registered' });
        return result;
      } finally {
        settled.resolve();
        inFlight.delete(settled.promise);
      }
    });
    ipcMain.removeHandler(unwatch);
    ipcMain.handle(unwatch, async (event, requestedPath) => {
      const result = await originalUnwatch(event, requestedPath);
      events.push({ path: requestedPath, step: 'released' });
      return result;
    });
    Reflect.set(globalThis, key, {
      events,
      hold: (path: string) => {
        let owned = 0;
        for (const event of events) {
          if (event.path !== path) continue;
          if (event.step === 'registered') owned++;
          if (event.step === 'released') owned--;
        }
        if (owned < 1) return null;
        held = { path, gate: Promise.withResolvers<void>() };
        return { start: events.length, baseline: owned };
      },
      release: () => held?.gate.resolve(),
      dispose: async () => {
        held?.gate.resolve();
        await Promise.all(inFlight);
        ipcMain.removeHandler(watch);
        ipcMain.handle(watch, originalWatch);
        ipcMain.removeHandler(unwatch);
        ipcMain.handle(unwatch, originalUnwatch);
        Reflect.deleteProperty(globalThis, key);
      },
    });
  }, key);

  let markdownPath = '';
  let holdStart = 0;
  let baseline = 0;
  const readEvents = () =>
    electronApp.evaluate(
      (_electron, key): WatchEvent[] => Reflect.get(globalThis, key).events,
      key
    );
  const readSteps = async (from: number, to?: number) =>
    (await readEvents())
      .slice(from, to)
      .filter((event) => event.path === markdownPath)
      .map((event) => event.step);
  const count = (steps: WatchStep[], step: WatchStep) =>
    steps.filter((candidate) => candidate === step).length;
  const net = (steps: WatchStep[]) => count(steps, 'registered') - count(steps, 'released');
  let closedWhilePending: WatchStep[] = [];
  try {
    const created = await page.evaluate(
      async ({ title, workspaceRoot }) => {
        const result = await window.electronAPI.notebook.create({
          title,
          workspaceRoot,
          requestId: 'pending-watch-notebook',
        });
        if (result.status !== 'created') throw new Error(result.message);
        return result.snapshot;
      },
      { title, workspaceRoot: workspace.dir }
    );
    markdownPath = notebookPackagePaths(created.path).markdownPath;
    const row = page.getByRole('treeitem', { name: title, exact: true });
    await expect(row).toHaveAttribute('data-document-availability', /^(ready|needs-index)$/);
    await expect
      .poll(async () => {
        const hold = await electronApp.evaluate(
          (_electron, { key, path }): { start: number; baseline: number } | null =>
            Reflect.get(globalThis, key).hold(path),
          { key, path: markdownPath }
        );
        if (hold) ({ start: holdStart, baseline } = hold);
        return hold !== null;
      })
      .toBe(true);

    await row.dblclick();
    const tab = page.locator(`[role="tab"][data-tab-label="${title}"]`);
    const editor = page.getByTestId('notebook-editor-body');
    await expect(editor).toBeVisible();
    await expect.poll(() => readSteps(holdStart)).toContain('pending');
    await tab.getByRole('button', { name: `Close ${title}`, exact: true }).click();
    await expect(tab).toHaveCount(0);
    await expect(editor).toHaveCount(0);
    await page.evaluate(async (path) => {
      await new Promise<void>((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
      );
      await window.electronAPI.fs.readTextFile(path);
    }, markdownPath);
    closedWhilePending = await readSteps(holdStart);
    expect(count(closedWhilePending, 'pending')).toBeGreaterThan(0);
    expect(closedWhilePending).not.toContain('registered');

    await electronApp.evaluate((_electron, key) => Reflect.get(globalThis, key).release(), key);
    await expect
      .poll(async () => {
        const steps = await readSteps(holdStart);
        return count(steps, 'registered') === count(steps, 'pending');
      })
      .toBe(true);
    await expect.poll(async () => net(await readSteps(0))).toBe(baseline);

    let owned = baseline;
    let releasesWithoutRegistration = 0;
    for (const step of await readSteps(holdStart)) {
      if (step === 'registered') owned++;
      if (step === 'released') {
        if (owned > 0) owned--;
        else releasesWithoutRegistration++;
      }
    }
    expect({ releasesWithoutRegistration, owned }).toEqual({
      releasesWithoutRegistration: 0,
      owned: baseline,
    });
  } finally {
    await info.attach(
      'notebook-watch-registration-order',
      jsonAttachment({
        markdownPath,
        baseline,
        closedWhilePending,
        beforeHold: await readSteps(0, holdStart),
        steps: await readSteps(holdStart),
      })
    );
    await electronApp.evaluate((_electron, key) => Reflect.get(globalThis, key).dispose(), key);
  }
});
