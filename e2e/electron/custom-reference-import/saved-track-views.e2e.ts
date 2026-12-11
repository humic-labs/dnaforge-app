// @electron-lane manual: needs the hosted reference service; set WAYPOINT_HOSTED_REFERENCE_E2E=1
import { jsonAttachment } from '../../helpers/test-attachments';
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { once } from 'node:events';
import { createServer, type ServerResponse } from 'node:http';
import type { Page } from '@playwright/test';
import {
  parseTrackViewDocument,
  type TrackViewDocument,
} from '../../../apps/desktop/src/shared/track-view';
import { DEFAULT_PROJECT_DISPLAY_NAME } from '../../../apps/desktop/src/shared/first-project';
import { expect, test as base } from '../electron-fixtures';
import { assertCanvasHasContentEventually } from '../../helpers/canvas-pixel-assertions';
import { readLimsEntityProjectionById } from '../helpers/lims-audit-oracle';
import { openHostedReferenceFromLibrary } from '../fixtures/reference-library';
import { installOpenDialogQueue, restoreOpenDialog } from './native-open-dialog';

const test = base.extend({
  userDataProfile: async ({ userDataProfile }, use) => {
    const source = process.env.DNAFORGE_VIEW_TEST_PUBLICATION_FILE;
    const reference = process.env.DNAFORGE_VIEW_TEST_REFERENCE;
    if (source && reference) {
      const destination = join(userDataProfile.path, 'reference-asset-publications', reference);
      mkdirSync(destination, { recursive: true });
      copyFileSync(source, join(destination, 'current-reference-assets.v1.json'));
    }
    await use(userDataProfile);
  },
});

test.describe('saved Track views', () => {
  test.skip(process.env.WAYPOINT_HOSTED_REFERENCE_E2E !== '1', 'opt-in hosted reference fixture');
  test('@tripwire Files double-click paints a saved-view tab before file I/O completes', async ({
    page,
    electronApp,
    workspace,
  }) => {
    test.setTimeout(3 * 60_000);
    const referenceId = process.env.DNAFORGE_VIEW_TEST_REFERENCE ?? 'sacCer3';
    const directory = join(workspace.dir, 'Saved views');
    mkdirSync(directory);
    const path = join(directory, 'Instant genes.dnaforge-track-view.json');
    const errors: string[] = [];
    page.on('pageerror', (error) => errors.push(error.message));

    await references(page);
    const reference = page.getByTestId(`reference-hosted-${referenceId}`);
    if (process.env.DNAFORGE_VIEW_TEST_REFERENCE)
      await expect(reference.getByRole('button', { name: /^Open /u })).toBeEnabled();
    await openHostedReferenceFromLibrary(reference);
    await viewerReady(page);
    await expect
      .poll(() => page.evaluate(() => window.electronAPI.config.getSidecarStatus()), {
        timeout: 60_000,
      })
      .toBe('ready');
    const bedPath = join(workspace.dir, 'instant-genes.bed');
    writeFileSync(bedPath, 'chrI\t10\t50\tinstant-gene\n');
    await installOpenDialogQueue(electronApp, [[bedPath]]);
    try {
      await page.getByTestId('track-gutter-add').click();
      const dataPicker = page.getByRole('dialog', { name: 'Add data' });
      await dataPicker.getByRole('tab', { name: 'Your files' }).click();
      await dataPicker.getByTestId('add-data-files-choose').click();
      await expect(dataPicker.getByTestId('add-bigwig-track-notice')).toContainText(
        'Added 1 data track.'
      );
      await dataPicker.getByRole('button', { name: 'Close data picker' }).click();
    } finally {
      await restoreOpenDialog(electronApp);
    }
    await expect(page.getByRole('checkbox', { name: 'Show instant-genes.bed' })).toBeChecked();
    await page.getByRole('button', { name: 'Save view', exact: true }).click();
    await chooseProjectFolder(page, workspace.dir, 'Saved views');
    const picker = page.getByTestId('track-view-save-dialog');
    await picker.getByRole('textbox', { name: 'Track view name' }).fill('Instant genes');
    await picker.getByRole('button', { name: 'Save Track view', exact: true }).click();
    await savedViewName(page, 'Instant genes');
    const saved = parseTrackViewDocument(readFileSync(path, 'utf8'));
    expect(saved.name).toBe('Instant genes');
    expect(saved.dataTracks).toHaveLength(1);
    await page.getByTestId('track-gutter-collapse').click();
    await expect(page.getByTestId('track-gutter-expand')).toBeVisible();
    await closeCurrent(page);
    await expect(page.getByRole('dialog')).toHaveCount(0);

    const tree = page.getByRole('tree', { name: 'Project files' });
    await expect(tree).toBeVisible();
    await tree.locator(`[data-entry-path=${JSON.stringify(directory)}]`).click();
    const file = tree.locator(`[data-entry-path=${JSON.stringify(path)}]`);
    await expect(file).toBeVisible();
    await expect(page.getByTestId('toast-stack-item')).toHaveCount(0);
    await page.evaluate(() => {
      const scope = window as typeof window & {
        __savedViewOpenToasts?: string[];
        __savedViewToastObserver?: MutationObserver;
      };
      scope.__savedViewOpenToasts = [];
      const collect = () => {
        for (const toast of document.querySelectorAll('[data-testid="toast-stack-item"]')) {
          const message = toast.textContent?.trim();
          if (message && !scope.__savedViewOpenToasts?.includes(message)) {
            scope.__savedViewOpenToasts?.push(message);
          }
        }
      };
      scope.__savedViewToastObserver = new MutationObserver(collect);
      scope.__savedViewToastObserver.observe(document.body, { childList: true, subtree: true });
    });
    let heldReadResponse: ServerResponse | null = null;
    const readGate = createServer((_request, response) => {
      heldReadResponse = response;
    });
    readGate.listen(0, '127.0.0.1');
    await once(readGate, 'listening');
    const address = readGate.address();
    if (!address || typeof address === 'string') throw new Error('Read gate has no TCP address.');
    try {
      await electronApp.evaluate(
        ({ ipcMain }, { heldPath, gateUrl }) => {
          type ReadHandler = (event: Electron.IpcMainInvokeEvent, path: string) => Promise<unknown>;
          const handlers = (ipcMain as unknown as { _invokeHandlers: Map<string, ReadHandler> })
            ._invokeHandlers;
          const original = handlers.get('trackViews:read');
          if (!original) throw new Error('Track view read handler is missing.');
          ipcMain.removeHandler('trackViews:read');
          ipcMain.handle('trackViews:read', async (event, path: string) => {
            if (path === heldPath) {
              try {
                const released = await fetch(gateUrl);
                if (!released.ok) throw new Error('Held track-view read was not released.');
              } finally {
                ipcMain.removeHandler('trackViews:read');
                ipcMain.handle('trackViews:read', original);
              }
            }
            return original(event, path);
          });
        },
        { heldPath: path, gateUrl: `http://127.0.0.1:${address.port}/held-track-view-read` }
      );
      await page.evaluate((name) => {
        const scope = window as typeof window & {
          __instantViewTabAtFirstPaint?: boolean | null;
          __instantViewFirstPaintEvidence?: unknown;
        };
        scope.__instantViewTabAtFirstPaint = null;
        document.addEventListener(
          'dblclick',
          () => {
            requestAnimationFrame(() => {
              const active = document.querySelector('[role="tab"][aria-selected="true"]');
              scope.__instantViewTabAtFirstPaint = active?.textContent?.includes(name) ?? false;
              const describe = (element: Element) => {
                const rect = element.getBoundingClientRect();
                return {
                  tag: element.tagName,
                  id: element.id,
                  testId: element.getAttribute('data-testid'),
                  tabId: element.getAttribute('data-tab-id'),
                  panel: element.closest('[data-panel-focused]')?.getAttribute('data-testid'),
                  selected: element.getAttribute('aria-selected'),
                  text: element.textContent,
                  display: getComputedStyle(element).display,
                  visibility: getComputedStyle(element).visibility,
                  rect: { x: rect.x, y: rect.y, width: rect.width, height: rect.height },
                };
              };
              scope.__instantViewFirstPaintEvidence = {
                name,
                at: performance.now(),
                originalSample: scope.__instantViewTabAtFirstPaint,
                originalActive: active ? describe(active) : null,
                tabs: [...document.querySelectorAll('[role="tab"]')].map(describe),
                panels: [...document.querySelectorAll('[data-panel-focused]')].map(describe),
                tabBars: [...document.querySelectorAll('[data-tab-bar]')].map((element) => ({
                  panelId: element.getAttribute('data-tab-bar'),
                  tabs: [...element.querySelectorAll('[data-tab-id]')].map(describe),
                })),
                loading: [...document.querySelectorAll('[data-testid="canvas-loading-tab"]')].map(
                  describe
                ),
              };
            });
          },
          { once: true, capture: true }
        );
      }, 'Instant genes');

      await file.dblclick();
      await expect
        .poll(() =>
          page.evaluate(
            () =>
              (window as typeof window & { __instantViewTabAtFirstPaint?: boolean | null })
                .__instantViewTabAtFirstPaint
          )
        )
        .toBe(true);
      const firstPaint = await page.evaluate(
        () =>
          (
            window as typeof window & {
              __instantViewFirstPaintEvidence?: {
                originalActive: {
                  visibility: string;
                  display: string;
                  rect: { width: number; height: number };
                } | null;
              };
            }
          ).__instantViewFirstPaintEvidence
      );
      expect(firstPaint?.originalActive).toMatchObject({
        visibility: 'visible',
      });
      expect(firstPaint?.originalActive?.display).not.toBe('none');
      expect(firstPaint?.originalActive?.rect.width ?? 0).toBeGreaterThan(0);
      expect(firstPaint?.originalActive?.rect.height ?? 0).toBeGreaterThan(0);
      await expect.poll(() => heldReadResponse !== null).toBe(true);
      const tabId = await activeTabId(page);
      await expect(page.getByTestId('canvas-loading-tab')).toBeVisible();
      await expect(tree).toBeVisible();

      if (!heldReadResponse) throw new Error('Track-view read did not enter its gate.');
      (heldReadResponse as ServerResponse).end('released');
      await viewerReady(page);
      expect(await activeTabId(page)).toBe(tabId);
      await expect(page.getByTestId('track-gutter-collapse')).toBeVisible();
      await expect(page.getByTestId('track-gutter-expand')).toHaveCount(0);
      await expect(page.getByRole('checkbox', { name: 'Show instant-genes.bed' })).toBeChecked();
      await expect(tree).toBeVisible();
      await expect(page.getByText('Finish opening the current genome view first.')).toHaveCount(0);
      await assertCanvasHasContentEventually(page, 'indexed-genome-webgl-map', {
        minNonBackground: 5,
      });
      expect(
        await page.evaluate(() => {
          const scope = window as typeof window & {
            __savedViewOpenToasts?: string[];
            __savedViewToastObserver?: MutationObserver;
          };
          scope.__savedViewToastObserver?.disconnect();
          return scope.__savedViewOpenToasts;
        })
      ).toEqual([]);
      expect(errors).toEqual([]);
    } finally {
      const firstPaintEvidence = await page
        .evaluate(
          () =>
            (window as typeof window & { __instantViewFirstPaintEvidence?: unknown })
              .__instantViewFirstPaintEvidence ?? null
        )
        .catch((error: unknown) => ({ unavailable: String(error) }));
      await test
        .info()
        .attach('saved-track-view-first-paint-identities', jsonAttachment(firstPaintEvidence, 2));
      (heldReadResponse as ServerResponse | null)?.end('released');
      readGate.closeAllConnections();
      await new Promise<void>((resolve) => readGate.close(() => resolve()));
    }
  });

  test('@tripwire saves a reference view through the in-app project picker and protects unsaved work', async ({
    page,
    electronApp,
    workspace,
    relaunchElectron,
  }, testInfo) => {
    test.setTimeout(8 * 60_000);
    const referenceId = process.env.DNAFORGE_VIEW_TEST_REFERENCE ?? 'sacCer3';
    const directory = join(workspace.dir, 'Saved views');
    mkdirSync(directory);
    const collision = join(directory, 'Existing.dnaforge-track-view.json');
    writeFileSync(collision, 'unrelated file: must remain unchanged');
    const errors: string[] = [];
    page.on('pageerror', (error) => errors.push(error.message));
    await electronApp.evaluate(({ dialog }) => {
      const scope = globalThis as typeof globalThis & {
        __viewSaveDialogCalls: number;
        __viewOriginalSaveDialog: typeof dialog.showSaveDialog;
      };
      scope.__viewSaveDialogCalls = 0;
      scope.__viewOriginalSaveDialog = dialog.showSaveDialog;
      dialog.showSaveDialog = (async () => {
        scope.__viewSaveDialogCalls += 1;
        throw new Error('Saving a Track view must use the in-app picker.');
      }) as typeof dialog.showSaveDialog;
    });
    await references(page);
    const referenceLibrary = page.getByRole('region', { name: 'Reference genome library' });
    await expect(page.getByRole('tab').filter({ hasText: /^References$/u })).toHaveCount(0);
    const reference = page.getByTestId(`reference-hosted-${referenceId}`);
    if (process.env.DNAFORGE_VIEW_TEST_REFERENCE)
      await expect(reference.getByRole('button', { name: /^Open /u })).toBeEnabled();
    await openHostedReferenceFromLibrary(reference);
    await viewerReady(page);
    await expect(referenceLibrary).not.toBeVisible();
    const firstTab = await activeTabId(page);
    expect((await page.evaluate(() => window.electronAPI.trackViews.list())).views).toHaveLength(0);
    await closeCurrent(page);
    await page.getByRole('dialog').getByRole('button', { name: 'Cancel', exact: true }).click();
    expect(await activeTabId(page)).toBe(firstTab);

    await references(page);
    await expect(page.getByRole('tab').filter({ hasText: /^References$/u })).toHaveCount(0);
    await openHostedReferenceFromLibrary(reference);
    await viewerReady(page);
    await expect(referenceLibrary).not.toBeVisible();
    const secondTab = await activeTabId(page);
    expect(secondTab).not.toBe(firstTab);
    await page.getByTestId('track-gutter-add').click();
    const dataPicker = page.getByRole('dialog', { name: 'Add data' });
    await dataPicker.getByRole('tab', { name: /^UCSC /u }).click();
    await dataPicker
      .getByLabel('Search public genomic data')
      .fill(referenceId === 'ce11' ? 'GC Percent' : 'Assembly from Fragments');
    await dataPicker
      .getByTestId(
        referenceId === 'ce11' ? 'ucsc-track-result-gc5BaseBw' : 'ucsc-track-result-gold'
      )
      .getByRole('button', { name: 'Add', exact: true })
      .click();
    await expect(
      dataPicker.getByTestId(
        referenceId === 'ce11' ? 'ucsc-track-added-gc5BaseBw' : 'ucsc-track-added-gold'
      )
    ).toBeVisible();
    await dataPicker.getByRole('button', { name: 'Close data picker' }).click();
    await expect(
      page.getByRole('checkbox', {
        name: referenceId === 'ce11' ? 'Show GC Percent' : 'Show Assembly',
      })
    ).toBeChecked();
    await page.locator('[role="tab"][aria-selected="true"]').click({ button: 'right' });
    await page.getByText('Close All', { exact: true }).click();
    await page.getByRole('dialog').getByRole('button', { name: 'Cancel', exact: true }).click();
    await expect(page.getByTestId(`tab-${firstTab}`)).toBeVisible();
    await expect(page.getByTestId(`tab-${secondTab}`)).toBeVisible();
    await page.getByTestId(`tab-${secondTab}`).click();
    await navigate(page, '100000');
    await closeCurrent(page);
    await page.getByRole('dialog').getByRole('button', { name: 'Save', exact: true }).click();
    const picker = page.getByTestId('track-view-save-dialog');
    await expect(picker).toBeVisible();
    await picker.getByRole('button', { name: 'Cancel', exact: true }).click();
    expect(await activeTabId(page)).toBe(secondTab);
    expect((await page.evaluate(() => window.electronAPI.trackViews.list())).views).toHaveLength(0);

    await page.keyboard.press(process.platform === 'darwin' ? 'Meta+s' : 'Control+s');
    await chooseProjectFolder(page, workspace.dir, 'Saved views');
    await picker.getByRole('textbox', { name: 'Track view name' }).fill('Existing');
    await picker.getByRole('button', { name: 'Save Track view', exact: true }).click();
    await expect(picker.getByRole('alert')).toBeVisible();
    expect(readFileSync(collision, 'utf8')).toBe('unrelated file: must remain unchanged');
    expect(await activeTabId(page)).toBe(secondTab);
    await picker.getByRole('button', { name: 'Cancel', exact: true }).click();

    await closeCurrent(page);
    await page.getByRole('dialog').getByRole('button', { name: 'Save', exact: true }).click();
    await chooseProjectFolder(page, workspace.dir, 'Saved views');
    await picker.getByRole('textbox', { name: 'Track view name' }).fill('Existing');
    await picker.getByRole('button', { name: 'Save Track view', exact: true }).click();
    await expect(picker.getByRole('alert')).toBeVisible();
    expect(await activeTabId(page)).toBe(secondTab);
    await picker.getByRole('textbox', { name: 'Track view name' }).fill('Project genes');
    await page.screenshot({ path: testInfo.outputPath('in-app-view-save-picker.png') });
    await picker.getByRole('button', { name: 'Save Track view', exact: true }).click();
    await expect(picker).toHaveCount(0);
    await expect.poll(() => activeTabId(page)).toBe(firstTab);
    const path = join(directory, 'Project genes.dnaforge-track-view.json');
    expect(existsSync(path)).toBe(true);
    const first = parseTrackViewDocument(readFileSync(path, 'utf8'));
    expect(first.reference.assemblyId).toBe(referenceId);
    expect(first.portableReference).toMatchObject({
      kind: 'hosted-reference',
      assemblyId: referenceId,
    });
    expect(first.viewport.start0).toBe(99_999);
    expect(first.dataTracks).toHaveLength(1);

    const tree = page.getByRole('tree', { name: 'Project files' });
    await expect(tree).toBeVisible();
    const savedViewsFolder = tree.locator(`[data-entry-path=${JSON.stringify(directory)}]`);
    await savedViewsFolder.click();
    const savedFile = tree.locator(`[data-entry-path=${JSON.stringify(path)}]`);
    await expect(savedFile).toBeVisible();
    await expect(savedFile.getByText('Project genes', { exact: true })).toBeVisible();
    await expect(savedFile.locator('svg[data-icon="genome-assembly"]')).toBeVisible();
    await page.evaluate(() => {
      const probe = window as typeof window & {
        __savedViewReferenceSwitch?: boolean;
        __savedViewReferenceObserver?: MutationObserver;
      };
      probe.__savedViewReferenceSwitch = false;
      probe.__savedViewReferenceObserver = new MutationObserver(() => {
        const library = document.querySelector('[data-testid="reference-genome-library"]');
        if (library instanceof HTMLElement && library.getClientRects().length > 0) {
          probe.__savedViewReferenceSwitch = true;
        }
      });
      probe.__savedViewReferenceObserver.observe(document.body, { childList: true, subtree: true });
    });
    await savedFile.dblclick();
    await savedViewName(page, first.name);
    await viewerReady(page);
    await expect(
      page.getByRole('checkbox', {
        name: referenceId === 'ce11' ? 'Show GC Percent' : 'Show Assembly',
      })
    ).toBeChecked();
    await expect(
      page.locator('[role="tab"][aria-selected="true"]').getByLabel('Unsaved changes')
    ).toHaveCount(0);
    expect(
      await page.evaluate(() => {
        const probe = window as typeof window & {
          __savedViewReferenceSwitch?: boolean;
          __savedViewReferenceObserver?: MutationObserver;
        };
        probe.__savedViewReferenceObserver?.disconnect();
        return probe.__savedViewReferenceSwitch;
      })
    ).toBe(false);
    await expect(tree).toBeVisible();
    await expect(page.getByText('Finish opening the current genome view first.')).toHaveCount(0);
    await closeCurrent(page);

    await closeCurrent(page);
    await page.getByRole('dialog').getByRole('button', { name: "Don't Save", exact: true }).click();
    await references(page);
    await page
      .getByTestId(`reference-hosted-${referenceId}`)
      .getByRole('button', { name: /^Show details for /u })
      .click({ position: { x: 8, y: 8 } });
    const referenceDetails = page.getByTestId(`reference-saved-views-${referenceId}`);
    await expect(referenceDetails.getByText('Saved views', { exact: true })).toBeVisible();
    await expect(referenceDetails.getByTestId(`reference-saved-view-${first.id}`)).toHaveText(
      first.name
    );
    await page.getByTestId(`saved-track-view-${first.id}`).click();
    await savedViewName(page, first.name);
    await viewerReady(page);
    await navigate(page, '150000');
    await page.keyboard.press(process.platform === 'darwin' ? 'Meta+s' : 'Control+s');
    await expect
      .poll(() => parseTrackViewDocument(readFileSync(path, 'utf8')).viewport.start0)
      .toBe(149_999);
    await expect(picker).toHaveCount(0);
    await viewAction(page, 'Save As…');
    await expect(page.getByTestId('track-view-save-directory')).toHaveText(directory);
    await picker.getByRole('textbox', { name: 'Track view name' }).fill('Project detail');
    await picker.getByRole('button', { name: 'Save Track view', exact: true }).click();
    await savedViewName(page, 'Project detail');
    await viewerReady(page);
    await navigate(page, '200000');
    await page.keyboard.press(process.platform === 'darwin' ? 'Meta+s' : 'Control+s');
    const copyPath = join(directory, 'Project detail.dnaforge-track-view.json');
    await expect
      .poll(() => parseTrackViewDocument(readFileSync(copyPath, 'utf8')).viewport.start0)
      .toBe(199_999);
    expect(parseTrackViewDocument(readFileSync(path, 'utf8')).viewport.start0).toBe(149_999);
    const second = parseTrackViewDocument(readFileSync(copyPath, 'utf8'));
    expect(second.id).not.toBe(first.id);
    expect(second.reference).toEqual(first.reference);
    await closeCurrent(page);
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await closeCurrent(page);
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await electronApp.evaluate(({ ipcMain }, heldPath) => {
      type ReadHandler = (event: Electron.IpcMainInvokeEvent, path: string) => Promise<unknown>;
      const handlers = (ipcMain as unknown as { _invokeHandlers: Map<string, ReadHandler> })
        ._invokeHandlers;
      const original = handlers.get('trackViews:read');
      if (!original) throw new Error('Track view read handler is missing.');
      const scope = globalThis as typeof globalThis & {
        __heldViewReadEntered?: boolean;
        __releaseHeldViewRead?: () => void;
        __originalViewRead?: ReadHandler;
      };
      scope.__originalViewRead = original;
      scope.__heldViewReadEntered = false;
      ipcMain.removeHandler('trackViews:read');
      ipcMain.handle('trackViews:read', async (event, path: string) => {
        if (path === heldPath) {
          scope.__heldViewReadEntered = true;
          await new Promise<void>((resolve) => {
            scope.__releaseHeldViewRead = resolve;
          });
        }
        return original(event, path);
      });
    }, path);
    const savedViewFiles = page.getByRole('tree', { name: 'Project files' });
    await expect(savedViewFiles).toBeVisible();
    await page.evaluate(
      ({ path, name }) => {
        const scope = window as typeof window & { __savedViewTabAtFirstPaint?: boolean | null };
        scope.__savedViewTabAtFirstPaint = null;
        const row = document.querySelector(`[data-entry-path=${JSON.stringify(path)}]`);
        if (!row) throw new Error('The saved view file row is missing.');
        row.addEventListener(
          'dblclick',
          () => {
            requestAnimationFrame(() => {
              const active = document.querySelector('[role="tab"][aria-selected="true"]');
              scope.__savedViewTabAtFirstPaint = active?.textContent?.includes(name) ?? false;
            });
          },
          { once: true }
        );
      },
      { path, name: first.name }
    );
    await savedViewFiles.locator(`[data-entry-path=${JSON.stringify(path)}]`).dblclick();
    await expect
      .poll(() =>
        page.evaluate(
          () =>
            (window as typeof window & { __savedViewTabAtFirstPaint?: boolean | null })
              .__savedViewTabAtFirstPaint
        )
      )
      .toBe(true);
    const openingTab = page.locator('[role="tab"][aria-selected="true"]');
    await expect(openingTab).toContainText(first.name);
    const openingTabId = await openingTab.getAttribute('data-tab-id');
    await expect(page.getByTestId('canvas-loading-tab')).toBeVisible();
    await expect
      .poll(() =>
        electronApp.evaluate(() =>
          Boolean(
            (globalThis as typeof globalThis & { __heldViewReadEntered?: boolean })
              .__heldViewReadEntered
          )
        )
      )
      .toBe(true);
    await expect(page.getByTestId('genome-view-opening-status')).toContainText(
      'Opening saved view…'
    );
    await expect(savedViewFiles).toBeVisible();
    await savedViewFiles.locator(`[data-entry-path=${JSON.stringify(copyPath)}]`).dblclick();
    const secondOpeningTab = page.locator('[role="tab"][aria-selected="true"]');
    await expect(secondOpeningTab).toContainText(second.name);
    const secondOpeningTabId = await secondOpeningTab.getAttribute('data-tab-id');
    expect(secondOpeningTabId).not.toBe(openingTabId);
    await savedViewName(page, second.name);
    await viewerReady(page);
    expect(await activeTabId(page)).toBe(secondOpeningTabId);
    await expect(
      page.getByRole('checkbox', {
        name: referenceId === 'ce11' ? 'Show GC Percent' : 'Show Assembly',
      })
    ).toBeChecked();
    await expect(savedViewFiles).toBeVisible();
    await expect(page.getByText('Finish opening the current genome view first.')).toHaveCount(0);
    await electronApp.evaluate(({ ipcMain }) => {
      const scope = globalThis as typeof globalThis & {
        __releaseHeldViewRead?: () => void;
        __originalViewRead?: (event: Electron.IpcMainInvokeEvent, path: string) => Promise<unknown>;
      };
      scope.__releaseHeldViewRead?.();
      if (!scope.__originalViewRead) throw new Error('Track view read handler was not retained.');
      ipcMain.removeHandler('trackViews:read');
      ipcMain.handle('trackViews:read', scope.__originalViewRead);
    });
    await expect(page.getByRole('tab').filter({ hasText: first.name })).toHaveCount(0);
    await closeCurrent(page);
    await electronApp.evaluate(({ dialog }, selectedPath) => {
      const scope = globalThis as typeof globalThis & {
        __viewOriginalOpenDialog?: typeof dialog.showOpenDialog;
      };
      scope.__viewOriginalOpenDialog = dialog.showOpenDialog;
      dialog.showOpenDialog = (async () => ({
        canceled: false,
        filePaths: [selectedPath],
      })) as typeof dialog.showOpenDialog;
    }, copyPath);
    await references(page);
    await page.getByTestId('reference-picker-open-saved-view').click();
    await savedViewName(page, 'Project detail');
    await viewerReady(page);
    await expect(page.getByTestId('indexed-genome-live-range')).toHaveText('200,000–209,999');
    await closeCurrent(page);
    const nativeSaveDialogCalls = await electronApp.evaluate(({ dialog }) => {
      const scope = globalThis as typeof globalThis & {
        __viewOriginalOpenDialog?: typeof dialog.showOpenDialog;
        __viewSaveDialogCalls: number;
        __viewOriginalSaveDialog: typeof dialog.showSaveDialog;
      };
      if (scope.__viewOriginalOpenDialog) dialog.showOpenDialog = scope.__viewOriginalOpenDialog;
      dialog.showSaveDialog = scope.__viewOriginalSaveDialog;
      return scope.__viewSaveDialogCalls;
    });
    expect(nativeSaveDialogCalls).toBe(0);
    page = await relaunchElectron();
    page.on('pageerror', (error) => errors.push(error.message));
    const filesSidebar = page.getByTestId('files-sidebar');
    if ((await filesSidebar.getAttribute('aria-hidden')) === 'true') {
      await page.getByTestId('files-button').click();
    }
    await expect(filesSidebar).toHaveAttribute('aria-hidden', 'false');
    const fileRow = page.locator(`[data-entry-path=${JSON.stringify(path)}]`);
    if (!(await fileRow.isVisible())) {
      await page.locator(`[data-entry-path=${JSON.stringify(directory)}]`).click();
    }
    await fileRow.dblclick();
    await savedViewName(page, first.name);
    await viewerReady(page);
    await expect(
      page.locator('[role="tab"][aria-selected="true"]').getByLabel('Unsaved changes')
    ).toHaveCount(0);
    await assertCanvasHasContentEventually(
      page,
      'indexed-genome-webgl-map',
      { minNonBackground: 5 },
      { timeout: 30_000 }
    );
    await closeCurrent(page);
    await expect(page.getByRole('dialog')).toHaveCount(0);
    for (const expected of [parseTrackViewDocument(readFileSync(path, 'utf8')), second]) {
      await references(page);
      await page.getByTestId(`saved-track-view-${expected.id}`).click();
      await savedViewName(page, expected.name);
      await viewerReady(page);
      await expect(page.getByTestId('indexed-genome-live-range')).toHaveText(
        `${(expected.viewport.start0 + 1).toLocaleString('en-US')}–${expected.viewport.end0.toLocaleString('en-US')}`
      );
      await assertCanvasHasContentEventually(
        page,
        'indexed-genome-webgl-map',
        { minNonBackground: 5 },
        { timeout: 30_000 }
      );
      await closeCurrent(page);
      await expect(page.getByRole('dialog')).toHaveCount(0);
    }
    expect(errors).toEqual([]);
  });
  test.describe(() => {
    test.use({ startupMode: 'empty-e2e' });

    test('@tripwire saves two independent views of one hosted reference and reopens after restart', async ({
      electronApp,
      userDataProfile,
      relaunchElectron,
    }) => {
      test.setTimeout(8 * 60_000);
      let page = await electronApp.firstWindow();
      await expect(page.getByTestId('files-button')).toBeVisible();
      const errors: string[] = [];
      const observe = (page: Page) => {
        page.on('pageerror', (error) => errors.push(error.message));
        page.on('console', (message) => {
          if (
            message.type() === 'error' &&
            /track.view|indexed.genome|WebGL|uncaught/iu.test(message.text())
          )
            errors.push(message.text());
        });
      };
      const original = await page.evaluate(async (name) => {
        await window.electronAPI.workspace.createEmptyWorkspace({
          name,
          originalDefaultProject: true,
        });
        return window.electronAPI.workspace.getOriginalDefaultProject();
      }, DEFAULT_PROJECT_DISPLAY_NAME);
      if (original.status !== 'ready') throw new Error(original.message);
      observe(page);
      await references(page);
      const yeast = page.getByTestId('reference-hosted-sacCer3');
      await expect(yeast).toContainText('Genome length: 12.16 Mb');
      await expect(yeast).not.toContainText('Update available');
      await openHostedReferenceFromLibrary(yeast);
      await viewerReady(page);
      await page.getByTestId('track-gutter-add').click();
      const picker = page.getByRole('dialog', { name: 'Add data' });
      await picker.getByLabel('Search public genomic data').fill('Assembly from Fragments');
      await picker
        .getByTestId('ucsc-track-result-gold')
        .getByRole('button', { name: 'Add', exact: true })
        .click();
      await expect(picker.getByTestId('ucsc-track-added-gold')).toBeVisible();
      await picker.getByRole('button', { name: 'Close data picker' }).click();
      await expect(page.getByRole('checkbox', { name: 'Show Assembly' })).toBeChecked();
      await navigate(page, '100000');
      await expect(page.getByRole('textbox', { name: 'Track view name' })).toHaveCount(0);
      await page.getByRole('button', { name: 'Save view', exact: true }).click();
      await page.getByRole('textbox', { name: 'Track view name' }).press('Escape');
      expect(await page.evaluate(() => window.electronAPI.trackViews.list())).toMatchObject({
        views: [],
        errors: [],
      });
      await page.keyboard.press(process.platform === 'darwin' ? 'Meta+s' : 'Control+s');
      await page.getByRole('textbox', { name: 'Track view name' }).fill('Yeast genes');
      await page.getByRole('button', { name: 'Save Track view', exact: true }).click();
      await savedViewName(page, 'Yeast genes');
      const root = join(userDataProfile.path, 'Track views');
      const first = readViews(root)[0];
      expect(first.name).toBe('Yeast genes');
      expect(first.reference.assemblyId).toBe('sacCer3');
      expect(first.dataTracks).toHaveLength(1);
      expect(first.dataTracks[0].visible).toBe(true);

      await viewAction(page, 'Save As…');
      await expect(page.getByRole('textbox', { name: 'Track view name' })).toHaveValue(
        'Yeast genes copy'
      );
      await page.getByRole('textbox', { name: 'Track view name' }).fill('Yeast detail draft');
      await page.getByRole('button', { name: 'Save Track view', exact: true }).click();
      await savedViewName(page, 'Yeast detail draft');
      await viewerReady(page);
      await page.getByRole('checkbox', { name: 'Show Assembly' }).uncheck();
      await navigate(page, '150000');
      await page.keyboard.press(process.platform === 'darwin' ? 'Meta+s' : 'Control+s');
      await expect
        .poll(
          () =>
            readViews(root).find((view) => view.name === 'Yeast detail draft')?.dataTracks[0]
              .visible
        )
        .toBe(false);
      await viewAction(page, 'Rename…');
      await page.getByRole('textbox', { name: 'Track view name' }).fill('Yeast detail');
      await page.getByRole('button', { name: 'Rename', exact: true }).click();
      await savedViewName(page, 'Yeast detail');
      const views = readViews(root);
      expect(views).toHaveLength(2);
      const second = views.find((view) => view.name === 'Yeast detail')!;
      expect(second.id).not.toBe(first.id);
      expect(second.reference).toEqual(first.reference);
      expect(second.dataTracks[0].visible).toBe(false);
      expect(second.viewport).not.toEqual(first.viewport);
      expect(views.find((view) => view.id === first.id)).toEqual(first);
      const catalog = await page.evaluate(async () =>
        window.electronAPI.db.select<Array<{ id: string; type: string; name: string }>>(
          "SELECT id, type, name FROM catalog_entities WHERE type = 'track-view' ORDER BY name",
          []
        )
      );
      expect(catalog.map((row) => row.name)).toEqual(['Yeast detail', 'Yeast genes']);
      const registry = [];
      for (const row of catalog) {
        const [entity] = await readLimsEntityProjectionById(electronApp, row.id);
        expect(entity?.kind).toBe('track-view');
        expect(entity?.tombstone).toBe(0);
        registry.push(entity);
      }
      expect(registry.map((row) => row?.name)).toEqual(['Yeast detail', 'Yeast genes']);
      const ownership = await page.evaluate(() =>
        window.electronAPI.db.select<Array<{ file_owner: number | null; registry_owner: number }>>(
          `SELECT f.workspace_id AS file_owner, e.workspace_id AS registry_owner
         FROM catalog_entity_files f JOIN lims_entity e ON e.id=f.entity_id
         WHERE e.kind='track-view' AND f.status='current' ORDER BY e.name`,
          []
        )
      );
      expect(ownership).toEqual([
        { file_owner: null, registry_owner: original.project.workspaceId },
        { file_owner: null, registry_owner: original.project.workspaceId },
      ]);

      await references(page);
      await page.getByRole('button', { name: 'View in Registry', exact: true }).click();
      await expect(page.getByTestId(`lims-registry-row-${second.id}`)).toBeVisible();
      await page.getByTestId(`lims-registry-open-${second.id}`).click();
      await savedViewName(page, second.name);
      await viewerReady(page);

      page = await relaunchElectron();
      observe(page);
      await viewerReady(page);
      await savedViewName(page, second.name);
      await expect(page.getByTestId('indexed-genome-live-range')).toHaveText(
        `${(second.viewport.start0 + 1).toLocaleString('en-US')}–${second.viewport.end0.toLocaleString('en-US')}`
      );
      await expect(
        page.locator('[role="tab"][aria-selected="true"]').getByLabel('Unsaved changes')
      ).toHaveCount(0);

      await closeCurrent(page);
      await page.locator('[role="tab"]').filter({ hasText: 'Yeast genes' }).click();
      await closeCurrent(page);
      await references(page);
      await expect(
        page.getByTestId('saved-track-views').locator('[data-testid^="saved-track-view-"]')
      ).toHaveCount(2);
      page = await relaunchElectron();
      observe(page);
      const firstPath = join(root, 'Yeast genes.dnaforge-track-view.json');
      const firstBytes = readFileSync(firstPath, 'utf8');
      expect(first.reference.sequenceIdentity).toMatch(/^[a-f0-9]{64}$/u);
      writeFileSync(
        firstPath,
        JSON.stringify({
          ...first,
          portableReference: {
            ...first.portableReference,
            sequenceIdentity: '0'.repeat(64),
          },
          reference: {
            ...first.reference,
            sequenceIdentity: '0'.repeat(64),
          },
        })
      );
      await references(page);
      await page.getByTestId(`saved-track-view-${first.id}`).click();
      await expect(
        page.getByRole('alert').filter({ hasText: /different sequence|sequence has changed/iu })
      ).toBeVisible();
      await expect(page.getByRole('region', { name: 'Reference genome library' })).toBeVisible();
      await expect(page.getByTestId('indexed-genome-visible-viewer')).toHaveCount(0);
      writeFileSync(firstPath, firstBytes);
      for (const expected of [first, second]) {
        await references(page);
        await page.getByTestId(`saved-track-view-${expected.id}`).click();
        await viewerReady(page);
        await savedViewName(page, expected.name);
        await expect(page.getByRole('checkbox', { name: 'Show Assembly' })).toBeChecked({
          checked: expected.dataTracks[0].visible,
        });
        await expect(page.getByTestId('indexed-genome-live-range')).toHaveText(
          `${(expected.viewport.start0 + 1).toLocaleString('en-US')}–${expected.viewport.end0.toLocaleString('en-US')}`
        );
        await assertCanvasHasContentEventually(
          page,
          'indexed-genome-webgl-map',
          { minNonBackground: 5 },
          { timeout: 30_000 }
        );
        await closeCurrent(page);
      }
      expect(errors).toEqual([]);
    });
  });
});

async function viewAction(page: Page, name: string) {
  await page.getByRole('button', { name: 'Track view actions', exact: true }).click();
  await page.getByRole('menuitem', { name, exact: true }).click();
}

async function activeTabId(page: Page) {
  return page.locator('[role="tab"][aria-selected="true"]').getAttribute('data-tab-id');
}

async function chooseProjectFolder(page: Page, workspace: string, folder: string) {
  const picker = page.getByTestId('track-view-save-dialog');
  await picker.getByTestId(`track-view-picker-folder-${workspace}`).click();
  const row = picker.locator(`[data-entry-path=${JSON.stringify(join(workspace, folder))}]`);
  await expect(row).toBeVisible();
  await row.click();
  await expect(page.getByTestId('track-view-save-directory')).toHaveText(join(workspace, folder));
}

async function savedViewName(page: Page, name: string) {
  await expect(page.locator('[role="tab"][aria-selected="true"]')).toContainText(name);
  await expect(page.getByRole('textbox', { name: 'Track view name' })).toHaveCount(0);
}

function readViews(root: string): TrackViewDocument[] {
  return readdirSync(root)
    .filter((name) => name.endsWith('.dnaforge-track-view.json'))
    .map((name) => parseTrackViewDocument(readFileSync(join(root, name), 'utf8')));
}

async function references(page: Page) {
  if (!(await page.getByRole('region', { name: 'Reference genome library' }).isVisible()))
    await page.getByTestId('reference-picker-open').click();
  await expect(page.getByRole('region', { name: 'Reference genome library' })).toBeVisible();
  await expect(page.getByRole('dialog', { name: 'Reference genome library' })).toHaveCount(0);
  await expect(page.getByRole('tab').filter({ hasText: /^References$/u })).toHaveCount(0);
}

async function viewerReady(page: Page) {
  const viewer = page.getByTestId('indexed-genome-tab');
  await expect(viewer).toBeVisible({ timeout: 120_000 });
  await expect(viewer).toHaveAttribute('data-coordinate-ready', 'true', { timeout: 120_000 });
  await expect(viewer).toHaveAttribute('data-assembly-annotation-products-readiness', 'ready', {
    timeout: 120_000,
  });
  await expect(page.getByTestId('indexed-genome-visible-viewer')).toBeVisible({ timeout: 120_000 });
}

async function navigate(page: Page, coordinate: string) {
  const windowSize = page.getByLabel('Window size');
  await expect(windowSize).toBeAttached({ timeout: 30_000 });
  await windowSize.selectOption('10000', { force: true });
  const coordinateField = page.getByLabel('Go to coordinate');
  await expect(coordinateField).toBeEnabled({ timeout: 30_000 });
  await coordinateField.fill(coordinate);
  await coordinateField.press('Enter');
  await expect(page.getByTestId('indexed-genome-live-range')).toContainText(
    `${Number(coordinate).toLocaleString('en-US')}–`,
    { timeout: 30_000 }
  );
}

async function closeCurrent(page: Page) {
  await page
    .locator('[role="tab"][aria-selected="true"]')
    .getByRole('button', { name: /^Close /u })
    .click();
}
