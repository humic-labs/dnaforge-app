import type { Page } from 'playwright';
import { expect } from '../electron-fixtures';
import type { DesktopTestWindow } from '../../helpers/desktop-test-window';
import { relayMainProviderRequestsToRenderer } from './main-provider-relay';

export { createTextSSE } from '../../helpers/mock-message-stream.mjs';

export async function applyProviderConfig(page: Page, openChat = false): Promise<void> {
  await relayMainProviderRequestsToRenderer(page);
  await page.evaluate((openChat) => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const aiSettingsStore = (window as unknown as DesktopTestWindow).__aiSettingsStore;
    aiSettingsStore?.setState({
      assistantRoute: {
        kind: 'provider',
        provider: 'anthropic',
        model: 'claude-sonnet-4-20250514',
      },
      provider: 'anthropic',
      model: 'claude-sonnet-4-20250514',
      agentTransport: null,
      isConfigured: true,
      providerStatuses: {
        anthropic: { isConfigured: true, keySource: 'keyring' },
        openai: { isConfigured: false, keySource: 'none' },
        google: { isConfigured: false, keySource: 'none' },
        xai: { isConfigured: false, keySource: 'none' },
        deepseek: { isConfigured: false, keySource: 'none' },
      },
      getApiKey: async () => 'sk-ant-test-key',
    });
    if (openChat) (window as unknown as DesktopTestWindow).__test?.openChatTab();
  }, openChat);
}

export async function setupAIChat(page: Page): Promise<void> {
  await applyProviderConfig(page, true);
  await expect(page.locator('[data-testid="ai-input"]')).toBeEditable({ timeout: 30000 });
}
