// @electron-lane manual: needs the wp-assets MG1655 genome, which CI does not hydrate
import * as fs from 'node:fs';
import * as fsp from 'node:fs/promises';
import * as path from 'node:path';
import { execSync } from 'node:child_process';
import { homedir } from 'node:os';
import { test, expect } from '../electron-fixtures';
import { startProfiler, stopProfiler } from './helpers/cdp-profiler';
import { installPerfObserver, readPerfObserver } from './helpers/perf-observer';
import { summarize } from './helpers/profile-summary';

const MG1655_PATH = path.join(homedir(), 'projects/wp-assets/MG1655_ecoli.gb');
const TEST_ENZYMES = ['EcoRI'];
const SAMPLE_INTERVAL_MICROS = 100;
const SCAN_BUDGET_MS = 30_000;
const HOVER_BURST_MS = 5_000;

const OUT_DIR = path.join(__dirname, '../../../test-results/cut-sites-perf');

function gitSha(): string {
  if (process.env.GIT_SHA) return process.env.GIT_SHA;
  try {
    return execSync('git rev-parse --short HEAD', { encoding: 'utf-8' }).trim();
  } catch {
    return 'local';
  }
}

test.describe('cut-site perf — MG1655', () => {
  test.skip(
    !fs.existsSync(MG1655_PATH),
    `MG1655 fixture missing at ${MG1655_PATH} — set up wp-assets sibling repo or run on a host that has it`
  );

  for (const enzymes of [TEST_ENZYMES, [] as string[]] as const) {
    const variant = enzymes.length > 0 ? 'with-enzymes' : 'baseline';

    test(`diagnose-${variant}: open MG1655 ${enzymes.length > 0 ? `(EcoRI pre-seeded)` : `(no enzymes)`}`, async ({
      page,
    }) => {
      test.setTimeout(SCAN_BUDGET_MS + HOVER_BURST_MS + 60_000);
      await fsp.mkdir(OUT_DIR, { recursive: true });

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
      expect(opened, 'opening the sequence source must succeed for the size guard').not.toBeNull();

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

      const cdp = await page.context().newCDPSession(page);
      await startProfiler(cdp, SAMPLE_INTERVAL_MICROS);

      const t0 = Date.now();

      const viewer = page.locator('[data-testid="sequence-viewer-container"]').first();
      const box = await viewer.boundingBox();
      if (!box) throw new Error('viewer bounding box missing');
      const hoverEnd = t0 + HOVER_BURST_MS;
      let moves = 0;
      while (Date.now() < hoverEnd) {
        const x = box.x + 50 + Math.random() * (box.width - 100);
        const y = box.y + 50 + Math.random() * (box.height - 100);
        await page.mouse.move(x, y);
        moves++;
        await page.waitForTimeout(20);
      }

      let hitCount = 0;
      if (enzymes.length > 0) {
        const handle = await page.waitForFunction(
          async (args: { documentId: string; names: string[] }) => {
            const t = (
              window as unknown as {
                __test: {
                  getCutSitesForSequence: (
                    documentId: string,
                    names?: string[]
                  ) => Promise<unknown>;
                };
              }
            ).__test;
            const hits = (await t.getCutSitesForSequence(
              args.documentId,
              args.names
            )) as Array<unknown> | null;
            return hits && hits.length > 0 ? hits.length : false;
          },
          { documentId: opened!.documentId, names: enzymes as string[] },
          { timeout: SCAN_BUDGET_MS, polling: 500 }
        );
        hitCount = (await handle.jsonValue()) as number;
      }

      const wallMs = Date.now() - t0;
      const { profile } = await stopProfiler(cdp);
      const obs = await readPerfObserver(page);

      const stamp = `${Date.now()}-${variant}-${gitSha()}`;
      const cpuprofile = path.join(OUT_DIR, `${stamp}.cpuprofile`);
      const jsonOut = path.join(OUT_DIR, `${stamp}.json`);
      const mdOut = path.join(OUT_DIR, `${stamp}.md`);

      await fsp.writeFile(cpuprofile, JSON.stringify(profile));
      await fsp.writeFile(
        jsonOut,
        JSON.stringify({ variant, wallMs, hoverMoves: moves, hitCount, obs }, null, 2)
      );
      await fsp.writeFile(
        mdOut,
        summarize(profile, obs, wallMs, {
          typedChars: moves,
          sampleIntervalMicros: SAMPLE_INTERVAL_MICROS,
        })
      );

      expect(profile.nodes.length, 'profile must have nodes').toBeGreaterThan(0);

      const totalLtMs = obs.longtasks.reduce((s, lt) => s + lt.duration, 0).toFixed(0);
      // eslint-disable-next-line no-console
      console.log(
        `\n[${variant}] longtasks: ${obs.longtasks.length} | total: ${totalLtMs} ms | hits: ${hitCount} | moves: ${moves} | wall: ${wallMs} ms\n  ${mdOut}\n`
      );
    });
  }
});
