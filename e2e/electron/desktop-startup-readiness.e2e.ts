// @electron-lane linux
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { ElectronApplication, Locator, Page } from '@playwright/test';
import { collectPageErrors, test as base, expect, fileTreeItemByName } from './electron-fixtures';

const test = base.extend({
  workspace: async ({ workspace }, use) => {
    mkdirSync(join(workspace.dir, 'Startup fixture'), { recursive: true });
    writeFileSync(
      join(workspace.dir, 'Startup fixture', 'readiness.txt'),
      'Native startup file contents E2E-2692'
    );
    await use(workspace);
  },
});

function observeRendererFailures(page: Page): string[] {
  const errors = collectPageErrors(page);
  page.on('crash', () => errors.push('Renderer crashed'));
  return errors;
}

async function openFiles(page: Page): Promise<void> {
  await page.getByTestId('files-button').click();
  if ((await page.getByTestId('files-sidebar').getAttribute('aria-hidden')) === 'true') {
    await page.getByTestId('files-button').click();
  }
}

async function expandFolder(folder: Locator): Promise<void> {
  await expect(async () => {
    if ((await folder.getAttribute('aria-expanded')) === 'false') await folder.click();
    await expect(folder).toHaveAttribute('aria-expanded', 'true', { timeout: 2_000 });
  }).toPass();
}

async function navigateFixture(page: Page): Promise<void> {
  await openFiles(page);
  await expandFolder(fileTreeItemByName(page, 'Startup fixture'));
  await fileTreeItemByName(page, 'readiness.txt').dblclick();
  await expect(
    page.getByText('Native startup file contents E2E-2692', { exact: false })
  ).toBeVisible();
}

test('healthy native launch navigates Files and acknowledges only the current renderer load', async ({
  electronApp,
  userDataProfile,
}) => {
  const page = await electronApp.firstWindow();
  const errors = observeRendererFailures(page);
  await navigateFixture(page);
  await expect
    .poll(() => page.evaluate(() => window.electronAPI.startup.getState()))
    .toMatchObject({ pageLoaded: true, shellReady: true });
  const profileMarker = join(userDataProfile.path, '.ipc-warmup');
  expect(existsSync(profileMarker)).toBe(false);
  writeFileSync(profileMarker, 'previous profile contents');
  const old = await page.evaluate(() => window.electronAPI.startup.getState());
  await page.reload();
  await expect
    .poll(() => page.evaluate(() => window.electronAPI.startup.getState()))
    .toMatchObject({ pageLoaded: true, shellReady: true });
  const current = await page.evaluate(() => window.electronAPI.startup.getState());
  expect(current.loadId).not.toBe(old.loadId);
  expect(await page.evaluate((id) => window.electronAPI.startup.acknowledge(id), old.loadId)).toBe(
    false
  );
  await openFiles(page);
  await expect(fileTreeItemByName(page, 'Startup fixture')).toBeVisible();
  expect(readFileSync(profileMarker, 'utf8')).toBe('previous profile contents');
  const log = readFileSync(join(userDataProfile.path, 'logs', 'main-boot.log'), 'utf8');
  const reportedLoads = [...log.matchAll(/renderer_shell_ready load=(\S+)/g)].map(
    (match) => match[1]
  );
  expect(reportedLoads).toEqual([old.loadId, current.loadId]);
  expect(log).toContain(
    'startup_phases working-directory features-loaded features-prepared feature-ipc-registered main-window-ready'
  );
  expect(errors).toEqual([]);
});

test.describe('macOS activation racing the normal first-window path', () => {
  test.use({ startupWindowCreationHold: true });

  test('coalesces activate and init into one healthy renderer', async ({
    electronApp,
    userDataProfile,
  }) => {
    const bootLogPath = join(userDataProfile.path, 'logs', 'main-boot.log');
    await expect
      .poll(() => {
        try {
          return readFileSync(bootLogPath, 'utf8').includes('e2e_initial_window_barrier_reached');
        } catch {
          return false;
        }
      })
      .toBe(true);

    await electronApp.evaluate(({ app }) => app.emit('activate'));
    await expect
      .poll(() =>
        electronApp.evaluate(
          ({ BrowserWindow }) =>
            BrowserWindow.getAllWindows().filter((window) => !window.isDestroyed()).length
        )
      )
      .toBe(0);
    const firstWindow = electronApp.waitForEvent('window');
    await electronApp.evaluate(() => {
      const barrier = (
        globalThis as typeof globalThis & {
          __dnaforgeStartupWindowBarrier?: { release(): void };
        }
      ).__dnaforgeStartupWindowBarrier;
      if (!barrier) throw new Error('Startup window barrier is unavailable');
      barrier.release();
    });
    const page = await firstWindow;

    await expect
      .poll(() =>
        electronApp.evaluate(
          ({ BrowserWindow }) =>
            BrowserWindow.getAllWindows().filter((window) => !window.isDestroyed()).length
        )
      )
      .toBe(1);
    await expect
      .poll(() => page.evaluate(() => window.electronAPI.startup.getState()))
      .toMatchObject({ pageLoaded: true, shellReady: true });
    await expect(page.getByTestId('files-button')).toBeEnabled();

    const log = readFileSync(bootLogPath, 'utf8');
    expect(log.match(/main_window_instance_created id=/g)).toHaveLength(1);
    expect(log.match(/main_window_created/g)).toHaveLength(1);
    expect(log.match(/renderer_shell_ready load=/g)).toHaveLength(1);
    expect(log).not.toContain('failure kind=boot_failure error_class=startup_error');
    expect(log).not.toContain('Attempted to register a second handler');
  });
});

type FaultName = 'platform' | 'notebooks' | 'ai' | 'zoom' | 'workspace';
type Faults = Partial<Record<FaultName, 'hold' | 'reject'>>;

async function installFaults(app: ElectronApplication, faults: Faults): Promise<void> {
  await app.evaluate(({ ipcMain }, requested) => {
    type Handler = (event: Electron.IpcMainInvokeEvent, ...args: unknown[]) => unknown;
    const handlers = (ipcMain as unknown as { _invokeHandlers: Map<string, Handler> })
      ._invokeHandlers;
    if (!(handlers instanceof Map))
      throw new Error('Electron invoke-handler test seam unavailable');
    const seen: string[] = [];
    let release!: () => void;
    const pending = new Promise<void>((resolve) => {
      release = resolve;
    });
    const originals = new Map<string, Handler>();
    for (const channel of [
      'db:select',
      'config:getApiUrl',
      ...(requested.zoom ? ['administration:execute'] : []),
    ]) {
      const original = handlers.get(channel);
      if (!original) throw new Error(`Native handler missing: ${channel}`);
      originals.set(channel, original);
      ipcMain.removeHandler(channel);
      ipcMain.handle(channel, async (event, ...args: unknown[]) => {
        const [query, params] = args;
        const keys = Array.isArray(params) ? params : [];
        const name =
          channel === 'config:getApiUrl'
            ? 'platform'
            : channel === 'administration:execute'
              ? (query as { operation?: { kind?: string } } | undefined)?.operation?.kind ===
                'inspect-settings'
                ? 'zoom'
                : null
              : query === 'SELECT * FROM pages ORDER BY updated_at DESC'
                ? 'notebooks'
                : keys.includes('ai_provider')
                  ? 'ai'
                  : keys.includes('current_workspace_path')
                    ? 'workspace'
                    : null;
        const mode = name ? requested[name] : undefined;
        if (mode && name) {
          seen.push(name);
          if (mode === 'reject') throw new Error(`Injected ${name} startup failure`);
          await pending;
        }
        return original(event, ...args);
      });
    }
    (globalThis as unknown as { startupFault: unknown }).startupFault = {
      seen,
      release,
      restore: () => {
        for (const [channel, original] of originals) {
          ipcMain.removeHandler(channel);
          ipcMain.handle(channel, original);
        }
        release();
      },
    };
  }, faults);
}

async function faultControl(app: ElectronApplication, action: 'seen' | 'release' | 'restore') {
  return app.evaluate((_electron, command) => {
    const fault = (
      globalThis as unknown as {
        startupFault: { seen: string[]; release(): void; restore(): void };
      }
    ).startupFault;
    if (command !== 'seen') fault[command]();
    return fault.seen;
  }, action);
}

async function shellState(page: Page) {
  return page.evaluate(() => window.electronAPI.startup.getState());
}

async function waitForSettledTestBridge(page: Page): Promise<void> {
  await page.waitForLoadState();
  await page.waitForFunction(() =>
    Boolean(window.__test?.getPageStore && window.__test?.getCanvasStore)
  );
}

test('navigation during pending essential setup cannot report shell success', async ({
  electronApp,
}) => {
  const page = await electronApp.firstWindow();
  await expect.poll(() => shellState(page)).toMatchObject({ shellReady: true });
  const old = await shellState(page);
  await installFaults(electronApp, { platform: 'hold' });
  await page.reload();
  await expect.poll(() => faultControl(electronApp, 'seen')).toContain('platform');
  await expect(page.getByTestId('startup-surface')).toHaveAttribute(
    'data-startup-stage',
    'platform'
  );
  expect(await shellState(page)).toMatchObject({ pageLoaded: true, shellReady: false });
  expect(await page.evaluate((id) => window.electronAPI.startup.acknowledge(id), old.loadId)).toBe(
    false
  );
  await faultControl(electronApp, 'restore');
  await navigateFixture(page);
  await expect.poll(() => shellState(page)).toMatchObject({ shellReady: true });
});

for (const fault of ['platform', 'workspace'] as const) {
  test(`${fault} failure gives a stage-specific explanation and reload recovery`, async ({
    electronApp,
  }) => {
    const page = await electronApp.firstWindow();
    const errors = observeRendererFailures(page);
    await expect.poll(() => shellState(page)).toMatchObject({ shellReady: true });
    await installFaults(electronApp, { [fault]: 'reject' });
    await page.reload();
    await expect(page.getByTestId('startup-surface')).toHaveAttribute('data-startup-stage', fault);

    await expect(page.getByRole('alert')).toContainText(
      fault === 'platform'
        ? "It couldn't connect to the desktop app."
        : 'Something went wrong while loading it.'
    );
    await expect(page.getByRole('alert')).not.toContainText(`Injected ${fault} startup failure`);
    expect(await shellState(page)).toMatchObject({ shellReady: false });
    await faultControl(electronApp, 'restore');
    await page.getByRole('button', { name: 'Reload', exact: true }).click();
    await navigateFixture(page);
    await expect.poll(() => shellState(page)).toMatchObject({ shellReady: true });
    expect(errors).toEqual([]);
  });
}

for (const mode of ['hold', 'reject'] as const) {
  test(`notebook and AI ${mode} leaves native Files usable and retains feature outcomes`, async ({
    electronApp,
  }) => {
    const page = await electronApp.firstWindow();
    const errors = observeRendererFailures(page);
    await expect.poll(() => shellState(page)).toMatchObject({ shellReady: true });
    await waitForSettledTestBridge(page);

    const notebookId = await page.evaluate(async () => {
      const bridge = window.__test!;
      const id = await bridge.getPageStore().createPage('Persisted startup notebook');
      await bridge.getPageStore().savePage(id, {
        type: 'doc',
        content: [
          {
            type: 'paragraph',
            content: [{ type: 'text', text: 'Saved notebook startup content' }],
          },
        ],
      });
      bridge.getCanvasStore().openInFocusedPanel('page', id, 'Persisted startup notebook');
      return id;
    });
    await expect(page.getByText('Saved notebook startup content', { exact: true })).toBeVisible();
    await installFaults(electronApp, { notebooks: mode, ai: mode, zoom: mode });
    await page.reload();
    await expect
      .poll(() => faultControl(electronApp, 'seen'))
      .toEqual(expect.arrayContaining(['notebooks', 'ai', 'zoom']));
    await expect.poll(() => shellState(page)).toMatchObject({ shellReady: true });
    await waitForSettledTestBridge(page);
    await expect(page.getByTestId('notebook-startup-status')).toContainText(
      mode === 'hold' ? 'Loading notebooks' : 'Notebooks could not be loaded'
    );
    await navigateFixture(page);
    await page.evaluate(() => window.__test!.openChatTab());
    await expect(page.getByTestId('ai-startup-status')).toContainText(
      mode === 'hold' ? 'Loading AI settings' : 'Saved AI settings could not be loaded'
    );
    await faultControl(electronApp, 'restore');
    if (mode === 'reject') await page.getByRole('button', { name: 'Retry AI settings' }).click();
    await expect(page.getByTestId('ai-startup-status')).toHaveCount(0);
    await page.evaluate(
      (id) =>
        window
          .__test!.getCanvasStore()
          .openInFocusedPanel('page', id, 'Persisted startup notebook'),
      notebookId
    );
    if (mode === 'reject') await page.getByRole('button', { name: 'Retry notebooks' }).click();
    await expect(page.getByText('Saved notebook startup content', { exact: true })).toBeVisible();
    const state = await page.evaluate(() => {
      const notebook = window.__test!.getPageStore();
      return { initialized: notebook.initialized, error: notebook.listError };
    });
    expect(state).toEqual({ initialized: true, error: null });
    expect(errors).toEqual([]);
  });
}

test('a real Electron renderer without preload shows recovery instead of a mock shell', async ({
  electronApp,
}) => {
  const original = await electronApp.firstWindow();
  await expect.poll(() => shellState(original)).toMatchObject({ shellReady: true });
  const newWindow = electronApp.waitForEvent('window');
  await electronApp.evaluate(async ({ BrowserWindow }) => {
    const product = BrowserWindow.getAllWindows()[0];
    const faultWindow = new BrowserWindow({
      show: false,
      webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false },
    });
    await faultWindow.loadURL(product.webContents.getURL());
  });
  const page = await newWindow;
  await expect(page.getByTestId('startup-surface')).toHaveAttribute(
    'data-startup-stage',
    'platform'
  );
  await expect(page.getByRole('alert')).toContainText("It couldn't connect to the desktop app.");
  await expect(page.getByRole('button', { name: 'Reload', exact: true })).toBeVisible();
  await expect(page.getByTestId('files-button')).toHaveCount(0);
  expect(await page.evaluate(() => 'electronAPI' in window)).toBe(false);
});

test('listener module failure remains visible before App mounts', async ({ electronApp }) => {
  const page = await electronApp.firstWindow();
  await expect.poll(() => shellState(page)).toMatchObject({ shellReady: true });
  let rejected = 0;
  await page.route('**/dirty-reporter-*.js', async (route) => {
    rejected += 1;
    await route.abort();
  });
  await page.reload();
  await expect(page.getByRole('alert')).toContainText("DNAForge couldn't start");
  await expect(page.getByTestId('startup-surface')).toHaveAttribute(
    'data-startup-stage',
    'listeners'
  );
  expect(rejected).toBeGreaterThan(0);
  expect(await shellState(page)).toMatchObject({ shellReady: false });
  await page.unroute('**/dirty-reporter-*.js');
  await page.getByRole('button', { name: 'Reload', exact: true }).click();
  await navigateFixture(page);
});

test('an empty native profile exposes usable Files controls', async ({
  noWorkspaceElectronApp,
}) => {
  const page = await noWorkspaceElectronApp.firstWindow();
  await openFiles(page);
  await expect(page.getByTestId('files-sidebar')).toHaveAttribute('aria-hidden', 'false');
  await expect
    .poll(() => page.evaluate(() => window.electronAPI.startup.getState()))
    .toMatchObject({ shellReady: true });
  await expect(page.getByTestId('startup-surface')).toHaveCount(0);
});
