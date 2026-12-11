// @electron-lane macos-gpu

import { expect, test } from './electron-fixtures';
import { registerUpdaterOperationRecoveryTests } from './updater-operation-recovery-suite';

test.beforeAll(() => {
  expect(process.platform).toBe('darwin');
});

registerUpdaterOperationRecoveryTests();
