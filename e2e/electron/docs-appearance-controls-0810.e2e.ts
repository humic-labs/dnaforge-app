// @electron-lane linux
import type { ElectronApplication, Page } from '@playwright/test';
import { basename } from 'node:path';
import { expect, fileTreeItemByName, selectSettingsSection } from './electron-fixtures';
import {
  test,
  workflowConsent,
  workflowRows,
  type WorkflowCollector,
} from './helpers/native-workflow-telemetry';
import { withElectronMainContextRetry } from './custom-reference-import/native-open-dialog';
import { refuseNativePreferenceWrites } from './helpers/administration-storage-fault';

const nativeZoomFactor = (app: ElectronApplication, page: Page) =>
  withElectronMainContextRetry(async () => {
    const native = await app.browserWindow(page);
    try {
      return await native.evaluate((window) => window.webContents.getZoomFactor());
    } finally {
      await native.dispose();
    }
  });

function attachNativeSettingsOnFailure(page: Page, name: string) {
  return async (error: unknown): Promise<never> => {
    await test.info().attach(name, {
      body: JSON.stringify(
        await page.evaluate(() =>
          window.electronAPI.administration.execute({ operation: { kind: 'inspect-settings' } })
        )
      ),
      contentType: 'application/json',
    });
    throw error;
  };
}

test('Appearance lets macOS users choose fragment colors, display scale, and WebGL preference', async ({
  page,
  electronApp,
  relaunchElectron,
}) => {
  await selectSettingsSection(page, 'appearance');
  const section = page.getByTestId('settings-section-appearance');
  await expect(section).toBeVisible();

  const colorPicker = section.getByTestId('assembly-color-scheme-picker');
  for (const name of [
    'tailwind',
    'radix',
    'carbon',
    'category10',
    'observable',
    'material',
    'okabeIto',
  ]) {
    await expect(colorPicker.getByTestId(`assembly-color-scheme-${name}`)).toBeVisible();
  }
  await colorPicker.getByTestId('assembly-color-scheme-carbon').click();
  await expect(colorPicker.getByTestId('assembly-color-scheme-carbon')).toHaveAttribute(
    'aria-pressed',
    'true'
  );

  const scale = section.getByTestId('display-scale-select');
  await scale.click();
  const scaleMenu = page.getByTestId('display-scale-select-menu');
  await expect(scaleMenu.getByRole('option')).toHaveText(['100%', '125%', '150%', '175%', '200%']);
  await scaleMenu.getByRole('option', { name: '125%' }).click();
  await expect(scale).toHaveAttribute('data-value', '1.25');

  const webgl = section.getByTestId('webgl-performance-preference-select');
  await webgl.click();
  const webglMenu = page.getByTestId('webgl-performance-preference-select-menu');
  await expect(webglMenu.getByRole('option')).toHaveText(['Auto', 'Quality', 'Stability']);
  await webglMenu.getByRole('option', { name: 'Stability' }).click();
  await expect(webgl).toHaveAttribute('data-value', 'stability');

  await expect(section).toContainText('Reduced Motion');
  await expect(section.getByRole('switch')).toBeDisabled();
  await expect(page.getByTestId('appearance-display-status')).toHaveCount(0);
  await expect(page.getByTestId('appearance-webgl-status')).toHaveCount(0);
  expect(await nativeZoomFactor(electronApp, page)).toBeCloseTo(1.25, 6);
  expect(
    await page.evaluate(
      () =>
        JSON.parse(localStorage.getItem('waypoint-assembly-color-scheme')!).state
          .assemblyColorScheme
    )
  ).toBe('carbon');
  expect(
    await page.evaluate(() =>
      window.electronAPI.db.select<Array<{ key: string; value: string }>>(
        "SELECT key, value FROM settings WHERE key IN ('display_zoom', 'sequence_webgl_performance_preference') ORDER BY key"
      )
    )
  ).toEqual([
    { key: 'display_zoom', value: '1.25' },
    { key: 'sequence_webgl_performance_preference', value: 'stability' },
  ]);
  const app = await relaunchElectron(undefined, 'app');
  const reopened = await app.firstWindow();
  await selectSettingsSection(reopened, 'appearance');
  await expect(reopened.getByTestId('assembly-color-scheme-carbon')).toHaveAttribute(
    'aria-pressed',
    'true'
  );
  await expect(reopened.getByTestId('display-scale-select')).toHaveAttribute('data-value', '1.25');
  await expect(reopened.getByTestId('webgl-performance-preference-select')).toHaveAttribute(
    'data-value',
    'stability'
  );
  expect(await nativeZoomFactor(app, reopened)).toBeCloseTo(1.25, 6);
});

test('Appearance switches Light to Dark, keeps Dark after restart, and returns to Light', async ({
  page,
  relaunchElectron,
}) => {
  await selectSettingsSection(page, 'appearance');
  const section = page.getByTestId('settings-section-appearance');
  const light = section.getByTestId('theme-toggle-light');
  const dark = section.getByTestId('theme-toggle-dark');

  await light.click();
  await expect(light).toHaveClass(/bg-bg/u);
  await expect(page.locator('html')).not.toHaveClass(/dark/u);
  await dark.click();
  await expect(dark).toHaveClass(/bg-bg/u);
  await expect(page.locator('html')).toHaveClass(/dark/u);
  expect(await page.evaluate(() => localStorage.getItem('waypoint-theme-mode'))).toBe('dark');

  const reopened = await relaunchElectron();
  await selectSettingsSection(reopened, 'appearance');
  const reopenedSection = reopened.getByTestId('settings-section-appearance');
  await expect(reopenedSection.getByTestId('theme-toggle-dark')).toHaveClass(/bg-bg/u);
  await expect(reopened.locator('html')).toHaveClass(/dark/u);
  await reopenedSection.getByTestId('theme-toggle-light').click();
  await expect(reopenedSection.getByTestId('theme-toggle-light')).toHaveClass(/bg-bg/u);
  await expect(reopened.locator('html')).not.toHaveClass(/dark/u);
});

test('native display readback stays truthful through failed storage, remount, Retry and restart', async ({
  page,
  electronApp,
  relaunchElectron,
  userDataProfile,
}) => {
  const saved = () =>
    page.evaluate(() =>
      window.electronAPI.db.select<Array<{ value: string }>>(
        "SELECT value FROM settings WHERE key = 'display_zoom'"
      )
    );
  await seedAppearance(page, 'display_zoom', '1');
  await selectSettingsSection(page, 'appearance');
  await expect(page.getByTestId('display-scale-select')).toHaveAttribute('data-value', '1');
  await expect(page.getByTestId('appearance-display-status')).toHaveCount(0);
  const restoreNativeWrites = await refuseNativePreferenceWrites(
    electronApp,
    userDataProfile.path,
    ['displayZoom']
  );
  try {
    await page.getByTestId('display-scale-select').click();
    await page
      .getByTestId('display-scale-select-menu')
      .getByRole('option', { name: '125%' })
      .click();
    await expect(page.getByTestId('appearance-display-status')).toContainText('Could not save');
    expect(await nativeZoomFactor(electronApp, page)).toBeCloseTo(1.25, 6);
    expect(await saved()).toEqual([{ value: '1' }]);
    await selectSettingsSection(page, 'editor');
    await selectSettingsSection(page, 'appearance');
    await expect(page.getByTestId('display-scale-select')).toHaveAttribute('data-value', '1.25');
    await expect(page.getByTestId('appearance-display-status')).toContainText('Could not save');
  } finally {
    restoreNativeWrites();
  }
  await page.getByRole('button', { name: 'Retry display' }).click();
  await expect(page.getByTestId('appearance-display-status'))
    .toHaveCount(0)
    .catch(attachNativeSettingsOnFailure(page, 'display-retry-native-settings'));
  await expect.poll(saved).toEqual([{ value: '1.25' }]);
  const app = await relaunchElectron(undefined, 'app');
  const reopened = await app.firstWindow();
  await selectSettingsSection(reopened, 'appearance');
  await expect(reopened.getByTestId('display-scale-select')).toHaveAttribute('data-value', '1.25');
  expect(await nativeZoomFactor(app, reopened)).toBeCloseTo(1.25, 6);
});

test('System theme follows native appearance while a fixed theme remains fixed', async ({
  page,
  electronApp,
}) => {
  await selectSettingsSection(page, 'appearance');
  try {
    await page.emulateMedia({ colorScheme: null });
    await page.getByTestId('theme-toggle-system').click();
    for (const source of ['light', 'dark'] as const) {
      await withElectronMainContextRetry(() =>
        electronApp.evaluate(({ nativeTheme }, value) => {
          nativeTheme.themeSource = value;
        }, source)
      );
      await expect
        .poll(() => page.evaluate(() => matchMedia('(prefers-color-scheme: dark)').matches))
        .toBe(source === 'dark');
      await expect
        .poll(() => page.locator('html').evaluate((node) => node.classList.contains('dark')))
        .toBe(source === 'dark');
    }
    await page.getByTestId('theme-toggle-light').click();
    await expect(page.locator('html')).not.toHaveClass(/dark/u);
    for (const source of ['light', 'dark'] as const) {
      await withElectronMainContextRetry(() =>
        electronApp.evaluate(({ nativeTheme }, value) => {
          nativeTheme.themeSource = value;
        }, source)
      );
      await expect
        .poll(() => page.evaluate(() => matchMedia('(prefers-color-scheme: dark)').matches))
        .toBe(source === 'dark');
      await expect(page.locator('html')).not.toHaveClass(/dark/u);
    }
    expect(await page.evaluate(() => localStorage.getItem('waypoint-theme-mode'))).toBe('light');
  } finally {
    await withElectronMainContextRetry(() =>
      electronApp.evaluate(({ nativeTheme }) => {
        nativeTheme.themeSource = 'system';
      })
    );
  }
});

test('real native storage refusal preserves the durable theme until deliberate Retry and restart', async ({
  page,
  electronApp,
  relaunchElectron,
  userDataProfile,
}) => {
  await selectSettingsSection(page, 'appearance');
  await page.getByTestId('theme-toggle-dark').click();
  await page.getByTestId('theme-toggle-light').click();
  await expect
    .poll(() => page.evaluate(() => localStorage.getItem('waypoint-theme-mode')))
    .toBe('light');
  await page.getByTestId('assembly-color-scheme-carbon').click();
  const storedPalette = () =>
    page.evaluate(
      () =>
        JSON.parse(localStorage.getItem('waypoint-assembly-color-scheme')!).state
          .assemblyColorScheme
    );
  await expect.poll(storedPalette).toBe('carbon');
  const restoreNativeWrites = await refuseNativePreferenceWrites(
    electronApp,
    userDataProfile.path,
    ['theme', 'assemblyColorScheme']
  );
  try {
    await page.getByTestId('theme-toggle-system').click();
    await expect(page.getByTestId('appearance-theme-status')).toContainText('Could not save');
    await expect(page.getByTestId('theme-toggle-system')).toHaveClass(/bg-bg/u);
    expect(await page.evaluate(() => localStorage.getItem('waypoint-theme-mode'))).toBe('light');
    await page.getByTestId('assembly-color-scheme-okabeIto').click();
    await expect(page.getByTestId('appearance-palette-status')).toContainText('Could not save');
    await expect(page.getByTestId('assembly-color-scheme-okabeIto')).toHaveAttribute(
      'aria-pressed',
      'true'
    );
    expect(await storedPalette()).toBe('carbon');
  } finally {
    restoreNativeWrites();
  }
  await selectSettingsSection(page, 'editor');
  await selectSettingsSection(page, 'appearance');
  await expect(page.getByTestId('appearance-theme-status')).toContainText('Could not save');
  await expect(page.getByTestId('appearance-palette-status')).toContainText('Could not save');
  await page.getByRole('button', { name: 'Retry palette' }).click();
  await expect
    .poll(storedPalette)
    .toBe('okabeIto')
    .catch(attachNativeSettingsOnFailure(page, 'palette-retry-native-settings'));
  await expect(page.getByTestId('appearance-palette-status')).toHaveCount(0);
  await page.getByRole('button', { name: 'Retry theme' }).click();
  await expect(page.getByTestId('appearance-theme-status')).toHaveCount(0);
  await expect
    .poll(() => page.evaluate(() => localStorage.getItem('waypoint-theme-mode')))
    .toBe('system');
  const reopened = await relaunchElectron();
  await selectSettingsSection(reopened, 'appearance');
  await expect(reopened.getByTestId('theme-toggle-system')).toHaveClass(/bg-bg/u);
  await expect(reopened.getByTestId('assembly-color-scheme-okabeIto')).toHaveAttribute(
    'aria-pressed',
    'true'
  );
  expect(
    await reopened.evaluate(
      () =>
        document.documentElement.classList.contains('dark') ===
        matchMedia('(prefers-color-scheme: dark)').matches
    )
  ).toBe(true);
});

async function chooseAppearance(
  page: Page,
  control: 'display-scale' | 'webgl-performance-preference',
  label: string
) {
  await page.getByTestId(`${control}-select`).click();
  await page
    .getByTestId(`${control}-select-menu`)
    .getByRole('option', { name: label, exact: true })
    .click();
}
const savedAppearance = (page: Page, key: string) =>
  page.evaluate(
    (key) =>
      window.electronAPI.db.select<Array<{ value: string }>>(
        'SELECT value FROM settings WHERE key = ?',
        [key]
      ),
    key
  );
const seedAppearance = (page: Page, key: string, value: string) =>
  page.evaluate(
    async ({ key, value }) => {
      const inspected = await window.electronAPI.administration.execute({
        operation: { kind: 'inspect-settings' },
      });
      if (inspected.kind !== 'settings')
        throw new Error('The native appearance owner is unavailable.');
      const patch =
        key === 'display_zoom'
          ? { displayZoom: Number(value) }
          : { webglPerformance: value as 'auto' | 'quality' | 'stability' };
      const saved = await window.electronAPI.administration.execute({
        operation: {
          kind: 'update-settings',
          expectedRevision: inspected.snapshot.revision,
          patch,
        },
      });
      if (saved.kind !== 'settings' || saved.snapshot.unsavedKeys.length)
        throw new Error('Native appearance fixture preparation failed.');
    },
    { key, value }
  );

async function holdAppearance(
  app: ElectronApplication,
  key: 'display_zoom' | 'sequence_webgl_performance_preference',
  mode: 'read' | 'native-ack' | 'write-ack'
) {
  await app.evaluate(
    ({ ipcMain, BrowserWindow }, { key, mode }) => {
      type Handler = (event: Electron.IpcMainInvokeEvent, ...args: unknown[]) => unknown;
      const handlers = (ipcMain as unknown as { _invokeHandlers: Map<string, Handler> })
        ._invokeHandlers;
      if (!(handlers instanceof Map)) throw new Error('Native invoke-handler seam unavailable');
      const channel = mode === 'native-ack' ? 'window:setZoomLevel' : 'administration:execute';
      const original = handlers.get(channel);
      if (!original) throw new Error(`Native preference handler unavailable: ${channel}`);
      let seen = false;
      let delivered = false;
      let failedLatest = false;
      let release!: () => void;
      const pending = new Promise<void>((resolve) => {
        release = resolve;
      });
      ipcMain.removeHandler(channel);
      ipcMain.handle(channel, async (event, ...args: unknown[]) => {
        const operation = (
          args[0] as { operation?: { kind?: string; patch?: Record<string, unknown> } }
        )?.operation;
        const field = key === 'display_zoom' ? 'displayZoom' : 'webglPerformance';
        const first =
          mode === 'native-ack'
            ? args[0] === 1.25
            : mode === 'read'
              ? operation?.kind === 'inspect-settings'
              : operation?.kind === 'update-settings' &&
                Object.prototype.hasOwnProperty.call(operation.patch ?? {}, field);
        if (mode === 'native-ack' && args[0] === 1.5 && !failedLatest) {
          failedLatest = true;
          const window = BrowserWindow.fromWebContents(event.sender);
          if (!window) throw new Error('Owned preference window unavailable');
          return {
            status: 'failed',
            factor: window.webContents.getZoomFactor(),
            reason: 'apply_failed',
          };
        }
        const result = await original(event, ...args);
        if (first && !seen) {
          seen = true;
          await pending;
          delivered = true;
          if (mode === 'write-ack')
            throw new Error('Synthetic old preference acknowledgment failure');
        }
        return result;
      });
      (globalThis as unknown as { appearanceGate: unknown }).appearanceGate = {
        state: () => ({ seen, delivered, failedLatest }),
        release,
        restore: () => {
          ipcMain.removeHandler(channel);
          ipcMain.handle(channel, original);
          release();
        },
      };
    },
    { key, mode }
  );
}
function appearanceGate(app: ElectronApplication, action: 'state' | 'release' | 'restore') {
  const evaluate = () =>
    app.evaluate((_electron, command) => {
      const gate = (
        globalThis as unknown as {
          appearanceGate: {
            state(): { seen: boolean; delivered: boolean; failedLatest: boolean };
            release(): void;
            restore(): void;
          };
        }
      ).appearanceGate;
      if (command !== 'state') gate[command]();
      return gate.state();
    }, action);
  if (action !== 'state') return evaluate();
  return withElectronMainContextRetry(() => {
    const process = app.process();
    if (process.exitCode !== null || process.signalCode !== null || process.killed)
      throw new Error('Owned appearance process exited before fixture state read');
    return evaluate();
  });
}

async function appearanceReadBarrier(page: Page, key: string) {
  await savedAppearance(page, key);
  await savedAppearance(page, key);
}
async function remountAppearance(page: Page) {
  await selectSettingsSection(page, 'editor');
  await selectSettingsSection(page, 'appearance');
}
async function observeWebglEvents(page: Page) {
  const install = () => {
    const observed = window as unknown as {
      f31WebglEvents?: Array<{ value: unknown; revision: unknown }>;
    };
    if (observed.f31WebglEvents) return;
    const events: Array<{ value: unknown; revision: unknown }> = [];
    observed.f31WebglEvents = events;
    window.addEventListener('dnaforge:webgl-performance-preference', (event) => {
      const detail = (event as CustomEvent<{ value: unknown; revision: unknown }>).detail;
      events.push({ value: detail.value, revision: detail.revision });
    });
  };
  await page.addInitScript(install);
  await page.evaluate(install);
}
async function assertNewestWebglEvent(page: Page, value: string) {
  const events = await page.evaluate(
    () =>
      (window as unknown as { f31WebglEvents: Array<{ value: unknown; revision: unknown }> })
        .f31WebglEvents
  );
  await test.info().attach('actual-webgl-preference-events', {
    body: JSON.stringify(events),
    contentType: 'application/json',
  });
  const accepted = events.findIndex((event) => event.value === value);
  expect(accepted).toBeGreaterThanOrEqual(0);
  expect(events.slice(accepted).every((event) => event.value === value)).toBe(true);
}
async function preferenceTerminal(
  collector: WorkflowCollector,
  after: number,
  category: string,
  outcome: string
) {
  const terminal = await collector.waitForAcceptedEvent(
    (event) =>
      event.event === 'workflow_action_observed' &&
      event.properties?.workflow === category &&
      event.properties?.outcome_kind === outcome &&
      ['result', 'error', 'cancel'].includes(String(event.properties?.action_phase)),
    { after, timeoutMs: 15_000 }
  );
  const rows = workflowRows(collector, after, category).filter(
    (event) => event.properties?.action_id === terminal.properties?.action_id
  );
  expect(rows.filter((event) => event.properties?.action_phase === 'start')).toHaveLength(1);
  expect(
    rows.filter((event) =>
      ['result', 'error', 'cancel'].includes(String(event.properties?.action_phase))
    )
  ).toHaveLength(1);
  return rows;
}

for (const category of ['display', 'webgl'] as const) {
  test(`native ${category} held initial snapshot cannot overwrite newer intent across Settings, viewer and restart`, async ({
    page,
    electronApp,
    relaunchElectron,
    workspace,
  }) => {
    const key = category === 'display' ? 'display_zoom' : 'sequence_webgl_performance_preference';
    const control = category === 'display' ? 'display-scale' : 'webgl-performance-preference';
    const previous = category === 'display' ? '1' : 'quality';
    const latest = category === 'display' ? '1.25' : 'stability';
    await seedAppearance(page, key, previous);
    if (category === 'webgl') await observeWebglEvents(page);
    await holdAppearance(electronApp, key, 'read');
    try {
      await page.reload();
      if (category === 'webgl') {
        await fileTreeItemByName(page, basename(workspace.gbFile)).dblclick();
        await expect(page.getByTestId('sequence-viewer-container')).toBeVisible();
      }
      await selectSettingsSection(page, 'appearance');
      await expect.poll(async () => (await appearanceGate(electronApp, 'state')).seen).toBe(true);
      await chooseAppearance(page, control, category === 'display' ? '125%' : 'Stability');
      await expect(page.getByTestId(`${control}-select`)).toHaveAttribute('data-value', latest);
      await expect.poll(() => savedAppearance(page, key)).toEqual([{ value: latest }]);
      await appearanceGate(electronApp, 'release');
      await expect
        .poll(async () => (await appearanceGate(electronApp, 'state')).delivered)
        .toBe(true);
      await appearanceReadBarrier(page, key);
      await remountAppearance(page);
      await expect(page.getByTestId(`${control}-select`)).toHaveAttribute('data-value', latest);
      expect(await savedAppearance(page, key)).toEqual([{ value: latest }]);
      if (category === 'display')
        expect(await nativeZoomFactor(electronApp, page)).toBeCloseTo(1.25, 6);
      else {
        await assertNewestWebglEvent(page, latest);
        await page.getByTestId('files-button').click();
        await expect(page.getByTestId('settings-panel')).toHaveCount(0);
        await expect(page.getByTestId('sequence-viewer-container')).toBeVisible();
        const projection = page.locator('[data-webgl-performance-preference]').first();
        await expect(projection).toHaveAttribute('data-webgl-performance-preference', latest);
        await expect(projection.locator('canvas')).toBeVisible();
        const tab = page.locator('[role="tab"][data-tab-type="sequence"]');
        await tab.hover();
        await tab.locator('[data-testid^="tab-close-"]').click();
        await expect(page.getByTestId('sequence-viewer-container')).toHaveCount(0);
        await fileTreeItemByName(page, basename(workspace.gbFile)).dblclick();
        await expect(projection).toHaveAttribute('data-webgl-performance-preference', latest);
      }
    } finally {
      await appearanceGate(electronApp, 'restore');
    }
    const app = await relaunchElectron(undefined, 'app');
    page = await app.firstWindow();
    await selectSettingsSection(page, 'appearance');
    await expect(page.getByTestId(`${control}-select`)).toHaveAttribute('data-value', latest);
    expect(await savedAppearance(page, key)).toEqual([{ value: latest }]);
    if (category === 'display') expect(await nativeZoomFactor(app, page)).toBeCloseTo(1.25, 6);
    await seedAppearance(page, key, previous);
    page = await relaunchElectron();
    await selectSettingsSection(page, 'appearance');
    await expect(page.getByTestId(`${control}-select`)).toHaveAttribute('data-value', previous);
  });
}

for (const mode of ['native-ack', 'write-ack'] as const) {
  test(`native display ${mode} settles old completion behind newer intent without rollback`, async ({
    page,
    electronApp,
    relaunchElectron,
  }) => {
    await seedAppearance(page, 'display_zoom', '1');
    await selectSettingsSection(page, 'appearance');
    await expect(page.getByTestId('display-scale-select')).toHaveAttribute('data-value', '1');
    await holdAppearance(electronApp, 'display_zoom', mode);
    try {
      await chooseAppearance(page, 'display-scale', '125%');
      await expect.poll(async () => (await appearanceGate(electronApp, 'state')).seen).toBe(true);
      expect(await nativeZoomFactor(electronApp, page)).toBeCloseTo(1.25, 6);
      await chooseAppearance(page, 'display-scale', '150%');
      await expect(page.getByTestId('display-scale-select')).toHaveAttribute('data-value', '1.5');
      await remountAppearance(page);
      await expect(page.getByTestId('display-scale-select')).toHaveAttribute('data-value', '1.5');
      await appearanceGate(electronApp, 'release');
      await expect
        .poll(async () => (await appearanceGate(electronApp, 'state')).delivered)
        .toBe(true);
      if (mode === 'native-ack') {
        await expect(page.getByTestId('appearance-display-status')).toContainText(
          'Could not confirm'
        );
        expect(await nativeZoomFactor(electronApp, page)).toBeCloseTo(1.25, 6);
        expect(await savedAppearance(page, 'display_zoom')).toEqual([{ value: '1' }]);
        await page.getByRole('button', { name: 'Retry display' }).click();
      }
      await expect(page.getByTestId('appearance-display-status')).toHaveCount(0);
      await expect.poll(() => savedAppearance(page, 'display_zoom')).toEqual([{ value: '1.5' }]);
      expect(await nativeZoomFactor(electronApp, page)).toBeCloseTo(1.5, 6);
    } finally {
      await appearanceGate(electronApp, 'restore');
    }
    const app = await relaunchElectron(undefined, 'app');
    const reopened = await app.firstWindow();
    await selectSettingsSection(reopened, 'appearance');
    await expect(reopened.getByTestId('display-scale-select')).toHaveAttribute('data-value', '1.5');
    expect(await savedAppearance(reopened, 'display_zoom')).toEqual([{ value: '1.5' }]);
    expect(await nativeZoomFactor(app, reopened)).toBeCloseTo(1.5, 6);
  });
}

test('native WebGL late save failure cannot roll back a newer viewer preference across remount and restart', async ({
  page,
  electronApp,
  relaunchElectron,
  workspace,
}) => {
  const key = 'sequence_webgl_performance_preference';
  await seedAppearance(page, key, 'auto');
  await fileTreeItemByName(page, basename(workspace.gbFile)).dblclick();
  const projection = page.locator('[data-webgl-performance-preference]').first();
  await expect(projection).toHaveAttribute('data-webgl-performance-preference', 'auto');
  await observeWebglEvents(page);
  await holdAppearance(electronApp, key, 'write-ack');
  try {
    await selectSettingsSection(page, 'appearance');
    await chooseAppearance(page, 'webgl-performance-preference', 'Quality');
    await expect.poll(async () => (await appearanceGate(electronApp, 'state')).seen).toBe(true);
    await chooseAppearance(page, 'webgl-performance-preference', 'Stability');
    await remountAppearance(page);
    await expect(page.getByTestId('webgl-performance-preference-select')).toHaveAttribute(
      'data-value',
      'stability'
    );
    await appearanceGate(electronApp, 'release');
    await expect.poll(() => savedAppearance(page, key)).toEqual([{ value: 'stability' }]);
    await expect(page.getByTestId('appearance-webgl-status')).toHaveCount(0);
    await assertNewestWebglEvent(page, 'stability');
    await page.getByTestId('files-button').click();
    await expect(page.getByTestId('settings-panel')).toHaveCount(0);
    await expect(page.getByTestId('sequence-viewer-container')).toBeVisible();
    await expect(projection).toHaveAttribute('data-webgl-performance-preference', 'stability');
    await expect(projection.locator('canvas')).toBeVisible();
    const tab = page.locator('[role="tab"][data-tab-type="sequence"]');
    await tab.hover();
    await tab.locator('[data-testid^="tab-close-"]').click();
    await expect(page.getByTestId('sequence-viewer-container')).toHaveCount(0);
    await fileTreeItemByName(page, basename(workspace.gbFile)).dblclick();
    await expect(projection).toHaveAttribute('data-webgl-performance-preference', 'stability');
  } finally {
    await appearanceGate(electronApp, 'restore');
  }
  page = await relaunchElectron();
  await selectSettingsSection(page, 'appearance');
  await expect(page.getByTestId('webgl-performance-preference-select')).toHaveAttribute(
    'data-value',
    'stability'
  );
  expect(await savedAppearance(page, key)).toEqual([{ value: 'stability' }]);
});

test('native preference wire distinguishes focus, menu, noop, keyboard changes and system following', async ({
  page,
  electronApp,
  workflowCollector,
}) => {
  await workflowConsent(page);
  await selectSettingsSection(page, 'appearance');
  let after = workflowCollector.cursor();
  await page.getByTestId('theme-toggle-dark').click();
  await preferenceTerminal(workflowCollector, after, 'appearance_theme', 'preference_persisted');
  after = workflowCollector.cursor();
  await page.getByTestId('theme-toggle-light').click();
  await preferenceTerminal(workflowCollector, after, 'appearance_theme', 'preference_persisted');
  after = workflowCollector.cursor();
  await page.getByTestId('display-scale-select').focus();
  await page.getByTestId('display-scale-select').click();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('switch')).toBeDisabled();
  await workflowCollector.expectNoEvent(
    (event) => String(event.properties?.workflow).startsWith('appearance_'),
    { after, quietMs: 750 }
  );
  await page.getByTestId('theme-toggle-light').click();
  await workflowCollector.waitForAcceptedEvent(
    (event) =>
      event.properties?.workflow === 'appearance_theme' &&
      event.properties?.outcome_kind === 'preference_noop',
    { after, timeoutMs: 15_000 }
  );
  expect(
    workflowRows(workflowCollector, after, 'appearance_theme').filter(
      (event) => event.properties?.action_phase === 'start'
    )
  ).toHaveLength(0);
  after = workflowCollector.cursor();
  await page.getByTestId('theme-toggle-dark').focus();
  await page.keyboard.press('Space');
  const accepted = await preferenceTerminal(
    workflowCollector,
    after,
    'appearance_theme',
    'preference_persisted'
  );
  expect(accepted.map((event) => event.properties?.outcome_kind)).toEqual([
    undefined,
    'preference_accepted',
    'preference_applied',
    'preference_persisted',
  ]);
  after = workflowCollector.cursor();
  await page.getByTestId('assembly-color-scheme-carbon').click();
  await preferenceTerminal(workflowCollector, after, 'appearance_palette', 'preference_persisted');
  after = workflowCollector.cursor();
  await page.getByTestId('theme-toggle-system').click();
  await preferenceTerminal(workflowCollector, after, 'appearance_theme', 'preference_persisted');
  after = workflowCollector.cursor();
  await page.emulateMedia({ colorScheme: null });
  try {
    await electronApp.evaluate(({ nativeTheme }) => {
      nativeTheme.themeSource = 'dark';
    });
    await expect(page.locator('html')).toHaveClass(/dark/u);
    await electronApp.evaluate(({ nativeTheme }) => {
      nativeTheme.themeSource = 'light';
    });
    await expect(page.locator('html')).not.toHaveClass(/dark/u);
    await workflowCollector.waitForAcceptedEvent(
      (event) =>
        event.properties?.workflow === 'appearance_theme' &&
        event.properties?.outcome_kind === 'preference_system_applied',
      { after, timeoutMs: 15_000 }
    );
    expect(
      workflowRows(workflowCollector, after, 'appearance_theme').filter(
        (event) => event.properties?.workflow_origin === 'direct'
      )
    ).toHaveLength(0);
  } finally {
    await electronApp.evaluate(({ nativeTheme }) => {
      nativeTheme.themeSource = 'system';
    });
  }
  const wire = JSON.stringify(
    workflowCollector
      .eventsSince(0)
      .filter((event) => String(event.properties?.workflow).startsWith('appearance_'))
  );
  for (const value of [
    'display_zoom',
    'sequence_webgl_performance_preference',
    'synthetic preference refusal',
  ])
    expect(wire).not.toContain(value);
});

test('native preference wire keeps real save failures, explicit recovery and restart distinct', async ({
  page,
  electronApp,
  relaunchElectron,
  workflowCollector,
  workspace,
  userDataProfile,
}) => {
  await workflowConsent(page);
  await seedAppearance(page, 'sequence_webgl_performance_preference', 'auto');
  await seedAppearance(page, 'display_zoom', '1');
  await fileTreeItemByName(page, basename(workspace.gbFile)).dblclick();
  const projection = page.locator('[data-webgl-performance-preference]').first();
  await expect(projection).toHaveAttribute('data-webgl-performance-preference', 'auto');
  await selectSettingsSection(page, 'appearance');
  let after = workflowCollector.cursor();
  const restoreDisplayWrites = await refuseNativePreferenceWrites(
    electronApp,
    userDataProfile.path,
    ['displayZoom']
  );
  try {
    await chooseAppearance(page, 'display-scale', '125%');
    const failed = await preferenceTerminal(
      workflowCollector,
      after,
      'appearance_display',
      'preference_unsaved'
    );
    expect(
      failed.filter((event) => event.properties?.outcome_kind === 'preference_persisted')
    ).toHaveLength(0);
    expect(await nativeZoomFactor(electronApp, page)).toBeCloseTo(1.25, 6);
  } finally {
    restoreDisplayWrites();
  }
  after = workflowCollector.cursor();
  await page.getByRole('button', { name: 'Retry display' }).click();
  await preferenceTerminal(
    workflowCollector,
    after,
    'appearance_display',
    'preference_recovered'
  ).catch(attachNativeSettingsOnFailure(page, 'wire-display-retry-native-settings'));
  after = workflowCollector.cursor();
  const restoreWebglWrites = await refuseNativePreferenceWrites(electronApp, userDataProfile.path, [
    'webglPerformance',
  ]);
  try {
    await chooseAppearance(page, 'webgl-performance-preference', 'Quality');
    await preferenceTerminal(workflowCollector, after, 'appearance_webgl', 'preference_unsaved');
    await expect(page.getByTestId('appearance-webgl-status')).toContainText('Could not save');
    await expect(projection).toHaveAttribute('data-webgl-performance-preference', 'quality');
    expect(await savedAppearance(page, 'sequence_webgl_performance_preference')).toEqual([
      { value: 'auto' },
    ]);
    await remountAppearance(page);
    await expect(page.getByTestId('webgl-performance-preference-select')).toHaveAttribute(
      'data-value',
      'quality'
    );
  } finally {
    restoreWebglWrites();
  }
  after = workflowCollector.cursor();
  await page.getByRole('button', { name: 'Retry webgl' }).click();
  await preferenceTerminal(workflowCollector, after, 'appearance_webgl', 'preference_recovered');
  await expect
    .poll(() => savedAppearance(page, 'sequence_webgl_performance_preference'))
    .toEqual([{ value: 'quality' }]);
  after = workflowCollector.cursor();
  page = await relaunchElectron();
  await workflowConsent(page);
  await selectSettingsSection(page, 'appearance');
  await preferenceTerminal(workflowCollector, after, 'appearance_display', 'preference_restored');
  await preferenceTerminal(workflowCollector, after, 'appearance_webgl', 'preference_restored');
  await workflowConsent(page, false);
  after = workflowCollector.cursor();
  await chooseAppearance(page, 'display-scale', '150%');
  await expect.poll(() => savedAppearance(page, 'display_zoom')).toEqual([{ value: '1.5' }]);
  await workflowCollector.expectNoEvent(
    (event) => String(event.properties?.workflow).startsWith('appearance_'),
    { after, quietMs: 750 }
  );
  const wire = JSON.stringify(
    workflowCollector
      .eventsSince(0)
      .filter((event) => String(event.properties?.workflow).startsWith('appearance_'))
  );
  for (const value of [
    'display_zoom',
    'sequence_webgl_performance_preference',
    'synthetic preference refusal',
  ])
    expect(wire).not.toContain(value);
});

test.describe('production appearance startup verification', () => {
  test.use({ startupMode: 'production-empty', sidecarOwnership: 'electron' });

  test('production restart restores native state before fresh eligible verification without a new preference selection', async ({
    page,
    relaunchElectron,
    workspace,
    workflowCollector,
  }) => {
    await workflowConsent(page);
    await page.evaluate(
      async (root) =>
        (
          window as unknown as { __test: { mountFolderInPlace(path: string): Promise<void> } }
        ).__test.mountFolderInPlace(root),
      workspace.dir
    );
    await fileTreeItemByName(page, basename(workspace.gbFile)).dblclick();
    await expect(page.getByTestId('sequence-viewer-container')).toBeVisible();
    await selectSettingsSection(page, 'appearance');
    let after = workflowCollector.cursor();
    await page.getByTestId('theme-toggle-dark').click();
    await preferenceTerminal(workflowCollector, after, 'appearance_theme', 'preference_persisted');
    after = workflowCollector.cursor();
    await page.getByTestId('assembly-color-scheme-carbon').click();
    await preferenceTerminal(
      workflowCollector,
      after,
      'appearance_palette',
      'preference_persisted'
    );
    after = workflowCollector.cursor();
    await chooseAppearance(page, 'display-scale', '125%');
    await preferenceTerminal(
      workflowCollector,
      after,
      'appearance_display',
      'preference_persisted'
    );
    after = workflowCollector.cursor();
    await chooseAppearance(page, 'webgl-performance-preference', 'Stability');
    await preferenceTerminal(workflowCollector, after, 'appearance_webgl', 'preference_persisted');
    await page.getByTestId('files-button').click();
    await expect(page.getByTestId('settings-panel')).toHaveCount(0);
    await expect(page.locator('[data-webgl-performance-preference]').first()).toHaveAttribute(
      'data-webgl-performance-preference',
      'stability'
    );
    const previousRendererSession = await page.evaluate(() =>
      sessionStorage.getItem('dnaforge_telemetry_app_session_id')
    );
    after = workflowCollector.cursor();
    const app = await relaunchElectron(undefined, 'app');
    page = await app.firstWindow();
    await expect(page.getByTestId('files-button')).toBeVisible();
    expect(await app.evaluate(() => process.argv.includes('--e2e'))).toBe(false);
    await expect.poll(() => nativeZoomFactor(app, page)).toBeCloseTo(1.25, 6);
    await expect(page.locator('[data-webgl-performance-preference]').first()).toHaveAttribute(
      'data-webgl-performance-preference',
      'stability'
    );
    const actual = {
      rendererSession: await page.evaluate(() =>
        sessionStorage.getItem('dnaforge_telemetry_app_session_id')
      ),
      nativeFactor: await nativeZoomFactor(app, page),
      display: await savedAppearance(page, 'display_zoom'),
      webgl: await savedAppearance(page, 'sequence_webgl_performance_preference'),
      consent: await savedAppearance(page, 'analytics_consent'),
      dark: await page.locator('html').evaluate((node) => node.classList.contains('dark')),
      palette: await page.evaluate(() =>
        JSON.parse(localStorage.getItem('waypoint-assembly-color-scheme') ?? 'null')
      ),
    };
    await test.info().attach('actual-production-startup-state', {
      body: JSON.stringify(actual),
      contentType: 'application/json',
    });
    expect(actual.rendererSession).toMatch(/^[a-f0-9-]{36}$/u);
    expect(actual.rendererSession).not.toBe(previousRendererSession);
    expect(actual.nativeFactor).toBeCloseTo(1.25, 6);
    expect(actual.display).toEqual([{ value: '1.25' }]);
    expect(actual.webgl).toEqual([{ value: 'stability' }]);
    expect(actual.consent).toEqual([{ value: 'true' }]);
    expect(actual.dark).toBe(true);
    expect(actual.palette.state.assemblyColorScheme).toBe('carbon');
    await expect(page.getByTestId('settings-panel')).toHaveCount(0);
    await workflowConsent(page);
    await workflowCollector.waitForAcceptedEvent(
      (event) =>
        event.event === 'screen_viewed' &&
        event.properties?.source_surface === 'startup' &&
        event.properties?.app_session_id === actual.rendererSession,
      { after, timeoutMs: 15_000 }
    );
    after = workflowCollector.cursor();
    await selectSettingsSection(page, 'appearance');
    for (const category of ['appearance_palette', 'appearance_display', 'appearance_webgl']) {
      const restored = await preferenceTerminal(
        workflowCollector,
        after,
        category,
        'preference_restored'
      );
      expect(
        restored.every(
          (row) =>
            row.properties?.workflow_origin === 'projection' &&
            row.properties?.app_session_id === actual.rendererSession
        )
      ).toBe(true);
    }
    await expect(page.getByTestId('assembly-color-scheme-carbon')).toHaveAttribute(
      'aria-pressed',
      'true'
    );
    await expect(page.getByTestId('display-scale-select')).toHaveAttribute('data-value', '1.25');
    await expect(page.getByTestId('webgl-performance-preference-select')).toHaveAttribute(
      'data-value',
      'stability'
    );
  });
});
