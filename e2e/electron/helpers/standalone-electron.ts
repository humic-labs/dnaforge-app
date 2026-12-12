import { _electron, type ElectronApplication, type Page } from '@playwright/test';
import { ELECTRON_MAIN } from './electron-application-paths';

export function standaloneElectronLaunchOptions(
  userDataDir: string,
  {
    workspaceDir,
    sidecarPort,
    disableGpu = true,
  }: { workspaceDir?: string; sidecarPort?: string; disableGpu?: boolean } = {}
) {
  const { DESKTOP_DEV_PORT: _unused, ...env } = process.env;
  const sandbox = process.env.CI ? ['--no-sandbox'] : [];
  const profile = [`--user-data-dir=${userDataDir}`, '--e2e'];
  if (sidecarPort !== undefined) profile.push(`--e2e-owned-sidecar-port=${sidecarPort}`);
  const args =
    workspaceDir === undefined
      ? [ELECTRON_MAIN, ...profile, ...sandbox]
      : [
          '--password-store=basic',
          ...sandbox,
          ELECTRON_MAIN,
          `--workspace=${workspaceDir}`,
          ...profile,
        ];
  return {
    args,
    env: {
      ...env,
      ...(disableGpu ? { ELECTRON_DISABLE_GPU: '1' } : {}),
      NODE_ENV: 'test',
      WAYPOINT_TEST: '1',
    },
    timeout: 30_000,
  };
}

export function launchStandaloneElectron(
  userDataDir: string,
  options?: Parameters<typeof standaloneElectronLaunchOptions>[1]
): Promise<ElectronApplication> {
  return _electron.launch(standaloneElectronLaunchOptions(userDataDir, options));
}

export async function waitForFilesWindow(
  app: ElectronApplication,
  timeout = 20_000
): Promise<Page> {
  const page = await app.firstWindow();
  await page.waitForLoadState('domcontentloaded');
  await page.waitForSelector('[data-testid="files-button"]', { timeout });
  return page;
}
