// @electron-lane linux
import { API_DIR } from './helpers/electron-application-paths';
import { execFileSync } from 'node:child_process';
import {
  chmodSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

import { _electron, expect, test, type ElectronApplication, type Page } from '@playwright/test';
import { parseGenBankFull } from '../../packages/core/sequence-utils/src/parsers';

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

type WorkflowEvent = { event?: string; properties?: Record<string, unknown> };
type Collector = {
  url: string;
  cursor(): number;
  eventsSince(after?: number): WorkflowEvent[];
  waitForAcceptedEvent(
    predicate: (event: WorkflowEvent) => boolean,
    options?: { after?: number }
  ): Promise<WorkflowEvent>;
  expectNoEvent(
    predicate: (event: WorkflowEvent) => boolean,
    options?: { after?: number; quietMs?: number }
  ): Promise<void>;
  close(): Promise<void>;
};
let collector: Collector;
let previousAnalytics: { POSTHOG_HOST?: string; POSTHOG_API_KEY?: string };
test.beforeAll(async () => {
  const importEsm = new Function('specifier', 'return import(specifier)') as (
    specifier: string
  ) => Promise<{
    startPostHogTestCollector(options: {
      apiKey: string;
      allowedOrigin: string;
      ledgerPath: string;
    }): Promise<Collector>;
  }>;
  const { startPostHogTestCollector } = await importEsm(
    pathToFileURL(resolve('tools/devops/analytics/posthog-test-collector.mjs')).href
  );
  const apiKey = ['phc', 'e2e3360', 'alignment', 'fixture'].join('_');
  const ledgerPath = `/tmp/e2e3360-loopback-${Date.now()}.jsonl`;
  console.log('[alignment collector ledger]', ledgerPath);
  collector = await startPostHogTestCollector({ apiKey, allowedOrigin: 'file://', ledgerPath });
  previousAnalytics = {
    POSTHOG_HOST: process.env.POSTHOG_HOST,
    POSTHOG_API_KEY: process.env.POSTHOG_API_KEY,
  };
  process.env.POSTHOG_HOST = collector.url;
  process.env.POSTHOG_API_KEY = apiKey;
});
test.afterAll(async () => {
  for (const key of ['POSTHOG_HOST', 'POSTHOG_API_KEY'] as const) {
    if (previousAnalytics?.[key] === undefined) delete process.env[key];
    else process.env[key] = previousAnalytics[key];
  }
  await collector?.close();
});
function alignmentReceipts(after = 0) {
  return collector
    .eventsSince(after)
    .filter(
      (e) =>
        e.event === 'workflow_action_observed' &&
        e.properties?.workflow === 'alignment' &&
        e.properties?.workflow_action === 'compute'
    );
}

const DNAFORGE_CLI = join(API_DIR, '.venv/bin/dnaforge');

const CONTROLLED_MAFFT_VERSION = 'v0.0 (controlled lifecycle fixture)';

interface OperationStartReceipt {
  readonly id: string;
  readonly kind: string;
  readonly inputRevision: string;
  readonly queryCount: number;
}

interface JourneyApp {
  readonly app: ElectronApplication;
  readonly page: Page;
  readonly userData: string;
}

function executorEntries(barrierRoot: string): string[] {
  return readdirSync(barrierRoot)
    .filter((name) => name.startsWith('entered-'))
    .sort();
}

function connectionFiles(runtimeRoot: string): string[] {
  return readdirSync(runtimeRoot)
    .filter((name) => name.endsWith('.connection.json'))
    .map((name) => join(runtimeRoot, name));
}

async function launchJourneyApp(
  userData: string,
  barrierRoot: string,
  runtimeRoot: string,
  controlledMafftRoot: string
): Promise<JourneyApp> {
  let app: ElectronApplication | null = null;
  try {
    app = await _electron.launch({
      args: [
        ELECTRON_MAIN,
        `--user-data-dir=${userData}`,
        '--e2e',
        ...(process.env.CI ? ['--no-sandbox'] : []),
      ],
      env: {
        ...createWebGLElectronEnv(),
        DNAFORGE_OPERATION_RUNTIME_DIR: runtimeRoot,
        WAYPOINT_PAIRWISE_SESSION_E2E_BARRIER: barrierRoot,
        E2E2845_MAFFT_PROBE_DIR: controlledMafftRoot,

        WAYPOINT_BINARIES_PATH: controlledMafftRoot,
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
      () => {
        const runtime = window as unknown as {
          __scenarios?: { applyScenarioDev?: unknown; staleAlignmentSession?: unknown };
          __storeRefs?: { verificationStore?: unknown };
        };
        return Boolean(
          runtime.__scenarios?.applyScenarioDev &&
          runtime.__scenarios?.staleAlignmentSession &&
          runtime.__storeRefs?.verificationStore
        );
      },
      null,
      { timeout: 30_000 }
    );
    return { app, page, userData };
  } catch (error) {
    if (app) printWebGLElectronDiagnostics(app);
    await cleanupWebGLElectron(app, userData);
    throw error;
  }
}

function installControlledMafft(root: string): string {
  mkdirSync(root, { recursive: true });
  const executable = join(root, 'mafft');
  writeFileSync(
    executable,
    `#!/bin/sh
set -eu
if [ "\${1:-}" = "--version" ]; then
  echo "${CONTROLLED_MAFFT_VERSION}"
  exit 0
fi
input=""
for argument in "$@"; do input="$argument"; done
printf '%s\\n' run >> "$E2E2845_MAFFT_PROBE_DIR/invocations.log"
if [ -f "$E2E2845_MAFFT_PROBE_DIR/fail-next" ]; then
  echo "controlled native tool failure" >&2
  exit 17
fi
cat "$input"
`
  );
  chmodSync(executable, 0o755);
  return join(root, 'invocations.log');
}

async function applyStaleAlignmentScenario(page: Page): Promise<void> {
  await page.evaluate(async () => {
    const scenarios = (
      window as unknown as {
        __scenarios: {
          applyScenarioDev: (scenario: unknown) => void | Promise<void>;
          staleAlignmentSession: () => unknown;
        };
      }
    ).__scenarios;
    await scenarios.applyScenarioDev(scenarios.staleAlignmentSession());
  });
  await expect(page.getByTestId('sequence-loaded')).toBeVisible({ timeout: 15_000 });
}

async function openAlignments(page: Page): Promise<void> {
  const drawer = page.getByTestId('alignment-drop-target');
  if (!(await drawer.isVisible().catch(() => false))) {
    await page.getByTestId('toolbar-alignments').click();
  }
  await expect(drawer).toBeVisible({ timeout: 10_000 });
}

async function alignmentSnapshot(page: Page) {
  return page.evaluate(() => {
    type Session = {
      id: string;
      tracks: Array<{
        id: string;
        alignedAt: string;
        queryPath: string;
        status: string;
        userStatus?: string;
        userOverrideReason?: string;
      }>;
      alignmentOperation?: {
        id: string;
        inputRevision: string;
        inputCorrelationId?: string;
        status: string;
      };
    };
    type VerificationState = {
      verificationState: Record<string, { sessions: Session[] }>;
      referenceSourcePaths: Record<string, string>;
    };
    const state = (
      window as unknown as {
        __storeRefs: { verificationStore: { getState: () => VerificationState } };
      }
    ).__storeRefs.verificationStore.getState();
    const documentId = Object.keys(state.verificationState)[0];
    const session = documentId ? state.verificationState[documentId]?.sessions[0] : undefined;
    return {
      documentId: documentId ?? null,
      referencePath: documentId ? state.referenceSourcePaths[documentId] : null,
      sessionId: session?.id ?? null,
      trackCount: session?.tracks.length ?? 0,
      trackId: session?.tracks[0]?.id ?? null,
      queryPath: session?.tracks[0]?.queryPath ?? null,
      computedStatus: session?.tracks[0]?.status ?? null,
      userStatus: session?.tracks[0]?.userStatus ?? null,
      userOverrideReason: session?.tracks[0]?.userOverrideReason ?? null,
      alignedAt: session?.tracks[0]?.alignedAt ?? null,
      operation: session?.alignmentOperation ?? null,
    };
  });
}

test.describe('managed pairwise session alignment lifecycle', () => {
  test.describe.configure({ retries: 0 });
  test.setTimeout(4 * 60_000);

  // eslint-disable-next-line no-empty-pattern
  test('@tripwire joins repeats, reattaches retained evidence, and stops a rerun from Jobs', async ({}) => {
    const userData = createWebGLUserData('pairwise-session-operation', {
      sidecarMode: 'isolated',
    });
    const barrierRoot = join(userData, 'pairwise-session-barrier');
    const runtimeRoot = join(userData, 'operation-runtime');
    const controlledMafftRoot = join(userData, 'controlled-mafft');
    const mafftInvocations = installControlledMafft(controlledMafftRoot);
    const releasePath = join(barrierRoot, 'release');
    mkdirSync(barrierRoot, { recursive: true });
    mkdirSync(runtimeRoot, { recursive: true });
    let journey: JourneyApp | null = null;

    try {
      journey = await launchJourneyApp(userData, barrierRoot, runtimeRoot, controlledMafftRoot);
      const { page } = journey;
      const starts: OperationStartReceipt[] = [];
      const failedOperationResponses: string[] = [];
      const pageErrors: string[] = [];
      page.on('pageerror', (error) => pageErrors.push(error.message));
      page.on('response', (response) => {
        const path = new URL(response.url()).pathname;
        if (path.includes('/operations/') && response.status() >= 400) {
          failedOperationResponses.push(`${response.status()} ${path}`);
        }
        if (
          path === '/operations/pairwise-session-alignment' &&
          response.request().method() === 'POST' &&
          response.status() === 202
        ) {
          void Promise.all([response.json(), response.request().postDataJSON()])
            .then(([snapshot, submission]) => {
              starts.push({
                id: snapshot.id,
                kind: snapshot.kind,
                inputRevision: snapshot.subject.input_revision,
                queryCount: submission.input.queries.length,
              });
            })
            .catch((error) =>
              pageErrors.push(`Could not inspect operation start: ${String(error)}`)
            );
        }
      });

      await applyStaleAlignmentScenario(page);
      await openAlignments(page);
      await page.evaluate(async () => {
        await window.__test!.setAnalyticsConsent(true);
      });
      const before = await alignmentSnapshot(page);
      expect(before).toMatchObject({
        sessionId: 'alignment-stale-session',
        trackCount: 1,
        trackId: 'alignment-stale-track',
      });

      const staleBanner = page
        .locator('[role="alert"]')
        .filter({ hasText: 'Reference sequence has changed' });
      const rerunAll = staleBanner.getByRole('button', { name: 'Re-run all', exact: true });

      expect(before.queryPath).toBeTruthy();
      const physicalQueryPath = resolve(dirname(before.referencePath!), before.queryPath!);
      const heldQuery = physicalQueryPath + '.e2e3360-held';
      const refusedCursor = collector.cursor();
      renameSync(physicalQueryPath, heldQuery);
      try {
        await rerunAll.click();
        const refused = await collector.waitForAcceptedEvent(
          (e) =>
            e.event === 'workflow_action_observed' &&
            e.properties?.workflow === 'alignment' &&
            e.properties?.action_phase === 'error',
          { after: refusedCursor }
        );
        expect(refused.properties).toMatchObject({
          workflow_status: 'blocked',
          outcome_kind: 'validation_refused',
          error_class: 'alignment_inputs_refused',
        });
        expect(starts).toHaveLength(0);
        expect((await alignmentSnapshot(page)).trackId).toBe(before.trackId);
      } finally {
        renameSync(heldQuery, physicalQueryPath);
      }
      const admittedCursor = collector.cursor();
      await rerunAll.click();
      await expect.poll(() => starts.length, { timeout: 30_000 }).toBe(1);
      await rerunAll.click();

      await expect.poll(() => executorEntries(barrierRoot).length, { timeout: 30_000 }).toBe(1);

      expect(starts).toHaveLength(1);
      const acceptedStart = await collector.waitForAcceptedEvent(
        (e) =>
          e.event === 'workflow_action_observed' &&
          e.properties?.workflow === 'alignment' &&
          e.properties?.action_phase === 'start',
        { after: admittedCursor }
      );
      await collector.expectNoEvent(
        (e) =>
          e.event === 'workflow_action_observed' &&
          e.properties?.workflow === 'alignment' &&
          e.properties?.action_phase === 'start' &&
          e.properties?.action_id !== acceptedStart.properties?.action_id,
        { after: admittedCursor }
      );
      expect(
        alignmentReceipts(admittedCursor).filter((e) => e.properties?.action_phase === 'start')
      ).toHaveLength(1);
      expect(starts[0]).toMatchObject({
        kind: 'pairwise-session-alignment',
        queryCount: 1,
      });

      await page.getByTestId('toolbar-alignments').click();
      await expect(page.getByTestId('alignment-drop-target')).toBeHidden();
      await page.getByTestId('jobs-button').click();
      const jobs = page.getByTestId('jobs-sidebar');
      await expect(jobs).toBeVisible();
      const operationRows = jobs
        .locator('[data-testid^="job-row-"]')
        .filter({ hasText: 'Align verification session' });
      await expect(operationRows).toHaveCount(1);
      await expect(operationRows.first()).toContainText('Running');
      expect(await operationRows.first().getAttribute('data-testid')).toBe(
        `job-row-${starts[0].id}`
      );

      await expect.poll(() => connectionFiles(runtimeRoot).length, { timeout: 15_000 }).toBe(1);
      const cliSnapshot = JSON.parse(
        execFileSync(
          DNAFORGE_CLI,
          ['jobs', '--connection', connectionFiles(runtimeRoot)[0], 'get', starts[0].id],
          {
            encoding: 'utf8',
            env: { ...process.env, DNAFORGE_OPERATION_RUNTIME_DIR: runtimeRoot },
          }
        )
      );
      expect(cliSnapshot).toMatchObject({
        id: starts[0].id,
        kind: 'pairwise-session-alignment',
      });

      await openAlignments(page);
      const held = await alignmentSnapshot(page);
      expect(held.operation).toMatchObject({
        id: starts[0].id,
        inputRevision: starts[0].inputRevision,
        status: 'active',
      });
      expect(held.trackCount).toBe(1);

      writeFileSync(releasePath, 'release\n');
      await expect
        .poll(async () => (await alignmentSnapshot(page)).operation?.status, {
          timeout: 60_000,
        })
        .toBe('succeeded');
      const completed = await alignmentSnapshot(page);
      expect(completed.trackCount).toBe(1);
      expect(completed.trackId).toBe('alignment-stale-track');
      expect(completed.alignedAt).not.toBe(before.alignedAt);
      const ready = await collector.waitForAcceptedEvent(
        (e) =>
          e.event === 'workflow_action_observed' &&
          e.properties?.workflow === 'alignment' &&
          e.properties?.operation_id === starts[0].id &&
          e.properties?.action_phase === 'result',
        { after: admittedCursor }
      );
      expect(ready.properties).toMatchObject({
        workflow_status: 'ready',
        outcome_kind: 'alignment_attached',
        artifact_correlation_id: completed.operation?.inputCorrelationId,
        result_count: 1,
      });
      expect(completed.operation?.inputCorrelationId).toMatch(/^[0-9a-f-]{36}$/);

      const manualStatus = completed.computedStatus === 'pass' ? 'fail' : 'pass';
      const manualReason = 'E2E3360_PRIVATE_REVIEW_REASON';
      await page.evaluate(
        async ({ documentId, sessionId, trackId, status, reason }) => {
          type ReviewStore = {
            getState(): {
              overrideTrackStatus(
                documentId: string,
                sessionId: string,
                trackId: string,
                status: 'pass' | 'fail',
                reason: string
              ): void;
              saveSidecar(
                documentId: string,
                options: { preserveStaleChecksum: boolean; throwOnError: boolean }
              ): Promise<void>;
            };
          };
          const store = (
            window as unknown as { __storeRefs: { verificationStore: ReviewStore } }
          ).__storeRefs.verificationStore.getState();
          store.overrideTrackStatus(documentId, sessionId, trackId, status, reason);
          await store.saveSidecar(documentId, { preserveStaleChecksum: true, throwOnError: true });
        },
        {
          documentId: completed.documentId!,
          sessionId: completed.sessionId!,
          trackId: completed.trackId!,
          status: manualStatus,
          reason: manualReason,
        }
      );
      expect(await alignmentSnapshot(page)).toMatchObject({
        computedStatus: completed.computedStatus,
        userStatus: manualStatus,
        userOverrideReason: manualReason,
      });

      const reopenCursor = collector.cursor();
      await page.evaluate(async (documentId) => {
        type Store = {
          setState(value: { verificationState: Record<string, never> }): void;
          getState(): { loadSidecar(id: string): Promise<void> };
        };
        const store = (window as unknown as { __storeRefs: { verificationStore: Store } })
          .__storeRefs.verificationStore;
        store.setState({ verificationState: {} });
        await store.getState().loadSidecar(documentId);
      }, completed.documentId!);
      const reopened = await alignmentSnapshot(page);
      expect(reopened).toMatchObject({
        sessionId: completed.sessionId,
        trackId: completed.trackId,
        alignedAt: completed.alignedAt,
        computedStatus: completed.computedStatus,
        userStatus: manualStatus,
        userOverrideReason: manualReason,
        operation: {
          id: starts[0].id,
          inputRevision: starts[0].inputRevision,
          inputCorrelationId: completed.operation?.inputCorrelationId,
        },
      });
      await collector.expectNoEvent(
        (e) => e.event === 'workflow_action_observed' && e.properties?.workflow === 'alignment',
        { after: reopenCursor }
      );
      expect(alignmentReceipts(reopenCursor)).toEqual([]);
      expect(readFileSync(mafftInvocations, 'utf8').trim().split('\n')).toEqual(['run']);
      await expect(operationRows.first()).toContainText('Completed', { timeout: 30_000 });
      const retainedResult = JSON.parse(
        execFileSync(
          DNAFORGE_CLI,
          ['jobs', '--connection', connectionFiles(runtimeRoot)[0], 'result', starts[0].id],
          {
            encoding: 'utf8',
            env: { ...process.env, DNAFORGE_OPERATION_RUNTIME_DIR: runtimeRoot },
          }
        )
      );
      expect(retainedResult).toMatchObject({
        operation_id: starts[0].id,
        result_schema_version: 2,
        status: 'available',
        result: {
          inputRevision: starts[0].inputRevision,
          tool: { name: 'MAFFT', version: CONTROLLED_MAFFT_VERSION },
        },
      });
      await operationRows
        .first()
        .getByRole('button', { name: /Show details/u })
        .click();
      await expect(operationRows.first()).toContainText(`MAFFT ${CONTROLLED_MAFFT_VERSION}`);

      rmSync(releasePath, { force: true });

      expect(completed.referencePath).toBeTruthy();
      const referenceBases = () =>
        parseGenBankFull(readFileSync(completed.referencePath!, 'utf8')).sequence;
      const originalBases = referenceBases();
      await page.getByTestId('sequence-edit-button').click();
      await expect(page.getByTestId('edit-mode-bar')).toBeVisible();
      await page.getByTestId('sequence-canvas-interactive').click({
        position: { x: 100, y: 50 },
      });
      await page.keyboard.press('Home');
      await page.keyboard.type('G');
      await page.getByTestId('edit-mode-save-btn').click();
      await expect(page.getByTestId('edit-mode-bar')).toHaveCount(0);
      await expect.poll(referenceBases).not.toBe(originalBases);
      expect(referenceBases()).toHaveLength(originalBases.length + 1);
      await openAlignments(page);

      await expect(staleBanner).toBeVisible();
      await rerunAll.click();
      await expect.poll(() => starts.length, { timeout: 30_000 }).toBe(2);
      await expect.poll(() => executorEntries(barrierRoot).length, { timeout: 30_000 }).toBe(2);
      expect(starts[1].id).not.toBe(starts[0].id);
      expect(starts[1].inputRevision).not.toBe(starts[0].inputRevision);

      const sessionRow = page.getByTestId('alignment-session-alignment-stale-session');

      await expect(sessionRow.getByRole('button', { name: 'Delete session' })).toHaveCount(0);
      const canceledRow = jobs.getByTestId(`job-row-${starts[1].id}`);
      await canceledRow.getByRole('button', { name: 'Stop', exact: true }).click();
      await expect(canceledRow).toContainText('Cancelled', { timeout: 30_000 });
      writeFileSync(releasePath, 'release\n');
      await expect
        .poll(async () => (await alignmentSnapshot(page)).operation?.status, {
          timeout: 10_000,
        })
        .toBe('canceled');
      const canceled = await alignmentSnapshot(page);
      const canceledReceipt = await collector.waitForAcceptedEvent(
        (e) =>
          e.event === 'workflow_action_observed' &&
          e.properties?.workflow === 'alignment' &&
          e.properties?.operation_id === starts[1].id &&
          e.properties?.action_phase === 'cancel'
      );
      expect(canceledReceipt.properties).toMatchObject({
        workflow_status: 'cancelled',
        artifact_correlation_id: canceled.operation?.inputCorrelationId,
      });
      expect(canceled.operation?.inputCorrelationId).not.toBe(
        completed.operation?.inputCorrelationId
      );
      await collector.expectNoEvent(
        (e) =>
          e.event === 'workflow_action_observed' &&
          e.properties?.workflow === 'alignment' &&
          e.properties?.operation_id === starts[1].id &&
          e.properties?.action_phase === 'result'
      );
      const receipts = alignmentReceipts();
      expect(receipts.filter((e) => e.properties?.action_phase === 'start')).toHaveLength(3);
      expect(receipts.filter((e) => e.properties?.action_phase !== 'start')).toHaveLength(3);
      const semanticPayload = JSON.stringify(receipts);
      for (const privateValue of [
        before.documentId,
        before.referencePath,
        before.queryPath,
        before.sessionId,
        manualReason,
        starts[0].inputRevision,
        starts[1].inputRevision,
      ])
        if (privateValue) expect(semanticPayload).not.toContain(privateValue);
      expect(canceled.sessionId).toBe(completed.sessionId);
      expect(canceled.trackId).toBe(completed.trackId);
      expect(canceled.alignedAt).toBe(completed.alignedAt);
      expect(canceled.trackCount).toBe(1);
      expect(canceled).toMatchObject({
        computedStatus: completed.computedStatus,
        userStatus: manualStatus,
        userOverrideReason: manualReason,
      });
      expect(readFileSync(mafftInvocations, 'utf8').trim().split('\n')).toEqual(['run']);

      const failMarker = join(controlledMafftRoot, 'fail-next');
      writeFileSync(failMarker, 'fail the next owned tool process\n');
      await expect(rerunAll).toBeVisible();
      await rerunAll.click();
      await expect.poll(() => starts.length, { timeout: 30_000 }).toBe(3);
      expect(starts[2].id).not.toBe(starts[1].id);
      await expect
        .poll(async () => (await alignmentSnapshot(page)).operation?.status, { timeout: 30_000 })
        .toBe('failed');
      await expect(jobs.getByTestId(`job-row-${starts[2].id}`)).toContainText('Failed');
      const failedReceipt = await collector.waitForAcceptedEvent(
        (e) =>
          e.event === 'workflow_action_observed' &&
          e.properties?.workflow === 'alignment' &&
          e.properties?.operation_id === starts[2].id &&
          e.properties?.action_phase === 'error'
      );
      expect(failedReceipt.properties).toMatchObject({
        workflow_status: 'failed',
        error_class: 'alignment_execution_failed',
      });
      const failed = await alignmentSnapshot(page);
      expect(failed).toMatchObject({
        sessionId: completed.sessionId,
        trackId: completed.trackId,
        alignedAt: completed.alignedAt,
        trackCount: 1,
        computedStatus: completed.computedStatus,
        userStatus: manualStatus,
        userOverrideReason: manualReason,
      });
      await expect(rerunAll).toBeVisible();
      expect(readFileSync(mafftInvocations, 'utf8').trim().split('\n')).toEqual(['run', 'run']);
      await collector.expectNoEvent(
        (e) =>
          e.event === 'workflow_action_observed' &&
          e.properties?.workflow === 'alignment' &&
          e.properties?.operation_id === starts[2].id &&
          e.properties?.action_phase === 'result'
      );
      expect(
        alignmentReceipts().filter((e) => e.properties?.action_phase === 'start')
      ).toHaveLength(4);
      expect(
        alignmentReceipts().filter((e) => e.properties?.action_phase !== 'start')
      ).toHaveLength(4);
      for (const privateValue of [before.referencePath, before.queryPath, starts[2].inputRevision])
        if (privateValue) expect(JSON.stringify(alignmentReceipts())).not.toContain(privateValue);
      rmSync(failMarker, { force: true });

      expect(failedOperationResponses).toEqual([]);
      expect(pageErrors).toEqual([]);

      await closeAndVerifyExited(journey.app);
      journey = null;
    } catch (error) {
      console.error('[pairwise-session-operation-failure]', {
        executorEntries: executorEntries(barrierRoot),
        connectionCount: connectionFiles(runtimeRoot).length,
        engineInvocations: readdirSync(controlledMafftRoot).includes('invocations.log')
          ? readFileSync(mafftInvocations, 'utf8').trim().split('\n').length
          : 0,
      });
      if (journey) printWebGLElectronDiagnostics(journey.app);
      throw error;
    } finally {
      mkdirSync(barrierRoot, { recursive: true });
      writeFileSync(releasePath, 'release\n');
      await cleanupWebGLElectron(journey?.app ?? null, userData);
    }
  });
});
