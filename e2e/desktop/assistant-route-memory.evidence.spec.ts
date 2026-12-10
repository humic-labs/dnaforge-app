import { expect, test } from './scenario-fixtures';
import { expandAIPanel } from './fixtures';

test('@evidence an explicit picker choice outranks a recomputed registry default', async ({
  desktopPage,
}) => {
  await expandAIPanel(desktopPage);

  await desktopPage.evaluate(() => {
    const store = (
      window as unknown as {
        __aiSettingsStore?: {
          setState: (partial: Record<string, unknown>) => void;
        };
      }
    ).__aiSettingsStore;
    if (!store) throw new Error('window.__aiSettingsStore not exposed (dev/test build only)');

    store.setState({
      assistantRoute: null,
      agentTransport: null,
      agentDetection: {
        codex: {
          cli: 'installed',
          path: '/fixture/bin/codex',
          auth: 'authenticated',
          defaultModel: 'gpt-5.5',
          authMode: 'chatgpt',
          authFilePresent: true,
        },
        claudeCode: {
          cli: 'installed',
          path: '/fixture/bin/claude',
          auth: 'authenticated',
          defaultModel: 'claude-fable-5[1m]',
          keychainEntryPresent: true,
          credentialsFilePresent: null,
        },
      },
      agentDetectError: null,
    });
  });

  const picker = desktopPage.getByTestId('model-selector-button');
  await expect(picker).toHaveAttribute('aria-label', 'Run with: Codex CLI');

  await picker.click();
  await desktopPage.getByTestId('chat-assistant-route-option-direct-api').click();
  await expect(picker).toHaveAttribute('aria-label', 'Run with: Direct API');

  const explicitRoute = await desktopPage.evaluate(() => {
    const store = (
      window as unknown as {
        __aiSettingsStore?: { getState: () => { assistantRoute: unknown } };
      }
    ).__aiSettingsStore;
    if (!store) throw new Error('window.__aiSettingsStore not exposed (dev/test build only)');
    return store.getState().assistantRoute;
  });
  expect(explicitRoute).toEqual({
    kind: 'provider',
    provider: 'anthropic',
    model: 'claude-sonnet-4-6',
  });

  await desktopPage.evaluate(() => {
    const store = (
      window as unknown as {
        __aiSettingsStore?: {
          setState: (partial: Record<string, unknown>) => void;
        };
      }
    ).__aiSettingsStore;
    if (!store) throw new Error('window.__aiSettingsStore not exposed (dev/test build only)');
    store.setState({
      agentDetection: {
        codex: {
          cli: 'missing',
          path: null,
          auth: 'unauthenticated',
          defaultModel: null,
          authMode: 'unknown',
          authFilePresent: false,
        },
        claudeCode: {
          cli: 'installed',
          path: '/fixture/bin/claude',
          auth: 'authenticated',
          defaultModel: 'claude-fable-5[1m]',
          keychainEntryPresent: true,
          credentialsFilePresent: null,
        },
      },
    });
  });

  await expect(picker).toHaveAttribute('aria-label', 'Run with: Direct API');
  await expect(desktopPage.getByTestId('ai-error')).toHaveCount(0);
});

test('@evidence an unresolved first-run route cannot send', async ({ desktopPage }) => {
  await expandAIPanel(desktopPage);

  await desktopPage.evaluate(() => {
    const store = (
      window as unknown as {
        __aiSettingsStore?: {
          setState: (partial: Record<string, unknown>) => void;
        };
      }
    ).__aiSettingsStore;
    if (!store) throw new Error('window.__aiSettingsStore not exposed (dev/test build only)');
    store.setState({
      assistantRoute: null,
      agentTransport: null,
      agentDetection: null,
      agentDetectError: null,
    });
  });

  const composer = desktopPage.getByRole('textbox', { name: 'Ask AI anything...' });
  await composer.fill('do not dispatch while the route is unresolved');
  await expect(desktopPage.getByTestId('chat-route-checking-status')).toBeVisible();
  await expect(desktopPage.getByTestId('chat-send-button')).toBeDisabled();
  await composer.press('Enter');
  await expect(desktopPage.getByTestId('user-message')).toHaveCount(0);
  await expect(composer).toHaveValue('do not dispatch while the route is unresolved');
  await expect(desktopPage.getByTestId('ai-error')).toHaveCount(0);
});
