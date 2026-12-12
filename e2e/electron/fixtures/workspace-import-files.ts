import { expect, type ElectronApplication } from '@playwright/test';
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { assertFixtureLaunchCustody, test as electronTest } from '../electron-fixtures';

export async function expectImportProfile(app: ElectronApplication, path: string) {
  const profile = await app.evaluate(({ app }) => app.getPath('userData'));
  expect(realpathSync(profile)).toBe(realpathSync(path));
}

type ImportFiles = { userDataDir: string; sourceDir: string; looseDir: string };

export const test = electronTest.extend<{ importFiles: ImportFiles }>({
  startupMode: 'empty-e2e',
  electronApp: async ({ importFiles, electronApp }, use) => {
    await expectImportProfile(electronApp, importFiles.userDataDir);
    await use(electronApp);
  },
  importFiles: async ({ userDataProfile }, use) => {
    const parent = join(homedir(), '.waypoint-test');
    mkdirSync(parent, { recursive: true });
    const root = mkdtempSync(join(parent, 'workspace-import-'));
    try {
      const sourceDir = join(root, 'source');
      const looseDir = join(root, 'loose');
      mkdirSync(sourceDir);
      mkdirSync(looseDir);
      await use({ userDataDir: userDataProfile.path, sourceDir, looseDir });
    } finally {
      assertFixtureLaunchCustody();
      rmSync(root, { recursive: true, force: true });
    }
  },
});
