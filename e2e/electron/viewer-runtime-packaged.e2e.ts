// @electron-lane manual: runs against a packaged app build named by WAYPOINT_APP_PATH
import { expect, test, type Locator } from '@playwright/test';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, join, resolve } from 'node:path';
import sharp from 'sharp';

import { writeTelemetrySuppressionFence } from '@waypoint/analytics-policy/telemetry-suppression-fence';
import { createTestWorkspace } from './fixtures/git-workspace';
import { launchPackagedElectronOverCdp } from './helpers/packaged-electron-cdp';

const appPath = process.env.WAYPOINT_APP_PATH ? resolve(process.env.WAYPOINT_APP_PATH) : null;

async function expectPaintedCanvas(canvas: Locator, label: string): Promise<void> {
  const screenshot = await canvas.screenshot();
  const { data, info } = await sharp(screenshot)
    .ensureAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
  const reference = [data[0] ?? 0, data[1] ?? 0, data[2] ?? 0];
  let opaque = 0;
  let pixelsDifferentFromBackground = 0;
  for (let offset = 0; offset < data.length; offset += 4) {
    if ((data[offset + 3] ?? 0) > 8) opaque += 1;
    const difference =
      Math.abs((data[offset] ?? 0) - reference[0]) +
      Math.abs((data[offset + 1] ?? 0) - reference[1]) +
      Math.abs((data[offset + 2] ?? 0) - reference[2]);
    if (difference > 24) pixelsDifferentFromBackground += 1;
  }

  expect(info.width, `${label} canvas width`).toBeGreaterThan(100);
  expect(info.height, `${label} canvas height`).toBeGreaterThan(100);
  expect(opaque, `${label} canvas must contain opaque pixels`).toBeGreaterThan(1_000);
  expect(
    pixelsDifferentFromBackground,
    `${label} canvas must contain rendered content, not one flat color`
  ).toBeGreaterThan(500);
}

test('packaged MolStar and Pixi viewers paint without raw dependency trees', async () => {
  test.setTimeout(180_000);
  test.skip(
    process.platform !== 'darwin' || !appPath,
    'Packaged viewer proof requires WAYPOINT_APP_PATH on macOS.'
  );
  if (!appPath) throw new Error('WAYPOINT_APP_PATH is required.');
  expect(existsSync(appPath), `Packaged app does not exist at ${appPath}`).toBe(true);

  const workspace = createTestWorkspace({
    name: 'e2e2590-packaged-viewers',
    fixture: 'smallCircular',
    additionalFiles: ['structure1fs0Pdb'],
  });
  const userData = mkdtempSync(join(homedir(), '.waypoint-test/e2e2590-packaged-viewers-'));
  writeFileSync(join(userData, '.welcome-seen'), new Date().toISOString());
  writeTelemetrySuppressionFence({
    userDataPath: userData,
    reason: 'packaged_validation_test',
    expiresAtMs: Date.now() + 60 * 60 * 1_000,
  });

  const environment: NodeJS.ProcessEnv = {
    ...process.env,
    HOME: homedir(),
    NODE_ENV: 'test',
    WAYPOINT_TEST: '1',
    DNAFORGE_OFFLINE_ANNOTATION: '1',
  };
  for (const key of [
    'API_PORT',
    'DESKTOP_DEV_PORT',
    'ELECTRON_DISABLE_GPU',
    'ELECTRON_RUN_AS_NODE',
  ]) {
    delete environment[key];
  }

  let session: Awaited<ReturnType<typeof launchPackagedElectronOverCdp>> | undefined;
  try {
    session = await launchPackagedElectronOverCdp({
      executablePath: join(appPath, 'Contents/MacOS/DNAForge'),
      args: [`--user-data-dir=${userData}`, `--workspace=${workspace.dir}`, '--lang=fr'],
      env: environment,
      timeoutMs: 120_000,
    });
    const { page } = session;
    const runtimeErrors: string[] = [];
    page.on('pageerror', (error) => runtimeErrors.push(error.message));
    page.on('console', (message) => {
      if (
        message.type() === 'error' &&
        /molstar|pixi|wasm|chunk|module|worker/iu.test(message.text())
      ) {
        runtimeErrors.push(message.text());
      }
    });
    page.on('requestfailed', (request) => {
      if (/\/assets\/|\.wasm(?:$|\?)/iu.test(request.url())) {
        runtimeErrors.push(
          `${request.method()} ${request.url()}: ${request.failure()?.errorText ?? 'failed'}`
        );
      }
    });

    expect(await page.evaluate(() => typeof window.__test)).toBe('undefined');
    expect(await page.evaluate(() => document.documentElement.lang)).toBe('en');
    await page.getByTestId('files-button').click();
    if ((await page.getByTestId('files-sidebar').getAttribute('aria-hidden')) === 'true') {
      await page.getByTestId('files-button').click();
    }

    const structureFile = page.locator(
      '[data-testid="file-tree-item"][data-entry-name="1FS0.pdb"]'
    );
    await expect(structureFile).toBeVisible({ timeout: 30_000 });
    await structureFile.dblclick();
    const structurePanel = page.getByTestId('structure-3d-panel');
    await expect(structurePanel).toBeVisible({ timeout: 30_000 });
    const molstarCanvas = structurePanel.locator('.molstar-viewer-container canvas').first();
    await expect(molstarCanvas).toBeVisible({ timeout: 60_000 });
    await expectPaintedCanvas(molstarCanvas, 'MolStar');
    await expect(structurePanel).not.toContainText('3D structure rendering failed');

    const sequenceFile = page.locator(
      `[data-testid="file-tree-item"][data-entry-path$="${basename(workspace.gbFile)}"]`
    );
    await expect(sequenceFile).toBeVisible({ timeout: 30_000 });
    await sequenceFile.dblclick();
    await expect(page.getByTestId('sequence-loaded')).toBeVisible({ timeout: 30_000 });
    const pixiCanvas = page
      .locator('[data-testid="sequence-minimap"][data-minimap-type="webgl"] canvas')
      .first();
    await expect(pixiCanvas).toBeVisible({ timeout: 30_000 });
    await expectPaintedCanvas(pixiCanvas, 'Pixi');

    expect(runtimeErrors, 'Packaged viewer runtime errors').toEqual([]);
  } catch (error) {
    if (session) console.error(session.mainOutput());
    throw error;
  } finally {
    if (session) await session.app.close();
    rmSync(userData, { recursive: true, force: true });
    workspace.cleanup();
  }
});
