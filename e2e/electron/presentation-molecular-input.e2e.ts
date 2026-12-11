// @electron-lane linux
import { test, expect } from './electron-fixtures';
import { openSavedChatStructure } from './helpers/open-saved-chat-structure';
import { expectScientificMolstarDraw } from './helpers/expect-scientific-molstar-draw';
import { jsonAttachment, pngAttachment } from '../helpers/test-attachments';

test('a cached chat protein relinquishes global keyboard input during Settings', async ({
  page,
  workspace,
}, info) => {
  test.setTimeout(120_000);
  await page.addInitScript(() => {
    type ObservedPlugin = {
      canvas3d?: {
        input: { keyDown: { subscribe: (listener: (event: { key: string }) => void) => unknown } };
      };
    };
    const observed = window as Window & {
      __e2e4970Keys?: string[];
      __e2e4970Observers?: number;
      __e2e4970KeyTargets?: Array<{ key: string; tag: string | undefined }>;
      __holdMolstarPluginInitializationForTest?: (plugin: ObservedPlugin) => Promise<void>;
    };
    observed.__e2e4970Keys = [];
    observed.__e2e4970Observers = 0;
    observed.__e2e4970KeyTargets = [];
    window.addEventListener('keydown', (event) =>
      observed.__e2e4970KeyTargets!.push({
        key: event.key,
        tag: (event.target as Element | null)?.tagName,
      })
    );
    observed.__holdMolstarPluginInitializationForTest = async (plugin) => {
      observed.__e2e4970Observers!++;
      plugin.canvas3d?.input.keyDown.subscribe((event) => observed.__e2e4970Keys!.push(event.key));
    };
  });
  await page.reload();
  await expect(page.getByTestId('ai-tools-button')).toBeVisible();
  const { inset, key } = await openSavedChatStructure(page, workspace.dir);
  await expect
    .poll(() =>
      page.evaluate(
        () => (window as Window & { __e2e4970Observers?: number }).__e2e4970Observers ?? 0
      )
    )
    .toBeGreaterThan(0);
  const releaseControlFocus = async () => {
    const focused = page.locator(':focus');
    if (await focused.count()) await focused.blur();
    await expect.poll(() => page.evaluate(() => document.activeElement?.tagName)).toBe('BODY');
  };
  const canvas = inset.locator('canvas').first();
  await canvas.click();
  await releaseControlFocus();
  await canvas.hover();
  await page.keyboard.press('F8');
  const keys = () =>
    page.evaluate(() => (window as Window & { __e2e4970Keys?: string[] }).__e2e4970Keys ?? []);
  await info.attach(
    'active-protein-input-observation',
    jsonAttachment(
      await page.evaluate(() => {
        const observed = window as Window & {
          __e2e4970Observers?: number;
          __e2e4970Keys?: string[];
          __e2e4970KeyTargets?: Array<{ key: string; tag: string | undefined }>;
        };
        return {
          observers: observed.__e2e4970Observers,
          keys: observed.__e2e4970Keys,
          targets: observed.__e2e4970KeyTargets,
          active: document.activeElement?.outerHTML.slice(0, 500),
        };
      })
    )
  );
  expect(await keys()).toContain('F8');
  await info.attach('active-protein-keyboard', pngAttachment(await page.screenshot()));
  await page.keyboard.press(process.platform === 'darwin' ? 'Meta+,' : 'Control+,');
  await expect(page.getByTestId('explorer-workspace-surface')).toHaveAttribute('inert', '');
  await expect(inset).toHaveCount(0);
  await releaseControlFocus();
  await page.evaluate(() => {
    (window as Window & { __e2e4970Keys?: string[] }).__e2e4970Keys = [];
  });
  await page.keyboard.press('F8');
  const hiddenKeys = await keys();
  await info.attach(
    'protein-keyboard-under-settings',
    jsonAttachment({
      hiddenKeys,
      activeElement: await page.evaluate(() => document.activeElement?.tagName),
    })
  );
  await info.attach('settings-with-cached-protein', pngAttachment(await page.screenshot()));
  expect(hiddenKeys).toEqual([]);
  await page.getByTestId('ai-tools-button').click();
  await expect(inset).toHaveAttribute('data-preview-state', 'loaded', { timeout: 60_000 });
  await expectScientificMolstarDraw(page, key);
  await inset.locator('canvas').first().click();
  await releaseControlFocus();
  await inset.locator('canvas').first().hover();
  await page.keyboard.press('F8');
  expect(await keys()).toEqual(['F8']);
});
