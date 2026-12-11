// @electron-lane linux
import type { InstalledMainTestGlobals } from '../../apps/desktop/src/main/test-bridge';
import type { ElectronApplication } from '@playwright/test';
import { createHash } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { test, expect } from './electron-fixtures';
import { updateIPC } from './helpers/update-ipc';

let feed: Server;
let feedVersion = '0.0.0';
const previous = new Map<string, string | undefined>();

test.beforeAll(async () => {
  const sha512 = createHash('sha512').update('').digest('base64');
  feed = createServer((_request, response) => {
    const asset = `DNAForge-${feedVersion}.zip`;
    response.writeHead(200, { 'Content-Type': 'text/yaml' });
    response.end(
      `version: ${feedVersion}\nfiles:\n  - url: ${asset}\n    sha512: ${sha512}\n    size: 0\npath: ${asset}\nsha512: ${sha512}\n`
    );
  });
  await new Promise<void>((resolve) => feed.listen(0, '127.0.0.1', resolve));
  for (const key of ['WAYPOINT_FORCE_UPDATER', 'WAYPOINT_UPDATE_FEED_URL']) {
    previous.set(key, process.env[key]);
  }
  process.env.WAYPOINT_FORCE_UPDATER = '1';
  process.env.WAYPOINT_UPDATE_FEED_URL = `http://127.0.0.1:${(feed.address() as AddressInfo).port}`;
});

test.afterAll(async () => {
  for (const [key, value] of previous) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  await new Promise<void>((resolve, reject) =>
    feed.close((error) => (error ? reject(error) : resolve()))
  );
});

async function configureProvider(app: ElectronApplication, outcome: 'current' | 'available') {
  feedVersion =
    outcome === 'current' ? await app.evaluate(({ app }) => app.getVersion()) : '999.0.0';
}

async function clickCheckForUpdates(app: ElectronApplication) {
  await app.evaluate(({ Menu }) => {
    const find = (items: Electron.MenuItem[]): Electron.MenuItem | undefined => {
      for (const item of items) {
        if (/^Check for Updates/.test(item.label)) return item;
        const nested = item.submenu && find(item.submenu.items);
        if (nested) return nested;
      }
      return undefined;
    };
    const item = find(Menu.getApplicationMenu()?.items ?? []);
    if (!item) throw new Error('Check for Updates menu item is missing');
    item.click();
  });
}

async function emitProviderEvent(
  app: ElectronApplication,
  event: 'download-progress' | 'error' | 'update-downloaded',
  percent = 0
) {
  if (event === 'download-progress') await updateIPC.sendProgress(app, percent);
  else if (event === 'error') await updateIPC.sendError(app, 'Invalid update payload', 'download');
  else await updateIPC.sendDownloaded(app, '999.0.0');
}

test('manual checks show current status, live progress, retry, and restart-ready feedback', async ({
  electronApp,
  page,
}) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  page.on('console', (message) => {
    if (message.type() === 'error' && /update|toast|ipc/i.test(message.text()))
      errors.push(message.text());
  });
  const current = page.locator('[data-toast-definition="update-current"]');
  const downloading = page.locator('[data-toast-definition="update-downloading"]');
  const ready = page.locator('[data-toast-definition="update-ready"]');
  const bar = page.getByRole('progressbar', { name: 'Update download progress' });
  await electronApp.evaluate(({ app }) => {
    (globalThis as unknown as InstalledMainTestGlobals).__waypointTest.stubQuitAndInstall(() =>
      app.quit()
    );
  });

  await configureProvider(electronApp, 'current');
  await clickCheckForUpdates(electronApp);
  await expect(current).toContainText('DNAForge is up to date');
  await test
    .info()
    .attach('manual-up-to-date', { body: await page.screenshot(), contentType: 'image/png' });

  await configureProvider(electronApp, 'available');
  await clickCheckForUpdates(electronApp);
  await expect(downloading).toContainText('Download in progress');
  await expect(current).toHaveCount(0);
  await expect(bar).toHaveAttribute('aria-valuenow', '0');
  await test
    .info()
    .attach('download-started', { body: await page.screenshot(), contentType: 'image/png' });

  await emitProviderEvent(electronApp, 'download-progress', 42.4);
  await expect(bar).toHaveAttribute('aria-valuenow', '42');
  await expect(downloading).toContainText('42%');
  await clickCheckForUpdates(electronApp);
  await expect(downloading).toHaveCount(1);
  await expect(bar).toHaveAttribute('aria-valuenow', '42');
  await test
    .info()
    .attach('download-progress', { body: await page.screenshot(), contentType: 'image/png' });

  await emitProviderEvent(electronApp, 'error');
  const failed = page.locator('[data-toast-definition="update-error"]');
  await expect(failed).toContainText('Update download was interrupted');
  await expect(bar).toHaveCount(0);
  await failed.getByRole('button', { name: 'Retry' }).click();
  await expect(downloading).toHaveCount(1);
  await expect(failed).toHaveCount(0);
  await emitProviderEvent(electronApp, 'download-progress', 100);
  await expect(bar).toHaveAttribute('aria-valuenow', '100');
  await expect(page.getByRole('button', { name: 'Restart now' })).toHaveCount(0);
  await emitProviderEvent(electronApp, 'update-downloaded');
  await expect(ready.getByRole('button', { name: 'Restart now' })).toBeVisible();
  await expect(bar).toHaveCount(0);
  await expect(downloading).toHaveCount(0);
  await test
    .info()
    .attach('restart-ready', { body: await page.screenshot(), contentType: 'image/png' });
  await test.info().attach('feedback-state', {
    body: JSON.stringify({
      current: await current.count(),
      downloading: await downloading.count(),
      ready: await ready.count(),
      errors,
    }),
    contentType: 'application/json',
  });
  expect(errors).toEqual([]);
});
