import { _electron, test as base, type ElectronApplication } from '@playwright/test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { standaloneElectronLaunchOptions } from '../helpers/standalone-electron';
import { waitForSidecarHttpStatus } from '../helpers/sidecar-health';

type SidecarSession = { app: ElectronApplication; apiUrl: string; dbPath: string };

export function isolatedSidecarTest(port: string, env: Record<string, string>) {
  return base.extend<{ sidecarSession: SidecarSession }>({
    sidecarSession: async ({}, use) => {
      const parent = join(homedir(), '.waypoint-test');
      mkdirSync(parent, { recursive: true });
      const profile = mkdtempSync(join(parent, 'sidecar-session-'));
      const dbPath = join(profile, 'control-plane.sqlite3');
      const apiUrl = `http://127.0.0.1:${port}`;
      let app: ElectronApplication | undefined;
      try {
        writeFileSync(join(profile, '.welcome-seen'), new Date().toISOString());
        const options = standaloneElectronLaunchOptions(profile, {
          sidecarPort: port,
          disableGpu: Boolean(process.env.CI),
        });
        app = await _electron.launch({
          ...options,
          env: { ...options.env, ...env, DNAFORGE_SIDECAR_DB_PATH: dbPath },
        });
        await waitForSidecarHttpStatus(apiUrl, {
          timeout: 60_000,
          intervals: [500],
          requestTimeout: 2000,
        });
        await use({ app, apiUrl, dbPath });
      } finally {
        try {
          await app?.close();
        } finally {
          rmSync(profile, { recursive: true, force: true });
        }
      }
    },
  });
}
