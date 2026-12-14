// @electron-lane manual: CPU-profile diagnostic harness; it measures and asserts no behavior
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { execSync } from 'node:child_process';
import { test, expect } from '../electron-fixtures';
import { seedFixture, openPageTab } from './fixtures/seed';
import { startProfiler, stopProfiler } from './helpers/cdp-profiler';
import { installPerfObserver, readPerfObserver } from './helpers/perf-observer';
import { summarize } from './helpers/profile-summary';

const TYPED_BURST = 'the quick brown fox jumps over the lazy dog ';
const REPEAT = 10;
const SAMPLE_INTERVAL_MICROS = 100;

const OUT_DIR = path.join(__dirname, '../../../test-results/notebook-perf');

function gitSha(): string {
  if (process.env.GIT_SHA) return process.env.GIT_SHA;
  try {
    return execSync('git rev-parse --short HEAD', { encoding: 'utf-8' }).trim();
  } catch {
    return 'local';
  }
}

test('diagnose notebook typing lag (CDP profile + PerformanceObserver)', async ({ page }) => {
  await fs.mkdir(OUT_DIR, { recursive: true });

  const pageId = await seedFixture(page, 'notebook-large.json');
  await openPageTab(page, pageId);

  const editor = page.locator('.ProseMirror').first();
  await editor.click();
  await page.keyboard.press('Meta+End').catch(() => {});

  await installPerfObserver(page);
  const cdp = await page.context().newCDPSession(page);

  await page.keyboard.type('warmup ', { delay: 5 });
  await page.waitForTimeout(150);

  await startProfiler(cdp, SAMPLE_INTERVAL_MICROS);
  const t0 = Date.now();
  const text = TYPED_BURST.repeat(REPEAT);
  await page.keyboard.type(text, { delay: 5 });
  await page.waitForTimeout(250);
  const wallMs = Date.now() - t0;
  const { profile } = await stopProfiler(cdp);

  const obs = await readPerfObserver(page);

  const stamp = `${Date.now()}-${gitSha()}`;
  const cpuprofile = path.join(OUT_DIR, `${stamp}.cpuprofile`);
  const jsonOut = path.join(OUT_DIR, `${stamp}.json`);
  const mdOut = path.join(OUT_DIR, `${stamp}.md`);

  await fs.writeFile(cpuprofile, JSON.stringify(profile));
  await fs.writeFile(jsonOut, JSON.stringify({ wallMs, typedChars: text.length, obs }, null, 2));
  await fs.writeFile(
    mdOut,
    summarize(profile, obs, wallMs, {
      typedChars: text.length,
      sampleIntervalMicros: SAMPLE_INTERVAL_MICROS,
    })
  );

  expect(profile.nodes.length, 'profile has no nodes').toBeGreaterThan(0);
  expect(text.length, 'should have typed at least 200 chars').toBeGreaterThanOrEqual(200);

  // eslint-disable-next-line no-console
  console.log(`\n[diagnostic] artifacts:\n  ${cpuprofile}\n  ${jsonOut}\n  ${mdOut}\n`);
});
