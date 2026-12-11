// @electron-lane manual: needs the wp-assets MG1655 genome, which CI does not hydrate
import * as fs from 'node:fs';
import * as fsp from 'node:fs/promises';
import * as path from 'node:path';
import { execSync } from 'node:child_process';
import { homedir } from 'node:os';
import { test, expect } from '../electron-fixtures';
import { startProfiler, stopProfiler } from './helpers/cdp-profiler';
import { installPerfObserver, readPerfObserver } from './helpers/perf-observer';
import { installFrameTracer, readFrameTracer, uninstallFrameTracer } from './helpers/frame-tracer';
import { summarize } from './helpers/profile-summary';

const MG1655_PATH = path.join(homedir(), 'projects/wp-assets/MG1655_ecoli.gb');
const SAMPLE_INTERVAL_MICROS = 100;
const HOVER_BURST_MS = 4_000;
const OUT_DIR = path.join(__dirname, '../../../test-results/cut-sites-perf');

function gitSha(): string {
  if (process.env.GIT_SHA) return process.env.GIT_SHA;
  try {
    return execSync('git rev-parse --short HEAD', { encoding: 'utf-8' }).trim();
  } catch {
    return 'local';
  }
}

test.describe('MG1655 enzyme-picker hover diagnostic', () => {
  test.skip(
    !fs.existsSync(MG1655_PATH),
    `MG1655 fixture missing at ${MG1655_PATH} — set up wp-assets sibling repo`
  );

  test('hover-burst over enzyme rows', async ({ page }) => {
    test.setTimeout(HOVER_BURST_MS + 60_000);
    await fsp.mkdir(OUT_DIR, { recursive: true });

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
    expect(opened).not.toBeNull();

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

    await page.waitForTimeout(2_500);

    const toolbarBtn = page.locator('[data-testid="toolbar-restriction-enzymes"]');
    const toolbarBtnCount = await toolbarBtn.count();
    test.skip(
      toolbarBtnCount === 0,
      'toolbar-restriction-enzymes button not found — UI may have changed'
    );
    await toolbarBtn.click();

    await page
      .locator('text=Loading enzymes')
      .first()
      .waitFor({ state: 'hidden', timeout: 30_000 })
      .catch(() => undefined);

    const firstRow = page.locator('[data-testid="enzyme-row"]').first();
    try {
      await firstRow.waitFor({ state: 'attached', timeout: 30_000 });
    } catch (err) {
      const html = await page.evaluate(
        () => document.querySelector('[class*="enzyme"]')?.outerHTML?.slice(0, 200) ?? 'no-match'
      );
      const rowCount = await page.locator('[data-testid="enzyme-row"]').count();
      // eslint-disable-next-line no-console
      console.log(`[hover] firstRow attached failed. row count=${rowCount}. nearby HTML: ${html}`);
      throw err;
    }

    const rowHandles = await page.locator('[data-testid="enzyme-row"]').all();
    const rowBoxes = (
      await Promise.all(rowHandles.slice(0, 20).map((h) => h.boundingBox()))
    ).filter((b): b is NonNullable<typeof b> => b !== null);
    if (rowBoxes.length === 0) {
      throw new Error('no visible enzyme rows after opening the picker');
    }

    await installPerfObserver(page);
    await installFrameTracer(page);
    const cdp = await page.context().newCDPSession(page);
    await startProfiler(cdp, SAMPLE_INTERVAL_MICROS);

    const burstEnd = Date.now() + HOVER_BURST_MS;
    let moves = 0;
    let i = 0;
    while (Date.now() < burstEnd) {
      const row = rowBoxes[i % rowBoxes.length];
      await page.mouse.move(row.x + row.width / 2, row.y + row.height / 2);
      moves++;
      i++;
      await page.waitForTimeout(40);
    }

    const frames = await readFrameTracer(page);
    await uninstallFrameTracer(page);
    const obs = await readPerfObserver(page);
    const { profile } = await stopProfiler(cdp);

    const stamp = `${Date.now()}-enzymehover-${gitSha()}`;
    const cpuprofile = path.join(OUT_DIR, `${stamp}.cpuprofile`);
    const jsonOut = path.join(OUT_DIR, `${stamp}.json`);
    const mdOut = path.join(OUT_DIR, `${stamp}.md`);

    await fsp.writeFile(cpuprofile, JSON.stringify(profile));
    await fsp.writeFile(
      jsonOut,
      JSON.stringify(
        {
          moves,
          frames: { ...frames, intervals: undefined },
          longtaskCount: obs.longtasks.length,
          longtaskTotalMs: obs.longtasks.reduce((s, lt) => s + lt.duration, 0),
          longtasks: obs.longtasks,
        },
        null,
        2
      )
    );
    await fsp.writeFile(
      mdOut,
      summarize(profile, obs, frames.totalMs, {
        typedChars: moves,
        sampleIntervalMicros: SAMPLE_INTERVAL_MICROS,
      })
    );

    expect(profile.nodes.length).toBeGreaterThan(0);

    const totalLt = obs.longtasks.reduce((s, lt) => s + lt.duration, 0).toFixed(0);
    // eslint-disable-next-line no-console
    console.log(
      `\n[hover] moves: ${moves} | median ${frames.medianFps.toFixed(1)} fps | p5 ${frames.p5Fps.toFixed(1)} fps | jank ${frames.jankCount}/${frames.frameCount} | bad ${frames.badJankCount} | longtask ${totalLt}ms\n  ${mdOut}\n`
    );
  });
});
