import { test, expect } from '../electron-perf-fixtures';
import { extractFrames } from '../frame-extractor';
import { hardwareFingerprint } from '../fingerprint';

test('smoke: Tier-2 pipeline captures frames on complete MG1655', async ({ tier2 }) => {
  const { cdpRenderer, webglRenderer } = await tier2.assertHardwareGpu();
  // eslint-disable-next-line no-console
  console.log(`[smoke] CDP renderer: "${cdpRenderer}"`);
  // eslint-disable-next-line no-console
  console.log(`[smoke] WebGL renderer: "${webglRenderer}"`);

  const mainAppData = await tier2.app.evaluate(async ({ app }) => app.getPath('userData'));
  // eslint-disable-next-line no-console
  console.log('[smoke] electron main userData path:', mainAppData);

  await tier2.openGenome('ecoli');

  const trace = tier2.newTrace();
  await trace.start();
  for (const t of [50, 200, 500]) {
    await tier2.page.evaluate((scrollTop) => {
      const el = document.querySelector<HTMLElement>('[data-testid="sequence-scroll-container"]');
      if (el) el.scrollTop = scrollTop;
    }, t);
    await tier2.wait(120);
  }
  const events = await trace.stop();
  expect(events.length, 'CDP should capture some trace events').toBeGreaterThan(0);

  const { frames, droppedFrames, unpaired } = extractFrames(events);
  // eslint-disable-next-line no-console
  console.log(`[smoke] frames=${frames.length}, dropped=${droppedFrames}, unpaired=${unpaired}`);

  await test.info().attach(`smoke-${hardwareFingerprint()}.trace.json`, {
    body: JSON.stringify({ traceEvents: events }, null, 0),
    contentType: 'application/json',
  });

  expect(frames.length, 'at least one paired frame').toBeGreaterThan(0);
});
