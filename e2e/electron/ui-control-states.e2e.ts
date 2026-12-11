// @electron-lane linux
import { exerciseGrayFormStates } from '../helpers/gray-form-states';
import { collectPageErrors, expect, test } from './electron-fixtures';

for (const theme of ['light', 'dark'] as const) {
  test(`gray controls keep one editing line and return to no stroke in ${theme}`, async ({
    page,
  }, testInfo) => {
    const errors = collectPageErrors(page);
    const states = await exerciseGrayFormStates(page, theme);
    expect(errors).toEqual([]);
    await testInfo.attach('computed-gray-control-states', {
      body: JSON.stringify(states, null, 2),
      contentType: 'application/json',
    });
  });
}
