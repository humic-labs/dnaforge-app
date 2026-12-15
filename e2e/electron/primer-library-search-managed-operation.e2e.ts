// @electron-lane linux
import { mkdirSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { _electron, expect, test, type ElectronApplication, type Page } from '@playwright/test';

import { createTestWorkspace, type TestWorkspace } from './fixtures/git-workspace';
import { resolveMigratedFixtureSequence } from './helpers/workspace-file-tree-readiness';
import {
  cleanupWebGLElectron,
  closeAndVerifyExited,
  createWebGLElectronEnv,
  createWebGLUserData,
  ELECTRON_MAIN,
  prepareWebGLPage,
  printWebGLElectronDiagnostics,
  prepareWebGLElectron,
} from './fixtures/webgl-electron';

interface SearchStartReceipt {
  readonly id: string;
  readonly kind: string;
  readonly state: string;
  readonly inputRevision: string;
  readonly primerCount: number;
  readonly maxMismatches: number;
}

interface JourneyApp {
  readonly app: ElectronApplication;
  readonly page: Page;
  readonly userData: string;
}

function matcherEntries(barrierRoot: string): string[] {
  return readdirSync(barrierRoot)
    .filter((name) => name.startsWith('entered-'))
    .sort();
}

async function launchJourneyApp(
  workspace: TestWorkspace,
  userData: string,
  barrierRoot: string
): Promise<JourneyApp> {
  let app: ElectronApplication | null = null;
  try {
    app = await _electron.launch({
      args: [
        ELECTRON_MAIN,
        `--workspace=${workspace.dir}`,
        `--user-data-dir=${userData}`,
        '--e2e',
        ...(process.env.CI ? ['--no-sandbox'] : []),
      ],
      env: {
        ...createWebGLElectronEnv(),
        WAYPOINT_PRIMER_SEARCH_E2E_BARRIER: barrierRoot,
      },
      timeout: 30_000,
    });
    await prepareWebGLElectron(app, userData);
    const page = await app.firstWindow();
    await prepareWebGLPage(page);
    await app.evaluate(({ BrowserWindow }) => {
      BrowserWindow.getAllWindows()[0]?.setContentSize(1680, 1200);
    });
    await page.waitForFunction(
      () =>
        typeof (
          window as unknown as {
            __test?: { mountFolderInPlace?: unknown; openSequenceTab?: unknown };
          }
        ).__test?.mountFolderInPlace === 'function',
      null,
      { timeout: 30_000 }
    );
    await page.evaluate(() => {
      (window as unknown as { __webglExposeForTests?: boolean }).__webglExposeForTests = true;
    });
    await page.evaluate(async (workspaceRoot) => {
      const bridge = (
        window as unknown as {
          __test: {
            mountFolderInPlace: (path: string) => Promise<void>;
            waitForWorkspaceReconcileIdle: (path: string) => Promise<void>;
          };
        }
      ).__test;
      await bridge.mountFolderInPlace(workspaceRoot);
      await bridge.waitForWorkspaceReconcileIdle(workspaceRoot);
    }, workspace.dir);
    await page.evaluate(
      (sequencePath) =>
        (
          window as unknown as {
            __test: { openSequenceTab: (path: string) => Promise<void> };
          }
        ).__test.openSequenceTab(sequencePath),
      resolveMigratedFixtureSequence(workspace.dir, workspace.gbFile)
    );
    await expect(page.getByTestId('sequence-viewer-container')).toBeVisible({ timeout: 60_000 });
    return { app, page, userData };
  } catch (error) {
    if (app) printWebGLElectronDiagnostics(app);
    await cleanupWebGLElectron(app, userData);
    throw error;
  }
}

async function seedFilePrimers(page: Page, workspaceRoot: string): Promise<string[]> {
  return page.evaluate(async (root) => {
    const bridge = (
      window as unknown as {
        __test: {
          getSequenceStore: () => {
            sequences: Record<string, { sequence: string }>;
          };
          seedNotebookPrimerArtifact: (input: {
            workspaceRoot: string;
            name: string;
            sequence: string;
          }) => Promise<{ primerId: string }>;
        };
      }
    ).__test;
    const target = Object.values(bridge.getSequenceStore().sequences)[0]?.sequence.toUpperCase();
    if (!target) throw new Error('The managed-search fixture sequence was not loaded.');
    const chosen: string[] = [];
    for (let position = 40; position + 22 < target.length && chosen.length < 2; position += 31) {
      const sequence = target.slice(position, position + 22);
      const gcCount = [...sequence].filter((base) => base === 'G' || base === 'C').length;
      if (gcCount >= 9 && gcCount <= 14 && !chosen.includes(sequence)) chosen.push(sequence);
    }
    if (chosen.length !== 2) throw new Error('Could not derive two distinct binding primers.');
    const ids: string[] = [];
    for (const [index, sequence] of chosen.entries()) {
      const result = await bridge.seedNotebookPrimerArtifact({
        workspaceRoot: root,
        name: `managed_search_${index + 1}`,
        sequence,
      });
      ids.push(result.primerId);
    }
    return ids;
  }, workspaceRoot);
}

async function candidateCount(page: Page): Promise<number> {
  return page.evaluate(() => {
    const debug = (
      window as unknown as {
        __sequencePrimerDebug?: Record<string, { candidatePrimerDisplayCount?: number }>;
      }
    ).__sequencePrimerDebug;
    const key = debug ? Object.keys(debug)[0] : undefined;
    return key && debug ? (debug[key]?.candidatePrimerDisplayCount ?? 0) : 0;
  });
}

async function openFindPanel(page: Page): Promise<void> {
  if (
    !(await page
      .getByTestId('primers-drawer')
      .isVisible()
      .catch(() => false))
  ) {
    await page.getByTestId('toolbar-primers').click();
  }
  await expect(page.getByTestId('primers-drawer')).toBeVisible();
  await page.getByTestId('primers-tab-find').click();
  await expect(page.getByTestId('primer-search-panel')).toBeVisible();
}

test.describe('managed primer-library search lifecycle', () => {
  test.describe.configure({ retries: 0 });
  test.setTimeout(3 * 60_000);

  // eslint-disable-next-line no-empty-pattern
  test('@tripwire keeps one matcher and one Jobs identity across drawer close/reopen', async ({}) => {
    const workspace = createTestWorkspace({
      name: 'primer-library-search-operation',
      fixture: 'linearSfgfpCds',
    });
    const userData = createWebGLUserData('primer-library-search-operation', {
      sidecarMode: 'isolated',
    });
    const barrierRoot = join(userData, 'primer-search-barrier');
    const releasePath = join(barrierRoot, 'release');
    mkdirSync(barrierRoot, { recursive: true });
    let journey: JourneyApp | null = null;

    try {
      journey = await launchJourneyApp(workspace, userData, barrierRoot);
      const { page } = journey;
      const starts: SearchStartReceipt[] = [];
      const failedOperationResponses: string[] = [];
      const pageErrors: string[] = [];
      page.on('pageerror', (error) => pageErrors.push(error.message));
      page.on('response', (response) => {
        const path = new URL(response.url()).pathname;
        if (path.includes('/operations/') && response.status() >= 400) {
          failedOperationResponses.push(`${response.status()} ${path}`);
        }
        if (
          path === '/operations/primer-library-search' &&
          response.request().method() === 'POST' &&
          response.status() === 202
        ) {
          void Promise.all([response.json(), response.request().postDataJSON()])
            .then(([snapshot, submission]) => {
              starts.push({
                id: snapshot.id,
                kind: snapshot.kind,
                state: snapshot.state,
                inputRevision: snapshot.subject.input_revision,
                primerCount: submission.input.primers.length,
                maxMismatches: submission.input.maxMismatches,
              });
            })
            .catch((error) => pageErrors.push(`Could not inspect search start: ${String(error)}`));
        }
      });

      const primerIds = await seedFilePrimers(page, workspace.dir);
      expect(primerIds).toHaveLength(2);

      await openFindPanel(page);
      await page.getByTestId('min-match-length').fill('0');
      await page.getByTestId('min-effective-tm').fill('0');
      await page.getByTestId('max-mismatches').fill('0');
      await page.getByTestId('primer-search-button').click();

      await expect.poll(() => starts.length, { timeout: 30_000 }).toBe(1);
      await expect.poll(() => matcherEntries(barrierRoot).length, { timeout: 30_000 }).toBe(1);
      expect(starts[0]).toMatchObject({
        kind: 'primer-library-search',
        primerCount: 2,
        maxMismatches: 0,
      });

      const computeJob = await page.evaluate(async (workspaceRoot) => {
        const intent = await window.electronAPI.compute.recordJobIntent({
          provider: 'boltz',
          toolId: 'boltz-2',
          label: 'Hosted folding proof',
          settings: { fixture: 'e2e-1143-federated-jobs' },
          costEstimate: 0.25,
          costEstimateUnit: 'weighted_hours',
          workspaceRoot,
          termsSnapshot: {
            providerDisplayName: 'Boltz',
            termsUrl: 'https://boltz.bio/terms',
            disclosure: 'Acceptance-test intent; no provider request was sent.',
          },
        });
        const submitted = await window.electronAPI.compute.markJobSubmitted(
          intent.id,
          'provider-job-e2e-1143'
        );
        if (!submitted) throw new Error('The durable compute intent disappeared before submit.');
        return submitted;
      }, workspace.dir);

      await page.getByTestId('toolbar-primers').click();
      await expect(page.getByTestId('primers-drawer')).toHaveCount(0);
      expect(await candidateCount(page)).toBe(0);

      await page.getByTestId('jobs-button').click();
      const jobs = page.getByTestId('jobs-sidebar');
      await expect(jobs).toBeVisible();
      const searchRows = jobs
        .locator('[data-testid^="job-row-"]')
        .filter({ hasText: 'Search primer library' });
      await expect(searchRows).toHaveCount(1);
      await expect(searchRows.first()).toContainText('Running');
      const rowTestId = await searchRows.first().getAttribute('data-testid');
      expect(rowTestId).toBe(`job-row-${starts[0].id}`);

      const computeRow = jobs
        .locator('[data-testid^="job-row-"]')
        .filter({ hasText: 'Hosted folding proof' });
      await expect(computeRow).toHaveCount(1);
      await expect(computeRow).toContainText('Waiting');
      await computeRow.locator('button[aria-expanded]').click();
      await expect(computeRow.getByText('Connected execution', { exact: true })).toBeVisible();
      await computeRow.getByText('Technical details', { selector: 'summary' }).click();
      await expect(computeRow.getByText('provider-job-e2e-1143', { exact: true })).toBeVisible();
      await expect(computeRow.getByRole('button', { name: 'Stop', exact: true })).toHaveCount(0);
      expect(await computeRow.getAttribute('data-testid')).toBe(`job-row-compute:${computeJob.id}`);

      await openFindPanel(page);
      await expect(page.getByTestId('primer-search-button')).toHaveText('Searching...');
      await expect(page.getByTestId('primer-search-button')).toBeDisabled();
      const duplicateAdmissionWindowEndsAt = Date.now() + 500;
      await expect
        .poll(
          () =>
            Date.now() >= duplicateAdmissionWindowEndsAt
              ? {
                  matcherCount: matcherEntries(barrierRoot).length,
                  startCount: starts.length,
                }
              : null,
          { intervals: [50], timeout: 5_000 }
        )
        .toEqual({ matcherCount: 1, startCount: 1 });

      writeFileSync(releasePath, 'release\n');
      await expect(page.locator('[data-testid^="search-attach-"]')).toHaveCount(2, {
        timeout: 60_000,
      });
      for (const primerId of primerIds) {
        await expect(page.getByTestId(`search-attach-${primerId}`)).toBeVisible();
      }
      await expect.poll(() => candidateCount(page), { timeout: 15_000 }).toBe(2);
      await expect(searchRows.first()).toContainText('Completed', { timeout: 30_000 });
      expect(await searchRows.first().getAttribute('data-testid')).toBe(rowTestId);

      rmSync(releasePath, { force: true });
      await page.getByTestId('max-mismatches').fill('1');
      await page.getByTestId('primer-search-button').click();
      await expect.poll(() => candidateCount(page), { timeout: 10_000 }).toBe(0);
      await expect.poll(() => starts.length, { timeout: 30_000 }).toBe(2);
      await expect.poll(() => matcherEntries(barrierRoot).length, { timeout: 30_000 }).toBe(2);
      expect(starts[1].maxMismatches).toBe(1);
      expect(starts[1].inputRevision).not.toBe(starts[0].inputRevision);
      expect(starts[1].id).not.toBe(starts[0].id);

      await expect(searchRows).toHaveCount(2);
      writeFileSync(releasePath, 'release\n');
      await expect(page.locator('[data-testid^="search-attach-"]')).toHaveCount(2, {
        timeout: 60_000,
      });
      await expect(searchRows.filter({ hasText: 'Completed' })).toHaveCount(2, {
        timeout: 30_000,
      });

      expect(failedOperationResponses).toEqual([]);
      expect(pageErrors).toEqual([]);

      await closeAndVerifyExited(journey.app);
      journey = null;
      journey = await launchJourneyApp(workspace, userData, barrierRoot);
      const restartedPage = journey.page;
      const restartedFailedOperationResponses: string[] = [];
      const restartedPageErrors: string[] = [];
      restartedPage.on('pageerror', (error) => restartedPageErrors.push(error.message));
      restartedPage.on('response', (response) => {
        const path = new URL(response.url()).pathname;
        if (path.includes('/operations/') && response.status() >= 400) {
          restartedFailedOperationResponses.push(`${response.status()} ${path}`);
        }
      });

      const restartedJobs = restartedPage.getByTestId('jobs-sidebar');
      if (!(await restartedJobs.isVisible().catch(() => false))) {
        await restartedPage.getByTestId('jobs-button').click();
      }
      await expect(restartedJobs).toBeVisible();
      const restartedSearchRows = restartedJobs
        .locator('[data-testid^="job-row-"]')
        .filter({ hasText: 'Search primer library' });
      await expect(restartedSearchRows.filter({ hasText: 'Completed' })).toHaveCount(2, {
        timeout: 30_000,
      });
      await expect(restartedJobs.getByTestId(`job-row-${starts[0].id}`)).toHaveCount(1);
      await expect(restartedJobs.getByTestId(`job-row-${starts[1].id}`)).toHaveCount(1);

      const restartedComputeRow = restartedJobs
        .locator('[data-testid^="job-row-"]')
        .filter({ hasText: 'Hosted folding proof' });
      await expect(restartedComputeRow).toHaveCount(1, { timeout: 30_000 });
      expect(await restartedComputeRow.getAttribute('data-testid')).toBe(
        `job-row-compute:${computeJob.id}`
      );
      await restartedComputeRow.locator('button[aria-expanded]').click();
      await restartedComputeRow.getByText('Technical details', { selector: 'summary' }).click();
      await expect(
        restartedComputeRow.getByText('provider-job-e2e-1143', { exact: true })
      ).toBeVisible();
      await expect(
        restartedComputeRow.getByRole('button', { name: 'Stop', exact: true })
      ).toHaveCount(0);

      const persistedComputeJobs = await restartedPage.evaluate(async (expectedId) => {
        const jobs = await window.electronAPI.compute.listJobs({ limit: 200 });
        return jobs.filter((job) => job.id === expectedId);
      }, computeJob.id);
      expect(persistedComputeJobs).toHaveLength(1);
      expect(persistedComputeJobs[0]).toMatchObject({
        id: computeJob.id,
        provider: 'boltz',
        remoteId: 'provider-job-e2e-1143',
        state: 'submitted',
      });
      expect(restartedFailedOperationResponses).toEqual([]);
      expect(restartedPageErrors).toEqual([]);
    } catch (error) {
      if (journey) printWebGLElectronDiagnostics(journey.app);
      throw error;
    } finally {
      mkdirSync(barrierRoot, { recursive: true });
      writeFileSync(releasePath, 'release\n');
      await cleanupWebGLElectron(journey?.app ?? null, userData);
      workspace.cleanup();
    }
  });
});
