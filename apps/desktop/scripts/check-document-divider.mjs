import assert from 'node:assert/strict';
import { realpathSync } from 'node:fs';
import path from 'node:path';
import { chromium, expect } from '@playwright/test';
import {
  resolveDesktopDevPort,
  resolveDevCdpPort,
} from '../../../tools/devops/scripts/lib/dev-cdp-port.mjs';

const desktop = path.resolve(import.meta.dirname, '..');
const options = { cwd: desktop, env: {}, argv: [] };
const profile = realpathSync(process.argv[2]);
const browser = await chromium.connectOverCDP(`http://127.0.0.1:${resolveDevCdpPort(options)}`);
try {
  const page = browser
    .contexts()
    .flatMap((context) => context.pages())
    .find((page) => new URL(page.url()).port === String(resolveDesktopDevPort(options)));
  assert.ok(page, 'Expected the desktop preview');
  const source = await page.evaluate(() => window.electronAPI.runtime.getProvenance());
  assert.equal(realpathSync(source.userDataPath), profile);
  assert.equal(realpathSync(source.projectRoot), realpathSync(path.resolve(desktop, '../..')));

  const divider = page.locator('[data-group][id^="group-"] > [data-separator]').first();
  const vertical = (await divider.getAttribute('aria-orientation')) === 'vertical';
  const value = () => divider.getAttribute('aria-valuenow');
  const styles = [];
  async function sample(phase) {
    styles.push(
      await divider.evaluate((el, phase) => {
        const style = getComputedStyle(el);
        return { phase, outline: style.outlineStyle, fill: style.backgroundColor };
      }, phase)
    );
  }

  await page.mouse.move(0, 0);
  await divider.focus();
  await page.keyboard.press('Shift+Tab');
  await sample('unfocused');
  await page.keyboard.press('Tab');
  await expect(divider).toBeFocused();
  assert.ok(await divider.evaluate((el) => el.matches(':focus-visible')));
  await sample('keyboard');
  const initial = await value();
  const towardsEnd = Number(initial) < 50;
  const key = vertical
    ? towardsEnd
      ? 'ArrowRight'
      : 'ArrowLeft'
    : towardsEnd
      ? 'ArrowDown'
      : 'ArrowUp';
  await page.keyboard.press(key);
  await expect.poll(value).not.toBe(initial);
  const afterKey = await value();
  const moved = await divider.boundingBox();
  assert.ok(moved);
  const startX = moved.x + moved.width / 2;
  const startY = moved.y + moved.height / 2;
  await page.mouse.move(startX, startY);
  await page.mouse.down();
  try {
    await sample('pressed');
    const distance = towardsEnd ? -40 : 40;
    await page.mouse.move(startX + (vertical ? distance : 0), startY + (vertical ? 0 : distance), {
      steps: 8,
    });
    await expect.poll(value).not.toBe(afterKey);
    await sample('dragging');
  } finally {
    await page.mouse.up();
  }
  await sample('released');
  console.table(styles);
  for (const state of styles) assert.equal(state.outline, 'none', state.phase);
  assert.notEqual(styles[0].fill, styles[1].fill, 'Keyboard focus must remain visible');
} finally {
  await browser.close();
}
