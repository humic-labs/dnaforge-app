// @electron-lane linux
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test as base } from './electron-fixtures';
import { createTestWorkspace, type TestWorkspace } from './fixtures/git-workspace';
import { createVisualCapture } from './helpers/visual-capture';
import {
  captureTextSaveCloseChange,
  TEXT_SAVE_CLOSE_CHANGES,
} from './helpers/text-save-close-visual-driver';

const test = base.extend<{ workspace: TestWorkspace }>({
  workspace: async ({ browserName }, use) => {
    void browserName;
    const workspace = createTestWorkspace({ name: 'P11 visual save and close' });
    writeFileSync(join(workspace.dir, 'P11 notes.txt'), 'P11 saved baseline.\n');
    writeFileSync(join(workspace.dir, 'P11 samples.csv'), 'sample,condition\nA1,control\n');
    workspace.git('add .');
    workspace.git('commit -m "Add P11 visual fixtures"');
    try {
      await use(workspace);
    } finally {
      workspace.cleanup();
    }
  },
});

test.describe('text save and close', () => {
  test.describe.configure({ retries: 0 });
  for (const change of TEXT_SAVE_CLOSE_CHANGES) {
    test(change, async ({ page, electronApp, workspace }, testInfo) => {
      test.setTimeout(180_000);
      await captureTextSaveCloseChange(
        { page, electronApp, workspace, testInfo, capture: createVisualCapture(testInfo) },
        change
      );
    });
  }
});
