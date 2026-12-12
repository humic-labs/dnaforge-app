import path from 'node:path';

import { test, expect } from './evidence-fixtures';

const REMOVED_TEXT = [
  'Conversations & this device',
  'Host choices apply to new messages',
  'Select the execution host for new messages',
  'Review access used by other AI apps',
  'Applied to every assistant host.',
  'Uses your local Codex login',
  'Connections are saved on this device',
  'Connect your own accounts for cloud compute',
  'Checked every',
];

test(
  'E2E-3241 — AI and Integrations settings have no subtitles and stay searchable',
  { tag: '@evidence' },
  async ({ desktopPage, evidenceScreenshotDir }) => {
    await desktopPage.getByTestId('settings-button').click();
    const panel = desktopPage.getByTestId('settings-panel');
    await expect(panel).toBeVisible();

    for (const section of ['ai', 'integrations'] as const) {
      await desktopPage.getByTestId(`settings-nav-${section}`).click();
      await expect(desktopPage.getByTestId(`settings-section-${section}`)).toBeVisible();
      await expect(desktopPage.getByTestId('settings-scope')).toHaveCount(0);
      for (const text of REMOVED_TEXT) {
        await expect(panel.getByText(text, { exact: false })).toHaveCount(0);
      }
      await desktopPage.screenshot({
        path: path.join(evidenceScreenshotDir, `settings-${section}.png`),
      });
    }

    await expect(panel.getByRole('heading', { name: 'Compute providers' })).toBeVisible();
    await expect(panel.getByRole('heading', { name: 'Compute jobs' })).toBeVisible();

    const search = desktopPage.getByRole('searchbox', { name: 'Search settings' });
    await search.fill('credentials');
    const aiResult = panel.locator('[data-settings-result="ai"]');
    await expect(aiResult).toBeVisible();
    await expect(aiResult).not.toContainText('Conversations & this device');
    await search.fill('execution host');
    await expect(panel.locator('[data-settings-result="ai-host"]')).toBeVisible();
    await search.fill('provider account');
    await expect(panel.locator('[data-settings-result="integrations"]')).toBeVisible();
    await desktopPage.screenshot({
      path: path.join(evidenceScreenshotDir, 'settings-search-provider-account.png'),
    });
  }
);
