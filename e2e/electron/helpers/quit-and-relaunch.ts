import type { ElectronApplication, Page } from '@playwright/test';
import { expect } from '@playwright/test';
import { finishElectronBrowserTrace } from '../electron-fixtures';

interface QuitProbe {
  calls: Array<{
    buttons?: string[];
    cancelId?: number;
    defaultId?: number;
    message?: string;
    detail?: string;
  }>;
  choose?: (response: number) => void;
}

type Main = typeof globalThis & {
  __quitProbe: QuitProbe;
  __waypointTest: {
    getDirtyState(): { hasDirtyWork: boolean };
    holdWorkspaceMutationLeaseForTest(root: string): Promise<void>;
    releaseWorkspaceMutationLeaseForTest(): void;
  };
};

export async function holdWorkspaceWrite(app: ElectronApplication, root: string) {
  await app.evaluate(async (_, root) => {
    await (globalThis as Main).__waypointTest.holdWorkspaceMutationLeaseForTest(root);
  }, root);
}

async function retainedDraftKeys(page: Page): Promise<IDBValidKey[]> {
  return page.evaluate(async () => {
    const name = 'dnaforge-unsaved-drafts';
    if (!(await indexedDB.databases()).some((database) => database.name === name)) return [];
    return new Promise<IDBValidKey[]>((resolve, reject) => {
      const open = indexedDB.open(name);
      open.onerror = () => reject(open.error);
      open.onsuccess = () => {
        const db = open.result;
        const transaction = db.transaction('drafts', 'readonly');
        const keys = transaction.objectStore('drafts').getAllKeys();
        transaction.oncomplete = () => {
          db.close();
          resolve(keys.result);
        };
        transaction.onabort = () => {
          db.close();
          reject(transaction.error ?? new Error('Draft recovery read aborted'));
        };
      };
    });
  });
}

export async function expectNewDraftRecoverable(page: Page) {
  const tabId = await page.evaluate(() => {
    const canvas = window.__test!.getCanvasStore();
    return canvas.panels[canvas.focusedPanelId].activeTabId;
  });
  await expect.poll(() => retainedDraftKeys(page)).toContain(`new:${tabId}`);
}

export async function expectCleanRelaunch(page: Page) {
  const nativeDrafts = await page.evaluate(() => window.electronAPI.fs.listDirtyDocuments());
  expect(nativeDrafts).toEqual([]);
  expect(await retainedDraftKeys(page)).toEqual([]);
  await expect(page.locator('[data-toast-definition*="draft-recovery-"]')).toHaveCount(0);
}

export async function saveOnQuit(app: ElectronApplication, page: Page) {
  await expect
    .poll(() =>
      app.evaluate(() => (globalThis as Main).__waypointTest.getDirtyState().hasDirtyWork)
    )
    .toBe(true);
  const saveErrors: string[] = [];
  await page.exposeFunction('recordQuitError', (message: string) => saveErrors.push(message));
  await page.evaluate(() => {
    const report = (window as unknown as { recordQuitError(text: string): Promise<void> })
      .recordQuitError;
    new MutationObserver((records) => {
      for (const record of records)
        for (const node of record.addedNodes) {
          if (!(node instanceof Element)) continue;
          const selector = '[data-testid="toast-error"]';
          if (node.matches(selector)) void report(node.textContent ?? 'Error');
          for (const toast of node.querySelectorAll(selector))
            void report(toast.textContent ?? 'Error');
        }
    }).observe(document.body, { childList: true, subtree: true });
  });
  await app.evaluate(({ dialog, app }) => {
    const probe: QuitProbe = { calls: [] };
    (globalThis as Main).__quitProbe = probe;
    dialog.showMessageBox = new Proxy(dialog.showMessageBox, {
      apply(_target, _receiver, args) {
        const { buttons, defaultId, cancelId, message, detail } = args.at(-1);
        probe.calls.push({ buttons, defaultId, cancelId, message, detail });
        return new Promise((resolve) => {
          probe.choose = (response) => resolve({ response, checkboxChecked: false });
        });
      },
    });
    process.env.WAYPOINT_TEST = '0';
    app.quit();
  });
  await expect
    .poll(() => app.evaluate(() => (globalThis as Main).__quitProbe.calls))
    .toMatchObject([
      { buttons: ['Cancel', 'Close Without Saving', 'Save and Close'], cancelId: 0, defaultId: 2 },
    ]);
  const child = app.process();
  await finishElectronBrowserTrace(app, true);
  try {
    await Promise.all([
      app.waitForEvent('close', { timeout: 30_000 }),
      app.evaluate(() => {
        const { __quitProbe, __waypointTest } = globalThis as Main;
        __waypointTest.releaseWorkspaceMutationLeaseForTest();
        __quitProbe.choose!(__quitProbe.calls[0].buttons!.indexOf('Save and Close'));
      }),
    ]);
  } catch (cause) {
    const dialogs = await app
      .evaluate(() => (globalThis as Main).__quitProbe.calls)
      .catch(() => []);
    throw new Error(`Save and Close did not finish. ${JSON.stringify({ dialogs, saveErrors })}`, {
      cause,
    });
  }
  expect(saveErrors).toEqual([]);
  expect(page.isClosed()).toBe(true);
  expect(child.exitCode).toBe(0);
  expect(child.signalCode).toBeNull();
}
