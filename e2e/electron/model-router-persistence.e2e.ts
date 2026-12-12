// @electron-lane linux

import { test, expect } from './electron-fixtures';

const ROUTER_MODEL = 'router/research';

type ModelRoute = { kind: 'provider'; provider: 'openai'; model: string };
type ModelSettingsWindow = {
  __aiSettingsStore: {
    getState: () => {
      setAssistantRoute: (route: ModelRoute) => Promise<void>;
    };
    setState: (state: Record<string, unknown>) => void;
  };
  electronAPI: {
    db: {
      select: <T>(sql: string, params: unknown[]) => Promise<T>;
    };
  };
};

test('manual router selection survives model discovery and renderer reload', async ({
  page,
  electronApp,
}, testInfo) => {
  const pageErrors: string[] = [];
  page.on('pageerror', (error) => pageErrors.push(error.message));
  await electronApp.evaluate(({ ipcMain }) => {
    ipcMain.removeHandler('keyring:hasPassword');
    ipcMain.handle('keyring:hasPassword', (_event, _service, name) => name === 'openai_api_key');
    ipcMain.removeHandler('keyring:getPassword');
    ipcMain.handle('keyring:getPassword', (_event, _service, name) =>
      name === 'openai_api_key' ? 'model-picker-fixture-credential' : null
    );
  });
  let discoveryReady = false;
  let successfulDiscoveries = 0;
  await page.route('https://api.openai.com/v1/models', async (route) => {
    if (!discoveryReady) {
      await route.fulfill({ status: 503, contentType: 'application/json', body: '{}' });
      return;
    }
    successfulDiscoveries += 1;
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ data: [{ id: 'gpt-4o' }, { id: 'gpt-4o-mini' }] }),
    });
  });
  await page.evaluate(async () => {
    const app = window as unknown as ModelSettingsWindow;
    app.__aiSettingsStore.setState({
      providerStatuses: {
        anthropic: { isConfigured: false, keySource: 'none' },
        openai: { isConfigured: true, keySource: 'keyring' },
        google: { isConfigured: false, keySource: 'none' },
        xai: { isConfigured: false, keySource: 'none' },
        deepseek: { isConfigured: false, keySource: 'none' },
      },
      providerModels: {
        openai: { models: [], fetchStatus: 'idle', fetchError: null },
      },
    });
    await app.__aiSettingsStore.getState().setAssistantRoute({
      kind: 'provider',
      provider: 'openai',
      model: 'gpt-4o',
    });
  });
  await page.getByTestId('ai-tools-button').click();
  const modelInput = page.getByTestId('chat-model-version-input');
  await expect(modelInput).toBeEditable();
  await modelInput.fill(ROUTER_MODEL);
  await modelInput.press('Enter');
  const savedRoute = () =>
    page.evaluate(async () => {
      const app = window as unknown as ModelSettingsWindow;
      const rows = await app.electronAPI.db.select<Array<{ value: string }>>(
        'SELECT value FROM settings WHERE key = ?',
        ['ai_assistant_route']
      );
      return rows[0] ? JSON.parse(rows[0].value) : null;
    });
  const expectedRoute = {
    version: 1,
    selection: { kind: 'provider', provider: 'openai', model: ROUTER_MODEL },
  };
  await expect.poll(savedRoute).toEqual(expectedRoute);
  await testInfo.attach('manual-router-before-discovery', {
    body: await page.screenshot(),
    contentType: 'image/png',
  });
  discoveryReady = true;
  await page.getByTestId('settings-button').click();
  await page.getByTestId('settings-nav-ai').click();
  await page.getByRole('tab', { name: /Direct API/ }).click();
  await expect.poll(() => successfulDiscoveries).toBeGreaterThan(0);
  const settingsModel = page.getByTestId('model-input');
  await expect(settingsModel).toHaveAttribute('data-value', ROUTER_MODEL);
  await expect(settingsModel).toHaveText(ROUTER_MODEL);
  await expect.poll(savedRoute).toEqual(expectedRoute);
  await page.getByTestId('ai-tools-button').click();
  await expect(page.getByTestId('chat-model-version-select')).toHaveAttribute(
    'data-value',
    ROUTER_MODEL
  );
  await testInfo.attach('manual-router-after-discovery', {
    body: await page.screenshot(),
    contentType: 'image/png',
  });
  await page.reload();
  await expect(page.getByTestId('ai-tools-button')).toBeVisible();
  await page.keyboard.press('ControlOrMeta+/');
  await expect(page.getByTestId('chat-model-version-select')).toHaveAttribute(
    'data-value',
    ROUTER_MODEL
  );
  await expect.poll(savedRoute).toEqual(expectedRoute);
  await expect(page.getByTestId('ai-error')).toHaveCount(0);
  expect(pageErrors).toEqual([]);
  await testInfo.attach('manual-router-retained-state', {
    body: JSON.stringify(await savedRoute()),
    contentType: 'application/json',
  });
  await testInfo.attach('manual-router-after-reload', {
    body: await page.screenshot(),
    contentType: 'image/png',
  });
});
