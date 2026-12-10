// @electron-lane manual: needs a packaged macOS build at WAYPOINT_APP_PATH and its source commit in RELEASE_SOURCE_SHA; installed references also need WAYPOINT_PACKAGED_INSTALLED_REFERENCE_E2E=1
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';

import {
  PREPACKED_ANNOTATION_GEOMETRY_TOKEN,
  PREPACKED_ANNOTATION_INTERACTION_TOKEN,
  PREPACKED_ANNOTATION_LANE_TOKEN,
  PREPACKED_ANNOTATION_MAPPER_TOKEN,
  PREPACKED_ANNOTATION_PARTITION_SPAN_BP,
  buildPartitionedTranscriptScene,
  buildPrepackedAnnotationInteractionIndexV2,
  packGpuReadyPartitionedTranscriptSceneBinaryV4,
} from '../../packages/core/genome-renderer/src/pure';
import { expect, test } from '@playwright/test';
import { writeTelemetrySuppressionFence } from '@waypoint/analytics-policy/telemetry-suppression-fence';
import { parse as parsePlist, type PlistObject, type PlistValue } from 'plist';

import {
  ASSEMBLY_ANNOTATION_SCENE_IPC_CONTRACT,
  assemblyAnnotationSceneArtifactKey,
  type AssemblyAnnotationSceneReadRequest,
  type AssemblyAnnotationSceneWireHitResult,
} from '../../apps/desktop/src/shared/indexed-genome';
import { openHostedReferenceFromLibrary } from './fixtures/reference-library';
import {
  classifyIndexedCodonGlyphPresentation,
  classifyIndexedNucleotideGlyphPresentation,
  readIndexedCodonGlyphPresentation,
  readIndexedNucleotideGlyphPresentation,
  setIndexedViewport,
  type IndexedCodonGlyphPresentation,
} from './helpers/indexed-glyph-presentation';
import { launchPackagedElectronOverCdp } from './helpers/packaged-electron-cdp';
import { writeSentrySuppressionReceipt } from './helpers/sentry-suppression-receipt';

const APP_PATH = process.env.WAYPOINT_APP_PATH ? resolve(process.env.WAYPOINT_APP_PATH) : null;
const GRCH38_LENGTH_BP = 3_088_269_832;
const GRCH38_CHROMOSOME_COUNT = 24;
const SACCER3_LENGTH_BP = 12_157_105;
const SACCER3_CHROMOSOME_COUNT = 17;
const DEAD_HOSTED_REFERENCE_BASE_URL = 'https://127.0.0.1:1/reference-genomes/v1/';
const PACKAGED_INSTALLED_REFERENCE_E2E_ENABLED =
  process.env.WAYPOINT_PACKAGED_INSTALLED_REFERENCE_E2E === '1';
const REPORTED_GRCH38_LOCUS = { start0: 350_307_429, end0: 350_307_580 } as const;
const DISTANT_SAME_CHROMOSOME_GRCH38_LOCUS = {
  start0: REPORTED_GRCH38_LOCUS.start0 + 700_000,
  end0: REPORTED_GRCH38_LOCUS.end0 + 700_000,
} as const;
const NUCLEOTIDE_SCALE_SPAN_BP = 160;
const OTHER_GRCH38_CHROMOSOME_LOCUS = {
  start0: 1_287_094_303,
  end0: 1_287_094_454,
} as const;

function isPlistObject(value: PlistValue): value is PlistObject {
  return (
    typeof value === 'object' &&
    !Array.isArray(value) &&
    !(value instanceof Date) &&
    !Buffer.isBuffer(value)
  );
}

function packagedExecutable(appPath: string): string {
  if (process.platform !== 'darwin') return appPath;

  const infoPlistPath = join(appPath, 'Contents', 'Info.plist');
  const infoPlist = parsePlist(readFileSync(infoPlistPath, 'utf8'));
  if (!isPlistObject(infoPlist)) {
    throw new Error(`Packaged app Info.plist is not a dictionary: ${infoPlistPath}`);
  }

  const executableName = infoPlist.CFBundleExecutable;
  if (
    typeof executableName !== 'string' ||
    executableName.length === 0 ||
    executableName === '.' ||
    executableName === '..' ||
    executableName.includes('/') ||
    executableName.includes('\\')
  ) {
    throw new Error(`Packaged app has an invalid CFBundleExecutable: ${String(executableName)}`);
  }
  return join(appPath, 'Contents', 'MacOS', executableName);
}

test.skip(process.platform !== 'darwin', 'Packaged custom-protocol proof runs on macOS.');
test.skip(!APP_PATH, 'Set WAYPOINT_APP_PATH to a packaged app build.');

test('packaged Sentry and the annotation-scene protocol stream the exact one-use payload', async () => {
  const testParent = join(homedir(), '.waypoint-test');
  mkdirSync(testParent, { recursive: true });
  const testRoot = mkdtempSync(join(testParent, 'e2e1582-annotation-scene-protocol-'));
  const workspaceRoot = join(testRoot, 'workspace');
  const userData = join(testRoot, 'user-data');
  mkdirSync(workspaceRoot, { recursive: true });
  mkdirSync(userData, { recursive: true });
  writeTelemetrySuppressionFence({
    userDataPath: userData,
    reason: 'packaged_validation_test',
    expiresAtMs: Date.now() + 60 * 60 * 1_000,
  });
  writeFileSync(join(userData, '.welcome-seen'), new Date().toISOString());

  const sourcePath = join(workspaceRoot, 'chrA.gff3.gz');
  writeFileSync(sourcePath, Buffer.from('e2e1582-protocol-source\n'));
  const chromosomes = [{ chrom: 'chrA', sourcePath, length: 10_000 }];
  const request: AssemblyAnnotationSceneReadRequest = {
    ipcContractVersion: ASSEMBLY_ANNOTATION_SCENE_IPC_CONTRACT,
    assemblyId: 'e2e1582-protocol-assembly',
    chromosomes,
    scope: {
      kind: 'complete-assembly',
      placements: [{ chrom: 'chrA', length: 10_000, annotationCoverage: 'sourced' }],
    },
    workspaceRoot,
    datasetContract: {
      datasetId: 'e2e1582-protocol-dataset',
      datasetVersion: '1',
      sourceSha256: 'a'.repeat(64),
    },
    artifact: {
      artifactKey: assemblyAnnotationSceneArtifactKey({
        themeMode: 'light',
        trackType: 'mRNA',
        partitionSpanBp: PREPACKED_ANNOTATION_PARTITION_SPAN_BP,
        annotationBarHeightPx: 14,
        laneAlgorithmToken: PREPACKED_ANNOTATION_LANE_TOKEN,
        mapperContractToken: PREPACKED_ANNOTATION_MAPPER_TOKEN,
        geometryContractToken: PREPACKED_ANNOTATION_GEOMETRY_TOKEN,
        interactionContractToken: PREPACKED_ANNOTATION_INTERACTION_TOKEN,
      }),
      themeMode: 'light',
      trackType: 'mRNA',
      partitionSpanBp: PREPACKED_ANNOTATION_PARTITION_SPAN_BP,
      annotationBarHeightPx: 14,
      laneAlgorithmToken: PREPACKED_ANNOTATION_LANE_TOKEN,
      mapperContractToken: PREPACKED_ANNOTATION_MAPPER_TOKEN,
      geometryContractToken: PREPACKED_ANNOTATION_GEOMETRY_TOKEN,
      interactionContractToken: PREPACKED_ANNOTATION_INTERACTION_TOKEN,
    },
    requestedPolicy: { isoformMode: 'canonical', laneLimit: 2 },
  };

  const primitives = [
    {
      startBp: 1_000,
      endBp: 2_000,
      featureIndex: 0,
      offsetCenter: 0,
      halfH: 7,
      color: 0x123456,
      alpha: 0.85,
      cdsFade: 0,
      dirSign: 1,
    },
  ];
  const scene = buildPartitionedTranscriptScene(primitives, PREPACKED_ANNOTATION_PARTITION_SPAN_BP);
  const packed = await packGpuReadyPartitionedTranscriptSceneBinaryV4({
    datasetContract: request.datasetContract,
    assemblyContract: {
      assemblyId: request.assemblyId,
      assemblyLengthBp: 10_000,
    },
    families: [{ id: 'transcript', kind: 'transcript', metadata: {} }],
    featureFamilyIndices: [0],
    scene,
    interactionIndex: buildPrepackedAnnotationInteractionIndexV2(
      [
        {
          rendererId: 0,
          startBp: 1_000,
          endBp: 2_000,
          lane: 0,
          direction: 'forward',
          displayName: 'E2E-1582 protocol witness',
          type: 'mRNA',
          transcriptId: 'tx-e2e1582',
          sourceId: 'source-e2e1582',
          canonicalIdentity: 'canonical-e2e1582',
        },
      ],
      scene.sortedPrimitives
    ),
    policyProjection: {
      features: [
        {
          annotationType: 'mRNA',
          expandedLane: 0,
          expandedTrackLane: 0,
          canonicalLane: 0,
          canonicalTrackLane: 0,
        },
      ],
      expandedBandOrder: ['mRNA'],
      canonicalBandOrder: ['mRNA'],
    },
  });

  const diagnostics: string[] = [];
  const session = await launchPackagedElectronOverCdp({
    executablePath: packagedExecutable(APP_PATH!),
    args: [`--user-data-dir=${userData}`, `--workspace=${workspaceRoot}`, '--enable-logging'],
    env: {
      ...process.env,
      SENTRY_DSN: 'https://e2e1582@example.invalid/1',
    },
    timeoutMs: 60_000,
  });
  session.page.on('console', (message) => diagnostics.push(message.text()));
  session.page.on('pageerror', (error) => diagnostics.push(error.message));

  try {
    await session.page.waitForFunction(
      () => typeof window.electronAPI?.genome?.readAssemblyAnnotationScene === 'function'
    );
    await expect.poll(() => session.mainOutput()).toContain('"process":"renderer"');
    const suppressionLog = join(testRoot, 'sentry-suppression.log');
    const suppressionReceipt = join(testRoot, 'sentry-suppression.json');
    writeFileSync(suppressionLog, session.mainOutput());
    writeSentrySuppressionReceipt({
      logPath: suppressionLog,
      expectedSourceCommit: process.env.RELEASE_SOURCE_SHA ?? '',
      receiptPath: suppressionReceipt,
    });
    await test.info().attach('packaged-sentry-suppression', {
      path: suppressionReceipt,
      contentType: 'application/json',
    });

    const miss = await session.page.evaluate(
      async (input) => window.electronAPI.genome.readAssemblyAnnotationScene(input),
      request
    );
    expect(miss).toMatchObject({
      status: 'miss',
      fingerprint: expect.any(String),
      sourceBuildFingerprint: expect.any(String),
    });

    const payloadBase64 = Buffer.from(packed.payload).toString('base64');
    const writeResult = await session.page.evaluate(
      async ({ input, manifest, encodedPayload, fingerprint, sourceBuildFingerprint }) => {
        const binary = atob(encodedPayload);
        const payload = Uint8Array.from(binary, (character) => character.charCodeAt(0));
        return window.electronAPI.genome.writeAssemblyAnnotationScene({
          ...input,
          expectedSourceFingerprint: fingerprint,
          expectedSourceBuildFingerprint: sourceBuildFingerprint,
          manifest,
          payload,
        });
      },
      {
        input: request,
        manifest: packed.manifest,
        encodedPayload: payloadBase64,
        fingerprint: miss!.fingerprint,
        sourceBuildFingerprint: miss!.sourceBuildFingerprint,
      }
    );
    expect(writeResult).toMatchObject({
      fingerprint: miss!.fingerprint,
      byteCount: packed.payload.byteLength,
    });

    const wire = (await session.page.evaluate(
      async (input) => window.electronAPI.genome.readAssemblyAnnotationScene(input),
      request
    )) as AssemblyAnnotationSceneWireHitResult;
    expect(wire).toMatchObject({
      status: 'hit',
      byteCount: packed.payload.byteLength,
      fingerprint: miss!.fingerprint,
      sourceBuildFingerprint: miss!.sourceBuildFingerprint,
      resource: {
        url: expect.stringMatching(/^waypoint-annotation-scene:\/\/artifact\/[A-Za-z0-9_-]{43}$/),
        payloadSha256: packed.manifest.integrity.payloadSha256,
      },
    });
    expect(wire).not.toHaveProperty('payload');

    const materialized = await session.page.evaluate(async (resourceUrl) => {
      const response = await fetch(resourceUrl, {
        cache: 'no-store',
        credentials: 'omit',
      });
      const payload = new Uint8Array(await response.arrayBuffer());
      const digest = await crypto.subtle.digest('SHA-256', payload);
      const sha256 = [...new Uint8Array(digest)]
        .map((byte) => byte.toString(16).padStart(2, '0'))
        .join('');
      const second = await fetch(resourceUrl, {
        cache: 'no-store',
        credentials: 'omit',
      });
      return {
        ok: response.ok,
        status: response.status,
        headers: Object.fromEntries(response.headers.entries()),
        byteCount: payload.byteLength,
        sha256,
        secondStatus: second.status,
      };
    }, wire.resource.url);

    expect(materialized).toMatchObject({
      ok: true,
      status: 200,
      byteCount: packed.payload.byteLength,
      sha256: createHash('sha256').update(packed.payload).digest('hex'),
      secondStatus: 404,
    });
    expect(materialized.headers['content-length']).toBe(String(packed.payload.byteLength));
    expect(materialized.headers['x-waypoint-scene-sha256']).toBe(
      packed.manifest.integrity.payloadSha256
    );
    expect(materialized.headers['x-waypoint-scene-fingerprint']).toBe(wire.fingerprint);
    expect(materialized.headers['x-waypoint-scene-compiler-fingerprint']).toBe(
      wire.sourceBuildFingerprint
    );
    expect(diagnostics.join('\n')).not.toMatch(
      /URL scheme "waypoint-annotation-scene" is not supported/i
    );
  } finally {
    await session.app.close();
  }
});

test('packaged installed references restore and keep GRCh38 nucleotide and codon glyphs after distant revisits', async () => {
  test.skip(
    !PACKAGED_INSTALLED_REFERENCE_E2E_ENABLED,
    'installed-reference acceptance requires an explicit local-cache opt-in'
  );
  test.setTimeout(180_000);
  const appPath = APP_PATH;
  if (!appPath) throw new Error('WAYPOINT_APP_PATH is required for packaged reference acceptance.');
  const testParent = join(homedir(), '.waypoint-test');
  mkdirSync(testParent, { recursive: true });
  const testRoot = mkdtempSync(join(testParent, 'e2e119-packaged-installed-references-'));
  const workspaceRoot = join(testRoot, 'workspace');
  const userData = join(testRoot, 'user-data');
  mkdirSync(workspaceRoot, { recursive: true });
  mkdirSync(userData, { recursive: true });
  writeTelemetrySuppressionFence({
    userDataPath: userData,
    reason: 'packaged_validation_test',
    expiresAtMs: Date.now() + 60 * 60 * 1_000,
  });
  writeFileSync(join(userData, '.welcome-seen'), new Date().toISOString());

  const sharedReferenceRoot = join(
    process.env.DNAFORGE_REFERENCE_ASSET_CACHE_ROOT
      ? resolve(process.env.DNAFORGE_REFERENCE_ASSET_CACHE_ROOT)
      : join(homedir(), 'Library', 'Application Support', 'DNAForge', 'reference-assets')
  );
  const sharedPointers = new Map(
    ['grch38', 'sacCer3'].map((assemblyId) => {
      const path = join(sharedReferenceRoot, assemblyId, 'current-reference-assets.v1.json');
      return [path, readFileSync(path)] as const;
    })
  );
  const errors: string[] = [];
  const referenceDownloads: string[] = [];
  let session: Awaited<ReturnType<typeof launchPackagedElectronOverCdp>> | undefined;

  const launch = async () => {
    const env: NodeJS.ProcessEnv = { ...process.env };
    delete env.DNAFORGE_REFERENCE_ASSET_ROOT;
    env.DNAFORGE_REFERENCE_ASSET_CACHE_ROOT = sharedReferenceRoot;
    env.DNAFORGE_HOSTED_REFERENCE_BASE_URL = DEAD_HOSTED_REFERENCE_BASE_URL;
    if (process.env.PLAYWRIGHT_GPU_AVAILABLE === '1') {
      delete env.ELECTRON_DISABLE_GPU;
      delete env.WAYPOINT_E2E_FORCE_SWIFTSHADER;
    }
    env.SENTRY_DSN = 'https://e2e119@example.invalid/1';
    const launched = await launchPackagedElectronOverCdp({
      executablePath: packagedExecutable(appPath),
      args: [
        '--window-size=1200,800',
        `--user-data-dir=${userData}`,
        `--workspace=${workspaceRoot}`,
        '--enable-logging',
      ],
      env,
      timeoutMs: 60_000,
    });
    launched.page.on('pageerror', (error) => errors.push(error.message));
    launched.page.on('console', (message) => {
      if (message.type() === 'error') errors.push(message.text());
    });
    launched.page.on('request', (request) => {
      if (request.url().includes('/reference-genomes/v1/')) {
        referenceDownloads.push(request.url());
      }
    });
    await launched.page.addInitScript(() => {
      const runtime = window as unknown as {
        __webglDiagnosticsEnabled?: boolean;
        __webglExposeForTests?: boolean;
      };
      runtime.__webglDiagnosticsEnabled = true;
      runtime.__webglExposeForTests = true;
    });
    await launched.page.reload({ waitUntil: 'domcontentloaded' });
    await launched.page.getByTestId('files-button').waitFor({ state: 'visible', timeout: 30_000 });
    await launched.page.evaluate(() => window.resizeTo(1200, 800));
    return launched;
  };

  try {
    session = await launch();
    await openInstalledReference(session.page, 'grch38');
    await assertCompleteInstalledReference(session.page, {
      assemblyId: 'grch38',
      identityText: 'GRCh38',
      genomeLengthBp: GRCH38_LENGTH_BP,
      chromosomeCount: GRCH38_CHROMOSOME_COUNT,
    });
    await assertWholeGenomeAnnotationOwner(session.page);

    await navigateToInstalledLocus(session.page, REPORTED_GRCH38_LOCUS);
    await assertInstalledReferenceGlyphs(session.page, true);
    await assertPackagedCodonDiagnosticsBoundary(session.page);
    for (let cycle = 0; cycle < 3; cycle += 1) {
      await navigateToInstalledLocus(session.page, OTHER_GRCH38_CHROMOSOME_LOCUS);
      await assertInstalledReferenceGlyphs(session.page, false);
      await setInstalledViewport(session.page, REPORTED_GRCH38_LOCUS);
      await assertInstalledReferenceGlyphs(session.page, true);
    }
    for (let cycle = 0; cycle < 3; cycle += 1) {
      await setInstalledViewport(session.page, DISTANT_SAME_CHROMOSOME_GRCH38_LOCUS);
      await setInstalledViewport(session.page, REPORTED_GRCH38_LOCUS);
      await assertInstalledReferenceGlyphs(session.page, true);
    }
    const screenshotPath = test.info().outputPath('grch38-reported-locus.png');
    await session.page.screenshot({ path: screenshotPath });
    await test.info().attach('GRCh38 reported nucleotide and codon locus', {
      path: screenshotPath,
      contentType: 'image/png',
    });

    await session.app.close();
    session = undefined;
    session = await launch();
    await expect(session.page.getByTestId('indexed-genome-tab')).toBeVisible({ timeout: 30_000 });
    await expect(session.page.getByTestId('indexed-genome-identity')).toContainText('GRCh38');
    await assertCompleteInstalledReference(session.page, {
      assemblyId: 'grch38',
      identityText: 'GRCh38',
      genomeLengthBp: GRCH38_LENGTH_BP,
      chromosomeCount: GRCH38_CHROMOSOME_COUNT,
    });
    await navigateToInstalledLocus(session.page, REPORTED_GRCH38_LOCUS);
    await assertInstalledReferenceGlyphs(session.page, true);

    await openInstalledReference(session.page, 'sacCer3');
    await assertCompleteInstalledReference(session.page, {
      assemblyId: 'sacCer3',
      identityText: 'sacCer3',
      genomeLengthBp: SACCER3_LENGTH_BP,
      chromosomeCount: SACCER3_CHROMOSOME_COUNT,
    });
    await assertWholeGenomeAnnotationOwner(session.page);
    await expect(session.page.getByRole('tab').filter({ hasText: 'GRCh38' }).first()).toBeVisible();
    expect(referenceDownloads).toEqual([]);
    expect(
      errors.filter((message) =>
        /prepared reference|failed to open|url scheme .* is not supported|renderer process gone/i.test(
          message
        )
      )
    ).toEqual([]);
  } finally {
    await session?.app.close().catch(() => undefined);
    for (const [path, before] of sharedPointers) {
      expect(readFileSync(path)).toEqual(before);
    }
    rmSync(testRoot, { recursive: true, force: true });
  }
});

async function openInstalledReference(page: import('@playwright/test').Page, assemblyId: string) {
  const localReferenceIds = await page.evaluate(async () =>
    (await window.electronAPI.referenceAssets.listLocal()).map((entry) => entry.id)
  );
  expect(localReferenceIds).toContain(assemblyId);
  const library = page.getByRole('region', { name: 'Reference genome library' });
  if (!(await library.isVisible())) {
    await page.getByTestId('reference-picker-open').click();
  }
  await expect(library).toBeVisible();
  const installedReference = library.getByTestId(`reference-hosted-${assemblyId}`);
  await expect(installedReference).toBeVisible({ timeout: 10_000 });
  await expect(installedReference.getByRole('button', { name: /^Open /u })).toBeEnabled();
  await expect(installedReference).toBeEnabled();
  await openHostedReferenceFromLibrary(installedReference, { timeoutMs: 120_000 });
  await expect(page.getByTestId('indexed-genome-tab')).toBeVisible({ timeout: 120_000 });
  await expect(library).not.toBeVisible();
}

async function assertCompleteInstalledReference(
  page: import('@playwright/test').Page,
  expected: {
    readonly assemblyId: string;
    readonly identityText: string;
    readonly genomeLengthBp: number;
    readonly chromosomeCount: number;
  }
) {
  const tab = page.getByTestId('indexed-genome-tab');
  await expect(tab).toBeVisible({ timeout: 30_000 });
  await expect(tab).toHaveAttribute('data-coordinate-ready', 'true', { timeout: 30_000 });
  await expect(tab).toHaveAttribute('data-assembly-source-readiness', 'ready', {
    timeout: 30_000,
  });
  await expect(tab).toHaveAttribute('data-assembly-annotation-products-readiness', 'ready', {
    timeout: 30_000,
  });
  await expect(page.getByTestId('indexed-genome-identity')).toContainText(expected.identityText);
  await expect
    .poll(
      () =>
        page.evaluate(() => {
          const runtime = window as unknown as {
            __webglRenderer?: {
              genome?: { length?: number };
              assembly?: { chromosomes?: unknown[] };
            };
          };
          return {
            genomeLengthBp: runtime.__webglRenderer?.genome?.length ?? null,
            chromosomeCount: runtime.__webglRenderer?.assembly?.chromosomes?.length ?? null,
          };
        }),
      { timeout: 30_000, intervals: [50, 100, 250, 500] }
    )
    .toEqual({
      genomeLengthBp: expected.genomeLengthBp,
      chromosomeCount: expected.chromosomeCount,
    });
  const annotationCount = page.getByTestId('indexed-genome-annotation-count');
  await expect(annotationCount).toHaveAttribute('data-count-state', 'ready', { timeout: 30_000 });
  await expect
    .poll(async () => {
      const countText = (await annotationCount.textContent())?.match(/[\d,]+/)?.[0] ?? '0';
      return Number(countText.replaceAll(',', ''));
    })
    .toBeGreaterThan(0);
}

async function assertWholeGenomeAnnotationOwner(page: import('@playwright/test').Page) {
  await expect
    .poll(
      () =>
        page.evaluate(() => {
          const runtime = window as unknown as {
            __webglRenderer?: {
              getRendererDebugSnapshot?: () => {
                annotationOverlay?: {
                  annotationPresentationOwners?: Array<{
                    visible?: boolean;
                    coverageComplete?: boolean;
                  }>;
                  annotationPresentationLayerTypes?: unknown[];
                  annotationPresentationOwnerViolations?: unknown[];
                  layoutInvariantViolations?: unknown[];
                  annotationLodContractViolation?: unknown;
                };
              };
            };
          };
          const overlay = runtime.__webglRenderer?.getRendererDebugSnapshot?.()?.annotationOverlay;
          return {
            completeVisibleOwnerCount: (overlay?.annotationPresentationOwners ?? []).filter(
              (owner) => owner.visible === true && owner.coverageComplete === true
            ).length,
            layerTypeCount: overlay?.annotationPresentationLayerTypes?.length ?? 0,
            ownerViolationCount: overlay?.annotationPresentationOwnerViolations?.length ?? 0,
            layoutViolationCount: overlay?.layoutInvariantViolations?.length ?? 0,
            lodViolation: overlay?.annotationLodContractViolation ?? null,
          };
        }),
      { timeout: 30_000, intervals: [50, 100, 250, 500] }
    )
    .toEqual({
      completeVisibleOwnerCount: 1,
      layerTypeCount: expect.any(Number),
      ownerViolationCount: 0,
      layoutViolationCount: 0,
      lodViolation: null,
    });
  const broad = await page.evaluate(() => {
    const runtime = window as unknown as {
      __webglRenderer?: {
        getRendererDebugSnapshot?: () => {
          annotationOverlay?: { annotationPresentationLayerTypes?: unknown[] };
        };
      };
    };
    return runtime.__webglRenderer?.getRendererDebugSnapshot?.()?.annotationOverlay
      ?.annotationPresentationLayerTypes?.length;
  });
  expect(broad).toBeGreaterThan(0);
}

async function navigateToInstalledLocus(
  page: import('@playwright/test').Page,
  locus: { readonly start0: number; readonly end0: number }
) {
  const centerBp = (locus.start0 + locus.end0) / 2;
  const initialStart0 = Math.round(centerBp - 250);
  await page.getByLabel('Window size').selectOption('500', { force: true });
  await page.getByLabel('Go to coordinate').fill(String(initialStart0 + 1));
  await page.getByRole('button', { name: 'Go to entered coordinate' }).click();
  await expect
    .poll(
      async () => {
        const camera = await readPackagedCamera(page);
        return Number.isFinite(camera.visibleBp) && camera.visibleBp > 0;
      },
      { timeout: 5_000 }
    )
    .toBe(true);

  await setIndexedViewport(page, {
    start: centerBp - NUCLEOTIDE_SCALE_SPAN_BP / 2,
    end: centerBp + NUCLEOTIDE_SCALE_SPAN_BP / 2,
  });
  const camera = await readPackagedCamera(page);
  expect(camera.visibleBp).toBeGreaterThanOrEqual(140);
  expect(camera.visibleBp).toBeLessThanOrEqual(180);
  expect(Math.abs((camera.startBp + camera.endBp) / 2 - centerBp)).toBeLessThanOrEqual(1);
}

async function readPackagedCamera(page: import('@playwright/test').Page) {
  return page.evaluate(() => {
    const runtime = window as unknown as {
      __webglRenderer?: {
        getRendererDebugSnapshot?: () => {
          camera?: { viewStartBp?: number; viewEndBp?: number };
        };
      };
    };
    const camera = runtime.__webglRenderer?.getRendererDebugSnapshot?.()?.camera;
    const startBp = Number(camera?.viewStartBp);
    const endBp = Number(camera?.viewEndBp);
    return { startBp, endBp, visibleBp: endBp - startBp };
  });
}

async function setInstalledViewport(
  page: import('@playwright/test').Page,
  locus: { readonly start0: number; readonly end0: number }
) {
  await setIndexedViewport(page, {
    start: locus.start0,
    end: locus.end0,
    waitMs: 5_000,
  });
}

async function assertInstalledReferenceGlyphs(
  page: import('@playwright/test').Page,
  withCodons: boolean
) {
  await expect
    .poll(
      async () => {
        const nucleotide = classifyIndexedNucleotideGlyphPresentation(
          await readIndexedNucleotideGlyphPresentation(page),
          { genomeLengthBp: GRCH38_LENGTH_BP }
        );
        const codon = withCodons
          ? classifyPackagedCodonGlyphVisibility(await readIndexedCodonGlyphPresentation(page))
          : { status: 'pass', failures: [] };
        return { nucleotide, codon };
      },
      { timeout: 10_000, intervals: [50, 100, 250, 500] }
    )
    .toEqual({
      nucleotide: { status: 'pass', failures: [] },
      codon: { status: 'pass', failures: [] },
    });
}

async function assertPackagedCodonDiagnosticsBoundary(page: import('@playwright/test').Page) {
  expect(
    await page.evaluate(() => {
      const runtime = window as unknown as {
        __test?: unknown;
        __assemblyDetailDebug?: unknown;
      };
      return {
        testBridgeAbsent: typeof runtime.__test === 'undefined',
        assemblyDetailDebugAbsent: typeof runtime.__assemblyDetailDebug === 'undefined',
      };
    })
  ).toEqual({ testBridgeAbsent: true, assemblyDetailDebugAbsent: true });

  const snapshot = await readIndexedCodonGlyphPresentation(page);
  expect({
    coordinatePageRequestCount: snapshot.coordinatePageRequestCount,
    legacyBodyProjectionChromCount: snapshot.legacyBodyProjectionChromCount,
  }).toEqual({
    coordinatePageRequestCount: null,
    legacyBodyProjectionChromCount: null,
  });

  const badProducer = classifyPackagedCodonGlyphVisibility({
    ...snapshot,
    coordinatePageRequestCount: 0,
    legacyBodyProjectionChromCount: 1,
  });
  expect(badProducer.failures).toEqual(
    expect.arrayContaining([
      'codon-presentation-coordinate-page-request-missing',
      'codon-presentation-legacy-body-projection-admitted',
    ])
  );
  expect(
    classifyPackagedCodonGlyphVisibility({
      ...snapshot,
      coordinatePageRequestCount: null,
      legacyBodyProjectionChromCount: 0,
    }).failures
  ).toContain('codon-presentation-coordinate-page-request-missing');
  expect(
    classifyPackagedCodonGlyphVisibility({
      ...snapshot,
      coordinatePageRequestCount: 1,
      legacyBodyProjectionChromCount: null,
    }).failures
  ).toContain('codon-presentation-legacy-body-projection-admitted');

  const missingVisibleContent = classifyPackagedCodonGlyphVisibility({
    ...snapshot,
    codonCellCount: 0,
    codonLetterCount: 0,
  });
  expect(missingVisibleContent.failures).toEqual(
    expect.arrayContaining([
      'codon-presentation-chevron-cells-missing',
      'codon-presentation-amino-acid-letters-missing',
    ])
  );
}

function classifyPackagedCodonGlyphVisibility(snapshot: IndexedCodonGlyphPresentation) {
  const strictScore = classifyIndexedCodonGlyphPresentation(snapshot, {
    genomeLengthBp: GRCH38_LENGTH_BP,
  });
  const producerDiagnosticsUnavailable =
    snapshot.coordinatePageRequestCount === null &&
    snapshot.legacyBodyProjectionChromCount === null;
  if (!producerDiagnosticsUnavailable) return strictScore;
  const failures = strictScore.failures.filter(
    (failure: string) =>
      failure !== 'codon-presentation-coordinate-page-request-missing' &&
      failure !== 'codon-presentation-legacy-body-projection-admitted'
  );
  return { status: failures.length === 0 ? 'pass' : 'fail', failures };
}
