import { test, expect } from '../electron-perf-fixtures';
import type { Page } from '@playwright/test';
import { pngAttachment } from '../../helpers/test-attachments';

const IS_PACKAGED_SMOKE = Boolean(process.env.SMOKE_PACKAGED_PATH);

async function openSmokeGenome(tier2: {
  page: Page;
  openGenome: (name: 'ecoli') => Promise<void>;
}) {
  if (!IS_PACKAGED_SMOKE) {
    await tier2.openGenome('ecoli');
    return;
  }

  await expect(tier2.page.locator('[data-testid="files-button"]')).toBeVisible({
    timeout: 15000,
  });
  const ecoliFile = tier2.page
    .locator('[data-testid="file-tree-item"]')
    .filter({ hasText: 'ecoli.gb' })
    .first();
  await expect(ecoliFile).toBeVisible({ timeout: 15000 });
  await ecoliFile.dblclick();
  await expect(tier2.page.getByRole('tab', { name: /ecoli\.gb/ })).toBeVisible({
    timeout: 15000,
  });
  await expect(tier2.page.locator('[data-testid="sequence-loaded"]')).toBeVisible({
    timeout: 30000,
  });
}

test('health: Electron app mounts, renders, and is interactive @health', async ({ tier2 }) => {
  const consoleErrors: { text: string; location?: string }[] = [];
  const consoleAll: { level: string; text: string }[] = [];
  tier2.page.on('console', (msg) => {
    consoleAll.push({ level: msg.type(), text: msg.text() });
    if (msg.type() === 'error') {
      consoleErrors.push({ text: msg.text(), location: msg.location().url });
    }
  });
  tier2.page.on('pageerror', (err) => {
    consoleErrors.push({ text: err.message });
  });

  try {
    await openSmokeGenome(tier2);
  } catch (err) {
    // eslint-disable-next-line no-console
    console.log('[health] openGenome failed; dumping console state:');
    // eslint-disable-next-line no-console
    console.log(`[health] total console lines: ${consoleAll.length}`);
    for (const c of consoleAll.slice(-30)) {
      // eslint-disable-next-line no-console
      console.log(`[health] [${c.level}] ${c.text.slice(0, 300)}`);
    }
    throw err;
  }

  const rafOk = await tier2.page.evaluate(
    () =>
      new Promise<boolean>((resolve) => {
        const t = setTimeout(() => resolve(false), 2000);
        requestAnimationFrame(() => {
          clearTimeout(t);
          resolve(true);
        });
      })
  );
  expect(rafOk, 'requestAnimationFrame did not fire within 2s — the main thread is frozen').toBe(
    true
  );

  const paint = await tier2.page.evaluate(() => {
    const fcp = performance
      .getEntriesByType('paint')
      .find((e) => e.name === 'first-contentful-paint');
    return fcp ? fcp.startTime : 0;
  });
  expect(paint, 'first-contentful-paint never happened — renderer never painted').toBeGreaterThan(
    0
  );

  await tier2.wait(3000);

  await test
    .info()
    .attach('health-window', pngAttachment(await tier2.page.screenshot({ fullPage: false })));

  const loopErrors = consoleErrors.filter((e) => /maximum update depth/i.test(e.text));
  const crashErrors = consoleErrors.filter((e) =>
    /cannot read propert|is not a function|undefined is not|null is not/i.test(e.text)
  );

  // eslint-disable-next-line no-console
  console.log(
    `[health] console errors: ${consoleErrors.length} (loop: ${loopErrors.length}, crash: ${crashErrors.length})`
  );
  if (consoleErrors.length > 0) {
    // eslint-disable-next-line no-console
    console.log('[health] all errors:');
    for (const e of consoleErrors) {
      // eslint-disable-next-line no-console
      console.log(`  - ${e.text}${e.location ? ` @ ${e.location}` : ''}`);
    }
  }

  expect(
    loopErrors,
    `infinite render loop detected:\n${loopErrors.map((e) => '  ' + e.text).join('\n')}`
  ).toHaveLength(0);
  expect(
    crashErrors,
    `runtime crashes detected:\n${crashErrors.map((e) => '  ' + e.text).join('\n')}`
  ).toHaveLength(0);
});
