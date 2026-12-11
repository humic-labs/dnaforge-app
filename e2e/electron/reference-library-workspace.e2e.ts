// @electron-lane linux
import type { ElectronApplication } from '@playwright/test';
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { gunzipSync } from 'node:zlib';
import {
  assertFixtureLaunchCustody,
  closeAndVerifyExited,
  expect,
  launchFixtureElectron,
  test,
} from './electron-fixtures';
import { fixturePath } from './fixtures/git-workspace';
import { installOpenDialogQueue } from './custom-reference-import/native-open-dialog';
import { waitForViewerAlive } from './indexed-view/harness';
import {
  clickOpenHostedReference,
  downloadHostedReferenceIfNeeded,
} from './fixtures/reference-library';
import {
  cleanupWebGLElectron,
  createWebGLElectronEnv,
  createWebGLUserData,
  ELECTRON_MAIN,
} from './fixtures/webgl-electron';
import { assertCanvasHasContentEventually } from '../helpers/canvas-pixel-assertions';

test('a reference row expands details while its Open button opens the indexed viewer', async ({
  page,
  electronApp,
  workspace,
}) => {
  test.setTimeout(180_000);
  const sourceDirectory = join(workspace.dir, 'reference-source');
  mkdirSync(sourceDirectory);
  const fastaPath = join(sourceDirectory, 'pUC19.fa');
  const gffPath = join(sourceDirectory, 'pUC19.gff3');
  const fixtureDirectory = fixturePath('puc19IndexedDir');
  copyFileSync(join(fixtureDirectory, 'pUC19.fa'), fastaPath);
  writeFileSync(gffPath, gunzipSync(readFileSync(join(fixtureDirectory, 'pUC19.gff3.gz'))));
  await installOpenDialogQueue(electronApp, [[fastaPath]]);

  const failures: string[] = [];
  page.on('pageerror', (error) => failures.push(error.message));
  page.on('console', (message) => {
    if (message.type() === 'error' && /genome|reference|viewer|webgl/iu.test(message.text())) {
      failures.push(message.text());
    }
  });
  page.on('response', (response) => {
    if (
      response.status() >= 400 &&
      /\/tiles\/|\/genome\/|\/reference\/|\/api\/genome/iu.test(response.url())
    ) {
      failures.push(`${response.status()} ${response.url()}`);
    }
  });

  await page.getByTestId('reference-picker-open').click();
  const library = page.getByRole('region', { name: 'Reference genome library' });
  await expect(library).toBeVisible();
  await library.getByTestId('reference-import-custom').click();
  await page
    .getByRole('dialog', { name: 'Add reference' })
    .getByTestId('reference-import-browse')
    .click();
  const viewer = page.getByTestId('indexed-genome-tab');
  await expect(viewer).toBeVisible({ timeout: 120_000 });
  await expect(page.getByTestId('indexed-genome-identity')).toContainText('pUC19');

  const references = await page.evaluate(() => window.electronAPI.referenceAssets.listLocal());
  const importedReference = references.find(
    (reference) => reference.name === 'pUC19' && reference.id.startsWith('local-')
  );
  expect(importedReference).toBeDefined();
  if (!importedReference) throw new Error('The imported pUC19 reference was not published.');
  await page
    .locator('[role="tab"][aria-selected="true"]')
    .getByRole('button', { name: /^Close /u })
    .click();
  await page
    .getByRole('dialog', { name: 'Do you want to save changes?' })
    .getByRole('button', { name: "Don't Save" })
    .click();
  await expect(viewer).toHaveCount(0);

  await page.getByTestId('reference-picker-open').click();
  await expect(library).toBeVisible();
  const row = library.getByTestId(`reference-local-${importedReference.id}`);
  await expect(row).not.toContainText('Ready');
  const details = row.getByRole('button', {
    name: `Show details for ${importedReference.assembly ?? importedReference.name}`,
  });
  const open = row.getByRole('button', {
    name: `Open ${importedReference.assembly ?? importedReference.name}`,
  });
  await expect(open).toBeVisible();
  await page.mouse.move(0, 0);
  const buttonFill = await open.evaluate((button) => getComputedStyle(button).backgroundColor);
  expect(
    await open.evaluate((button) => {
      const style = getComputedStyle(button);
      return ['top', 'right', 'bottom', 'left'].filter((side) => {
        const width = Number.parseFloat(style.getPropertyValue(`border-${side}-width`));
        const color = style.getPropertyValue(`border-${side}-color`).replace(/\s/g, '');
        return (
          width > 0 &&
          style.getPropertyValue(`border-${side}-style`) !== 'none' &&
          color !== 'transparent' &&
          !/^rgba\(\d+,\d+,\d+,0\)$/.test(color)
        );
      });
    })
  ).toEqual([]);
  expect(await open.evaluate((button) => getComputedStyle(button).transitionDuration)).not.toBe(
    '0s'
  );
  await details.hover();
  await expect.poll(() => details.evaluate((button) => button.matches(':hover'))).toBe(true);
  await expect
    .poll(() =>
      open.evaluate((button) => ({
        fill: getComputedStyle(button).backgroundColor,
        backgroundTransitioning: button
          .getAnimations()
          .some(
            (animation) =>
              'transitionProperty' in animation &&
              animation.transitionProperty === 'background-color'
          ),
      }))
    )
    .toEqual({ fill: buttonFill, backgroundTransitioning: false });
  await open.hover();
  await expect
    .poll(() => open.evaluate((button) => getComputedStyle(button).backgroundColor))
    .not.toBe(buttonFill);
  await details.click();
  await expect(details).toHaveAttribute('aria-expanded', 'true');
  const expanded = library.getByTestId(`reference-saved-views-${importedReference.id}`);
  await expect(expanded).toBeVisible();
  await expect(expanded.getByRole('button', { name: /^Open /u })).toHaveCount(0);
  await expect(row.getByRole('button', { name: /^Open /u })).toHaveCount(1);
  await expect(library).toBeVisible();
  await expect(viewer).toHaveCount(0);
  await open.click();

  await expect(library).not.toBeVisible();
  await expect(viewer).toBeVisible({ timeout: 120_000 });
  await expect(viewer).toHaveAttribute('data-coordinate-ready', 'true');
  await expect(page.getByTestId('indexed-genome-identity')).toContainText('pUC19');
  await expect(page.getByTestId('indexed-genome-visible-viewer')).toBeVisible();
  expect(await waitForViewerAlive(page, 30_000)).toBe(true);
  await assertCanvasHasContentEventually(
    page,
    'indexed-genome-webgl-map',
    { minNonBackground: 5 },
    { timeout: 30_000 }
  );
  expect(failures).toEqual([]);
});

test('References opens as a permanent full-screen tool and Explorer can return', async ({
  page,
}) => {
  const tabs = page.getByRole('tab');
  const before = await tabs.allTextContents();
  const referencesTab = tabs.filter({ hasText: /^References$/u });
  const referencesButton = page.getByTestId('reference-picker-open');
  const filesButton = page.getByTestId('files-button');
  const sidebar = page.getByTestId('files-sidebar');
  const library = page.getByRole('region', { name: 'Reference genome library' });

  await referencesButton.click();

  await expect(library).toBeVisible();
  await expect(page.getByRole('dialog', { name: 'Reference genome library' })).toHaveCount(0);
  await expect(referencesTab).toHaveCount(0);
  await expect(tabs).toHaveCount(before.length);
  await expect(sidebar).toHaveAttribute('aria-hidden', 'true');
  await expect(library.getByRole('region', { name: 'Saved Track views' })).toBeVisible();
  await expect(library.getByRole('region', { name: 'Genome library' })).toBeVisible();
  const genomeHeader = library.getByTestId('reference-genome-library-header');
  await expect(genomeHeader.locator(':scope > *')).toHaveCount(5);
  for (const column of ['Reference', 'Assembly', 'Source version', 'Genome size', 'Availability']) {
    await expect(genomeHeader.getByRole('button', { name: `Sort by ${column}` })).toBeVisible();
  }
  await expect(genomeHeader.getByRole('button', { name: 'Sort by Download size' })).toHaveCount(0);
  const referenceSort = genomeHeader.getByRole('button', { name: 'Sort by Reference' });
  await expect(referenceSort.locator('[data-sort-arrow="ascending"]')).toHaveText('▲');
  await expect(referenceSort.locator('[data-sort-arrow="descending"]')).toHaveText('▼');
  await referenceSort.click();
  await expect(referenceSort.locator('..')).toHaveAttribute('aria-sort', 'ascending');
  await expect(referenceSort.locator('[data-sort-arrow="ascending"]')).toHaveClass(/text-accent/u);

  const grch38Source = library.getByRole('link', {
    name: 'Open NCBI RefSeq source for GRCh38 (human)',
  });
  await expect(grch38Source).toHaveAttribute(
    'href',
    'https://www.ncbi.nlm.nih.gov/datasets/genome/GCF_000001405.40/'
  );
  await expect(grch38Source).toHaveAttribute('target', '_blank');
  await expect(grch38Source).toHaveAttribute('rel', 'noopener noreferrer');

  await library.getByTestId('reference-import-custom').click();
  const addReference = page.getByRole('dialog', { name: 'Add reference' });
  await expect(addReference).toBeVisible();
  await expect(addReference.getByTestId('reference-import-source')).toContainText(
    'Drop one reference source here'
  );
  await expect(addReference.getByTestId('reference-import-browse')).toHaveText('Browse…');
  await expect(addReference.getByTestId('reference-import-ncbi-link')).toBeVisible();
  await expect(addReference.getByRole('button', { name: 'Open link' })).toBeVisible();
  await expect(addReference).not.toContainText('DNAForge stores a prepared copy');
  await expect(addReference).not.toContainText('DNAForge detects whether');
  await expect(addReference).not.toContainText('Paste an accession such as');
  await expect(addReference).not.toContainText('Choose folder');
  await expect(addReference).not.toContainText('Choose file or package');
  await addReference.getByRole('button', { name: 'Cancel adding reference' }).click();
  await expect(addReference).toHaveCount(0);

  const afterOpen = await tabs.allTextContents();
  expect(afterOpen).toEqual(before);

  await filesButton.click();
  await expect(sidebar).toHaveAttribute('aria-hidden', 'false');
  await expect(library).toHaveCount(0);
  await expect(referencesTab).toHaveCount(0);

  await referencesButton.click();
  await expect(sidebar).toHaveAttribute('aria-hidden', 'true');
  await expect(library).toBeVisible();
  await expect(referencesTab).toHaveCount(0);
  await expect(tabs).toHaveCount(before.length);
});

test('keeps the Reference Library visible when a background catalog refresh fails', async ({
  page,
  electronApp,
}) => {
  const catalogId = 'sacCer3';
  await page.getByTestId('reference-picker-open').click();
  const library = page.getByRole('region', { name: 'Reference genome library' });
  const row = library.getByTestId(`reference-hosted-${catalogId}`);
  await expect(row).toBeVisible();

  await electronApp.evaluate(({ BrowserWindow, ipcMain }, reference) => {
    type Handler = (event: Electron.IpcMainInvokeEvent, ...args: unknown[]) => unknown;
    const handlers = (ipcMain as unknown as { _invokeHandlers: Map<string, Handler> })
      ._invokeHandlers;
    const listChannel = 'referenceAssets:listHosted';
    const list = handlers.get(listChannel);
    const contents = BrowserWindow.getAllWindows()[0]?.webContents;
    if (!list || !contents) throw new Error('Reference Library IPC is unavailable.');

    handlers.set(listChannel, (event, ...args) => {
      if (event.sender.id !== contents.id) return list(event, ...args);
      handlers.set(listChannel, list);
      Reflect.set(globalThis, 'backgroundCatalogRefreshRefused', true);
      throw new Error('Injected background catalog refresh failure.');
    });
    contents.send('referenceAssets:hostedInstallProgress', {
      catalogId: reference,
      operationId: 'controlled-background-catalog-refresh',
      phase: 'cache-reconcile-ready',
      label: 'Ready',
    });
  }, catalogId);

  await expect
    .poll(() =>
      electronApp.evaluate(() => Reflect.get(globalThis, 'backgroundCatalogRefreshRefused'))
    )
    .toBe(true);
  await page.evaluate(
    () =>
      new Promise<void>((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
      )
  );
  await expect(row).toBeVisible();
});

test('opens an admitted reference after the catalog refresh fails', async ({ workspace }) => {
  test.setTimeout(150_000);
  const catalogId = 'sacCer3';
  assertFixtureLaunchCustody();
  const userData = createWebGLUserData('hosted-reference-catalog-refresh', {
    sidecarMode: 'isolated',
  });
  let app: ElectronApplication | null = null;

  try {
    const electron = await launchFixtureElectron(userData, {
      args: [
        ELECTRON_MAIN,
        `--workspace=${workspace.dir}`,
        `--user-data-dir=${userData}`,
        '--e2e',
        ...(process.env.CI ? ['--no-sandbox'] : []),
      ],
      env: {
        ...createWebGLElectronEnv(),
        DNAFORGE_REFERENCE_ASSET_ROOT: join(userData, 'reference-assets'),
      },
      timeout: 30_000,
    });
    app = electron;
    const page = await electron.firstWindow();
    const referencePicker = page.getByTestId('reference-picker-open');
    await expect(referencePicker).toBeVisible({ timeout: 30_000 });
    await referencePicker.click();
    const library = page.getByRole('region', { name: 'Reference genome library' });
    const row = library.getByTestId(`reference-hosted-${catalogId}`);
    const download = row.getByTestId(`reference-hosted-${catalogId}-download`);
    await expect(download).toBeEnabled();

    await electron.evaluate(({ ipcMain }, reference) => {
      type Handler = (event: Electron.IpcMainInvokeEvent, ...args: unknown[]) => unknown;
      const handlers = (ipcMain as unknown as { _invokeHandlers: Map<string, Handler> })
        ._invokeHandlers;
      const installChannel = 'referenceAssets:installHosted';
      const listChannel = 'referenceAssets:listHosted';
      const install = handlers.get(installChannel);
      const list = handlers.get(listChannel);
      if (!install || !list) throw new Error('Hosted reference IPC handlers are unavailable.');

      handlers.set(installChannel, async (event, ...args) => {
        const request = args[0] as { catalogId?: string; intent?: string } | undefined;
        if (request?.catalogId !== reference || request.intent !== 'open-view') {
          return install(event, ...args);
        }
        handlers.set(installChannel, install);
        const contents = event.sender;
        const send = contents.send;
        contents.send = (channel, ...payload) => {
          const progress = payload[0] as { catalogId?: string } | undefined;
          if (
            channel === 'referenceAssets:hostedInstallProgress' &&
            progress?.catalogId === reference
          ) {
            return;
          }
          send.call(contents, channel, ...payload);
        };
        try {
          const result = await install(event, ...args);
          handlers.set(listChannel, (listEvent, ...listArgs) => {
            if (listEvent.sender.id !== contents.id) return list(listEvent, ...listArgs);
            const refusals: unknown = Reflect.get(globalThis, 'referenceCatalogRefreshRefusals');
            Reflect.set(
              globalThis,
              'referenceCatalogRefreshRefusals',
              typeof refusals === 'number' ? refusals + 1 : 1
            );
            throw new Error('Injected catalog refresh failure after reference admission.');
          });
          Reflect.set(globalThis, 'restoreReferenceCatalogList', () =>
            handlers.set(listChannel, list)
          );
          return result;
        } finally {
          contents.send = send;
        }
      });
    }, catalogId);

    await download.click();
    await expect
      .poll(() =>
        electron.evaluate(() => Reflect.get(globalThis, 'referenceCatalogRefreshRefusals'))
      )
      .toBeGreaterThan(0);
    const availability = row.getByTestId(`reference-hosted-${catalogId}-availability`);
    await expect(availability).not.toHaveAttribute('data-availability', 'preparing');
    await expect(availability).not.toHaveAttribute('data-availability', 'failed');
    await expect(row.getByRole('button', { name: /^Open /u })).toBeEnabled({ timeout: 10_000 });
    await expect(row.getByRole('button', { name: /^Retry download /u })).toHaveCount(0);
    await electron.evaluate(() => {
      const restore: unknown = Reflect.get(globalThis, 'restoreReferenceCatalogList');
      if (typeof restore !== 'function') throw new Error('Catalog test fault was not installed.');
      restore();
    });
    await clickOpenHostedReference(row, 30_000);
    await expect(page.getByTestId('indexed-genome-tab')).toHaveAttribute(
      'data-coordinate-ready',
      'true',
      { timeout: 30_000 }
    );
    await expect(page.getByTestId('indexed-genome-identity')).toContainText(
      'Saccharomyces cerevisiae (sacCer3)'
    );
    await expect(library).toHaveCount(0);
  } finally {
    if (app) await closeAndVerifyExited(app);
    assertFixtureLaunchCustody();
    await cleanupWebGLElectron(null, userData);
  }
});

test('retries a hosted reference after native final open is refused', async ({ workspace }) => {
  test.setTimeout(150_000);
  const catalogId = 'sacCer3';
  assertFixtureLaunchCustody();
  const userData = createWebGLUserData('hosted-reference-open-retry', {
    sidecarMode: 'isolated',
  });
  let app: ElectronApplication | null = null;

  try {
    app = await launchFixtureElectron(userData, {
      args: [
        ELECTRON_MAIN,
        `--workspace=${workspace.dir}`,
        `--user-data-dir=${userData}`,
        '--e2e',
        ...(process.env.CI ? ['--no-sandbox'] : []),
      ],
      env: {
        ...createWebGLElectronEnv(),
        DNAFORGE_REFERENCE_ASSET_ROOT: join(userData, 'reference-assets'),
      },
      timeout: 30_000,
    });
    const page = await app.firstWindow();
    const referencePicker = page.getByTestId('reference-picker-open');
    await expect(referencePicker).toBeVisible({ timeout: 30_000 });
    await referencePicker.click();
    const library = page.getByRole('region', { name: 'Reference genome library' });
    const row = library.getByTestId(`reference-hosted-${catalogId}`);
    await downloadHostedReferenceIfNeeded(row, { timeoutMs: 30_000 });
    await app.evaluate(({ ipcMain }, reference) => {
      type Handler = (event: Electron.IpcMainInvokeEvent, ...args: unknown[]) => unknown;
      const handlers = (ipcMain as unknown as { _invokeHandlers: Map<string, Handler> })
        ._invokeHandlers;
      const installChannel = 'referenceAssets:installHosted';
      const rootChannel = 'path:referenceAssetCacheRoot';
      const install = handlers.get(installChannel);
      const cacheRoot = handlers.get(rootChannel);
      if (!install || !cacheRoot) throw new Error('Hosted reference IPC handlers are unavailable.');

      const counts = { admissions: 0, refusals: 0 };
      Reflect.set(globalThis, 'referenceOpenReviewCounts', counts);
      handlers.set(installChannel, async (event, ...args) => {
        const result = await install(event, ...args);
        const request = args[0] as { catalogId?: string; intent?: string } | undefined;
        if (request?.catalogId !== reference || request.intent !== 'open-view') return result;
        counts.admissions += 1;
        if (counts.admissions === 1) {
          handlers.set(rootChannel, (pathEvent, ...pathArgs) => {
            if (pathEvent.sender.id !== event.sender.id) return cacheRoot(pathEvent, ...pathArgs);
            handlers.set(rootChannel, cacheRoot);
            counts.refusals += 1;
            throw new Error('Injected cache-root refusal after native reference admission.');
          });
        } else {
          handlers.set(installChannel, install);
        }
        return result;
      });
    }, catalogId);

    await clickOpenHostedReference(row, 30_000);
    await expect(row.getByRole('status')).toHaveText('The reference could not be opened.');
    await expect(page.getByTestId('indexed-genome-tab')).toHaveCount(0);
    const retry = row.getByRole('button', { name: /^Retry opening /u });
    await expect(retry).toBeEnabled();
    await retry.click();

    const viewer = page.getByTestId('indexed-genome-tab');
    await expect(viewer).toHaveAttribute('data-coordinate-ready', 'true', { timeout: 30_000 });
    await expect(viewer).toHaveAttribute('data-validation-state', 'strong_match');
    await expect(page.getByTestId('indexed-genome-identity')).toContainText(
      'Saccharomyces cerevisiae (sacCer3)'
    );
    await expect(library).toHaveCount(0);
    const counts: unknown = await app.evaluate(() =>
      Reflect.get(globalThis, 'referenceOpenReviewCounts')
    );
    expect(counts).toEqual({ admissions: 2, refusals: 1 });
  } finally {
    if (app) await closeAndVerifyExited(app);
    assertFixtureLaunchCustody();
    await cleanupWebGLElectron(null, userData);
  }
});
