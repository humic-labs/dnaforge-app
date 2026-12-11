import { expect, test as base, type ElectronApplication } from '@playwright/test';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

type ImportSession = {
  userDataDir: string;
  sourceDir: string;
  looseDir: string;
  launch: () => Promise<ElectronApplication>;
};

export function workspaceImportTest(
  launch: (profile: string) => Promise<ElectronApplication>,
  close: (app: ElectronApplication) => Promise<void>
) {
  return base.extend<{ importSession: ImportSession }>({
    importSession: async ({}, use) => {
      const parent = join(homedir(), '.waypoint-test');
      mkdirSync(parent, { recursive: true });
      const root = mkdtempSync(join(parent, 'workspace-import-'));
      const userDataDir = join(root, 'profile');
      const sourceDir = join(root, 'source');
      const looseDir = join(root, 'loose');
      let app: ElectronApplication | undefined;
      try {
        for (const dir of [userDataDir, sourceDir, looseDir]) mkdirSync(dir);
        writeFileSync(join(userDataDir, '.welcome-seen'), new Date().toISOString());
        await use({
          userDataDir,
          sourceDir,
          looseDir,
          launch: async () => {
            if (app) {
              await close(app);
              app = undefined;
            }
            app = await launch(userDataDir);
            const profile = await app.evaluate(({ app }) => app.getPath('userData'));
            expect(realpathSync(profile)).toBe(realpathSync(userDataDir));
            return app;
          },
        });
      } finally {
        if (app) await close(app);
        rmSync(root, { recursive: true, force: true });
      }
    },
  });
}
