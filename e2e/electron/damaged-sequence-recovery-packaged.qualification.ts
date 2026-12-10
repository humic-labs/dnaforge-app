// @electron-lane manual: exact signed macOS app via WAYPOINT_APP_PATH and DNAFORGE_EXPECTED_PACKAGED_VERSION
import { expect, test } from '@playwright/test';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { parseGenBankFull } from '@waypoint/sequence-utils';
import { writeTelemetrySuppressionFence } from '@waypoint/analytics-policy/telemetry-suppression-fence';
import { assertCanvasHasContentEventually } from '../helpers/canvas-pixel-assertions';
import { createTestWorkspace } from './fixtures/git-workspace';
import { launchPackagedElectronOverCdp } from './helpers/packaged-electron-cdp';

test('the signed app recovers the exact damaged .dnas and reopens its saved package', async () => {
  test.skip(process.platform !== 'darwin', 'This installed-artifact qualification requires macOS.');
  test.setTimeout(240_000);
  const appPath = process.env.WAYPOINT_APP_PATH && resolve(process.env.WAYPOINT_APP_PATH);
  const expectedVersion = process.env.DNAFORGE_EXPECTED_PACKAGED_VERSION;
  if (!appPath || !expectedVersion)
    throw new Error('WAYPOINT_APP_PATH and DNAFORGE_EXPECTED_PACKAGED_VERSION are required.');
  expect(existsSync(appPath)).toBe(true);
  const fixture = readFileSync(
    join(
      __dirname,
      '../../test-fixtures/loose-sequences/S288C_YPRWdelta20_YPRWdelta20_genomic.dnas'
    )
  );
  const sha256 = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');
  expect(sha256(fixture)).toBe('ac593815510e2f109473feb4b9595b43e553cb3781ae86e0726552ff5032d473');
  const expected = fixture.toString('utf8').split('\n').slice(1).join('').replace('`', 'N');
  expect(expected.length).toBe(339);
  expect(expected[137]).toBe('N');
  const parent = join(homedir(), '.waypoint-test');
  mkdirSync(parent, { recursive: true });
  const root = mkdtempSync(join(parent, 'e2e4130-signed-recovery-'));
  const userData = join(root, 'profile');
  mkdirSync(userData);
  writeFileSync(join(userData, '.welcome-seen'), new Date().toISOString());
  writeTelemetrySuppressionFence({
    userDataPath: userData,
    reason: 'packaged_validation_test',
    expiresAtMs: Date.now() + 60 * 60 * 1000,
  });
  const seed = createTestWorkspace({ name: 'e2e4130-signed-recovery' });
  const environment: NodeJS.ProcessEnv = {
    ...process.env,
    DNAFORGE_BACKGROUND_WINDOW: '1',
    DNAFORGE_OPERATION_RUNTIME_DIR: join(root, 'runtimes'),
    DNAFORGE_SIDECAR_DB_PATH: join(userData, 'sidecar-control-plane.sqlite3'),
    DNAFORGE_OFFLINE_ANNOTATION: '1',
  };
  for (const key of [
    'API_PORT',
    'DESKTOP_DEV_PORT',
    'ELECTRON_RUN_AS_NODE',
    'DNAFORGE_OPERATION_CONNECTION_FILE',
  ])
    delete environment[key];
  const launch = (workspace: string) =>
    launchPackagedElectronOverCdp({
      executablePath: join(appPath, 'Contents/MacOS/DNAForge'),
      args: [`--user-data-dir=${userData}`, `--workspace=${workspace}`],
      env: environment,
      timeoutMs: 90_000,
    });
  let session: Awaited<ReturnType<typeof launchPackagedElectronOverCdp>> | undefined;
  let completed = false;
  try {
    session = await launch(seed.dir);
    await expect(session.page.getByTestId('files-button')).toBeVisible();
    const projectRoot = await session.page.evaluate(async () => {
      const project = await window.electronAPI.workspace.createEmptyWorkspace({
        name: 'Exact damaged sequence recovery',
      });
      return project.rootPath;
    });
    await session.app.close();
    session = undefined;
    const source = join(projectRoot, 'damaged.dnas');
    writeFileSync(source, fixture);
    session = await launch(projectRoot);
    const { page } = session;
    const errors: string[] = [];
    page.on('pageerror', (error) => errors.push(error.message));
    page.on('requestfailed', (request) => {
      if (/\/assets\/|\.wasm(?:$|\?)/u.test(request.url()))
        errors.push(`${request.url()}: ${request.failure()?.errorText ?? 'failed'}`);
    });
    const identity = await session.evaluateMain<{
      packaged: boolean;
      version: string;
      appPath: string;
    }>(
      "(() => { const {app} = process.getBuiltinModule('module').createRequire(process.execPath)('electron'); return {packaged:app.isPackaged,version:app.getVersion(),appPath:app.getAppPath()}; })()"
    );
    expect(identity.packaged).toBe(true);
    expect(identity.version).toBe(expectedVersion);
    expect(await page.evaluate(() => typeof window.__test)).toBe('undefined');
    await expect(page.getByTestId('files-button')).toBeVisible();
    if (!(await page.getByTestId('files-sidebar').isVisible()))
      await page.getByTestId('files-button').click();
    await page
      .locator(`[data-testid="file-tree-item"][data-entry-path="${source}"]`)
      .first()
      .dblclick();
    await expect(page.getByTestId('sequence-error')).toContainText(
      'Line 4: Invalid sequence character "`" at column 18'
    );
    const recover = page.getByTestId('loose-sequence-package-recover');
    await expect(recover).toBeVisible();
    await test.info().attach('signed-before-recovery', {
      body: await page.screenshot(),
      contentType: 'image/png',
    });
    await recover.click();
    const packageRoot = join(projectRoot, 'damaged recovered');
    const marker = join(packageRoot, '.forge/plasmid.json');
    await expect.poll(() => existsSync(marker)).toBe(true);
    const meta = JSON.parse(readFileSync(marker, 'utf8'));
    const evidence = meta.members.find(
      (member: { role: string }) => member.role === 'evidence-input'
    );
    expect(evidence?.replaceable).toBe(false);
    expect(readFileSync(join(packageRoot, evidence.path))).toEqual(fixture);
    expect(readFileSync(source)).toEqual(fixture);
    const productPath = join(packageRoot, meta.product.file);
    const parsed = parseGenBankFull(readFileSync(productPath, 'utf8'));
    expect(parsed.sequence.toUpperCase()).toBe(expected);
    expect(parsed.annotations).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ name: 'Recovered unknown base', start: 137, end: 138 }),
      ])
    );
    await expect(page.getByTestId('sequence-loaded')).toBeVisible();
    await expect(page.getByTestId('sequence-error')).toHaveCount(0);
    await assertCanvasHasContentEventually(page, 'sequence-viewer-container', {
      minNonBackground: 100,
    });
    await page
      .getByTestId(/^tab-close-/u)
      .last()
      .click();
    await expect(page.getByTestId('sequence-loaded')).toHaveCount(0);
    await page
      .locator(`[data-testid="file-tree-item"][data-entry-path="${packageRoot}"]`)
      .first()
      .dblclick();
    await expect(page.getByTestId('sequence-loaded')).toBeVisible();
    await expect(page.getByTestId('sequence-error')).toHaveCount(0);
    await assertCanvasHasContentEventually(page, 'sequence-viewer-container', {
      minNonBackground: 100,
    });
    expect(parseGenBankFull(readFileSync(productPath, 'utf8')).sequence.toUpperCase()).toBe(
      expected
    );
    expect(readFileSync(source)).toEqual(fixture);
    expect(errors).toEqual([]);
    await test
      .info()
      .attach('signed-after-reopen', { body: await page.screenshot(), contentType: 'image/png' });
    await test.info().attach('signed-recovery-state', {
      body: JSON.stringify({
        identity,
        root,
        sourceSha256: sha256(fixture),
        expected,
        meta,
        errors,
      }),
      contentType: 'application/json',
    });
    completed = true;
  } catch (error) {
    if (session)
      await test
        .info()
        .attach('signed-main-output', { body: session.mainOutput(), contentType: 'text/plain' });
    throw error;
  } finally {
    if (session) await session.app.close();
    if (completed) {
      rmSync(root, { recursive: true, force: true });
      seed.cleanup();
    }
  }
});
