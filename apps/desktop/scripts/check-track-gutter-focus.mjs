import assert from 'node:assert/strict';
import { parseArgs } from 'node:util';
import { chromium, expect } from '@playwright/test';

const { values } = parseArgs({ options: { cdp: { type: 'string' } } });
assert.ok(values.cdp, 'Pass --cdp with the desktop preview’s debugger URL.');
const browser = await chromium.connectOverCDP(values.cdp);
try {
  const viewers = [];
  for (const page of browser.contexts().flatMap(context => context.pages())) {
    const viewer = page.getByTestId('shared-sequence-read-viewer').filter({ visible: true });
    if (await viewer.count()) viewers.push(viewer);
  }
  assert.equal(viewers.length, 1, 'Open a multi-clone saved track view in the desktop preview.');
  const [viewer] = viewers;
  const exit = viewer.getByRole('button', { name: 'Exit focus', exact: true });
  assert.equal(await exit.count(), 0, 'Start with all clones shown.');
  const groups = viewer.locator('[data-track-row-kind="group"]').filter({
    has: viewer.page().locator('button[data-testid^="track-gutter-focus-"]'),
  });
  assert.ok(await groups.count() >= 2, 'The view must have at least two focusable groups.');
  const header = groups.first();
  const target = header.locator('button[data-testid^="track-gutter-focus-"]');
  const settings = header.locator('button[data-testid^="track-gutter-settings-"]');
  const offset = async control => {
    const rect = await control.boundingBox();
    const row = await header.boundingBox();
    assert.ok(rect && row, 'The control and its row must have screen bounds.');
    return [rect.x - row.x, rect.y - row.y, rect.width, rect.height];
  };

  for (const prefix of ['drag', 'visible']) {
    const positions = await viewer.locator(
      `[data-track-gutter-row] :is(button, input)[data-testid^="track-gutter-${prefix}-"]`
    ).evaluateAll(controls => controls.map(control => control.getBoundingClientRect().x));
    assert.ok(positions.length > await groups.count(), 'Include individual tracks in the view.');
    assert.equal(new Set(positions).size, 1, `All ${prefix} controls must line up.`);
  }
  const labelOffsets = await viewer.locator('[data-track-gutter-row]').evaluateAll(rows =>
    rows.flatMap(row => {
      const label = row.querySelector('[data-testid^="track-gutter-name-"]');
      const check = row.querySelector('input[type="checkbox"]');
      if (!check || !label?.firstChild) return [];
      const range = document.createRange();
      range.setStart(label.firstChild, 0);
      range.setEnd(label.firstChild, 1);
      const glyph = range.getBoundingClientRect();
      const box = check.getBoundingClientRect();
      return [Math.abs(glyph.y + glyph.height / 2 - box.y - box.height / 2)];
    })
  );
  assert.ok(labelOffsets.every(offset => offset < 3), 'Each label must begin on its checkbox line.');
  await header.hover();
  const initial = await offset(target);
  const gear = await offset(settings);
  assert.ok(initial[0] + initial[2] <= gear[0], 'Focus and settings hit targets must be separate.');
  try {
    await target.click();
    await expect(target).toHaveAttribute('aria-pressed', 'true');
    await expect.poll(() => offset(target)).toEqual(initial);
    await target.click();
    await expect(target).toHaveAttribute('aria-pressed', 'false');
    await expect.poll(() => offset(target)).toEqual(initial);
  } finally {
    if (await exit.isVisible()) await exit.click();
  }
  console.log('Group and track controls align. The focus button retains its bounds on entry and exit.');
} finally {
  await browser.close();
}
