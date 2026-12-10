// @electron-lane linux
import { test, expect } from '../electron-fixtures';
import { seedFixture, openPageTab } from './fixtures/seed';
import { installPerfObserver, readPerfObserver } from './helpers/perf-observer';
import { summarizePerfObserver } from './helpers/profile-summary';

const BURST = 'the quick brown fox jumps over the lazy dog ';
const REPEAT = 5;

const P99_BOUND_MS = 80;
const WORST_EVENT_BOUND_MS = 200;
const LONGTASK_DURING_TYPING_BOUND = 4;
const LONGTASK_CUMULATIVE_BOUND_MS = 400;

test('notebook typing input-to-paint stays under the measured bound', async ({ page }) => {
  const pageId = await seedFixture(page, 'notebook-large.json');
  await openPageTab(page, pageId);

  const editor = page.locator('.ProseMirror').first();
  await editor.click();
  await page.keyboard.press('Meta+End').catch(() => {});

  await installPerfObserver(page);

  await page.keyboard.type('warmup ', { delay: 5 });
  await page.waitForTimeout(150);

  const typingStart = await page.evaluate(() => performance.now());
  await page.keyboard.type(BURST.repeat(REPEAT), { delay: 5 });
  // perf: trailing paint settle so the sample includes the last key.
  await page.waitForTimeout(250);
  const typingEnd = await page.evaluate(() => performance.now());

  const obs = await readPerfObserver(page);
  const duringTyping = (entry: { startTime: number }) =>
    entry.startTime >= typingStart && entry.startTime <= typingEnd;
  const summary = summarizePerfObserver({ ...obs, events: obs.events.filter(duringTyping) });

  const typingLongtasks = obs.longtasks.filter(duringTyping);
  const typingLongtasksCumulative = typingLongtasks.reduce((acc, lt) => acc + lt.duration, 0);

  // eslint-disable-next-line no-console
  console.log(
    `[regression] events=${summary.eventCount} p50=${summary.eventP50.toFixed(1)}ms ` +
      `p95=${summary.eventP95.toFixed(1)}ms p99=${summary.eventP99.toFixed(1)}ms ` +
      `worst=${summary.worstEvent?.duration.toFixed(0)}ms ` +
      `longtasks_during_typing=${typingLongtasks.length} cumulative=${typingLongtasksCumulative.toFixed(0)}ms`
  );

  expect.soft(summary.eventP99, `input-to-paint p99 regressed`).toBeLessThanOrEqual(P99_BOUND_MS);
  expect
    .soft(summary.worstEvent?.duration ?? 0, `worst input event regressed`)
    .toBeLessThanOrEqual(WORST_EVENT_BOUND_MS);
  expect
    .soft(typingLongtasks.length, `too many long tasks during typing`)
    .toBeLessThanOrEqual(LONGTASK_DURING_TYPING_BOUND);
  expect
    .soft(typingLongtasksCumulative, `long-task cumulative blocking time during typing regressed`)
    .toBeLessThanOrEqual(LONGTASK_CUMULATIVE_BOUND_MS);
});
