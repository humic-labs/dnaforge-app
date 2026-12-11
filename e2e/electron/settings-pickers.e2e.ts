// @electron-lane linux
import { jsonAttachment } from '../helpers/test-attachments';
import type { Page } from '@playwright/test';
import {
  settingsPickerStyle as pickerStyle,
  type SettingsPickerStyle as PickerStyle,
} from '../helpers/settings-picker-style';
import { expect, test } from './electron-fixtures';
import { createCapabilityClaudeFixture } from './fixtures/agent-capability-claude';
import { createCapabilityCodexFixture } from './fixtures/agent-capability-codex';
import { createCapabilityGrokFixture } from './fixtures/agent-capability-grok';

async function openSettings(page: Page): Promise<void> {
  if (!(await page.getByTestId('settings-panel').isVisible())) {
    await page.getByTestId('settings-button').click();
  }
  await page.getByTestId('settings-nav-ai').click();
  await expect(page.getByTestId('settings-section-ai')).toBeVisible();
}

test.describe('Settings picker consistency', () => {
  let claude: ReturnType<typeof createCapabilityClaudeFixture>;
  let codex: ReturnType<typeof createCapabilityCodexFixture>;
  let grok: ReturnType<typeof createCapabilityGrokFixture>;
  const priorEnvironment = new Map<string, string | undefined>();

  test.beforeAll(() => {
    claude = createCapabilityClaudeFixture();
    codex = createCapabilityCodexFixture();
    grok = createCapabilityGrokFixture();
    for (const [key, value] of Object.entries({
      DNAFORGE_CLAUDE_CODE_PATH: claude.executablePath,
      CLAUDE_CONFIG_DIR: claude.configDirectory,
      DNAFORGE_CODEX_PATH: codex.executablePath,
      CODEX_HOME: codex.codexHomeDirectory,
      DNAFORGE_GROK_PATH: grok.executablePath,
    })) {
      priorEnvironment.set(key, process.env[key]);
      process.env[key] = value;
    }
  });

  test.afterAll(() => {
    for (const [key, value] of priorEnvironment) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    claude.cleanup();
    codex.cleanup();
    grok.cleanup();
  });

  for (const theme of ['light', 'dark'] as const) {
    test(`@tripwire all Settings pickers share their caret and field styles in ${theme}`, async ({
      page,
    }, testInfo) => {
      await openSettings(page);
      const panel = page.getByTestId('settings-panel');
      const records: PickerStyle[] = [];
      await page.getByTestId('settings-nav-appearance').click();
      const oppositeTheme = theme === 'light' ? 'dark' : 'light';
      await page.getByTestId(`theme-toggle-${oppositeTheme}`).click();
      await expect
        .poll(() => page.locator('html').evaluate((node) => node.classList.contains('dark')))
        .toBe(oppositeTheme === 'dark');
      const oppositeBaseline = await pickerStyle(page.getByTestId('display-scale-select'));
      await page.getByTestId(`theme-toggle-${theme}`).click();
      await expect
        .poll(() => page.locator('html').evaluate((node) => node.classList.contains('dark')))
        .toBe(theme === 'dark');
      const baseline = await pickerStyle(page.getByTestId('display-scale-select'));
      expect(baseline.height).toBe('36px');
      expect(baseline.caretColor).not.toBe(oppositeBaseline.caretColor);
      records.push(baseline);

      await page.getByTestId('settings-nav-ai').click();
      await panel.getByRole('tab', { name: /DNAForge agent/ }).click();
      const nativeHost = page.getByTestId('dnaforge-agent-host');
      await expect(nativeHost.getByRole('button', { name: 'Options' })).toHaveCount(0);
      await expect(nativeHost.getByRole('combobox', { name: 'DNAForge agent mode' })).toBeVisible();

      for (const label of ['DNAForge agent', 'Codex CLI', 'Claude Code', 'Grok Build']) {
        await panel.getByRole('tab', { name: new RegExp(label) }).click();
        const editor = page.getByTestId('assistant-host-editor');
        const triggers = editor.locator(
          'button[aria-haspopup="listbox"], select, [role="combobox"]'
        );
        await expect(triggers.first()).toBeVisible();
        for (const picker of await triggers.all()) {
          await expect(picker).toHaveAttribute('data-settings-control', 'select');
          const style = await pickerStyle(picker);
          expect(style, `${theme}: ${label}: ${await picker.getAttribute('aria-label')}`).toEqual(
            baseline
          );
          records.push(style);
        }
      }

      await panel.getByRole('tab', { name: /Direct API/ }).click();
      await expect(page.getByTestId('assistant-host-editor')).toContainText('Add a provider');
      await expect(page.getByTestId('assistant-host-editor').getByRole('combobox')).toHaveCount(0);

      for (const section of [
        'ai',
        'integrations',
        'workspace',
        'migrations',
        'appearance',
        'editor',
        'shortcuts',
        'about',
        'primer-tm',
      ]) {
        await page.getByTestId(`settings-nav-${section}`).click();
        await expect(panel.locator('select')).toHaveCount(0);
        for (const picker of await panel
          .locator('[data-settings-control="select"]:visible')
          .all()) {
          const style = await pickerStyle(picker);
          expect(style, `${theme}: ${section}: ${await picker.getAttribute('aria-label')}`).toEqual(
            baseline
          );
          records.push(style);
        }
      }
      expect(records.length).toBeGreaterThan(12);
      await testInfo.attach(
        'computed-picker-styles',
        jsonAttachment({ theme, oppositeBaseline, records }, 2)
      );
    });
  }

  test('@tripwire shared model selection, custom editing and keyboard choice persist through renderer reload', async ({
    page,
  }) => {
    await openSettings(page);
    await page.getByRole('tab', { name: /Codex CLI/ }).click();
    const model = page.getByTestId('agent-cli-model-codex-sdk');
    await expect(model).toBeEnabled();
    await model.click();
    await page.getByRole('option', { name: 'GPT-5.5', exact: true }).click();
    await expect(model).toHaveAttribute('data-value', 'gpt-5.5');
    await page.reload();
    await openSettings(page);
    await page.getByRole('tab', { name: /Codex CLI/ }).click();
    await expect(model).toHaveAttribute('data-value', 'gpt-5.5');

    await model.click();
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('agent-cli-model-codex-sdk-menu')).toHaveCount(0);
    await expect(model).toBeFocused();

    await page.getByRole('tab', { name: /Grok Build/ }).click();
    await page.getByTestId('agent-cli-model-grok-acp').click();
    await page.getByRole('option', { name: 'Custom model...', exact: true }).click();
    const custom = page.getByTestId('agent-cli-model-custom-grok-acp');
    await expect(custom).toBeVisible();
    const returnButton = page.getByRole('button', { name: 'Show Grok Build model choices' });
    expect(await custom.evaluate((node) => getComputedStyle(node).height)).toBe('36px');
    expect(await returnButton.evaluate((node) => getComputedStyle(node).height)).toBe('36px');
    await custom.fill('fixture-custom-grok');
    await custom.press('Enter');
    await page.reload();
    await openSettings(page);
    await page.getByRole('tab', { name: /Grok Build/ }).click();
    await expect(custom).toHaveValue('fixture-custom-grok');
    await returnButton.click();
    await expect(page.getByTestId('agent-cli-model-grok-acp')).toHaveAttribute(
      'data-settings-control',
      'select'
    );

    await page.getByTestId('settings-nav-appearance').click();
    const scale = page.getByTestId('display-scale-select');
    await scale.focus();
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('Home');
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('Enter');
    await expect(scale).toHaveAttribute('data-value', '1.25');
    await scale.click();
    await page
      .getByTestId('settings-section-appearance')
      .getByText('Theme', { exact: true })
      .click();
    await expect(page.getByTestId('display-scale-select-menu')).toHaveCount(0);
  });
});
