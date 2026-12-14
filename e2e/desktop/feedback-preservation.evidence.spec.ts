import { test, expect } from './base-fixtures';

test('@evidence feedback keeps a cancelled draft and clears only a successful current submission', async ({
  desktopPage: page,
}, testInfo) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.getByRole('button', { name: 'Send feedback', exact: true }).click();
  const input = page.getByRole('textbox', { name: 'Feedback message' });
  await input.fill('harmless browser draft decoy');
  expect(
    await input.evaluate((element) =>
      Boolean(element.closest('[data-analytics-block].ph-no-capture'))
    )
  ).toBe(true);
  await page.getByRole('button', { name: 'Cancel', exact: true }).click();
  await expect(input).toBeHidden();
  await page.getByRole('button', { name: 'Send feedback', exact: true }).click();
  await expect(input).toHaveValue('harmless browser draft decoy');
  await page.screenshot({ path: testInfo.outputPath('feedback-draft-preserved.png') });
  await page.getByRole('button', { name: 'Send', exact: true }).click();
  await expect(input).toBeHidden();
  await page.getByRole('button', { name: 'Send feedback', exact: true }).click();
  await expect(input).toHaveValue('');
  expect(errors).toEqual([]);
});
