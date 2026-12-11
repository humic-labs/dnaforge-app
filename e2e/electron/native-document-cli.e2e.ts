// @electron-lane linux
import { jsonAttachment } from '../helpers/test-attachments';
import { execFile } from 'node:child_process';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { basename, dirname, join, relative, resolve, sep } from 'node:path';
import { promisify } from 'node:util';
import { test, expect, fileTreeItemByName } from './electron-fixtures';
import { recordedAnnotationReceipt } from './helpers/annotation-recorded-receipt';
import { API_DIR, ELECTRON_APPLICATION_ROOT } from './helpers/electron-application-paths';

test.use({ sidecarOwnership: 'electron' });

const execFileAsync = promisify(execFile);
const repoRoot = resolve(__dirname, '../..');
const apiRoot = API_DIR;
const python = join(
  apiRoot,
  '.venv',
  process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python'
);

for (const windowless of [false, true]) {
  test(
    windowless
      ? 'CLI Apply saves through the actual windowless app runtime and reopens in the UI'
      : 'CLI Apply preserves unsaved edits, then saves with all sequence views closed through the app native owner',
    async (
      { page: initialPage, workspace, electronApp, relaunchElectron, sidecarRuntime },
      testInfo
    ) => {
      let page = initialPage;
      test.setTimeout(120_000);
      await expect
        .poll(
          () =>
            electronApp.evaluate(
              () =>
                (
                  globalThis as unknown as {
                    __waypointTest: { getSidecarSessionState(): { state: string } };
                  }
                ).__waypointTest.getSidecarSessionState().state
            ),
          { timeout: 45_000 }
        )
        .toBe('ready');
      const receiptPath = testInfo.outputPath('retained-receipt.json');
      const reviewPath = testInfo.outputPath('review.json');
      await mkdir(dirname(receiptPath), { recursive: true });
      const cli = async (...args: string[]) => {
        try {
          const result = await execFileAsync(
            python,
            [join(apiRoot, 'run_server.py'), '--jobs', ...args, '--json'],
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
          return { ...result, code: 0 };
        } catch (error: unknown) {
          if (
            error &&
            typeof error === 'object' &&
            'code' in error &&
            typeof error.code === 'number' &&
            'stdout' in error &&
            typeof error.stdout === 'string' &&
            'stderr' in error &&
            typeof error.stderr === 'string'
          ) {
            return { code: error.code, stdout: error.stdout, stderr: error.stderr };
          }
          throw error;
        }
      };
      const registered = await cli('runtimes');
      expect(registered.code, registered.stderr).toBe(0);
      const runtimes = JSON.parse(registered.stdout).runtimes as Array<{
        id: string;
        name: string;
        url: string;
      }>;
      const candidates = runtimes.filter(
        (runtime) => new URL(runtime.url).port === sidecarRuntime.apiPort
      );
      expect(candidates.length).toBeGreaterThan(0);
      expect(candidates.length).toBeLessThanOrEqual(8);
      const live: string[] = [];
      for (const candidate of candidates) {
        const catalog = await cli('--runtime', candidate.id, 'catalog');
        if (catalog.code === 0 && JSON.parse(catalog.stdout).scope_id === candidate.name)
          live.push(candidate.id);
      }
      expect(live).toHaveLength(1);
      const runtimeId = live[0];

      await fileTreeItemByName(page, basename(workspace.gbFile)).dblclick();
      await expect(page.getByTestId('sequence-viewer-container')).toBeVisible();
      const document = await page.evaluate(() => {
        const bridge = window.__test;
        if (!bridge) throw new Error('The fixture bridge is unavailable.');
        const id = bridge.getLoadedSequences().activeDocumentId;
        if (!id) throw new Error('No fixture document is loaded.');
        const sequence = bridge.getSequenceStore().sequences[id];
        if (!sequence) throw new Error('The fixture document has no loaded sequence.');
        return { id, request: { sequence: sequence.sequence, linear: !sequence.circular } };
      });
      const marker = 'E2E2728_native_CLI_saved';
      const receipt = await recordedAnnotationReceipt({
        request: document.request,
        features: [
          {
            name: marker,
            type: 'misc_feature',
            start: 50,
            end: 150,
            strand: 1,
            identity: 100,
            coverage: 100,
            fragment: false,
            ref_start: 1,
            ref_end: 101,
            ref_length: 101,
            db_source: 'nucleotide',
          },
        ],
      });
      await writeFile(receiptPath, JSON.stringify(receipt));
      const imported = await cli(
        '--runtime',
        runtimeId,
        'import-receipt',
        'annotation',
        receiptPath,
        '--subject',
        document.id
      );
      expect(imported.code, imported.stderr).toBe(0);
      const operation = JSON.parse(imported.stdout) as { id: string; actor_id: string };
      const reviewed = await cli(
        '--runtime',
        runtimeId,
        'inspect',
        'annotation',
        operation.id,
        '--document',
        document.id
      );
      expect(reviewed.code, reviewed.stderr).toBe(0);
      expect(JSON.parse(reviewed.stdout)).toMatchObject({
        applicable: true,
        targetDocumentId: document.id,
      });
      await writeFile(reviewPath, reviewed.stdout);
      const before = await readFile(workspace.gbFile, 'utf8');

      await page.getByTestId('sequence-edit-button').click();
      await expect(page.getByTestId('edit-mode-bar')).toBeVisible();
      await page.getByTestId('sequence-canvas-interactive').click({ position: { x: 100, y: 50 } });
      await page.keyboard.type('A');
      await expect
        .poll(() =>
          page.evaluate((id) => window.__test?.getSequenceStore().dirtyPaths[id], document.id)
        )
        .toBe(true);
      const blocked = await cli('--runtime', runtimeId, 'apply', 'annotation', reviewPath, '--all');
      expect(blocked.code, blocked.stderr).toBe(2);
      expect(JSON.parse(blocked.stdout)).toMatchObject({
        outcome: { status: 'blocked', reason: expect.stringMatching(/unsaved/i) },
      });
      expect(await readFile(workspace.gbFile, 'utf8')).toBe(before);
      expect(
        await page.evaluate((id) => window.__test?.getSequenceStore().dirtyPaths[id], document.id)
      ).toBe(true);

      await page.getByTestId('edit-mode-discard-btn').click();
      await expect(page.getByTestId('edit-mode-bar')).not.toBeVisible();
      await page
        .locator('[role="tab"][data-tab-id]')
        .filter({ hasText: /pUC19/ })
        .locator('button')
        .click();
      await expect(page.getByTestId('sequence-viewer-container')).toHaveCount(0);
      let runtime = electronApp;
      if (windowless) {
        runtime = await relaunchElectron(undefined, 'managed');
        await expect
          .poll(async () => (await cli('--runtime', runtimeId, 'catalog')).code, {
            timeout: 45_000,
          })
          .toBe(0);
        expect(
          await runtime.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length)
        ).toBe(0);
        const nativeReview = await cli(
          '--runtime',
          runtimeId,
          'inspect',
          'annotation',
          operation.id,
          '--document',
          document.id
        );
        expect(nativeReview.code, nativeReview.stderr).toBe(0);
        expect(JSON.parse(nativeReview.stdout)).toMatchObject({
          operationId: operation.id,
          targetDocumentId: document.id,
          applicable: true,
        });
        await writeFile(reviewPath, nativeReview.stdout);
      }
      const occupiedProfile = await runtime.evaluate(({ app, BrowserWindow }) => ({
        executable: process.execPath,
        entry: process.argv[1],
        userData: app.getPath('userData'),
        ownsLock: app.hasSingleInstanceLock(),
        windows: BrowserWindow.getAllWindows().length,
      }));
      expect(occupiedProfile.ownsLock).toBe(true);
      const duplicateRuntime = await execFileAsync(
        occupiedProfile.executable,
        [
          occupiedProfile.entry,
          '--e2e',
          '--managed-runtime',
          `--user-data-dir=${occupiedProfile.userData}`,
          ...(process.env.CI ? ['--no-sandbox'] : []),
        ],
        {
          cwd: repoRoot,
          env: { ...process.env, NODE_ENV: 'test', WAYPOINT_TEST: '1', ELECTRON_DISABLE_GPU: '1' },
          timeout: 10_000,
          encoding: 'utf8',
        }
      ).then(
        (result) => ({ ...result, code: 0 }),
        (error: { code: number; stdout: string; stderr: string }) => error
      );
      await testInfo.attach(
        'duplicate-runtime',
        jsonAttachment({ occupiedProfile, ...duplicateRuntime })
      );
      expect(duplicateRuntime.code, duplicateRuntime.stdout + duplicateRuntime.stderr).toBe(1);
      expect(duplicateRuntime.stdout).toContain('already');
      expect(duplicateRuntime.stdout + duplicateRuntime.stderr).not.toContain('[DB] Opening');
      expect(duplicateRuntime.stderr).not.toContain('[bootstrap] Startup failed');
      expect(
        await runtime.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length)
      ).toBe(occupiedProfile.windows);
      const applied = await cli('--runtime', runtimeId, 'apply', 'annotation', reviewPath, '--all');
      expect(applied.code, applied.stderr).toBe(0);
      const saved = JSON.parse(applied.stdout);
      expect(saved).toMatchObject({
        outcome: {
          status: 'saved',
          display: windowless ? 'not-required' : 'refreshed',
          checkpoint: { status: 'committed' },
        },
      });
      const bytes = await readFile(workspace.gbFile, 'utf8');
      expect(bytes).toContain(marker);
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
      if (windowless) {
        expect(
          await runtime.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length)
        ).toBe(0);
      } else await expect(page.getByTestId('sequence-viewer-container')).toHaveCount(0);
      const history = await cli('--runtime', runtimeId, 'actions', operation.id);
      expect(history.code, history.stderr).toBe(0);
      expect(JSON.parse(history.stdout).actions).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            id: saved.actionId,
            outcome: 'document_saved',
            actor_kind: 'human',
            actor_id: operation.actor_id,
            channel: 'managed_cli',
          }),
          expect.objectContaining({
            id: JSON.parse(blocked.stdout).actionId,
            outcome: 'document_blocked',
            channel: 'managed_cli',
          }),
        ])
      );
      if (windowless) page = await relaunchElectron();
      await page.reload();
      await fileTreeItemByName(page, basename(workspace.gbFile)).dblclick();
      await expect(page.getByTestId('sequence-viewer-container')).toBeVisible();
      await expect
        .poll(() =>
          page.evaluate(
            ({ id, marker }) =>
              window.__test
                ?.getSequenceStore()
                .savedSequences[id]?.annotations?.filter((annotation) => annotation.name === marker)
                .length,
            { id: document.id, marker }
          )
        )
        .toBe(1);
    }
  );
}
