import { expect, test } from './base-fixtures';
import { credentialRecordingPolicy, seedAIProviderCredential } from './helpers/credential-setup';

test.use(credentialRecordingPolicy);

test('credential setup stores a synthetic key without putting it in an input', async ({
  desktopPage,
}) => {
  const errors: string[] = [];
  desktopPage.on('pageerror', (error) => errors.push(error.message));
  await desktopPage.route('https://api.anthropic.com/**', (route) =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ data: [{ id: 'synthetic-model' }] }),
    })
  );
  const syntheticKey = 'obviously-fake-credential-for-setup';
  await seedAIProviderCredential(desktopPage, 'anthropic', syntheticKey);
  await desktopPage.getByTestId('settings-button').click();
  await desktopPage.getByTestId('settings-nav-ai').click();
  const host = desktopPage.getByTestId('settings-ai-host');
  await host.getByRole('tab', { name: /Direct API/ }).click();
  const provider = host.getByTestId('direct-api-provider-anthropic');
  await expect(provider.getByTestId('direct-api-secret-status-anthropic')).toBeVisible();
  const inputValues = await desktopPage
    .locator('input, textarea')
    .evaluateAll((inputs) => inputs.map((input) => (input as HTMLInputElement).value));
  expect(inputValues).not.toContain(syntheticKey);
  const configured = await desktopPage.evaluate(() => {
    const store = (
      window as unknown as {
        __aiSettingsStore: {
          getState: () => { getApiKey: (provider: string) => Promise<string | null> };
        };
      }
    ).__aiSettingsStore;
    return store.getState().getApiKey('anthropic');
  });
  expect(configured).toBe(syntheticKey);
  expect(errors).toEqual([]);
});
