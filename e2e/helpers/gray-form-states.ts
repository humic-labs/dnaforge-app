import { expect, type Locator, type Page } from '@playwright/test';

async function appearance(field: Locator) {
  return field.evaluate(async (node) => {
    await Promise.all(node.getAnimations().map((animation) => animation.finished));
    const style = getComputedStyle(node);
    const rgba = (value: string) => {
      const parts = value.match(/[\d.]+/g)?.map(Number) ?? [];
      return { channels: parts.slice(0, 3), alpha: parts[3] ?? 1 };
    };
    return {
      background: rgba(style.backgroundColor),
      borderAlpha: rgba(style.borderTopColor).alpha,
      borderAlphas: [
        style.borderTopColor,
        style.borderRightColor,
        style.borderBottomColor,
        style.borderLeftColor,
      ].map((color) => rgba(color).alpha),
      widths: [
        style.borderTopWidth,
        style.borderRightWidth,
        style.borderBottomWidth,
        style.borderLeftWidth,
      ],
      radius: Number.parseFloat(style.borderTopLeftRadius),
      shadow: style.boxShadow,
      outline: {
        style: style.outlineStyle,
        width: Number.parseFloat(style.outlineWidth),
        alpha: rgba(style.outlineColor).alpha,
      },
    };
  });
}

function expectNoVisibleOutline(state: Awaited<ReturnType<typeof appearance>>) {
  expect(
    state.outline.style === 'none' || state.outline.width === 0 || state.outline.alpha === 0
  ).toBe(true);
}

async function resting(field: Locator) {
  await expect.poll(async () => (await appearance(field)).borderAlpha).toBe(0);
  const state = await appearance(field);
  expect(state.background.alpha).toBeGreaterThan(0);
  expect(new Set(state.background.channels).size).toBe(1);
  expect(state.radius).toBeGreaterThan(0);
  expect(state.borderAlphas).toEqual([0, 0, 0, 0]);
  expect(state.shadow).toBe('none');
  expectNoVisibleOutline(state);
  return state;
}

async function editing(field: Locator) {
  await field.focus();
  await field.press('Shift+Tab');
  await field.page().keyboard.press('Tab');
  await expect(field).toBeFocused();
  await expect.poll(async () => (await appearance(field)).borderAlpha).toBeGreaterThan(0);
  const state = await appearance(field);
  expect(state.widths).toEqual(['1px', '1px', '1px', '1px']);
  expect(state.borderAlphas.every((alpha) => alpha > 0)).toBe(true);
  expect(state.shadow).toBe('none');
  expectNoVisibleOutline(state);
  return state;
}

export async function exerciseGrayFormStates(
  page: Page,
  theme: 'light' | 'dark',
  capture?: (state: string) => Promise<void>
) {
  await page.getByTestId('settings-button').click();
  await page.getByTestId('settings-nav-appearance').click();
  await page.getByTestId(`theme-toggle-${theme}`).click();
  await expect
    .poll(() => page.locator('html').evaluate((node) => node.classList.contains('dark')))
    .toBe(theme === 'dark');

  const picker = page.getByTestId('display-scale-select');
  const blurTarget = page.getByTestId('settings-nav-appearance');
  await blurTarget.focus();
  const pickerIdle = await resting(picker);
  const pickerEditing = await editing(picker);
  expect(pickerEditing.background).toEqual(pickerIdle.background);
  await picker.press('ArrowDown');
  await expect(page.getByTestId('display-scale-select-menu')).toBeVisible();
  await picker.press('Escape');
  await expect(page.getByTestId('display-scale-select-menu')).toHaveCount(0);
  await expect(picker).toBeFocused();
  await blurTarget.focus();
  const pickerBlurred = await resting(picker);
  expect(pickerBlurred.background).toEqual(pickerIdle.background);

  await page.getByRole('button', { name: 'Send feedback', exact: true }).click();
  const field = page.getByPlaceholder('Tell us what you think, or report a bug...');
  const cancel = page.getByRole('button', { name: 'Cancel', exact: true });
  await field.fill('Unsent UI regression example');
  await expect(page.getByRole('button', { name: 'Send', exact: true })).toBeEnabled();
  await cancel.focus();
  const idle = await resting(field);
  await capture?.('idle');
  const focused = await editing(field);
  expect(focused.background).toEqual(idle.background);
  await capture?.('editing');
  await cancel.focus();
  const blurred = await resting(field);
  expect(blurred.background).toEqual(idle.background);
  await capture?.('blurred');
  await cancel.click();
  await expect(field).toHaveCount(0);
  return {
    theme,
    picker: { idle: pickerIdle, editing: pickerEditing, blurred: pickerBlurred },
    textarea: { idle, editing: focused, blurred },
  };
}
