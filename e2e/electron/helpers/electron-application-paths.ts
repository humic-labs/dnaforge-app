import { TEST_PROFILE_ENV } from '../../../apps/desktop/src/main/config';
import type { ElectronApplication } from '@playwright/test';
import { realpathSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export const ELECTRON_APPLICATION_ROOT = realpathSync(join(__dirname, '../../..'));
export const ELECTRON_MAIN =
  process.env.DNAFORGE_E2E_ISOLATED_MAIN ??
  join(ELECTRON_APPLICATION_ROOT, 'apps/desktop/out/main/index.js');
export const API_DIR = join(ELECTRON_APPLICATION_ROOT, 'apps/api');

export function configureTestSidecar(profile: string, port?: string | number): void {
  writeFileSync(join(profile, TEST_PROFILE_ENV), port === undefined ? '' : `API_PORT=${port}\n`);
}

export function readElectronRuntime(app: ElectronApplication) {
  return app.evaluate(({ app }) => ({
    version: app.getVersion(),
    appPath: app.getAppPath(),
    executable: process.execPath,
  }));
}
