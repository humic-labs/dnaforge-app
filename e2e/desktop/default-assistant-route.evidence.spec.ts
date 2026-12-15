import { test, expect, dismissWhatsNewDialog, type Page } from './base-fixtures';

async function reloadApp(page: Page): Promise<void> {
  await page.reload();
  await page.waitForLoadState('domcontentloaded');
  await dismissWhatsNewDialog(page);
}

async function openProviderDefault(page: Page, provider: 'anthropic' | 'openai', label: string) {
  const host = page.getByTestId('settings-ai-host');
  if (!(await host.isVisible())) await page.getByTestId('settings-button').click();
  await host.getByRole('tab', { name: /Direct API/ }).click();
  await host
    .getByRole('tablist', { name: 'Direct API providers' })
    .getByRole('tab', { name: new RegExp(label) })
    .click();
  const button = host.getByTestId(`direct-api-provider-default-${provider}`);
  await expect(button).toHaveText(/^(Set as default|Default)$/);
  return button;
}

test('@evidence a host set as Default in Settings stays the default after a reload', async ({
  desktopPage,
}) => {
  await desktopPage.evaluate(() => {
    localStorage.setItem('dnaforge-browser-mock-keyring:dnaforge:anthropic_api_key', 'test-key');
    localStorage.setItem('dnaforge-browser-mock-keyring:dnaforge:openai_api_key', 'test-key');
  });
  await reloadApp(desktopPage);

  const anthropic = await openProviderDefault(desktopPage, 'anthropic', 'Anthropic');
  await expect(anthropic).toHaveAttribute('aria-pressed', 'true');
  await expect(anthropic).toBeDisabled();

  let openai = await openProviderDefault(desktopPage, 'openai', 'OpenAI');
  await expect(openai).toHaveAttribute('aria-pressed', 'false');
  await openai.click();
  await expect(openai).toHaveAttribute('aria-pressed', 'true');
  await expect(openai).toBeDisabled();
  await expect(desktopPage.getByText('Use for new chats')).toHaveCount(0);

  await reloadApp(desktopPage);
  openai = await openProviderDefault(desktopPage, 'openai', 'OpenAI');
  await expect(openai).toHaveAttribute('aria-pressed', 'true');
  await expect(await openProviderDefault(desktopPage, 'anthropic', 'Anthropic')).toHaveAttribute(
    'aria-pressed',
    'false'
  );
});
