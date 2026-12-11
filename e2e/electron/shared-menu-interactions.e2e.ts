// @electron-lane linux
import { pngAttachment } from '../helpers/test-attachments';
import type { Locator, Page } from '@playwright/test';
import { expect, test } from './electron-fixtures';
import { createCapabilityCodexFixture } from './fixtures/agent-capability-codex';
import type { DesktopTestWindow } from '../helpers/desktop-test-window';

async function capture(page: Page, name: string) {
  await test.info().attach(name, pngAttachment(await page.screenshot()));
}

async function selectLayout(page: Page, trigger: Locator, value: string, name: string) {
  if ((await trigger.evaluate((element) => element.tagName)) === 'SELECT') {
    await trigger.selectOption(value);
  } else {
    await trigger.click();
    await capture(page, `layout-${value}-choices`);
    await page.getByRole('menuitemradio', { name, exact: true }).click();
  }
}

test('dark notebook layout and suggestions preserve content and keyboard dismissal', async ({
  page,
}) => {
  await page.waitForFunction(() =>
    Boolean((window as unknown as DesktopTestWindow).__scenarios?.applyDevScenarioPreset)
  );
  await page.evaluate(() =>
    (window as unknown as DesktopTestWindow).__scenarios.applyDevScenarioPreset(
      'notebook-content-extensions'
    )
  );
  const editor = page.locator('.ProseMirror[contenteditable="true"]').first();
  await expect(editor).toBeVisible();
  await page.getByRole('button', { name: 'Switch to dark mode', exact: true }).click();
  await expect(page.locator('html')).toHaveClass(/dark/);
  const content = await editor.innerText();
  const layout = page.getByLabel('Notebook layout', { exact: true });
  await capture(page, 'dark-notebook-toolbar');
  await selectLayout(page, layout, 'two-columns', 'Two columns');
  await expect(editor.locator('[data-type="notebookColumn"]')).toHaveCount(2);
  await expect(editor).toContainText(content, { useInnerText: true });
  await capture(page, 'dark-notebook-two-columns');
  await selectLayout(page, layout, 'single-column', 'One column');
  await expect(editor.locator('[data-type="notebookColumn"]')).toHaveCount(0);
  await editor.getByTestId('embed-version-compatibility').click();
  await page.keyboard.press('Enter');
  await page.keyboard.insertText('/');
  const slash = page.locator('.tippy-box').filter({ hasText: 'Heading' });
  await expect(slash).toBeVisible();
  await page.keyboard.press('ArrowDown');
  await capture(page, 'dark-notebook-slash-keyboard');
  await page.keyboard.press('Escape');
  await expect(slash).toBeHidden();
  await page.keyboard.press('Backspace');
  await page.keyboard.insertText('@');
  const mention = page.getByTestId('mention-menu');
  await expect(mention).toBeVisible();
  await page.keyboard.press('ArrowDown');
  await capture(page, 'dark-notebook-mention-keyboard');
  await page.keyboard.press('Escape');
  await expect(mention).toBeHidden();
  await expect(editor).toContainText(content, { useInnerText: true });
});

test.describe('chat menu interaction without a provider turn', () => {
  let codex: ReturnType<typeof createCapabilityCodexFixture>;
  const environment = new Map<string, string | undefined>();

  test.beforeAll(() => {
    codex = createCapabilityCodexFixture();
    for (const [key, value] of Object.entries({
      DNAFORGE_CODEX_PATH: codex.executablePath,
      CODEX_HOME: codex.codexHomeDirectory,
    })) {
      environment.set(key, process.env[key]);
      process.env[key] = value;
    }
  });

  test.afterAll(() => {
    for (const [key, value] of environment) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    codex.cleanup();
  });

  test('model, effort, nested speed and permission menus retain the unsent draft', async ({
    page,
  }) => {
    test.setTimeout(90_000);
    codex.resetRecords();
    await page.getByTestId('ai-tools-button').click();
    const route = page.getByTestId('model-selector-button');
    await route.click();
    const codexOption = page.getByTestId('chat-assistant-route-option-codex-cli');
    await expect(codexOption).not.toContainText(/checking|needs login|install cli/i, {
      timeout: 30_000,
    });
    await capture(page, 'chat-route-choices');
    await codexOption.click();
    const draft = page.getByTestId('ai-input');
    await draft.fill('Keep this draft while inspecting the menus.');
    const model = page.getByTestId('chat-cli-model-select');
    await expect(model).toContainText('GPT-6 Astra', { timeout: 30_000 });
    await model.click();
    await capture(page, 'chat-model-choices');
    await page.getByTestId('chat-cli-model-select-option-gpt-5.5').click();
    await expect(model).toContainText('GPT-5.5');
    const effort = page.getByTestId('chat-cli-effort-select');
    await effort.click();
    await capture(page, 'chat-effort-choices');
    await page.getByTestId('chat-cli-effort-select-option-xhigh').click();
    await expect(effort).toHaveAttribute('data-value', 'xhigh');
    await page.getByTestId('chat-cli-secondary-options').click();
    await capture(page, 'chat-secondary-options');
    await page.getByTestId('chat-cli-secondary-options-speed').click();
    const speed = page.getByTestId('chat-cli-secondary-options-submenu');
    await expect(speed).toBeVisible();
    await capture(page, 'chat-speed-submenu');
    await page.keyboard.press('Escape');
    await expect(speed).toBeHidden();
    await page.keyboard.press('Escape');
    const permission = page.getByTestId('chat-codex-permissions-select');
    const previousPermission = await permission.getAttribute('data-value');
    await permission.click();
    const permissionMenu = page.getByTestId('chat-codex-permissions-select-menu');
    await expect(permissionMenu).toBeVisible();
    await capture(page, 'chat-permission-choices');
    await page.keyboard.press('Escape');
    await expect(permissionMenu).toBeHidden();
    await expect(permission).toHaveAttribute('data-value', previousPermission!);
    await expect(draft).toHaveValue('Keep this draft while inspecting the menus.');
    expect(codex.readInvocations()).toEqual([]);
  });
});
