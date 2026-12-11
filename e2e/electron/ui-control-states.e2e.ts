// @electron-lane linux
import { jsonAttachment } from '../helpers/test-attachments';
import { exerciseGrayFormStates } from '../helpers/gray-form-states';
import { expect, test } from './electron-fixtures';

for (const theme of ['light', 'dark'] as const) {
  test(`gray controls keep one editing line and return to no stroke in ${theme}`, async ({
    page,
  }, testInfo) => {
    const errors: string[] = [];
    page.on('pageerror', (error) => errors.push(error.message));
    const states = await exerciseGrayFormStates(page, theme);
    expect(errors).toEqual([]);
    await testInfo.attach('computed-gray-control-states', jsonAttachment(states, 2));
  });
}
