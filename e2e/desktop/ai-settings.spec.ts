import { expect, test } from './base-fixtures';
import type { Locator, Page } from './base-fixtures';
import { clearAIState } from './helpers/ai-test-helpers';
import { settingsPickerStyle } from '../helpers/settings-picker-style';

async function openAISettings(page: Page): Promise<Locator> {
  await page.getByTestId('settings-button').click();
  const panel = page.getByTestId('settings-panel');
  await expect(panel).toBeVisible();
  await page.getByTestId('settings-nav-ai').click();
  await expect(page.getByTestId('settings-section-ai')).toBeVisible();
  return panel;
}

test.describe('Settings UI system', () => {
  test.beforeEach(async ({ desktopPage }) => {
    await clearAIState(desktopPage);
  });

  test('uses one hierarchy and removes obsolete or duplicated settings surfaces', async ({
    desktopPage,
  }) => {
    const panel = await openAISettings(desktopPage);
    const ai = desktopPage.getByTestId('settings-section-ai');

    for (const title of ['Host', 'Skills', 'App permissions']) {
      const heading = ai.getByRole('heading', { name: title, exact: true });
      await expect(heading).toBeVisible();
      const size = await heading.evaluate((node) =>
        Number.parseFloat(getComputedStyle(node).fontSize)
      );
      expect(size).toBeGreaterThanOrEqual(20);
    }

    await expect(ai.getByRole('heading', { name: 'Skills', exact: true })).toHaveCount(1);
    await expect(ai.getByRole('heading', { name: 'Direct API', exact: true })).toHaveCount(0);
    await expect(ai.getByRole('heading', { name: 'Hosted AI', exact: true })).toHaveCount(0);
    await expect(
      ai.getByRole('heading', { name: 'External Tool Access', exact: true })
    ).toHaveCount(0);
    await expect(ai.getByTestId('settings-ai-connect-agents')).toHaveCount(0);

    await expect(ai.getByText('Shared instructions', { exact: true })).toBeVisible();
    await expect(ai.getByText('Applied to every assistant host.', { exact: true })).toHaveCount(0);

    const sharedInstructionsInput = ai.getByTestId('agent-additional-instructions');
    const originalInstructions = await sharedInstructionsInput.inputValue();
    await sharedInstructionsInput.fill(`${originalInstructions} draft`);
    await expect(ai.getByTestId('cancel-agent-additional-instructions')).toBeVisible();
    await ai.getByTestId('cancel-agent-additional-instructions').click();
    await expect(sharedInstructionsInput).toHaveValue(originalInstructions);

    await expect(panel.locator('select')).toHaveCount(0);
    await expect(panel.getByText('Prompt shortcuts', { exact: true })).toHaveCount(0);
    await expect(panel.getByText('Saved context', { exact: true })).toHaveCount(0);
    await expect(panel.getByText('Provider extensions', { exact: true })).toHaveCount(0);
    await expect(panel.getByText('Search provider registry', { exact: true })).toHaveCount(0);
    await expect(panel.getByTestId('settings-nav-extensions')).toHaveCount(0);

    await expect(ai.getByTestId('settings-ai-research-contribution')).toHaveCount(0);
    await ai.getByRole('tab', { name: /DNAForge agent/ }).click();
    const hosted = ai.getByTestId('dnaforge-agent-host');
    await expect(hosted.getByRole('combobox', { name: 'DNAForge agent mode' })).toBeVisible();
    await expect(hosted.getByRole('button', { name: 'Options' })).toHaveCount(0);
    await expect(
      hosted.getByRole('button', { name: 'Manage Hosted AI participation' })
    ).toHaveCount(0);
    await expect(hosted.locator('header p')).toHaveCount(0);

    const grants = ai.getByTestId('agent-grants-list-shell');
    await expect(grants).not.toHaveClass(/border-dashed/u);
  });

  test('custom dropdowns open below immediately, select, escape, and close outside', async ({
    desktopPage,
  }) => {
    const panel = await openAISettings(desktopPage);
    await desktopPage.setViewportSize({ width: 1440, height: 1000 });
    await desktopPage.getByTestId('settings-nav-appearance').click();
    const appearance = desktopPage.getByTestId('settings-section-appearance');
    await expect(appearance).toBeVisible();
    await expect(appearance.locator('select')).toHaveCount(0);

    await expect(appearance.getByTestId('display-scale-select')).toBeDisabled();
    const trigger = appearance.getByTestId('webgl-performance-preference-select');
    await trigger.click();
    const menu = desktopPage.getByTestId('webgl-performance-preference-select-menu');
    await expect(menu).toBeVisible();
    await expect(menu).toHaveAttribute('data-placement', 'below');
    const triggerBox = await trigger.boundingBox();
    const menuBox = await menu.boundingBox();
    expect(triggerBox).not.toBeNull();
    expect(menuBox).not.toBeNull();
    expect(menuBox!.y).toBeGreaterThanOrEqual(triggerBox!.y + triggerBox!.height - 1);

    await menu.getByRole('option', { name: 'Quality', exact: true }).click();
    await expect(trigger).toHaveAttribute('data-value', 'quality');
    await expect(menu).toBeHidden();

    await trigger.click();
    await desktopPage.keyboard.press('Escape');
    await expect(menu).toBeHidden();
    await expect(trigger).toBeFocused();

    await trigger.click();
    await panel.getByRole('heading', { name: 'Settings', exact: true }).click();
    await expect(menu).toBeHidden();

    const dark = appearance.getByTestId('theme-toggle-dark');
    const light = appearance.getByTestId('theme-toggle-light');
    await dark.click();
    await expect(desktopPage.locator('html')).toHaveClass(/dark/u);
    await light.click();
    await expect(desktopPage.locator('html')).not.toHaveClass(/dark/u);
    await appearance.getByTestId('theme-toggle-system').click();
  });

  test('shows Direct API providers between the host list and provider settings', async ({
    desktopPage,
  }) => {
    await openAISettings(desktopPage);
    const ai = desktopPage.getByTestId('settings-section-ai');
    const host = ai.getByTestId('settings-ai-host');
    const shell = host.getByTestId('assistant-host-shell');

    await shell.getByRole('tab', { name: /Direct API/ }).click();
    await expect(ai.getByTestId('settings-ai-direct-api')).toHaveCount(0);

    const hostList = shell.getByRole('tablist', { name: 'Assistant hosts' });
    const providerList = shell.getByRole('tablist', { name: 'Direct API providers' });
    const editor = shell.getByTestId('settings-direct-api-editor');
    const hostColumn = hostList.locator('..');
    await expect
      .poll(() => hostColumn.evaluate((node) => getComputedStyle(node).borderRightWidth))
      .toBe('1px');
    await expect(shell.getByRole('button', { name: 'Add provider' })).toBeVisible();
    await shell.getByRole('button', { name: 'Add provider' }).click();
    await editor.getByRole('button', { name: 'OpenAI', exact: true }).click();
    await expect(providerList.getByRole('tab', { name: /OpenAI/ })).toBeVisible();
    await expect(editor.getByTestId('direct-api-provider-openai')).toBeVisible();

    const [hostBox, providerBox, editorBox] = await Promise.all([
      hostList.boundingBox(),
      providerList.boundingBox(),
      editor.boundingBox(),
    ]);
    expect(hostBox).not.toBeNull();
    expect(providerBox).not.toBeNull();
    expect(editorBox).not.toBeNull();
    expect(hostBox!.x + hostBox!.width).toBeLessThanOrEqual(providerBox!.x + 1);
    expect(providerBox!.x + providerBox!.width).toBeLessThanOrEqual(editorBox!.x + 1);

    await hostList.getByRole('tab', { name: /Codex CLI/ }).click();
    await expect
      .poll(() => hostColumn.evaluate((node) => getComputedStyle(node).borderRightWidth))
      .toBe('0px');
    await expect(shell.getByRole('tablist', { name: 'Direct API providers' })).toHaveCount(0);
    await expect(shell.getByTestId('settings-direct-api-editor')).toHaveCount(0);
  });

  test('keeps host navigation on the left and editors invariant without invented approval modes', async ({
    desktopPage,
  }) => {
    await openAISettings(desktopPage);
    const host = desktopPage.getByTestId('settings-ai-host');
    const shell = host.getByTestId('assistant-host-shell');
    const list = host.getByRole('tablist', { name: 'Assistant hosts' });
    const editor = host.getByTestId('assistant-host-editor');

    const initialShell = await shell.boundingBox();
    const initialEditor = await editor.boundingBox();
    expect(initialShell).not.toBeNull();
    expect(initialEditor).not.toBeNull();
    expect(Math.round(initialShell!.height)).toBe(384);
    expect(Math.round(initialEditor!.height)).toBe(384);

    const executableTops: number[] = [];
    for (const [label, transport] of [
      ['Claude Code', 'claude-agent-sdk'],
      ['Grok Build', 'grok-acp'],
      ['Codex CLI', 'codex-sdk'],
    ] as const) {
      await list.getByRole('tab', { name: new RegExp(label) }).click();
      const box = await shell.boundingBox();
      expect(Math.round(box!.height)).toBe(Math.round(initialShell!.height));
      const executable = await editor
        .getByRole('textbox', { name: `${label} executable path` })
        .boundingBox();
      expect(executable).not.toBeNull();
      executableTops.push(executable!.y);
      await expect(editor.getByTestId(`assistant-host-auth-detail-${transport}`)).toHaveCount(0);
      await expect(editor.getByText('Chat defaults')).toHaveCount(0);
    }
    expect(new Set(executableTops.map((position) => Math.round(position))).size).toBe(1);

    const codexPath = editor.getByRole('textbox', { name: 'Codex CLI executable path' });
    const automaticCodexPath = await codexPath.inputValue();
    await editor.getByTestId('agent-cli-executable-find-codex-sdk').click();
    await expect(codexPath).toHaveValue(automaticCodexPath);
    await codexPath.fill('/opt/lab/bin/codex');
    await editor.getByRole('button', { name: 'Apply' }).click();
    await expect(codexPath).toHaveValue('/opt/lab/bin/codex');
    await editor.getByRole('button', { name: 'Reset to default' }).click();
    await expect(editor.getByRole('button', { name: 'Reset to default' })).toHaveCount(0);
    await expect(codexPath).toHaveValue(automaticCodexPath);

    const editorFitsWithoutNestedScroll = await editor.evaluate(
      (element) => element.scrollHeight <= element.clientHeight + 1
    );
    expect(editorFitsWithoutNestedScroll).toBe(true);

    const activeChip = list.getByText('active', { exact: true });
    for (let index = 0; index < (await activeChip.count()); index += 1) {
      await expect(activeChip.nth(index).locator('xpath=ancestor::*[@role="tab"][1]')).toHaveCount(
        1
      );
    }
    await expect(editor.getByText('active', { exact: true })).toHaveCount(0);

    await host.getByRole('button', { name: 'Add harness' }).click();
    await expect(editor.getByRole('heading', { name: 'Add harness' })).toBeVisible();
    await editor.getByLabel('Harness name').fill('Lab Codex');

    const compatibility = editor.getByRole('combobox', { name: 'Harness compatibility' });
    await compatibility.evaluate((element) => element.scrollIntoView({ block: 'center' }));
    await compatibility.click();
    const compatibilityMenu = desktopPage.getByRole('listbox', {
      name: 'Harness compatibility',
    });
    await expect(compatibilityMenu).toHaveAttribute('data-placement', 'below');
    await compatibilityMenu.getByRole('option', { name: 'Codex CLI' }).click();

    await editor.getByLabel('Executable path').fill('/opt/lab/bin/codex');
    await editor.getByRole('button', { name: 'Save harness' }).click();
    const customTab = list.getByRole('tab', { name: /Lab Codex/ });
    await expect(customTab).toBeVisible();
    await expect(editor.getByRole('heading', { name: 'Lab Codex' })).toBeVisible();

    await list.getByRole('tab', { name: /Codex CLI/ }).click();
    await customTab.click();
    await expect(editor.getByRole('heading', { name: 'Lab Codex' })).toBeVisible();

    await editor.getByRole('button', { name: 'Remove harness' }).click();
    await expect(customTab).toHaveCount(0);
  });

  test('adds, edits, and removes a fully custom Direct API endpoint', async ({ desktopPage }) => {
    await desktopPage.route('https://models.example.test/v1/models', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ data: [{ id: 'lab-model' }] }),
      });
    });
    await openAISettings(desktopPage);
    const host = desktopPage.getByTestId('settings-ai-host');
    await host.getByRole('tab', { name: /Direct API/ }).click();
    const directApi = host.getByTestId('settings-api-keys-config');

    await directApi.getByRole('button', { name: 'Add provider' }).click();
    await directApi.getByRole('button', { name: 'Add custom OpenAI-compatible endpoint' }).click();
    await directApi.getByLabel('Provider name').fill('Lab gateway');
    await directApi.getByLabel('Provider model').fill('lab-model');
    await directApi.getByLabel('Provider base URL').fill('https://models.example.test/v1');
    await directApi.getByLabel('Provider API key').fill('lab-test-key');
    await directApi.getByRole('button', { name: 'Add endpoint' }).click();

    const provider = directApi
      .getByRole('heading', { name: 'Lab gateway' })
      .locator('xpath=ancestor::section[1]');
    await expect(provider).toContainText('https://models.example.test/v1');
    await expect(provider.getByRole('button', { name: 'Edit endpoint' })).toBeVisible();
    await provider.getByRole('button', { name: 'Set as default', exact: true }).click();
    for (const theme of ['light', 'dark'] as const) {
      await desktopPage.getByTestId('settings-nav-appearance').click();
      await desktopPage.getByTestId(`theme-toggle-${theme}`).click();
      await expect
        .poll(() => desktopPage.locator('html').evaluate((node) => node.classList.contains('dark')))
        .toBe(theme === 'dark');
      const baseline = await settingsPickerStyle(desktopPage.getByTestId('display-scale-select'));
      await desktopPage.getByTestId('settings-nav-ai').click();
      await host.getByRole('tab', { name: /Direct API/ }).click();
      const model = provider.getByTestId('model-input');
      await expect(model).toHaveAttribute('data-settings-control', 'select');
      await expect(model).toHaveAttribute('data-value', 'lab-model');
      expect(await settingsPickerStyle(model)).toEqual(baseline);
      await model.click();
      await desktopPage.getByRole('option', { name: 'lab-model', exact: true }).click();
      await expect(model).toHaveAttribute('aria-expanded', 'false');
    }

    await provider.getByRole('button', { name: 'Edit endpoint' }).click();
    await directApi.getByLabel('Provider name').fill('Lab gateway 2');
    await directApi.getByRole('button', { name: 'Save endpoint' }).click();
    await expect(directApi.getByRole('heading', { name: 'Lab gateway 2' })).toBeVisible();

    const updated = directApi
      .getByRole('heading', { name: 'Lab gateway 2' })
      .locator('xpath=ancestor::section[1]');
    await updated.getByRole('button', { name: 'Remove' }).click();
    await updated.getByRole('button', { name: 'Confirm remove' }).click();
    await expect(directApi.getByRole('heading', { name: 'Lab gateway 2' })).toHaveCount(0);
  });

  test('keeps capability controls fixed while only inventory and details own scrolling', async ({
    desktopPage,
  }) => {
    await openAISettings(desktopPage);
    const capability = desktopPage.getByTestId('settings-ai-agent-capabilities');
    const toolbar = capability.getByTestId('skill-browser-toolbar');
    const controls = capability.getByTestId('skill-browser-controls');
    const inventory = capability.getByTestId('skill-inventory-scroll');
    const details = capability.getByTestId('skill-details-column');

    await expect(toolbar).toBeVisible();
    await expect(controls).toBeVisible();
    await expect(inventory).toHaveCSS('overflow-y', 'auto');
    await expect(details).toHaveCSS('overflow-y', 'auto');
    await expect(toolbar).not.toHaveCSS('overflow-y', 'auto');
    await expect(controls).not.toHaveCSS('overflow-y', 'auto');
    await expect(capability.getByRole('button', { name: 'New skill' })).toBeVisible();
    await expect(capability.getByRole('button', { name: 'Import skill folder' })).toBeVisible();
    await expect(capability.getByRole('button', { name: 'Installed skills' })).toBeVisible();
    await expect(capability.getByRole('button', { name: 'Available skills' })).toBeVisible();
  });

  test('ends form controls on one column edge under a distinct page title', async ({
    desktopPage,
  }) => {
    const panel = await openAISettings(desktopPage);
    const content = panel.getByTestId('settings-content');
    const columnEdge = () =>
      content.evaluate((node) => {
        const rect = node.getBoundingClientRect();
        return rect.right - Number.parseFloat(getComputedStyle(node).paddingRight);
      });
    const rightEdge = (locator: Locator) =>
      locator.evaluate((node) => node.getBoundingClientRect().right);
    const expectOnEdge = async (locators: Locator[]) => {
      const edge = await columnEdge();
      for (const locator of locators) {
        await expect(locator).toBeVisible();
        expect(Math.abs((await rightEdge(locator)) - edge)).toBeLessThanOrEqual(1);
      }
    };

    const columnWidth = await content.evaluate((node) => {
      const style = getComputedStyle(node);
      const padding = Number.parseFloat(style.paddingLeft) + Number.parseFloat(style.paddingRight);
      return node.getBoundingClientRect().width - padding;
    });
    expect(columnWidth).toBeLessThanOrEqual(760);
    await expectOnEdge([
      panel.getByRole('searchbox', { name: 'Search settings' }),
      panel.getByTestId('agent-additional-instructions'),
      panel.getByTestId('save-agent-additional-instructions'),
      panel.getByLabel('Filter skills by source'),
      panel.getByTestId('agent-grant-script-options'),
    ]);

    const fontOf = (locator: Locator) =>
      locator.evaluate((node) => {
        const style = getComputedStyle(node);
        return { size: Number.parseFloat(style.fontSize), weight: Number(style.fontWeight) };
      });
    const title = await fontOf(panel.getByRole('heading', { level: 1, name: 'AI' }));
    const section = await fontOf(panel.getByRole('heading', { level: 2, name: 'Host' }));
    expect(title.size).toBeGreaterThan(section.size);
    expect(title.weight).toBeGreaterThan(section.weight);

    await desktopPage.getByTestId('settings-nav-appearance').click();
    await expectOnEdge([
      panel.getByTestId('display-scale-select'),
      panel.getByTestId('webgl-performance-preference-select'),
    ]);
    await expect(panel.getByRole('heading', { level: 1, name: 'Appearance' })).toBeVisible();
  });
});
