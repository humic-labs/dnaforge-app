// @electron-lane macos-gpu

import { expect, test } from './electron-fixtures';
import { registerUpdaterInstallIntentLineageTests } from './updater-install-intent-lineage-suite';

test.beforeAll(() => {
  expect(process.platform).toBe('darwin');
});

registerUpdaterInstallIntentLineageTests();
