// @electron-lane linux
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import type { ElectronApplication, Page } from '@playwright/test';
import { test as base, expect } from './electron-fixtures';
import { createNcbiDatasetsReferenceFixture } from './custom-reference-import/fixtures';
import {
  installOpenDialogQueue,
  restoreOpenDialog,
} from './custom-reference-import/native-open-dialog';
import { waitForViewerAlive } from './indexed-view/harness';
import type {
  AssemblySequenceSearchRequestV1,
  AssemblySequenceSearchResultV1,
} from '../../apps/desktop/src/shared/indexed-genome';

const test = base.extend({
  workspace: async ({ workspace }, use) => {
    const previous = process.env.DNAFORGE_REFERENCE_ASSET_ROOT;
    process.env.DNAFORGE_REFERENCE_ASSET_ROOT = join(workspace.dir, 'owned-reference-assets');
    try {
      await use(workspace);
    } finally {
      if (previous === undefined) delete process.env.DNAFORGE_REFERENCE_ASSET_ROOT;
      else process.env.DNAFORGE_REFERENCE_ASSET_ROOT = previous;
    }
  },
});

test.use({ sidecarOwnership: 'electron' });

type HeldSearchControl = { read: () => HeldSearch; release: () => void; dispose: () => void };
type HeldSearch = { calls: number; failed: boolean; pending: boolean; released: boolean };

async function readHeldSearch(app: ElectronApplication, key: string) {
  return app.evaluate((_electron, key) => {
    const control = Reflect.get(globalThis, key) as HeldSearchControl | undefined;
    if (!control) throw new Error('The owned indexed reply control is absent');
    return control.read();
  }, key);
}

async function readIndexedDestination(page: Page) {
  return page.evaluate(() => {
    const probe = window as Window & {
      __indexedGenomeViewerEvents?: Array<{
        instanceId: string;
        event: string;
        detail?: { id?: number; start?: number; end?: number };
      }>;
      __webglRenderer?: {
        getRendererDebugSnapshot?: () => {
          camera?: { viewStartBp?: number; viewEndBp?: number };
        };
      };
      __test?: {
        workspaceViewer?: { getSelectedBpRange?: () => readonly [number, number] | null };
      };
    };
    const camera = probe.__webglRenderer?.getRendererDebugSnapshot?.()?.camera;
    const start = camera?.viewStartBp;
    const end = camera?.viewEndBp;
    if (
      typeof start !== 'number' ||
      typeof end !== 'number' ||
      !Number.isFinite(start) ||
      !Number.isFinite(end) ||
      end <= start
    ) {
      throw new Error('The active indexed renderer has no actual camera readback');
    }
    const readSelection = probe.__test?.workspaceViewer?.getSelectedBpRange;
    if (!readSelection) throw new Error('The active indexed renderer has no selection readback');
    const commits = (probe.__indexedGenomeViewerEvents ?? []).filter(
      (event) => event.event === 'external-viewport-commit'
    );
    return {
      camera: { start, end },
      selection: readSelection(),
      commitCount: commits.length,
      lastCommit: commits.at(-1) ?? null,
    };
  });
}

test('indexed Find ignores a held DNA reply after switching to current feature search', async ({
  page,
  workspace,
  electronApp,
}, info) => {
  test.setTimeout(180_000);
  const reference = createNcbiDatasetsReferenceFixture(workspace.dir);
  const controlKey = `dnaforge-indexed-find-${randomUUID()}`;
  const failedQuery = 'TGCA';
  const retiredQuery = 'ACGT';
  const retiredResult: AssemblySequenceSearchResultV1 = {
    hits: [
      {
        chrom: reference.contigs[0].sourceSeqId,
        localStartBp: 1_000,
        localEndBp: 1_004,
        globalStartBp: 1_000,
        globalEndBp: 1_004,
        strand: 'forward',
        motif: retiredQuery,
      },
    ],
    truncated: false,
  };
  let installed = false;

  try {
    await page.evaluate(() => {
      const probe = window as Window & { __webglExposeForTests?: boolean };
      probe.__webglExposeForTests = true;
    });
    await installOpenDialogQueue(electronApp, [[reference.zipPath]]);
    await page.getByTestId('reference-picker-open').click();
    const library = page.getByRole('region', { name: 'Reference genome library' });
    await expect(library).toBeVisible();
    await library.getByTestId('reference-import-custom').click();
    const addReference = page.getByRole('dialog', { name: 'Add reference' });
    await expect(addReference).toBeVisible();
    await addReference.getByTestId('reference-import-browse').click();
    const indexedTab = page.getByTestId('indexed-genome-tab');
    const importError = page.getByTestId('reference-import-error');
    await expect
      .poll(
        async () => {
          if (await indexedTab.isVisible().catch(() => false)) return 'ready';
          if (await importError.isVisible().catch(() => false)) return 'import-error';
          return 'preparing';
        },
        { timeout: 120_000 }
      )
      .toBe('ready');
    await expect(indexedTab).toHaveAttribute('data-assembly-search-readiness', 'ready', {
      timeout: 120_000,
    });
    await expect(indexedTab).toHaveAttribute('data-session-assembly-search-readiness', 'ready', {
      timeout: 10_000,
    });
    expect(await waitForViewerAlive(page, 60_000)).toBe(true);

    await electronApp.evaluate(
      ({ ipcMain }, { controlKey, failedQuery, retiredQuery, retiredResult }) => {
        let calls = 0;
        let failed = false;
        let released = false;
        let resolveHeld: ((result: AssemblySequenceSearchResultV1) => void) | null = null;
        ipcMain.removeHandler('genome:searchAssemblySequence');
        ipcMain.handle(
          'genome:searchAssemblySequence',
          (_event, request: AssemblySequenceSearchRequestV1) => {
            calls++;
            if (request.source.chromosomes.length !== 2) {
              throw new Error('Unexpected indexed DNA source in the isolated ownership fixture');
            }
            if (calls === 1 && request.motif === failedQuery) {
              failed = true;
              throw new Error('Synthetic indexed DNA search failure');
            }
            if (calls !== 2 || request.motif !== retiredQuery) {
              throw new Error('Unexpected indexed DNA request in the isolated ownership fixture');
            }
            return new Promise<AssemblySequenceSearchResultV1>((resolve) => {
              resolveHeld = resolve;
            });
          }
        );
        const control: HeldSearchControl = {
          read: () => ({ calls, failed, pending: resolveHeld !== null, released }),
          release: () => {
            if (!resolveHeld) throw new Error('There is no held indexed DNA reply');
            const resolve = resolveHeld;
            resolveHeld = null;
            released = true;
            resolve(retiredResult);
          },
          dispose: () => {
            resolveHeld?.({ hits: [], truncated: false });
            resolveHeld = null;
            ipcMain.removeHandler('genome:searchAssemblySequence');
            Reflect.deleteProperty(globalThis, controlKey);
          },
        };
        Reflect.set(globalThis, controlKey, control);
      },
      { controlKey, failedQuery, retiredQuery, retiredResult }
    );
    installed = true;

    await page.getByRole('button', { name: 'Find sequence or annotations', exact: true }).click();
    const search = page.getByRole('search', { name: 'Find in sequence' });
    const input = search.getByLabel('Search pattern');
    const rows = page.getByTestId('findbar-shell').getByTestId('findbar-aa-result-row');
    await expect(
      search.getByRole('button', { name: 'Search mode: DNA bases', exact: true })
    ).toBeVisible();
    await input.fill(failedQuery);
    const searchError = search.getByText('We couldn’t search this reference. Try again.', {
      exact: true,
    });
    await expect(searchError).toBeVisible();
    await expect(search.getByText('Synthetic indexed DNA search failure')).toHaveCount(0);
    await expect(search).toHaveAttribute('aria-busy', 'false');
    await expect(search.getByRole('button', { name: 'Next match', exact: true })).toBeDisabled();
    expect(await readHeldSearch(electronApp, controlKey)).toEqual({
      calls: 1,
      failed: true,
      pending: false,
      released: false,
    });

    const coordinate = page.getByLabel('Go to coordinate');
    await expect(coordinate).toBeEnabled();
    await page.getByLabel('Window size').selectOption('10000');
    const beforeJump = await readIndexedDestination(page);
    const destination = { start: 100_000, end: 110_000 };
    await coordinate.fill(String(destination.start + 1));
    await coordinate.press('Enter');
    await expect
      .poll(
        async () => {
          const view = await readIndexedDestination(page);
          return {
            detail: view.lastCommit?.detail,
            newCommit: view.commitCount > beforeJump.commitCount,
            cameraAtDestination:
              Math.abs(view.camera.start - destination.start) <= 0.5 &&
              Math.abs(view.camera.end - destination.end) <= 0.5,
            selection: view.selection,
          };
        },
        { timeout: 15_000 }
      )
      .toMatchObject({
        detail: destination,
        newCommit: true,
        cameraAtDestination: true,
        selection: null,
      });
    const afterJump = await readIndexedDestination(page);
    await expect(searchError).toBeVisible();

    await input.fill(retiredQuery);
    await expect
      .poll(() => readHeldSearch(electronApp, controlKey))
      .toEqual({ calls: 2, failed: true, pending: true, released: false });
    await expect(search).toHaveAttribute('aria-busy', 'true');
    await expect(rows).toHaveCount(0);
    await expect(search.getByRole('button', { name: 'Next match', exact: true })).toBeDisabled();

    await search.getByRole('button', { name: 'Search mode: DNA bases', exact: true }).click();
    await expect(
      search.getByRole('button', { name: 'Search mode: AA and features', exact: true })
    ).toBeVisible();
    await input.fill(reference.searchableAnnotation);
    await expect(rows).toHaveCount(1, { timeout: 30_000 });
    await expect(rows.first()).toHaveAttribute('data-match-type', 'annotation');
    await expect(rows.first()).toContainText(reference.searchableAnnotation);
    await expect(search).toHaveAttribute('aria-busy', 'false');
    const beforeRelease = await readIndexedDestination(page);
    expect(beforeRelease.selection).toBeNull();
    expect((await readHeldSearch(electronApp, controlKey)).pending).toBe(true);

    await electronApp.evaluate((_electron, key) => {
      const control = Reflect.get(globalThis, key) as HeldSearchControl | undefined;
      if (!control) throw new Error('The owned indexed reply control is absent');
      control.release();
    }, controlKey);
    await page.evaluate(async () => {
      await window.electronAPI.runtime.getProvenance();
      await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
    });
    await expect
      .poll(() => readHeldSearch(electronApp, controlKey))
      .toEqual({ calls: 2, failed: true, pending: false, released: true });
    await expect(rows).toHaveCount(1);
    await expect(rows.first()).toHaveAttribute('data-match-type', 'annotation');
    await expect(rows.first()).toContainText(reference.searchableAnnotation);
    await expect(input).toHaveValue(reference.searchableAnnotation);
    const retired = await readIndexedDestination(page);
    expect(retired.selection).toBeNull();
    expect(retired.commitCount).toBe(beforeRelease.commitCount);
    expect(Math.abs(retired.camera.start - beforeRelease.camera.start)).toBeLessThanOrEqual(0.5);
    expect(Math.abs(retired.camera.end - beforeRelease.camera.end)).toBeLessThanOrEqual(0.5);

    await rows.first().click();
    const currentStart = reference.contigs[0].lengthBp + 260_000;
    const currentEnd = reference.contigs[0].lengthBp + 260_600;
    await expect
      .poll(() => readIndexedDestination(page).then((value) => value.selection))
      .toEqual([currentStart, currentEnd - 1]);
    await expect
      .poll(() => readIndexedDestination(page).then((value) => value.commitCount))
      .toBeGreaterThan(retired.commitCount);
    const acknowledged = await readIndexedDestination(page);
    expect(acknowledged.camera.start).toBeLessThanOrEqual(currentStart);
    expect(acknowledged.camera.end).toBeGreaterThanOrEqual(currentEnd);
    expect(acknowledged.lastCommit?.detail?.start).toBeLessThanOrEqual(currentStart);
    expect(acknowledged.lastCommit?.detail?.end).toBeGreaterThanOrEqual(currentEnd);
    const runtime = await electronApp.evaluate(({ app }) => ({
      version: app.getVersion(),
      appPath: app.getAppPath(),
      executable: process.execPath,
    }));
    await info.attach('indexed-find-mode-owned-native-destination', {
      body: Buffer.from(
        JSON.stringify(
          {
            runtime,
            coordinateJumpAfterSearchFailure: { before: beforeJump, after: afterJump },
            beforeRelease,
            retired,
            acknowledged,
            heldSearch: await readHeldSearch(electronApp, controlKey),
            scope:
              'One rejected DNA IPC reply, then one held reply across mode replacement. Coordinate navigation, current feature search and rendering use the real local reference fixture.',
          },
          null,
          2
        )
      ),
      contentType: 'application/json',
    });
  } finally {
    if (installed)
      await electronApp.evaluate((_electron, key) => {
        const control = Reflect.get(globalThis, key) as HeldSearchControl | undefined;
        control?.dispose();
      }, controlKey);
    await restoreOpenDialog(electronApp);
  }
});
