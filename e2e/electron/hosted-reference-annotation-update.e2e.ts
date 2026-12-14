// @electron-lane manual: needs an installed GRCh38 cache and replacement annotation publication named by DNAFORGE_REFERENCE_UPDATE_TEST_*
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createServer } from 'node:http';
import {
  createReadStream,
  existsSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
  statSync,
} from 'node:fs';
import { join, resolve } from 'node:path';
import type { AddressInfo } from 'node:net';
import { _electron, expect, test, type ElectronApplication, type Page } from '@playwright/test';
import { HOSTED_REFERENCE_CATALOG_V1 } from '../../apps/desktop/src/main/reference-assets/hosted-reference-catalog';
import { parsePortableGenomeViewDocument } from '../../packages/core/genome-data/src/portable-genome-view';
import { parseTrackViewDocument } from '../../apps/desktop/src/shared/track-view';
import { createEmptyTestWorkspace } from './fixtures/empty-git-workspace';
import {
  cleanupWebGLElectron,
  createWebGLElectronEnv,
  createWebGLUserData,
  ELECTRON_MAIN,
  prepareWebGLPage,
  prepareWebGLElectron,
  printWebGLElectronDiagnostics,
} from './fixtures/webgl-electron';
import { clickOpenHostedReference } from './fixtures/reference-library';
import { assertCanvasHasContentEventually } from '../helpers/canvas-pixel-assertions';
import { writeLegacyGenomeViewFixture } from './helpers/legacy-genome-view-fixture';

const baselineCacheRoot = process.env.DNAFORGE_REFERENCE_UPDATE_TEST_CACHE_ROOT;
const annotationSourcePath = process.env.DNAFORGE_REFERENCE_UPDATE_TEST_ANNOTATIONS;
const publicationPath = process.env.DNAFORGE_REFERENCE_UPDATE_TEST_PUBLICATION;

// eslint-disable-next-line no-empty-pattern -- This spec owns its Electron process and uses no browser fixtures.
test('annotation updates keep complete GRCh38 clickable and preserve saved views without sequence transfers', async ({}, testInfo) => {
  test.skip(
    !baselineCacheRoot || !publicationPath || !annotationSourcePath,
    'Requires an isolated complete GRCh38 cache and normal publisher output.'
  );
  test.setTimeout(15 * 60_000);
  if (baselineCacheRoot!.includes('Library/Application Support/DNAForge/reference-assets'))
    throw new Error('The reference-upgrade proof must use a private cloned cache.');
  const definition = HOSTED_REFERENCE_CATALOG_V1.find(({ id }) => id === 'grch38')!;
  const publication = JSON.parse(readFileSync(publicationPath!, 'utf8'));
  const publishedRoot = resolve(publicationPath!, '..');
  const manifest = JSON.parse(
    readFileSync(join(publishedRoot, publication.bundle.objectKey), 'utf8')
  );
  expect(manifest.assembly).toMatchObject({ contigCount: 24, assemblyLengthBp: 3088269832 });
  expect(manifest.assembly.source.fastaSha256).toBe(definition.sources.fasta.sha256);
  expect(manifest.assembly.source.gffSha256).not.toBe(definition.sources.annotations.sha256);
  expect(createHash('sha256').update(readFileSync(annotationSourcePath!)).digest('hex')).toBe(
    manifest.assembly.source.gffSha256
  );
  const workspace = createEmptyTestWorkspace({ name: 'reference-annotation-upgrade' });
  const userData = createWebGLUserData('reference-annotation-upgrade', { sidecarMode: 'isolated' });
  const cacheRoot = realpathSync(mkdtempSync(join(userData, 'reference-assets-')));
  try {
    const prepareBundle = testInfo.outputPath('prepare-complete-reference-update.mjs');
    execFileSync(
      'bun',
      [
        'build',
        resolve('e2e/electron/fixtures/prepare-complete-reference-update.ts'),
        '--target=node',
        `--outfile=${prepareBundle}`,
      ],
      { timeout: 30000 }
    );
    execFileSync(process.execPath, [prepareBundle, baselineCacheRoot!, cacheRoot], {
      timeout: 120000,
    });
  } catch (error) {
    await cleanupWebGLElectron(null, userData);
    workspace.cleanup();
    throw error;
  }
  console.log('[reference-update-cache]', cacheRoot);
  const pointerPath = join(cacheRoot, 'grch38/current-reference-assets.v1.json');
  const previousPointer = JSON.parse(readFileSync(pointerPath, 'utf8'));
  expect(previousPointer.publicationId).not.toBe(manifest.bundleFingerprint);
  const previousRoot = join(cacheRoot, 'grch38/generations', previousPointer.publicationId);
  const fixturePath = join(userData, 'catalog-fixture.json');
  const portablePath = join(workspace.dir, 'GRCh38.dnaforge-genome-view.json');
  const bedPath = join(workspace.dir, 'regions.bed');
  const openSelectionPath = join(userData, 'next-open-path.txt');
  const saveSelectionPath = join(userData, 'next-save-path.txt');
  writeFileSync(openSelectionPath, '');
  writeFileSync(saveSelectionPath, portablePath);
  writeFileSync(bedPath, 'chr1\t99999\t100100\treview-locus\n');
  writeFileSync(
    fixturePath,
    JSON.stringify({
      id: 'grch38',
      sources: {
        ...definition.sources,
        annotations: {
          ...definition.sources.annotations,
          sha256: manifest.assembly.source.gffSha256,
          byteLength: statSync(annotationSourcePath!).size,
        },
      },
      preparedBundle: {
        ...publication.catalogPatch.preparedBundle,
        legacyLayerIdentityContract: definition.preparedBundle?.legacyLayerIdentityContract,
      },
    })
  );
  let releaseUpdate!: () => void;
  const paused = new Promise<void>((resolvePaused) => {
    releaseUpdate = resolvePaused;
  });
  const requests: string[] = [];
  const failedAssetRequests: string[] = [];
  let annotationRequestStarted = false;
  const server = createServer(async (request, response) => {
    const key = decodeURIComponent((request.url ?? '').slice(1));
    requests.push(key);
    if (key === publication.bundle.objectKey) {
      annotationRequestStarted = true;
      await paused;
    }
    const path = resolve(publishedRoot, key);
    if (!path.startsWith(`${publishedRoot}/`) || !existsSync(path)) {
      failedAssetRequests.push(key);
      response.writeHead(404);
      response.end();
      return;
    }
    response.writeHead(200);
    createReadStream(path).pipe(response);
  });
  await new Promise<void>((ready) => server.listen(0, '127.0.0.1', ready));
  const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;
  let app: ElectronApplication | null = null;
  try {
    app = await _electron.launch({
      args: [ELECTRON_MAIN, `--workspace=${workspace.dir}`, `--user-data-dir=${userData}`, '--e2e'],
      env: {
        ...createWebGLElectronEnv(),
        DNAFORGE_REFERENCE_ASSET_ROOT: cacheRoot!,
        DNAFORGE_HOSTED_REFERENCE_BASE_URL: baseUrl,
        DNAFORGE_ENABLE_HOSTED_REFERENCE_CACHE_RECONCILER: '1',
        DNAFORGE_E2E_HOSTED_REFERENCE_CATALOG_FIXTURE: fixturePath,
      },
      timeout: 30000,
    });
    await prepareWebGLElectron(app, userData);
    await app.context().tracing.start({ screenshots: true, snapshots: true });
    const page = await app.firstWindow();
    await prepareWebGLPage(page);
    const runtimeErrors: string[] = [];
    page.on('pageerror', (error) => runtimeErrors.push(error.message));
    page.on('console', (message) => {
      if (
        message.type() === 'error' &&
        /genome|reference|annotation|track|webgl|canvas/i.test(message.text())
      ) {
        runtimeErrors.push(message.text());
      }
    });

    await app.evaluate(
      ({ dialog }, selectors) => {
        const filesystem = process.getBuiltinModule('fs') as typeof import('node:fs');
        dialog.showSaveDialog = (async () => ({
          canceled: false,
          filePath: filesystem.readFileSync(selectors.save, 'utf8'),
        })) as typeof dialog.showSaveDialog;
        dialog.showOpenDialog = (async () => {
          const path = filesystem.readFileSync(selectors.open, 'utf8');
          return { canceled: !path, filePaths: path ? [path] : [] };
        }) as typeof dialog.showOpenDialog;
      },
      { open: openSelectionPath, save: saveSelectionPath }
    );
    await expect
      .poll(
        async () => {
          if (!annotationRequestStarted) {
            const status = await page.evaluate(() =>
              window.electronAPI.referenceAssets.getHostedPreparationStatus({
                catalogId: 'grch38',
                themeMode: 'light',
              })
            );
            if (status?.status === 'failed') throw new Error(status.label);
          }
          return annotationRequestStarted;
        },
        { timeout: 120000 }
      )
      .toBe(true);
    console.log(
      '[reference-update-hosted]',
      await page.evaluate(async () => {
        const entry = (await window.electronAPI.referenceAssets.listHosted()).find(
          ({ id }) => id === 'grch38'
        );
        return (
          entry && {
            cacheStatus: entry.cacheStatus,
            reason: entry.cacheStatusReason,
            currentVersionAvailable: entry.currentVersionAvailable,
            preparation: entry.preparation,
          }
        );
      })
    );
    await references(page);
    const row = page.getByTestId('reference-hosted-grch38');
    await expect(row).toContainText('Updating');
    await expect(row.getByRole('button', { name: /^Show saved views/ })).toBeEnabled();
    await clickOpenHostedReference(row);
    await viewerReady(page);
    const before = await activeReference(page);
    expect(before.members).toHaveLength(24);
    expect(before.bundle).toBe(previousPointer.publicationId);
    await navigate(page, '100000');
    writeFileSync(openSelectionPath, bedPath);
    await page.getByTestId('track-gutter-add').click();
    const dataPicker = page.getByRole('dialog', { name: 'Add data' });
    await dataPicker.getByRole('tab', { name: 'Files' }).click();
    await dataPicker.getByTestId('add-data-files-choose').click();
    await expect(dataPicker.getByTestId('add-bigwig-track-notice')).toContainText(
      'Added 1 data track.'
    );
    await expect.poll(async () => (await activeReference(page)).dataTracks.length).toBe(1);
    await dataPicker.getByRole('button', { name: 'Close data picker' }).click();
    await writeLegacyGenomeViewFixture(page);
    await expect.poll(() => existsSync(portablePath)).toBe(true);
    const portable = parsePortableGenomeViewDocument(readFileSync(portablePath, 'utf8'));
    expect(portable.tracks).toHaveLength(1);
    console.log('[reference-update-checkpoint] portable view saved with the attached user track');
    await page.getByRole('button', { name: 'Save view', exact: true }).click();
    await page.getByRole('textbox', { name: 'Track view name' }).fill('GRCh38 saved locus');
    await page.getByRole('button', { name: 'Save Track view', exact: true }).click();
    await expect
      .poll(async () =>
        page.evaluate(async () => (await window.electronAPI.trackViews.list()).views.length)
      )
      .toBe(1);
    const saved = await page.evaluate(
      async () => (await window.electronAPI.trackViews.list()).views[0]
    );
    const savedDocument = parseTrackViewDocument(readFileSync(saved.path, 'utf8'));
    expect(savedDocument.dataTracks).toHaveLength(1);
    console.log('[reference-update-checkpoint] Track View saved with the attached user track');

    await references(page);
    await expect(row.getByRole('button', { name: /^Show saved views/ })).toBeEnabled();
    await clickOpenHostedReference(row);
    await viewerReady(page);
    await navigate(page, '150000');
    expect(existsSync(previousRoot)).toBe(true);
    console.log(
      '[reference-update-checkpoint] both old-version views remain clickable during the update'
    );
    releaseUpdate();
    await expect
      .poll(() => JSON.parse(readFileSync(pointerPath, 'utf8')).publicationId, { timeout: 240000 })
      .toBe(manifest.bundleFingerprint);
    await expect
      .poll(async () => (await allReferences(page)).map(({ bundle }) => bundle), {
        timeout: 240000,
      })
      .toEqual([manifest.bundleFingerprint, manifest.bundleFingerprint]);
    console.log('[reference-update-checkpoint] both open views refreshed to the new publication');
    await expect(page.getByTestId('reference-annotation-update-notice')).toContainText(
      "This reference's annotations were updated since this view was saved"
    );
    const refreshed = await allReferences(page);
    expect(refreshed.find(({ entityId }) => entityId === savedDocument.id)?.dataTracks).toEqual(
      savedDocument.dataTracks
    );
    expect(refreshed.find(({ entityId }) => entityId === savedDocument.id)?.viewport).toEqual(
      savedDocument.viewport
    );
    await assertCanvasHasContentEventually(
      page,
      'indexed-genome-webgl-map',
      { minNonBackground: 5 },
      { timeout: 60000 }
    );
    const forbidden = [
      ...manifest.objects
        .filter(({ role }: any) => role === 'fasta' || role === 'fasta-index')
        .map(({ objectKey }: any) => objectKey),
      definition.sources.fasta.relativePath,
      publication.catalogPatch.preparedBundle.firstViewPack?.relativePath,
      ...(publication.catalogPatch.preparedBundle.fullTierShards?.shards ?? []).map(
        ({ relativePath }: any) => relativePath
      ),
    ].filter(Boolean);
    expect(requests.filter((key) => forbidden.includes(key))).toEqual([]);
    await page.getByRole('button', { name: 'Close GRCh38 saved locus', exact: true }).click();
    await references(page);
    await page.getByTestId(`saved-track-view-${savedDocument.id}`).click();
    await viewerReady(page);
    await expect(page.getByTestId('reference-annotation-update-notice')).toContainText(
      'annotations were updated'
    );
    const reopenedTrackView = await activeReference(page);
    expect(reopenedTrackView.dataTracks).toEqual(savedDocument.dataTracks);
    expect(reopenedTrackView.viewport).toEqual(savedDocument.viewport);
    expect(reopenedTrackView.identity.sequenceIdentity).toBe(
      savedDocument.reference.sequenceIdentity
    );
    expect(parseTrackViewDocument(readFileSync(saved.path, 'utf8'))).toEqual(savedDocument);
    console.log(
      '[reference-update-checkpoint] saved Track View reopened without changing its file'
    );

    writeFileSync(openSelectionPath, portablePath);
    await references(page);
    await page.getByTestId('reference-picker-open-saved-view').click();
    await viewerReady(page);
    await expect(page.getByTestId('reference-annotation-update-notice')).toContainText(
      'annotations were updated'
    );
    const restored = await activeReference(page);
    expect(restored.dataTracks).toHaveLength(1);
    expect(restored.viewport).toEqual(savedDocument.viewport);
    expect(
      restored.dataTracks.map(({ trackId, label, order, visible }) => ({
        trackId,
        label,
        order,
        visible,
      }))
    ).toEqual(
      portable.tracks.map(({ trackId, label, order, visible }) => ({
        trackId,
        label,
        order,
        visible,
      }))
    );
    expect(restored.identity.sequenceIdentity).toBe((portable.reference as any).sequenceIdentity);
    console.log(
      '[reference-update-checkpoint] portable view reopened with its viewport and user track'
    );
    await page.screenshot({ path: testInfo.outputPath('annotation-update.png') });
    const changedPath = join(workspace.dir, 'changed-sequence.dnaforge-genome-view.json');
    writeFileSync(
      changedPath,
      JSON.stringify({
        ...portable,
        reference: { ...portable.reference, sequenceIdentity: 'f'.repeat(64) },
      })
    );
    const baseline = await allReferences(page);
    writeFileSync(openSelectionPath, changedPath);
    await references(page);
    await page.getByTestId('reference-picker-open-saved-view').click();
    await expect(page.getByTestId('reference-picker-open-saved-view-error')).toContainText(
      'different sequence'
    );
    expect(await allReferences(page)).toEqual(baseline);
    await expect.poll(() => existsSync(previousRoot), { timeout: 60000 }).toBe(false);

    const survivingTrack = savedDocument.annotation.orderedTrackIds.find((id) => id !== 'mRNA');
    expect(survivingTrack).toBeDefined();
    expect(savedDocument.annotation.orderedTrackIds).toContain('mRNA');
    const legacyAnnotation = {
      ...savedDocument.annotation,
      orderedTrackIds: [survivingTrack!, 'retired-track'],
      visibilityByTrackId: { [survivingTrack!]: false, 'retired-track': true },
    };
    const legacyReference = (reference: object) =>
      Object.fromEntries(
        Object.entries(reference).filter(
          ([key]) => key !== 'sequenceIdentity' && key !== 'annotationIdentity'
        )
      );

    await page.getByTestId(`saved-track-view-${savedDocument.id}`).click();
    await viewerReady(page);
    await page.getByRole('button', { name: 'Close GRCh38 saved locus', exact: true }).click();
    const legacyTrackViewBytes = JSON.stringify({
      ...savedDocument,
      schema: 'dnaforge.track-view.v1',
      reference: legacyReference(savedDocument.reference),
      annotation: legacyAnnotation,
    });
    writeFileSync(saved.path, legacyTrackViewBytes);
    await references(page);
    await page.getByTestId(`saved-track-view-${savedDocument.id}`).click();
    await viewerReady(page);
    await expect(page.getByTestId('reference-annotation-update-notice')).toContainText(
      'Removed tracks: retired-track.'
    );
    expect((await activeReference(page)).viewport).toEqual(savedDocument.viewport);
    expect(readFileSync(saved.path, 'utf8')).toBe(legacyTrackViewBytes);
    const trackViewCapture = await capturePortableView(
      page,
      join(workspace.dir, 'reconciled-track-view.dnaforge-genome-view.json'),
      saveSelectionPath
    );
    assertReconciledAnnotationSettings(trackViewCapture.annotation, survivingTrack!);

    const legacyPortablePath = join(workspace.dir, 'legacy.dnaforge-genome-view.json');
    const legacyPortableBytes = JSON.stringify({
      ...portable,
      schema: 'dnaforge.genome-view.v1',
      reference: legacyReference(portable.reference),
      annotation: legacyAnnotation,
    });
    writeFileSync(legacyPortablePath, legacyPortableBytes);
    writeFileSync(openSelectionPath, legacyPortablePath);
    await references(page);
    await page.getByTestId('reference-picker-open-saved-view').click();
    await viewerReady(page);
    await expect(page.getByTestId('reference-annotation-update-notice')).toContainText(
      'Removed tracks: retired-track.'
    );
    expect((await activeReference(page)).viewport).toEqual(savedDocument.viewport);
    expect(readFileSync(legacyPortablePath, 'utf8')).toBe(legacyPortableBytes);

    const reconciledPath = join(workspace.dir, 'reconciled.dnaforge-genome-view.json');
    const reconciled = await capturePortableView(page, reconciledPath, saveSelectionPath);
    assertReconciledAnnotationSettings(reconciled.annotation, survivingTrack!);
    console.log(
      '[reference-update-checkpoint] legacy files reopen after cleanup; track settings reconcile and new tracks use defaults'
    );

    const sequenceObjectRequests = requests.filter((key) => forbidden.includes(key));
    expect(sequenceObjectRequests).toEqual([]);
    expect(failedAssetRequests).toEqual([]);
    expect(runtimeErrors).toEqual([]);
    console.log(
      '[reference-update-checkpoint] changed sequence refused, old generation collected, zero sequence bytes downloaded'
    );
    await page.screenshot({ path: testInfo.outputPath('sequence-change-refusal.png') });
    await testInfo.attach('reference-update-transfers', {
      body: JSON.stringify(
        { requests, forbidden, sequenceObjectRequests, sequenceDownloadBytes: 0 },
        null,
        2
      ),
      contentType: 'application/json',
    });
  } catch (error) {
    if (app) {
      const failedPage = await app.firstWindow();
      console.log(
        '[reference-update-ui-errors]',
        await failedPage.getByTestId('toast-error').allTextContents()
      );
      await failedPage.screenshot({ path: testInfo.outputPath('annotation-update-failure.png') });
      printWebGLElectronDiagnostics(app);
    }
    throw error;
  } finally {
    releaseUpdate();
    if (app) await app.context().tracing.stop({ path: testInfo.outputPath('electron-trace.zip') });
    await cleanupWebGLElectron(app, userData);
    await new Promise<void>((closed) => server.close(() => closed()));
    workspace.cleanup();
    rmSync(cacheRoot, { recursive: true, force: true });
  }
});

async function references(page: Page) {
  const library = page.getByRole('region', { name: 'Reference genome library' });
  if (!(await library.isVisible())) await page.getByTestId('reference-picker-open').click();
  await expect(library).toBeVisible();
}
async function viewerReady(page: Page) {
  await expect(page.getByTestId('indexed-genome-tab')).toHaveAttribute(
    'data-coordinate-ready',
    'true',
    { timeout: 180000 }
  );
  await expect(page.getByTestId('indexed-genome-visible-viewer')).toBeVisible({ timeout: 180000 });
  await expect
    .poll(
      () =>
        page.evaluate(() => {
          const snapshot = (
            window as unknown as {
              __webglRenderer?: {
                getRendererDebugSnapshot?: () => {
                  laneContract?: {
                    trackInstanceIds?: string[];
                    trackDiagnostics?: Record<
                      string,
                      {
                        chromosomeCount?: number;
                        silhouetteChromosomeCount?: number;
                        genericContigCount?: number;
                      }
                    >;
                  };
                };
              };
            }
          ).__webglRenderer?.getRendererDebugSnapshot?.();
          const lane = snapshot?.laneContract;
          const trackId = lane?.trackInstanceIds?.find((id) => id.startsWith('cytoband-'));
          const diagnostics = trackId ? lane?.trackDiagnostics?.[trackId] : undefined;
          return {
            chromosomeCount: diagnostics?.chromosomeCount,
            silhouetteChromosomeCount: diagnostics?.silhouetteChromosomeCount,
            genericContigCount: diagnostics?.genericContigCount,
          };
        }),
      { timeout: 60000, message: 'Complete GRCh38 must retain all 24 chromosome silhouettes.' }
    )
    .toEqual({ chromosomeCount: 24, silhouetteChromosomeCount: 24, genericContigCount: 0 });
}
async function navigate(page: Page, value: string) {
  await page.getByLabel('Window size').selectOption('10000', { force: true });
  await page.getByLabel('Go to coordinate').fill(value);
  await page.getByLabel('Go to coordinate').press('Enter');
  await expect(page.getByTestId('indexed-genome-live-range')).toContainText(
    `${Number(value).toLocaleString('en-US')}–`
  );
}
async function allReferences(page: Page) {
  return page.evaluate(() =>
    Object.values(window.__test!.getCanvasStore!().panels)
      .flatMap((panel) => panel.tabs)
      .filter((tab) => !!tab.indexedGenome?.assembly)
      .map((tab) => ({
        entityId: tab.entityId,
        bundle: tab.indexedGenome!.assemblyPortableBundleFingerprint,
        identity: tab.indexedGenome!.assemblyReferenceIdentity!,
        members: tab.indexedGenome!.assembly!.chromosomes,
        viewport: tab.viewState?.indexedViewport,
        dataTracks: tab.indexedGenome!.dataTracks ?? [],
      }))
  );
}
async function activeReference(page: Page) {
  const refs = await allReferences(page);
  const entity = await page.evaluate(() => {
    const state = window.__test!.getCanvasStore!();
    const panel = state.panels[state.focusedPanelId];
    return panel?.tabs.find((tab) => tab.id === panel.activeTabId)?.entityId;
  });
  const active = refs.find(({ entityId }) => entityId === entity);
  if (!active) throw new Error('The focused tab does not contain an assembly reference.');
  return active;
}

async function capturePortableView(page: Page, path: string, selectionPath: string) {
  writeFileSync(selectionPath, path);
  await writeLegacyGenomeViewFixture(page);
  await expect.poll(() => existsSync(path)).toBe(true);
  return parsePortableGenomeViewDocument(readFileSync(path, 'utf8'));
}

function assertReconciledAnnotationSettings(
  annotation: ReturnType<typeof parsePortableGenomeViewDocument>['annotation'],
  survivingTrack: string
) {
  expect(annotation.orderedTrackIds[0]).toBe(survivingTrack);
  expect(annotation.orderedTrackIds).not.toContain('retired-track');
  expect(annotation.visibilityByTrackId[survivingTrack]).toBe(false);
  expect(annotation.visibilityByTrackId.mRNA).toBe(true);
}
