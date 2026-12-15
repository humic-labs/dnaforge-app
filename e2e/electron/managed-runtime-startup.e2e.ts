// @electron-lane linux
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdir } from 'node:fs/promises';
import { test, expect, ELECTRON_E2E_API_PORT } from './electron-fixtures';

const execute = promisify(execFile);

test('a failed windowless owner exits nonzero after normal shutdown without affecting the running app', async ({
  electronApp,
  page,
}, testInfo) => {
  await expect(page.getByTestId('files-button')).toBeVisible();
  const original = await electronApp.evaluate(({ app, BrowserWindow }) => ({
    executable: process.execPath,
    entry: process.argv[1],
    profile: app.getPath('userData'),
    windows: BrowserWindow.getAllWindows().length,
  }));
  const profile = testInfo.outputPath('failed-owner-profile');
  await mkdir(profile, { recursive: true });
  const failed = await execute(
    original.executable,
    [
      original.entry,
      '--e2e',
      '--managed-runtime',
      `--user-data-dir=${profile}`,
      `--e2e-owned-sidecar-port=${ELECTRON_E2E_API_PORT}`,
      ...(process.env.CI ? ['--no-sandbox'] : []),
    ],
    {
      env: {
        ...process.env,
        NODE_ENV: 'test',
        WAYPOINT_TEST: '1',
        ELECTRON_DISABLE_GPU: '1',
        DNAFORGE_NATIVE_DOCUMENT_TOKEN: '',
        DNAFORGE_NATIVE_DOCUMENT_OWNER_ID: '',
        DNAFORGE_NATIVE_DOCUMENT_URL: '',
      },
      timeout: 15_000,
      encoding: 'utf8',
    }
  ).then(
    (result) => ({ ...result, code: 0 }),
    (error: { code: number; stdout: string; stderr: string }) => error
  );
  expect(failed.stderr).toContain(
    'The managed runtime requires its own native document authority.'
  );
  expect(failed.code, failed.stdout + failed.stderr).toBe(1);
  expect(
    await electronApp.evaluate(({ app, BrowserWindow }) => ({
      profile: app.getPath('userData'),
      windows: BrowserWindow.getAllWindows().length,
    }))
  ).toEqual({ profile: original.profile, windows: original.windows });
});
