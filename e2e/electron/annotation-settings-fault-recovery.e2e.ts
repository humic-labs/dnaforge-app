// @electron-lane manual: needs a real prepared hg19 cache and WAYPOINT_ANNOTATION_LIFECYCLE_E2E=1
import type { ElectronApplication, Page } from '@playwright/test';

import { expect, test } from './electron-fixtures';
import { openHostedReferenceFromLibrary } from './fixtures/reference-library';
import {
  assertPublishedCacheBaselineUnchanged,
  readPublishedCacheBaseline,
} from './helpers/prepared-reference-cache-baseline';

const ENABLED = process.env.WAYPOINT_ANNOTATION_LIFECYCLE_E2E === '1';
const baseline = ENABLED
  ? readPublishedCacheBaseline({
      assemblyId: 'hg19',
      assemblyLengthBp: 3_137_161_264,
      memberCount: 93,
      themeMode: 'light',
    })
  : null;

type FaultMode = 'fail-once' | 'hold-once';

async function installManifestFault(app: ElectronApplication, mode: FaultMode): Promise<void> {
  await app.evaluate(({ ipcMain }, selectedMode) => {
    type Handler = (event: Electron.IpcMainInvokeEvent, ...args: unknown[]) => unknown;
    const channel = 'genome:readAssemblyCompiledBroadRasterManifestV1';
    const handlers = (ipcMain as unknown as { _invokeHandlers: Map<string, Handler> })
      ._invokeHandlers;
    if (!(handlers instanceof Map))
      throw new Error('Electron invoke-handler test seam unavailable');
    const original = handlers.get(channel);
    if (!original) throw new Error(`Native handler missing: ${channel}`);
    let hits = 0;
    let release!: () => void;
    const pending = new Promise<void>((resolve) => {
      release = resolve;
    });
    ipcMain.removeHandler(channel);
    ipcMain.handle(channel, async (event, ...args: unknown[]) => {
      const input = args[0] as { scene?: { artifact?: { trackType?: string } } } | undefined;
      if (input?.scene?.artifact?.trackType === '3UTR') {
        hits += 1;
        if (hits === 1) {
          if (selectedMode === 'fail-once') throw new Error('Injected first 3UTR manifest failure');
          await pending;
        }
      }
      return original(event, ...args);
    });
    (
      globalThis as typeof globalThis & {
        __annotationManifestFault?: {
          hits: () => number;
          release: () => void;
          restore: () => void;
        };
      }
    ).__annotationManifestFault = {
      hits: () => hits,
      release,
      restore: () => {
        release();
        ipcMain.removeHandler(channel);
        ipcMain.handle(channel, original);
      },
    };
  }, mode);
}

async function faultControl(app: ElectronApplication, action: 'hits' | 'release' | 'restore') {
  return app.evaluate((_electron, selectedAction) => {
    const fault = (
      globalThis as typeof globalThis & {
        __annotationManifestFault?: {
          hits: () => number;
          release: () => void;
          restore: () => void;
        };
      }
    ).__annotationManifestFault;
    if (!fault) throw new Error('Annotation manifest fault was not installed');
    if (selectedAction === 'hits') return fault.hits();
    fault[selectedAction]();
    return fault.hits();
  }, action);
}

async function openHg19(page: Page): Promise<void> {
  await page.getByTestId('reference-picker-open').click();
  await openHostedReferenceFromLibrary(page.getByTestId('reference-hosted-hg19'), {
    timeoutMs: 60_000,
  });
  await expect(page.getByTestId('indexed-genome-tab')).toHaveAttribute(
    'data-coordinate-ready',
    'true',
    { timeout: 60_000 }
  );
  await expect
    .poll(() =>
      page.evaluate(() => {
        const debug = (
          window as typeof window & {
            __indexedGenomeViewerDebug?: { availableTypes?: string[] };
          }
        ).__indexedGenomeViewerDebug;
        return [...(debug?.availableTypes ?? [])].sort();
      })
    )
    .toEqual(['3UTR', '5UTR', 'mRNA', 'region']);
  await page.getByLabel('Window size').selectOption('2000', { force: true });
  await page.getByLabel('Go to coordinate').fill('2650029671');
  await page.getByRole('button', { name: 'Go to entered coordinate' }).click();
  await expect
    .poll(() => readPolicyState(page), { timeout: 60_000 })
    .toMatchObject({ visibleTypes: ['mRNA'], prepared: true });
}

async function selectAnnotation(page: Page, type: '3UTR' | '5UTR' | 'all'): Promise<void> {
  await page.getByTestId('annotation-type-picker-summary').click();
  await expect(page.getByTestId('annotation-type-picker-options')).toBeVisible();
  await page
    .getByTestId(type === 'all' ? 'annotation-type-preset-all' : `annotation-type-${type}`)
    .click();
  await page.getByTestId('annotation-type-picker-summary-expanded').click();
  await expect(page.getByTestId('annotation-type-picker')).toHaveCount(0);
}

async function setLaneLimit(page: Page, limit: number): Promise<void> {
  const input = page.getByRole('spinbutton', { name: 'Max lanes' });
  await input.fill(String(limit));
  await input.press('Enter');
}

function readPolicyState(page: Page) {
  return page.evaluate(() => {
    const bridge = window as typeof window & {
      __test?: {
        getAssemblyAnnotationPolicyTransaction?: () => {
          preparationState: string;
          pendingRequestId: number | null;
          committedPolicy: { isoformMode: string; laneLimit: number };
        };
      };
      __indexedGenomeViewerDebug?: {
        visibleTypes?: string[];
        compiledAnnotationResidentReadiness?: { selectedSetPrepared?: boolean };
      };
      __webglRenderer?: {
        getAnnotationBodyPresentationAuthoritySnapshot?: () => { frameOwner?: string };
      };
    };
    return {
      transaction: bridge.__test?.getAssemblyAnnotationPolicyTransaction?.(),
      visibleTypes: [...(bridge.__indexedGenomeViewerDebug?.visibleTypes ?? [])].sort(),
      prepared:
        bridge.__indexedGenomeViewerDebug?.compiledAnnotationResidentReadiness?.selectedSetPrepared,
      frameOwner:
        bridge.__webglRenderer?.getAnnotationBodyPresentationAuthoritySnapshot?.()?.frameOwner,
    };
  });
}

async function expectCommitted(page: Page, laneLimit: number, types: string[]): Promise<void> {
  await expect
    .poll(() => readPolicyState(page), { timeout: 60_000 })
    .toMatchObject({
      transaction: {
        preparationState: 'idle',
        pendingRequestId: null,
        committedPolicy: { laneLimit },
      },
      visibleTypes: [...types].sort(),
      prepared: true,
    });
  const state = await readPolicyState(page);
  expect(state.frameOwner).toBeTruthy();
  expect(state.frameOwner).not.toBe('none');
  await expect(page.getByRole('spinbutton', { name: 'Max lanes' })).toBeEnabled();
}

test.describe('hg19 annotation settings through real Electron IPC and WebGL', () => {
  test.describe.configure({ retries: 0 });
  test.skip(!ENABLED, 'opt-in: WAYPOINT_ANNOTATION_LIFECYCLE_E2E=1 with prepared hg19 cache');
  test.setTimeout(180_000);
  test.afterEach(() => {
    if (baseline) assertPublishedCacheBaselineUnchanged(baseline);
  });

  test('a failed manifest is retried by a new settings request without camera input', async ({
    page,
    electronApp,
  }) => {
    await openHg19(page);
    await installManifestFault(electronApp, 'fail-once');
    try {
      await selectAnnotation(page, 'all');
      await expect.poll(() => faultControl(electronApp, 'hits')).toBeGreaterThanOrEqual(1);
      await setLaneLimit(page, 4);
      await expectCommitted(page, 4, ['mRNA', '3UTR', '5UTR', 'region']);
      expect(await faultControl(electronApp, 'hits')).toBeGreaterThanOrEqual(2);
    } finally {
      await faultControl(electronApp, 'restore');
    }
  });

  test('adding a selected track while settings are pending joins the newest request', async ({
    page,
    electronApp,
  }) => {
    await openHg19(page);
    await installManifestFault(electronApp, 'hold-once');
    try {
      await selectAnnotation(page, '3UTR');
      await expect.poll(() => faultControl(electronApp, 'hits')).toBe(1);
      await setLaneLimit(page, 4);
      await expect
        .poll(() => readPolicyState(page))
        .toMatchObject({ transaction: { preparationState: 'preparing' } });
      await selectAnnotation(page, '5UTR');
      expect((await readPolicyState(page)).transaction?.preparationState).toBe('preparing');
      await faultControl(electronApp, 'release');
      await expectCommitted(page, 4, ['mRNA', '3UTR', '5UTR']);
    } finally {
      await faultControl(electronApp, 'restore');
    }
  });
});
