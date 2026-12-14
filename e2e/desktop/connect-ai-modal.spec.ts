import { test, expect } from './scenario-fixtures';
import { expandAIPanel } from './fixtures';

test.describe('Connect-AI modal — provider-first connect (no Settings detour)', () => {
  test('the connect button opens the modal in place; Settings never mounts', async ({
    desktopPage,
  }) => {
    await expandAIPanel(desktopPage);

    await desktopPage.evaluate(() => {
      const store = (
        window as unknown as {
          __aiSettingsStore?: { setState: (partial: Record<string, unknown>) => void };
        }
      ).__aiSettingsStore;
      if (!store) throw new Error('window.__aiSettingsStore not exposed (dev/test build only)');
      store.setState({
        provider: 'openai',
        model: 'gpt-4o',
        agentTransport: null,
        assistantRoute: { kind: 'provider', provider: 'openai', model: 'gpt-4o' },
        isConfigured: false,
        keyringError: null,
        providerStatuses: {
          anthropic: { isConfigured: false },
          openai: { isConfigured: false },
          google: { isConfigured: false },
          xai: { isConfigured: false },
          deepseek: { isConfigured: false },
        },
      });
    });

    const composer = desktopPage.locator('[data-testid="chat-composer"]');
    await expect(composer).toBeVisible();

    await desktopPage.locator('[data-testid="chat-direct-api-key-warning"]').click();
    const modal = desktopPage.locator('[data-testid="connect-ai-modal"]');
    await expect(modal).toBeVisible();

    await expect(
      desktopPage.locator('[data-testid="connect-ai-cli-claude-agent-sdk"]')
    ).toBeVisible();
    await expect(desktopPage.locator('[data-testid="connect-ai-provider-openai"]')).toBeVisible();
    await expect(
      desktopPage.locator('[data-testid="connect-ai-provider-anthropic"]')
    ).toBeVisible();

    await expect(desktopPage.locator('[data-testid="settings-panel"]')).toHaveCount(0);

    await desktopPage.locator('[data-testid="connect-ai-provider-openai"]').click();
    await expect(desktopPage.locator('[data-testid="connect-ai-key-input"]')).toBeVisible();
    await expect(desktopPage.locator('[data-testid="settings-panel"]')).toHaveCount(0);
  });

  test('the hosted lane stays visible but disabled while serving is unavailable', async ({
    desktopPage,
  }) => {
    await expandAIPanel(desktopPage);

    await desktopPage.evaluate(() => {
      const store = (
        window as unknown as {
          __aiSettingsStore?: { setState: (partial: Record<string, unknown>) => void };
        }
      ).__aiSettingsStore;
      if (!store) throw new Error('window.__aiSettingsStore not exposed (dev/test build only)');
      store.setState({
        provider: 'openai',
        model: 'gpt-4o',
        agentTransport: null,
        assistantRoute: { kind: 'provider', provider: 'openai', model: 'gpt-4o' },
        isConfigured: false,
        keyringError: null,
        providerStatuses: {
          anthropic: { isConfigured: false },
          openai: { isConfigured: false },
          google: { isConfigured: false },
          xai: { isConfigured: false },
          deepseek: { isConfigured: false },
        },
      });
    });

    await desktopPage.locator('[data-testid="chat-direct-api-key-warning"]').click();
    await expect(desktopPage.locator('[data-testid="connect-ai-modal"]')).toBeVisible();

    const hostedSection = desktopPage.locator('[data-testid="connect-ai-hosted-section"]');
    await expect(hostedSection).toBeVisible();
    const hostedAuto = desktopPage.locator(
      '[data-testid="connect-ai-hosted-dnaforge-hosted-auto"]'
    );
    const hostedDeep = desktopPage.locator(
      '[data-testid="connect-ai-hosted-dnaforge-hosted-deep"]'
    );
    await expect(hostedAuto).toBeDisabled();
    await expect(hostedDeep).toBeDisabled();
    await expect(hostedAuto).toContainText('Desktop bridge unavailable');
    await expect(hostedDeep).toContainText('Desktop bridge unavailable');
    await expect(desktopPage.locator('[data-testid="connect-ai-hosted-signin-hint"]')).toHaveCount(
      0
    );

    await expect(
      desktopPage.locator('[data-testid="connect-ai-cli-claude-agent-sdk"]')
    ).toBeVisible();
    await expect(
      desktopPage.locator('[data-testid="connect-ai-provider-anthropic"]')
    ).toBeVisible();
    await expect(desktopPage.locator('[data-testid="connect-ai-provider-openai"]')).toBeVisible();
  });
});
