import type { Page } from '@playwright/test';

export const credentialRecordingPolicy = {
  trace: 'off',
  video: 'off',
  screenshot: 'off',
} as const;

export async function seedAIProviderCredential(
  page: Page,
  provider: string,
  apiKey: string
): Promise<void> {
  try {
    await page.context().tracing.stop();
    await page.evaluate(
      async ({ provider, apiKey }) => {
        const store = (
          window as unknown as {
            __aiSettingsStore: {
              getState: () => { setApiKey: (provider: string, key: string) => Promise<void> };
            };
          }
        ).__aiSettingsStore;
        await store.getState().setApiKey(provider, apiKey);
      },
      { provider, apiKey }
    );
  } catch {
    throw new Error('Could not configure the test provider credential.');
  }
}
