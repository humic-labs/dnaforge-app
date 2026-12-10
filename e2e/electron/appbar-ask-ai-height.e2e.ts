// @electron-lane linux
import { test, expect } from './electron-fixtures';

test('Ask AI matches the Feedback button height and alignment', async ({
  page,
}, testInfo) => {
  const toolbar = page.getByTestId('application-top-bar');
  const askAi = toolbar.getByTestId('appbar-ask-ai-button');
  const feedback = toolbar.getByRole('button', { name: 'Send feedback', exact: true });
  await expect(toolbar).toBeVisible();
  await testInfo.attach('application-toolbar', {
    body: await toolbar.screenshot(),
    contentType: 'image/png',
  });
  await expect(askAi).toBeVisible();
  await expect(askAi).toHaveAccessibleName('Ask AI');
  await expect(feedback).toBeVisible();
  const geometry = await toolbar.evaluate((element) => {
    const askAi = element.querySelector<HTMLButtonElement>('[data-testid="appbar-ask-ai-button"]');
    const feedback = element.querySelector<HTMLButtonElement>('button[aria-label="Send feedback"]');
    if (!askAi || !feedback) throw new Error('Both native toolbar actions must be present');
    const measure = (button: HTMLButtonElement) => {
      const rect = button.getBoundingClientRect();
      const style = getComputedStyle(button);
      return {
        height: rect.height,
        top: rect.top,
        centerY: rect.top + rect.height / 2,
        left: rect.left,
        right: rect.right,
        sharedSizingClass: button.classList.contains('appbar-action'),
        cssHeight: style.height,
        paddingTop: style.paddingTop,
        paddingBottom: style.paddingBottom,
        lineHeight: style.lineHeight,
      };
    };
    return { askAi: measure(askAi), feedback: measure(feedback) };
  });
  await testInfo.attach('toolbar-action-geometry', {
    body: JSON.stringify(geometry, null, 2),
    contentType: 'application/json',
  });
  expect(geometry.askAi.height).toBeCloseTo(24, 2);
  expect(geometry.askAi.height).toBeCloseTo(geometry.feedback.height, 2);
  expect(geometry.askAi.top).toBeCloseTo(geometry.feedback.top, 2);
  expect(geometry.askAi.centerY).toBeCloseTo(geometry.feedback.centerY, 2);
  expect(geometry.askAi.right).toBeLessThanOrEqual(geometry.feedback.left);
  expect(geometry.askAi.sharedSizingClass).toBe(true);
  expect(geometry.feedback.sharedSizingClass).toBe(true);
  expect(geometry.askAi.cssHeight).toBe(geometry.feedback.cssHeight);
  expect(geometry.askAi.paddingTop).toBe(geometry.feedback.paddingTop);
  expect(geometry.askAi.paddingBottom).toBe(geometry.feedback.paddingBottom);
  expect(geometry.askAi.lineHeight).toBe(geometry.feedback.lineHeight);
});
