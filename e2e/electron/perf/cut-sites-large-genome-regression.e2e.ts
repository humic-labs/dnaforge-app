// @electron-lane manual: needs the wp-assets MG1655 genome, which CI does not hydrate
import * as fs from 'node:fs';
import * as path from 'node:path';
import { homedir } from 'node:os';
import { test, expect } from '../electron-fixtures';
import { installPerfObserver, readPerfObserver } from './helpers/perf-observer';

const MG1655_PATH = path.join(homedir(), 'projects/wp-assets/MG1655_ecoli.gb');
const HOVER_BURST_MS = 5_000;
const SCAN_BUDGET_MS = 30_000;

const MAX_LONGTASK_DELTA_MS = 400;
const MAX_MULTI_ENZYME_LONGTASK_DELTA_MS = 650;

const MAX_BASELINE_LONGTASK_MS = 1500;

const COMMON_MULTI_ENZYME_PANEL = ['EcoRI', 'BamHI', 'HindIII', 'PstI'] as const;

async function runPerfWindow(
  page: import('@playwright/test').Page,
  enzymes: string[]
): Promise<{ totalLongtaskMs: number; longtaskCount: number; hits: number }> {
  await page.evaluate((names) => {
    window.localStorage.setItem('waypoint-active-enzymes', JSON.stringify(names));
    window.localStorage.setItem('waypoint-enzyme-visible', 'true');
  }, enzymes);

  const opened = await page.evaluate(async (filePath) => {
    const t = (
      window as unknown as {
        __test: {
          openFileAndGetDocument: (
            p: string
          ) => Promise<{ tabId: string; documentId: string } | null>;
        };
      }
    ).__test;
    return t.openFileAndGetDocument(filePath);
  }, MG1655_PATH);
  expect(opened, 'opening the sequence source must succeed').not.toBeNull();

  await page.waitForFunction(
    (documentId) => {
      const t = (
        window as unknown as {
          __test?: {
            getLoadedSequences?: () => { sequences: Array<{ documentId: string }> };
          };
        }
      ).__test;
      return (
        t
          ?.getLoadedSequences?.()
          ?.sequences.some((sequence) => sequence.documentId === documentId) ?? false
      );
    },
    opened!.documentId,
    { timeout: 30_000 }
  );
  await page.waitForSelector('[data-testid="sequence-viewer-container"]', { timeout: 15_000 });

  await installPerfObserver(page);

  const viewer = page.locator('[data-testid="sequence-viewer-container"]').first();
  const box = await viewer.boundingBox();
  if (!box) throw new Error('viewer bounding box missing');

  const t0 = Date.now();
  while (Date.now() < t0 + HOVER_BURST_MS) {
    const x = box.x + 50 + Math.random() * (box.width - 100);
    const y = box.y + 50 + Math.random() * (box.height - 100);
    await page.mouse.move(x, y);
    await page.waitForTimeout(20);
  }

  let hits = 0;
  if (enzymes.length > 0) {
    const handle = await page.waitForFunction(
      async (args: { documentId: string; names: string[] }) => {
        const t = (
          window as unknown as {
            __test: {
              getCutSitesForSequence: (documentId: string, names?: string[]) => Promise<unknown>;
            };
          }
        ).__test;
        const result = (await t.getCutSitesForSequence(
          args.documentId,
          args.names
        )) as Array<unknown> | null;
        return result && result.length > 0 ? result.length : false;
      },
      { documentId: opened!.documentId, names: enzymes },
      { timeout: SCAN_BUDGET_MS, polling: 500 }
    );
    hits = (await handle.jsonValue()) as number;
  }

  const obs = await readPerfObserver(page);
  const totalLongtaskMs = obs.longtasks.reduce((s, lt) => s + lt.duration, 0);
  return { totalLongtaskMs, longtaskCount: obs.longtasks.length, hits };
}

test.describe('cut-site perf regression — MG1655', () => {
  test.skip(
    !fs.existsSync(MG1655_PATH),
    `MG1655 fixture missing at ${MG1655_PATH} — set up wp-assets sibling repo`
  );

  test('cut-site scanning adds bounded main-thread cost for common MG1655 cases', async ({
    page,
    electronApp: _,
  }) => {
    test.setTimeout(SCAN_BUDGET_MS * 2 + HOVER_BURST_MS * 3 + 90_000);

    const baseline = await runPerfWindow(page, []);
    // eslint-disable-next-line no-console
    console.log(
      `[regression] baseline: ${baseline.longtaskCount} longtasks / ${baseline.totalLongtaskMs.toFixed(0)} ms`
    );

    expect(
      baseline.totalLongtaskMs,
      `baseline longtask budget for MG1655 grew to ${baseline.totalLongtaskMs.toFixed(0)} ms ` +
        `(threshold ${MAX_BASELINE_LONGTASK_MS}). File-load / annotation layout perf regression.`
    ).toBeLessThanOrEqual(MAX_BASELINE_LONGTASK_MS);

    const scenarios = [
      {
        label: 'EcoRI',
        enzymes: ['EcoRI'],
        minHits: 100,
        maxLongtaskDeltaMs: MAX_LONGTASK_DELTA_MS,
      },
      {
        label: 'common multi-enzyme panel',
        enzymes: [...COMMON_MULTI_ENZYME_PANEL],
        minHits: 300,
        maxLongtaskDeltaMs: MAX_MULTI_ENZYME_LONGTASK_DELTA_MS,
      },
    ];

    for (const scenario of scenarios) {
      await page.evaluate(() => {
        const t = (window as unknown as { __test: { resetCanvas: () => void } }).__test;
        t.resetCanvas();
      });
      // perf: resetCanvas settle before measuring longtasks.
      await page.waitForTimeout(500);

      const withEnzymes = await runPerfWindow(page, scenario.enzymes);
      // eslint-disable-next-line no-console
      console.log(
        `[regression] with ${scenario.label}: ${withEnzymes.longtaskCount} longtasks / ` +
          `${withEnzymes.totalLongtaskMs.toFixed(0)} ms / ${withEnzymes.hits} hits`
      );

      expect(
        withEnzymes.hits,
        `${scenario.label} must find real high-count hits on MG1655`
      ).toBeGreaterThanOrEqual(scenario.minHits);

      const delta = withEnzymes.totalLongtaskMs - baseline.totalLongtaskMs;
      expect(
        delta,
        `${scenario.label} cut-site scanning added ${delta.toFixed(0)} ms of main-thread ` +
          `longtasks (baseline ${baseline.totalLongtaskMs.toFixed(0)}, with enzymes ` +
          `${withEnzymes.totalLongtaskMs.toFixed(0)}). Threshold is ` +
          `${scenario.maxLongtaskDeltaMs} ms. Worker may have stopped offloading.`
      ).toBeLessThanOrEqual(scenario.maxLongtaskDeltaMs);
    }
  });
});
