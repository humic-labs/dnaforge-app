import type { ElectronApplication } from '@playwright/test';
import { realpathSync } from 'node:fs';
import { dirname, join } from 'node:path';

export const ELECTRON_APPLICATION_ROOT = realpathSync(join(__dirname, '../../..'));
export const ELECTRON_MAIN =
  process.env.DNAFORGE_E2E_ISOLATED_MAIN ??
  join(ELECTRON_APPLICATION_ROOT, 'apps/desktop/out/main/index.js');
export const BUILD_ENV_LOCAL = join(dirname(ELECTRON_MAIN), '.env.local');
export const API_DIR = join(ELECTRON_APPLICATION_ROOT, 'apps/api');

export function readElectronRuntime(app: ElectronApplication) {
  return app.evaluate(({ app }) => ({
    version: app.getVersion(),
    appPath: app.getAppPath(),
    executable: process.execPath,
  }));
}
