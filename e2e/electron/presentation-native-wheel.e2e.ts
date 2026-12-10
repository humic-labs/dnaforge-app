// @electron-lane macos-gpu
import { basename } from 'node:path';
import { test, expect, fileTreeItemByName } from './electron-fixtures';
import { createNativeWheelInput } from './fixtures/native-wheel-input';
import { wrapNucleotidePoint } from '../helpers/wrap-viewer';

test('native wheel reaches the real sequence context menu through Chromium', async ({
  page,
  electronApp,
  workspace,
}, info) => {
  await fileTreeItemByName(page, basename(workspace.gbFile)).dblclick();
  await expect(page.getByTestId('sequence-loaded')).toBeVisible();
  const point = await wrapNucleotidePoint(page, 1);
  await page.getByTestId('sequence-canvas-interactive').click({ button: 'right', position: point });
  const menu = page.getByTestId('sequence-context-menu');
  await expect(menu).toBeVisible();
  await page.evaluate(() => {
    const packets: Array<{ trusted: boolean; delta: number }> = [];
    (window as unknown as { menuWheelPackets: typeof packets }).menuWheelPackets = packets;
    document.addEventListener(
      'wheel',
      (event) => {
        if (
          event.target instanceof Element &&
          event.target.closest('[data-testid="sequence-context-menu"]')
        ) {
          packets.push({ trusted: event.isTrusted, delta: event.deltaY });
        }
      },
      { capture: true, passive: true }
    );
  });
  await info.attach('context-menu-before-native-input', {
    body: await page.screenshot(),
    contentType: 'image/png',
  });
  const bounds = await menu.boundingBox();
  if (!bounds) throw Error('The context menu has no visible bounds');
  const input = await createNativeWheelInput(electronApp, info);
  const wheelPoint = { x: bounds.x + bounds.width / 2, y: bounds.y + bounds.height / 2 };
  await input(wheelPoint, { deltaY: 120, phase: 1 });
  await input(wheelPoint, { deltaY: 120, phase: 4 });
  await input(wheelPoint, { deltaY: 0, phase: 8 });
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          (
            window as unknown as { menuWheelPackets: Array<{ trusted: boolean }> }
          ).menuWheelPackets.filter((packet) => packet.trusted).length
      )
    )
    .toBeGreaterThan(0);
  await info.attach('context-menu-after-native-input', {
    body: await page.screenshot(),
    contentType: 'image/png',
  });
  await page.keyboard.press('Escape');
  await expect(menu).toBeHidden();
  await page.keyboard.press('Meta+f');
  await expect(page.getByTestId('findbar-shell')).toBeVisible();
});
