import path from 'node:path';
import { exerciseGrayFormStates } from '../helpers/gray-form-states';
import { expect, test } from './evidence-fixtures';

for (const theme of ['light', 'dark'] as const) {
  test(
    `gray controls have no resting stroke and one editing line in ${theme}`,
    { tag: '@evidence' },
    async ({ desktopPage, evidenceScreenshotDir }) => {
      const errors: string[] = [];
      desktopPage.on('pageerror', (error) => errors.push(error.message));
      await exerciseGrayFormStates(desktopPage, theme, async (state) => {
        await desktopPage.screenshot({
          path: path.join(evidenceScreenshotDir, `gray-${theme}-${state}.png`),
        });
      });
      expect(errors).toEqual([]);
    }
  );
}
