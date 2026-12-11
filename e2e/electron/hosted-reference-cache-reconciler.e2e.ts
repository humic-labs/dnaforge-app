// @electron-lane linux
import { createHash } from 'node:crypto';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import { _electron, expect, test, type ElectronApplication } from '@playwright/test';

import { computeRuntimeSourceFingerprint } from '../../apps/desktop/src/main/build-source-fingerprint';
import { HOSTED_REFERENCE_CATALOG_V1 } from '../../apps/desktop/src/main/reference-assets/hosted-reference-catalog';
import {
  HOSTED_REFERENCE_CACHE_HEALTH_CONTRACT_V1,
  hostedReferenceCacheHealthPathV1,
  parseHostedReferenceCacheHealthV1,
} from '../../apps/desktop/src/main/reference-assets/hosted-reference-cache-reconciler';
import { REFERENCE_PREPARATION_PIPELINE_REVISION } from '../../apps/desktop/src/shared/portable-reference/prepared-reference-definition';
import { createEmptyTestWorkspace } from './fixtures/empty-git-workspace';
import {
  nativeWorkflowPrivacy,
  test as telemetryTest,
  workflowConsent,
} from './helpers/native-workflow-telemetry';
import {
  cleanupWebGLElectron,
  createWebGLElectronEnv,
  createWebGLUserData,
  ELECTRON_MAIN,
  prepareWebGLPage,
  prepareWebGLElectron,
} from './fixtures/webgl-electron';
import { ELECTRON_APPLICATION_ROOT } from './helpers/electron-application-paths';
import { jsonAttachment } from '../helpers/test-attachments';

const REPAIR_CATALOG_ID = 'grch38';
const ABSENT_CATALOG_ID = 'xenTro10';

telemetryTest(
  'joins the native start and failure for one refused hosted reference download',
  async ({ workflowCollector }, testInfo) => {
    telemetryTest.setTimeout(90_000);
    const origin = await startNotFoundOrigin();
    const workspace = createEmptyTestWorkspace({ name: 'hosted-install-telemetry' });
    const userData = createWebGLUserData('hosted-install-telemetry', { sidecarMode: 'isolated' });
    let app: ElectronApplication | null = null;
    try {
      app = await launchApp({
        workspaceDir: workspace.dir,
        userData,
        referenceCacheRoot: join(userData, 'reference-assets'),
        hostedBaseUrl: origin.baseUrl,
        reconcile: false,
      });
      const page = await app.firstWindow();
      await prepareWebGLPage(page);
      const consentCursor = workflowCollector.cursor();
      await workflowConsent(page);
      await telemetryTest.step(
        'verify native analytics reaches the loopback collector',
        async () => {
          await workflowCollector.waitForAcceptedEvent(
            (event) => event.event === 'app_session_started',
            { after: consentCursor, timeoutMs: 30_000 }
          );
        }
      );
      await page.getByTestId('reference-picker-open').click();
      const row = page.getByTestId(`reference-hosted-${REPAIR_CATALOG_ID}`);
      const cursor = workflowCollector.cursor();
      const startedAfter = Date.now();
      await row.getByRole('button', { name: /^Download /u }).click();
      await expect(
        row
          .getByTestId(`reference-hosted-${REPAIR_CATALOG_ID}-availability`)
          .getByText('Setup failed', { exact: true })
      ).toBeVisible();
      expect(origin.requests.length).toBeGreaterThan(0);
      const isInstallEvent = (event: { event?: string }) =>
        event.event === 'hosted_reference_install_observed';
      await telemetryTest.step('observe the accepted native install failure', async () => {
        await workflowCollector.waitForAcceptedEvent(
          (event) => isInstallEvent(event) && event.properties?.install_phase === 'failed',
          { after: cursor, timeoutMs: 30_000 }
        );
      });
      await nativeWorkflowPrivacy(workflowCollector, [workspace.dir, origin.baseUrl]);
      const rows = workflowCollector.eventsSince(cursor).filter(isInstallEvent);
      expect(rows.map(({ properties }) => properties?.install_phase)).toEqual([
        'started',
        'failed',
      ]);
      const start = rows[0]?.properties;
      const failure = rows[1]?.properties;
      expect(start?.operation_id).toMatch(
        /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u
      );
      expect(failure?.operation_id).toBe(start?.operation_id);
      expect(start?.occurred_at_ms).toBeGreaterThanOrEqual(startedAfter);
      expect(start?.origin_started_at_ms).toBe(start?.occurred_at_ms);
      expect(failure?.origin_started_at_ms).toBe(start?.occurred_at_ms);
      expect(failure?.occurred_at_ms).toBeGreaterThanOrEqual(Number(start?.occurred_at_ms));
      expect(failure?.duration_ms).toBe(
        Number(failure?.occurred_at_ms) - Number(start?.occurred_at_ms)
      );
      expect(failure?.annotations_ready).toBe(false);
      expect(start).not.toHaveProperty('genome_build');
      expect(failure).not.toHaveProperty('genome_build');
      await testInfo.attach(
        'hosted-install-correlated-failure',
        jsonAttachment({
          phases: ['started', 'failed'],
          durationMs: failure?.duration_ms,
          oneOperation: true,
          catalogBuildPresent: false,
        })
      );
    } finally {
      try {
        await cleanupWebGLElectron(app, userData);
        workspace.cleanup();
      } finally {
        await origin.close();
      }
    }
  }
);

test('repairs an existing hosted cache in the background and never installs absent references', async () => {
  test.setTimeout(90_000);
  const definition = HOSTED_REFERENCE_CATALOG_V1.find(({ id }) => id === REPAIR_CATALOG_ID);
  if (!definition) throw new Error(`Missing hosted reference ${REPAIR_CATALOG_ID}.`);

  const expectedVersion = {
    datasetVersion: definition.provenance.datasetVersion,
    cacheVersion: createHash('sha256')
      .update(
        JSON.stringify({
          contract: 'dnaforge.hosted-reference-cache-version.v1',
          id: definition.id,
          datasetVersion: definition.provenance.datasetVersion,
          fastaSha256: definition.sources.fasta.sha256,
          annotationsSha256: definition.sources.annotations.sha256,
          preparedManifestSha256: definition.preparedBundle?.manifest.sha256 ?? null,
          legacyLayerIdentityContract:
            definition.preparedBundle?.legacyLayerIdentityContract ?? null,
          contigCount: definition.contigs.length,
          preparationPipelineRevision: REFERENCE_PREPARATION_PIPELINE_REVISION,
          sourceBuildFingerprint: computeRuntimeSourceFingerprint({
            repoRoot: ELECTRON_APPLICATION_ROOT,
            mode: 'test',
          }),
        })
      )
      .digest('hex'),
  };

  const origin = await startNotFoundOrigin();
  const workspace = createEmptyTestWorkspace({ name: 'hosted-cache-reconciler' });
  const userData = createWebGLUserData('hosted-cache-reconciler', { sidecarMode: 'isolated' });
  const referenceCacheRoot = join(userData, 'reference-assets');
  mkdirSync(join(referenceCacheRoot, REPAIR_CATALOG_ID), { recursive: true });
  const repairReceiptPath = hostedReferenceCacheHealthPathV1(referenceCacheRoot, REPAIR_CATALOG_ID);
  const absentReceiptPath = hostedReferenceCacheHealthPathV1(referenceCacheRoot, ABSENT_CATALOG_ID);
  let app: ElectronApplication | null = null;
  const launchedAtMs = Date.now();

  try {
    app = await launchApp({
      workspaceDir: workspace.dir,
      userData,
      referenceCacheRoot,
      hostedBaseUrl: origin.baseUrl,
    });
    const page = await app.firstWindow();
    await prepareWebGLPage(page);

    await page.getByTestId('reference-picker-open').click();
    const library = page.getByRole('region', { name: 'Reference genome library' });
    await expect(library).toBeVisible();
    await expect(page.getByTestId('indexed-genome-tab')).toHaveCount(0);

    const repairRow = library.getByTestId(`reference-hosted-${REPAIR_CATALOG_ID}`);
    const absentRow = library.getByTestId(`reference-hosted-${ABSENT_CATALOG_ID}`);
    await expect(repairRow).toBeVisible();
    await expect(absentRow).toContainText('Download');
    await expect(absentRow.getByRole('button', { name: /^Download /u })).toBeVisible();

    await expect
      .poll(
        () => {
          if (!existsSync(repairReceiptPath)) return 'missing';
          return parseHostedReferenceCacheHealthV1(
            JSON.parse(readFileSync(repairReceiptPath, 'utf8'))
          ).status;
        },
        {
          message: 'the background reconciler did not persist its terminal retry receipt',
          timeout: 45_000,
        }
      )
      .toBe('retry-scheduled');

    await expect(repairRow).toContainText('Retry setup');
    await expect(repairRow).toContainText('Could not download hosted FASTA: HTTP 404');
    await expect(repairRow).not.toContainText('Background repair');
    await expect(page.getByTestId('indexed-genome-tab')).toHaveCount(0);

    const receipt = parseHostedReferenceCacheHealthV1(
      JSON.parse(readFileSync(repairReceiptPath, 'utf8'))
    );
    expect(receipt).toMatchObject({
      contract: HOSTED_REFERENCE_CACHE_HEALTH_CONTRACT_V1,
      catalogId: REPAIR_CATALOG_ID,
      datasetVersion: expectedVersion.datasetVersion,
      cacheVersion: expectedVersion.cacheVersion,
      status: 'retry-scheduled',
      repairAttempt: 1,
    });
    expect(receipt.checkedAtMs).toBeGreaterThanOrEqual(launchedAtMs);
    expect(receipt.nextRetryAtMs).toBeGreaterThan(receipt.checkedAtMs);
    expect(receipt.error).toContain('HTTP 404');

    expect(existsSync(absentReceiptPath)).toBe(false);
    expect(existsSync(join(referenceCacheRoot, ABSENT_CATALOG_ID))).toBe(false);

    const allowedRepairPaths = new Set([
      definition.preparedBundle.manifest.relativePath,
      definition.sources.fasta.relativePath,
      definition.sources.annotations.relativePath,
    ]);
    expect(origin.requests).toContain(definition.preparedBundle.manifest.relativePath);
    expect(
      origin.requests.some(
        (path) =>
          path === definition.sources.fasta.relativePath ||
          path === definition.sources.annotations.relativePath
      )
    ).toBe(true);
    expect(origin.requests.every((path) => allowedRepairPaths.has(path))).toBe(true);
  } finally {
    await cleanupWebGLElectron(app, userData);
    workspace.cleanup();
    await origin.close();
  }
});

async function launchApp(input: {
  readonly workspaceDir: string;
  readonly userData: string;
  readonly referenceCacheRoot: string;
  readonly hostedBaseUrl: string;
  readonly reconcile?: boolean;
}): Promise<ElectronApplication> {
  const {
    DNAFORGE_ENABLE_HOSTED_REFERENCE_CACHE_RECONCILER: _inheritedReconciler,
    DNAFORGE_HOSTED_REFERENCE_BASE_URL: _inheritedHostedBaseUrl,
    DNAFORGE_REFERENCE_ASSET_ROOT: _inheritedReferenceRoot,
    ...baseEnv
  } = createWebGLElectronEnv();
  const app = await _electron.launch({
    args: [
      ELECTRON_MAIN,
      `--workspace=${input.workspaceDir}`,
      `--user-data-dir=${input.userData}`,
      '--e2e',
      ...(process.env.CI ? ['--no-sandbox'] : []),
    ],
    env: {
      ...baseEnv,
      ...(process.env.CI && process.env.PLAYWRIGHT_GPU_AVAILABLE !== '1'
        ? { WAYPOINT_E2E_FORCE_SWIFTSHADER: '1' }
        : {}),
      DNAFORGE_ENABLE_HOSTED_REFERENCE_CACHE_RECONCILER: input.reconcile === false ? '0' : '1',
      DNAFORGE_HOSTED_REFERENCE_BASE_URL: input.hostedBaseUrl,
      DNAFORGE_REFERENCE_ASSET_ROOT: input.referenceCacheRoot,
    },
    timeout: 30_000,
  });
  await prepareWebGLElectron(app, input.userData);
  return app;
}

async function startNotFoundOrigin(): Promise<{
  readonly baseUrl: string;
  readonly requests: string[];
  readonly close: () => Promise<void>;
}> {
  const requests: string[] = [];
  const server = createServer((request, response) => {
    requests.push(
      new URL(request.url ?? '/', 'http://127.0.0.1').pathname.replace(
        /^\/reference-genomes\/v1\//u,
        ''
      )
    );
    response.statusCode = 404;
    response.end();
  });
  await new Promise<void>((resolvePromise, reject) => {
    const onError = (error: Error): void => reject(error);
    server.once('error', onError);
    server.listen(0, '127.0.0.1', () => {
      server.off('error', onError);
      resolvePromise();
    });
  });
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Loopback origin did not bind.');
  return {
    baseUrl: `http://127.0.0.1:${(address as AddressInfo).port}/reference-genomes/v1/`,
    requests,
    close: () =>
      new Promise<void>((resolvePromise, reject) => {
        server.close((error) => (error ? reject(error) : resolvePromise()));
      }),
  };
}
