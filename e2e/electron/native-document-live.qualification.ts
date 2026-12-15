import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { basename, join, relative, sep } from 'node:path';
import { promisify } from 'node:util';
import { test, expect, ELECTRON_E2E_API_PORT, fileTreeItemByName } from './electron-fixtures';
import { API_DIR, ELECTRON_APPLICATION_ROOT } from './helpers/electron-application-paths';

const execFileAsync = promisify(execFile);
const apiRoot = API_DIR;
const python = join(
  apiRoot,
  '.venv',
  process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python'
);

test('real windowless computation outlives its CLI, saves natively and reopens in Jobs', async ({
  page: initialPage,
  workspace,
  relaunchElectron,
}, testInfo) => {
  const evidence: Record<string, unknown> = {
    startedAt: new Date().toISOString(),
    qualification: 'source-electron-real-computation',
    existingProfilePreparedInGui: true,
  };
  await mkdir(testInfo.outputDir, { recursive: true });
  const cli = async (...args: string[]) => {
    const response = await execFileAsync(
      python,
      [join(apiRoot, 'run_server.py'), '--cli', 'jobs', ...args, '--json'],
      {
        cwd: testInfo.outputDir,
        env: {
          PATH: process.env.PATH,
          HOME: process.env.HOME,
          TMPDIR: process.env.TMPDIR,
          PYTHONPATH: join(ELECTRON_APPLICATION_ROOT, 'packages/annotation/src'),
        },
        encoding: 'utf8',
        timeout: 35_000,
        maxBuffer: 32 * 1024 * 1024,
      }
    );
    return JSON.parse(response.stdout);
  };
  try {
    await fileTreeItemByName(initialPage, basename(workspace.gbFile)).dblclick();
    await expect(initialPage.getByTestId('sequence-viewer-container')).toBeVisible();
    const document = await initialPage.evaluate(() => {
      const bridge = window.__test;
      const id = bridge?.getLoadedSequences().activeDocumentId;
      const sequence = id ? bridge?.getSequenceStore().sequences[id] : undefined;
      if (!id || !sequence) throw new Error('The real fixture document is not registered.');
      return { id, sequence: sequence.sequence, linear: !sequence.circular };
    });
    const fasta = testInfo.outputPath('ordinary-input.fasta');
    await writeFile(fasta, `>native-document-qualification\n${document.sequence}\n`);
    const before = await readFile(workspace.gbFile);
    evidence.sourceBeforeSha256 = createHash('sha256').update(before).digest('hex');

    const runtime = await relaunchElectron(undefined, 'managed');
    expect(
      await runtime.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length)
    ).toBe(0);
    let runtimeId = '';
    await expect
      .poll(
        async () => {
          const registry = await cli('runtimes');
          const candidates = registry.runtimes.filter(
            (candidate: { url: string }) => new URL(candidate.url).port === ELECTRON_E2E_API_PORT
          );
          expect(candidates.length).toBeLessThanOrEqual(8);
          const live: string[] = [];
          for (const candidate of candidates) {
            const catalog = await cli('--runtime', candidate.id, 'catalog').catch(() => null);
            if (catalog?.scope_id === candidate.name) live.push(candidate.id);
          }
          if (live.length === 1) runtimeId = live[0];
          return live.length;
        },
        { timeout: 45_000 }
      )
      .toBe(1);
    evidence.runtimeId = runtimeId;
    const catalog = await cli('--runtime', runtimeId, 'catalog');
    evidence.ownerInstanceId = catalog.owner_instance_id;

    const operation = await cli(
      '--runtime',
      runtimeId,
      'start',
      'annotation',
      fasta,
      '--subject',
      document.id,
      ...(document.linear ? ['--linear'] : [])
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
    expect(await readFile(workspace.gbFile)).toEqual(before);

    const inspection = await cli(
      '--runtime',
      runtimeId,
      'inspect',
      'annotation',
      operation.id,
      '--document',
      document.id
    );
    expect(inspection).toMatchObject({ applicable: true, operationId: operation.id });
    expect(inspection.candidates).toHaveLength(result.result.features.length);
    const reviewPath = testInfo.outputPath('inspection.json');
    await writeFile(reviewPath, JSON.stringify(inspection));
    const saved = await cli('--runtime', runtimeId, 'apply', 'annotation', reviewPath, '--all');
    evidence.saved = saved;
    expect(saved).toMatchObject({
      outcome: {
        status: 'saved',
        display: 'not-required',
        checkpoint: { status: 'committed' },
      },
    });
    expect(
      await runtime.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length)
    ).toBe(0);
    const bytes = await readFile(workspace.gbFile, 'utf8');
    expect(bytes).toContain(saved.actionId);
    const checkpoint = await execFileAsync(
      'git',
      [
        '-C',
        workspace.dir,
        'show',
        `HEAD:${relative(workspace.dir, workspace.gbFile).split(sep).join('/')}`,
      ],
      { encoding: 'utf8' }
    );
    expect(checkpoint.stdout).toBe(bytes);
    evidence.sourceAfterSha256 = createHash('sha256').update(bytes).digest('hex');
    const history = await cli('--runtime', runtimeId, 'actions', operation.id);
    const saves = history.actions.filter(
      (action: { action: string }) => action.action === 'apply_to_document'
    );
    expect(saves).toEqual([
      expect.objectContaining({
        id: saved.actionId,
        actor_kind: 'human',
        actor_id: operation.actor_id,
        channel: 'managed_cli',
        outcome: 'document_saved',
      }),
    ]);
    evidence.actions = history.actions;

    const page = await relaunchElectron();
    await fileTreeItemByName(page, basename(workspace.gbFile)).dblclick();
    await expect(page.getByTestId('sequence-viewer-container')).toBeVisible();
    await expect
      .poll(() =>
        page.evaluate(
          ({ documentId, operationId }) =>
            window.__test
              ?.getSequenceStore()
              .savedSequences[
                documentId
              ]?.annotations?.filter((annotation) => annotation.qualifiers?.dnaforge_operation_id?.includes(operationId))
              .length,
          { documentId: document.id, operationId: operation.id }
        )
      )
      .toBe(result.result.features.length);
    await page.getByTestId('jobs-button').click();
    const row = page.getByTestId(`job-row-${operation.id}`);
    await expect(row).toBeVisible();
    await expect(row.getByText('Review: Applied', { exact: true })).toBeVisible();
    await row.locator('button[aria-expanded]').click();
    await expect(row.locator('ol')).toContainText('Managed CLI');
    await expect(row.locator('details')).not.toHaveAttribute('open');
    const historyBounds = await row.locator('ol').boundingBox();
    const sidebarBounds = await page.getByTestId('jobs-sidebar').boundingBox();
    if (!historyBounds || !sidebarBounds)
      throw new Error('The Jobs history has no visible bounds.');
    expect(historyBounds.y).toBeGreaterThanOrEqual(sidebarBounds.y);
    expect(historyBounds.y + historyBounds.height).toBeLessThanOrEqual(
      sidebarBounds.y + sidebarBounds.height
    );
    expect(await cli('--runtime', runtimeId, 'actions', operation.id)).toEqual(history);
    expect(await readFile(workspace.gbFile, 'utf8')).toBe(bytes);
    evidence.reopenedAppliedAnnotations = result.result.features.length;
    evidence.completedAt = new Date().toISOString();
    await page.screenshot({ path: testInfo.outputPath('jobs-after-windowless-save.png') });
    const technical = row.locator('summary', { hasText: 'Technical details' });
    await technical.click();
    await expect(row.getByText(operation.id, { exact: true })).toBeVisible();
    await technical.press('Enter');
    await expect(row.locator('details')).not.toHaveAttribute('open');
  } catch (error) {
    evidence.failure = String(error);
    throw error;
  } finally {
    await writeFile(testInfo.outputPath('receipt.json'), JSON.stringify(evidence, null, 2));
  }
});
