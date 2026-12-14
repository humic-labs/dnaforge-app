import { expect, test } from '@playwright/test';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, join, relative, resolve, sep } from 'node:path';
import { promisify } from 'node:util';
import { parseGenBankFull } from '@waypoint/sequence-utils';
import { writeTelemetrySuppressionFence } from '@waypoint/analytics-policy/telemetry-suppression-fence';
import { createTestWorkspace } from './fixtures/git-workspace';
import { fileTreeItemByName } from './electron-fixtures';
import {
  launchPackagedElectronOverCdp,
  launchPackagedManagedRuntime,
} from './helpers/packaged-electron-cdp';

const execFileAsync = promisify(execFile);
const appPath = process.env.WAYPOINT_APP_PATH ? resolve(process.env.WAYPOINT_APP_PATH) : null;
const electronModule =
  "process.getBuiltinModule('module').createRequire(process.execPath)('electron')";
test.skip(process.platform !== 'darwin', 'This qualification requires the macOS application.');
if (process.platform === 'darwin' && !appPath) throw new Error('WAYPOINT_APP_PATH is required.');

test('the installed command computes and saves through the windowless packaged app', async () => {
  const testInfo = test.info();
  if (!appPath) throw new Error('WAYPOINT_APP_PATH is required.');
  const parent = join(homedir(), '.waypoint-test');
  await mkdir(parent, { recursive: true });
  const root = await mkdtemp(join(parent, 'e2e2728-packaged-native-'));
  const workspace = createTestWorkspace({ name: 'e2e2728-packaged-native' });
  const userData = join(root, 'profile');
  const registry = join(root, 'runtimes');
  await mkdir(userData);
  await writeFile(join(userData, '.welcome-seen'), new Date().toISOString());
  writeTelemetrySuppressionFence({
    userDataPath: userData,
    reason: 'packaged_validation_test',
    expiresAtMs: Date.now() + 60 * 60 * 1_000,
  });
  const environment: NodeJS.ProcessEnv = {
    ...process.env,
    DNAFORGE_OPERATION_RUNTIME_DIR: registry,
    DNAFORGE_SIDECAR_DB_PATH: join(userData, 'sidecar-control-plane.sqlite3'),
    DNAFORGE_OFFLINE_ANNOTATION: '1',
  };
  for (const key of [
    'DNAFORGE_OPERATION_CONNECTION_FILE',
    'ELECTRON_RUN_AS_NODE',
    'DESKTOP_DEV_PORT',
  ])
    delete environment[key];
  const bundledCommand = join(appPath, 'Contents/Resources/cli/dnaforge');
  const installedDirectory = join(root, 'chosen bin');
  const command = join(installedDirectory, 'dnaforge');
  const launch = {
    executablePath: join(appPath, 'Contents/MacOS/DNAForge'),
    args: [`--user-data-dir=${userData}`, `--workspace=${workspace.dir}`],
    env: environment,
    timeoutMs: 90_000,
  };
  const cli = async (...args: string[]) => {
    const response = await execFileAsync(command, ['jobs', ...args, '--json'], {
      cwd: root,
      env: environment,
      encoding: 'utf8',
      timeout: 35_000,
      maxBuffer: 32 * 1024 * 1024,
    });
    return JSON.parse(response.stdout);
  };
  const evidence: Record<string, unknown> = {
    startedAt: new Date().toISOString(),
    appPath,
    root,
    workspace: workspace.dir,
    qualification: 'packaged-installed-cli-real-computation-native-save',
    existingProfilePreparedInGui: true,
  };
  let graphical: Awaited<ReturnType<typeof launchPackagedElectronOverCdp>> | undefined;
  let windowless: Awaited<ReturnType<typeof launchPackagedManagedRuntime>> | undefined;
  try {
    await execFileAsync(bundledCommand, ['install-cli', '--bin-dir', installedDirectory], {
      cwd: root,
      env: environment,
      timeout: 20_000,
    });
    expect(await cli('runtimes')).toEqual({ runtimes: [] });
    graphical = await launchPackagedElectronOverCdp(launch);
    let page = graphical.page;
    await expect(page.getByTestId('files-button')).toBeVisible();
    if (!(await page.getByTestId('files-sidebar').isVisible()))
      await page.getByTestId('files-button').click();
    await fileTreeItemByName(page, basename(workspace.gbFile)).dblclick();
    await expect(page.getByTestId('sequence-viewer-container')).toBeVisible();
    let documentId = '';
    await expect
      .poll(async () => {
        const files = await page.evaluate(
          (path) =>
            window.electronAPI.db.select<Array<{ entity_id: string }>>(
              "SELECT entity_id FROM catalog_entity_files WHERE path=? AND status='current'",
              [path]
            ),
          workspace.gbFile
        );
        if (files.length === 1) documentId = files[0].entity_id;
        return files.length;
      })
      .toBe(1);
    evidence.documentId = documentId;
    const appIdentity = await graphical.evaluateMain<{
      packaged: boolean;
      path: string;
      commandMenuEnabled: boolean;
    }>(
      `(() => { const { app, Menu } = ${electronModule}; return {packaged: app.isPackaged, path: app.getAppPath(), commandMenuEnabled: Menu.getApplicationMenu()?.getMenuItemById('dnaforge-command-line')?.enabled}; })()`
    );
    expect(appIdentity.packaged).toBe(true);
    expect(appIdentity.commandMenuEnabled).toBe(true);
    evidence.appIdentity = appIdentity;
    await expect
      .poll(async () => {
        const runtimes = (await cli('runtimes')).runtimes;
        if (runtimes.length !== 1) return false;
        return Boolean((await cli('--runtime', runtimes[0].id, 'catalog')).owner_instance_id);
      })
      .toBe(true);
    const before = await readFile(workspace.gbFile, 'utf8');
    expect(
      await page.evaluate(
        (path) => window.electronAPI.shell.readGitHead(path, crypto.randomUUID()),
        workspace.gbFile
      )
    ).toBe(before);
    const input = parseGenBankFull(before);
    const fasta = join(root, 'ordinary-input.fasta');
    await writeFile(fasta, `>packaged-native-qualification\n${input.sequence}\n`);
    evidence.sourceBeforeSha256 = createHash('sha256').update(before).digest('hex');
    await graphical.app.close();
    evidence.initialMainLog = graphical.mainOutput();
    graphical = undefined;
    expect(evidence.initialMainLog).not.toMatch(
      /before-quit orchestration failed|Failed to close renderer bridge/
    );
    await expect.poll(() => cli('runtimes')).toEqual({ runtimes: [] });

    windowless = await launchPackagedManagedRuntime(launch);
    expect(
      await windowless.evaluateMain(`${electronModule}.BrowserWindow.getAllWindows().length`)
    ).toBe(0);
    let runtimeId = '';
    await expect
      .poll(
        async () => {
          const runtimes = (await cli('runtimes')).runtimes;
          if (runtimes.length === 1) runtimeId = runtimes[0].id;
          return runtimes.length;
        },
        { timeout: 60_000 }
      )
      .toBe(1);
    evidence.runtimeId = runtimeId;
    const operation = await cli(
      '--runtime',
      runtimeId,
      'start',
      'annotation',
      fasta,
      '--subject',
      documentId,
      ...(!input.circular ? ['--linear'] : [])
    );
    evidence.operationId = operation.id;
    expect(operation).toMatchObject({
      origin: 'managed',
      actor_kind: 'human',
      channel: 'managed_cli',
    });
    evidence.submitterExited = true;
    const afterExit = await cli('--runtime', runtimeId, 'get', operation.id);
    evidence.afterSubmitterExit = afterExit.state;
    expect(['queued', 'running']).toContain(afterExit.state);
    let terminal = afterExit;
    await expect
      .poll(
        async () => {
          terminal = await cli('--runtime', runtimeId, 'get', operation.id);
          return ['succeeded', 'failed', 'canceled', 'interrupted'].includes(terminal.state);
        },
        { timeout: 90_000, intervals: [500, 1000, 2000] }
      )
      .toBe(true);
    evidence.terminal = terminal;
    expect(terminal.state, JSON.stringify(terminal.error)).toBe('succeeded');
    const result = await cli('--runtime', runtimeId, 'result', operation.id);
    expect(result.status).toBe('available');
    expect(result.result.features.length).toBeGreaterThan(0);
    evidence.featureCount = result.result.features.length;
    const inspection = await cli(
      '--runtime',
      runtimeId,
      'inspect',
      'annotation',
      operation.id,
      '--document',
      documentId
    );
    expect(inspection).toMatchObject({ applicable: true, operationId: operation.id });
    expect(inspection.candidates).toHaveLength(result.result.features.length);
    expect(await readFile(workspace.gbFile, 'utf8')).toBe(before);
    const review = join(root, 'review.json');
    await writeFile(review, JSON.stringify(inspection));
    const saved = await cli('--runtime', runtimeId, 'apply', 'annotation', review, '--all');
    evidence.saved = saved;
    expect(saved).toMatchObject({
      outcome: { status: 'saved', display: 'not-required', checkpoint: { status: 'committed' } },
    });
    const bytes = await readFile(workspace.gbFile, 'utf8');
    expect(bytes).toContain(saved.actionId);
    const git = await execFileAsync(
      'git',
      [
        '-C',
        workspace.dir,
        'show',
        `HEAD:${relative(workspace.dir, workspace.gbFile).split(sep).join('/')}`,
      ],
      { encoding: 'utf8' }
    );
    expect(git.stdout).toBe(bytes);
    const countApplied = (text: string) =>
      parseGenBankFull(text).annotations.filter((annotation) =>
        annotation.qualifiers?.dnaforge_operation_id?.includes(operation.id)
      ).length;
    expect(countApplied(bytes)).toBe(result.result.features.length);
    evidence.sourceAfterSha256 = createHash('sha256').update(bytes).digest('hex');
    expect(
      await windowless.evaluateMain(`${electronModule}.BrowserWindow.getAllWindows().length`)
    ).toBe(0);
    const history = await cli('--runtime', runtimeId, 'actions', operation.id);
    expect(
      history.actions.filter((action: { action: string }) => action.action === 'apply_to_document')
    ).toEqual([
      expect.objectContaining({
        id: saved.actionId,
        actor_kind: 'human',
        actor_id: operation.actor_id,
        channel: 'managed_cli',
        outcome: 'document_saved',
      }),
    ]);
    evidence.actions = history.actions;
    await windowless.close();
    evidence.windowlessMainLog = windowless.mainOutput();
    windowless = undefined;
    expect(evidence.windowlessMainLog).not.toMatch(
      /before-quit orchestration failed|Failed to close renderer bridge/
    );
    await expect.poll(() => cli('runtimes')).toEqual({ runtimes: [] });

    graphical = await launchPackagedElectronOverCdp(launch);
    page = graphical.page;
    await expect(page.getByTestId('files-button')).toBeVisible();
    if (!(await page.getByTestId('files-sidebar').isVisible()))
      await page.getByTestId('files-button').click();
    await fileTreeItemByName(page, basename(workspace.gbFile)).dblclick();
    await expect(page.getByTestId('sequence-viewer-container')).toBeVisible();
    await page.getByTestId('jobs-button').click();
    const row = page.getByTestId(`job-row-${operation.id}`);
    await expect(row.getByText('Review: Applied', { exact: true })).toBeVisible();
    await row.locator('button[aria-expanded]').click();
    await expect(row.locator('ol')).toContainText('Managed CLI');
    await expect(row.locator('ol')).toContainText('Document saved');
    expect(await cli('--runtime', runtimeId, 'actions', operation.id)).toEqual(history);
    expect(await readFile(workspace.gbFile, 'utf8')).toBe(bytes);
    expect(
      await page.evaluate(
        (path) => window.electronAPI.shell.readGitHead(path, crypto.randomUUID()),
        workspace.gbFile
      )
    ).toBe(bytes);
    evidence.reopenedAppliedAnnotations = countApplied(bytes);
    evidence.completedAt = new Date().toISOString();
    await page.screenshot({ path: testInfo.outputPath('jobs-packaged-windowless-save.png') });
    await graphical.app.close();
    evidence.finalMainLog = graphical.mainOutput();
    graphical = undefined;
    expect(evidence.finalMainLog).not.toMatch(
      /before-quit orchestration failed|Failed to close renderer bridge/
    );
    await expect.poll(() => cli('runtimes')).toEqual({ runtimes: [] });
    await execFileAsync(command, ['uninstall-cli', '--bin-dir', installedDirectory], {
      cwd: root,
      env: environment,
      timeout: 20_000,
    });
  } catch (error) {
    evidence.failure = String(error);
    throw error;
  } finally {
    try {
      if (graphical) evidence.finalMainLog = graphical.mainOutput();
      if (windowless) evidence.finalWindowlessMainLog = windowless.mainOutput();
      await mkdir(testInfo.outputDir, { recursive: true });
      await writeFile(testInfo.outputPath('receipt.json'), JSON.stringify(evidence, null, 2));
    } finally {
      try {
        if (windowless) await windowless.close();
      } finally {
        if (graphical) await graphical.app.close();
      }
    }
  }
});
