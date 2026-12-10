// @electron-lane manual: runs against a packaged app build named by WAYPOINT_APP_PATH
import { expect, test } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { writeTelemetrySuppressionFence } from '@waypoint/analytics-policy/telemetry-suppression-fence';
import { launchPackagedElectronOverCdp } from './helpers/packaged-electron-cdp';
import { recordedAnnotationReceipt } from './helpers/annotation-recorded-receipt';

const APP_PATH = process.env.WAYPOINT_APP_PATH ? resolve(process.env.WAYPOINT_APP_PATH) : null;
test.skip(process.platform !== 'darwin', 'Packaged Jobs acceptance currently runs on macOS.');
if (process.platform === 'darwin' && !APP_PATH)
  throw new Error('WAYPOINT_APP_PATH is required for Jobs packaged acceptance.');

test('the packaged CLI and left Jobs sidebar retain the same human action history', async () => {
  const testInfo = test.info();
  test.setTimeout(180_000);
  if (!APP_PATH) throw new Error('WAYPOINT_APP_PATH is required.');
  const parent = join(homedir(), '.waypoint-test');
  mkdirSync(parent, { recursive: true });
  const root = mkdtempSync(join(parent, 'e2e2728-packaged-jobs-'));
  const workspace = join(root, 'workspace');
  const userData = join(root, 'profile');
  const registry = join(root, 'operation-runtimes');
  mkdirSync(workspace);
  mkdirSync(userData);
  writeFileSync(join(userData, '.welcome-seen'), new Date().toISOString());
  writeTelemetrySuppressionFence({
    userDataPath: userData,
    reason: 'packaged_validation_test',
    expiresAtMs: Date.now() + 60 * 60 * 1_000,
  });
  const notesPath = join(workspace, 'workflow-notes.txt');
  const notes = 'An ordinary workflow can run independently of DNAForge.\n';
  writeFileSync(notesPath, notes);
  const receiptPath = join(root, 'external-receipt.json');
  const receipt = await recordedAnnotationReceipt();
  writeFileSync(receiptPath, JSON.stringify(receipt));
  const bundledCommand = join(APP_PATH, 'Contents', 'Resources', 'cli', 'dnaforge');
  const cliDirectory = join(root, 'chosen-bin');
  execFileSync(bundledCommand, ['install-cli', '--bin-dir', cliDirectory], { timeout: 20_000 });
  const executable = join(cliDirectory, 'dnaforge');
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    DNAFORGE_OPERATION_RUNTIME_DIR: registry,
    DNAFORGE_SIDECAR_DB_PATH: join(userData, 'sidecar-control-plane.sqlite3'),
    DNAFORGE_OFFLINE_ANNOTATION: '1',
  };
  delete env.DNAFORGE_OPERATION_CONNECTION_FILE;
  const cli = (...args: string[]) =>
    JSON.parse(
      execFileSync(executable, ['jobs', ...args, '--json'], {
        cwd: root,
        env,
        encoding: 'utf8',
        timeout: 20_000,
      })
    );
  const session = await launchPackagedElectronOverCdp({
    executablePath: join(APP_PATH, 'Contents', 'MacOS', 'DNAForge'),
    args: [`--user-data-dir=${userData}`, `--workspace=${workspace}`],
    env,
    timeoutMs: 90_000,
  });
  let activeSession = session;
  const page = session.page;
  const submissions: string[] = [];
  page.on('request', (request) => {
    const path = new URL(request.url()).pathname;
    if (request.method() === 'POST' && ['/annotation', '/operations/annotation'].includes(path))
      submissions.push(path);
  });
  try {
    await expect(page.getByTestId('files-button')).toBeVisible();
    if (!(await page.getByTestId('files-sidebar').isVisible()))
      await page.getByTestId('files-button').click();
    await page
      .locator('[data-testid="file-tree-item"][data-entry-name="workflow-notes.txt"]')
      .dblclick();
    const tabs = page.locator('[role="tab"][data-tab-id]');
    await expect(tabs.filter({ hasText: /workflow-notes/ })).toBeVisible();
    const tabIdentities = await tabs.evaluateAll((elements) =>
      elements.map((element) => element.getAttribute('data-tab-id'))
    );
    await expect.poll(() => cli('runtimes').runtimes.length, { timeout: 60_000 }).toBe(1);
    const runtime = cli('runtimes').runtimes[0];
    const originalOwnerInstance = cli('--runtime', runtime.id, 'catalog').owner_instance_id;
    const operation = cli('--runtime', runtime.id, 'import-receipt', 'annotation', receiptPath);
    expect(operation).toMatchObject({
      origin: 'recorded',
      actor_kind: 'human',
      channel: 'managed_cli',
    });
    await page.getByTestId('jobs-button').click();
    const sidebar = page.getByTestId('jobs-sidebar');
    await expect(sidebar).toBeVisible();
    const bounds = await sidebar.boundingBox();
    const viewportWidth = await page.evaluate(() => window.innerWidth);
    if (!bounds) throw new Error('The visible Jobs sidebar has no layout bounds.');
    expect(bounds.x + bounds.width).toBeLessThan(viewportWidth / 2);
    const row = page.getByTestId(`job-row-${operation.id}`);
    await expect(row).toBeVisible();
    await row.locator('button[aria-expanded]').click();
    await expect(row.getByText('Recorded history', { exact: true })).toBeVisible();
    await expect(row.locator('ol')).toContainText('Managed CLI');
    await expect(row.getByRole('button', { name: 'Stop', exact: true })).toHaveCount(0);
    await expect(row.getByRole('button', { name: 'Open result', exact: true })).toHaveCount(0);
    await row.getByRole('button', { name: 'Release result', exact: true }).click();
    await expect(page.getByTestId('confirm-dialog')).toContainText('Release retained result?');
    await expect(page.getByTestId('confirm-dialog-cancel')).toBeFocused();
    await page.getByTestId('confirm-dialog-confirm').click();
    await expect
      .poll(() => cli('--runtime', runtime.id, 'get', operation.id).result_status)
      .toBe('released');
    await row.getByRole('button', { name: 'Refresh history', exact: true }).click();
    await expect(row.locator('ol li').filter({ hasText: 'Release result' })).toContainText(
      'DNAForge'
    );
    const history = cli('--runtime', runtime.id, 'actions', operation.id);
    expect(history.actions).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          actor_kind: 'human',
          channel: 'managed_cli',
          action: 'import_recorded',
        }),
        expect.objectContaining({
          actor_kind: 'human',
          channel: 'desktop_ui',
          action: 'release_result',
          outcome: 'released',
        }),
      ])
    );
    expect(
      new Set(
        history.actions
          .filter((action: { actor_kind: string }) => action.actor_kind === 'human')
          .map((action: { actor_id: string }) => action.actor_id)
      ).size
    ).toBe(1);
    expect(
      await tabs.evaluateAll((elements) =>
        elements.map((element) => element.getAttribute('data-tab-id'))
      )
    ).toEqual(tabIdentities);
    await page.screenshot({ path: testInfo.outputPath('jobs-left-sidebar.png') });
    await page.getByTestId('files-button').click();
    await expect(page.getByTestId('files-sidebar')).toBeVisible();
    expect(readFileSync(notesPath, 'utf8')).toBe(notes);
    expect(submissions).toEqual([]);
    await testInfo.attach('receipt', {
      body: JSON.stringify({
        runtime,
        operationId: operation.id,
        actions: history.actions,
        workspace,
        userData,
        sourceWrites: false,
      }),
      contentType: 'application/json',
    });
    await session.app.close();
    await expect.poll(() => cli('runtimes')).toEqual({ runtimes: [] });
    activeSession = await launchPackagedElectronOverCdp({
      executablePath: join(APP_PATH, 'Contents', 'MacOS', 'DNAForge'),
      args: [`--user-data-dir=${userData}`, `--workspace=${workspace}`],
      env,
      timeoutMs: 90_000,
    });
    await expect.poll(() => cli('runtimes').runtimes.length, { timeout: 60_000 }).toBe(1);
    const restartedRuntime = cli('runtimes').runtimes[0];
    expect(restartedRuntime.id).toBe(runtime.id);
    expect(cli('--runtime', runtime.id, 'catalog').owner_instance_id).not.toBe(
      originalOwnerInstance
    );
    expect(cli('--runtime', runtime.id, 'get', operation.id)).toMatchObject({
      id: operation.id,
      origin: 'recorded',
      state: 'succeeded',
      result_status: 'released',
      created_at: operation.created_at,
    });
    expect(cli('--runtime', runtime.id, 'actions', operation.id)).toEqual(history);
    await activeSession.page.getByTestId('jobs-button').click();
    const retainedRow = activeSession.page.getByTestId(`job-row-${operation.id}`);
    await expect(retainedRow).toBeVisible();
    await expect(
      retainedRow.getByRole('button', { name: 'Release result', exact: true })
    ).toHaveCount(0);
    expect(readFileSync(notesPath, 'utf8')).toBe(notes);
    await testInfo.attach('restart-receipt', {
      body: JSON.stringify({
        operationId: operation.id,
        runtimeId: runtime.id,
        retiredOnExit: true,
        retainedAfterRestart: true,
      }),
      contentType: 'application/json',
    });
  } finally {
    try {
      if (!activeSession.page.isClosed()) {
        await activeSession.page.screenshot({
          path: testInfo.outputPath('final-sidebar-state.png'),
        });
        await testInfo.attach('visible-state', {
          body: JSON.stringify({
            tabs: await activeSession.page.locator('[role="tab"][data-tab-id]').allTextContents(),
            body: (await activeSession.page.locator('body').innerText()).slice(0, 5000),
          }),
          contentType: 'application/json',
        });
      }
      await testInfo.attach('main-log', { body: session.mainOutput(), contentType: 'text/plain' });
      if (activeSession !== session)
        await testInfo.attach('restarted-main-log', {
          body: activeSession.mainOutput(),
          contentType: 'text/plain',
        });
    } finally {
      await activeSession.app.close();
    }
  }
});
