import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';
import { gunzipSync } from 'node:zlib';
import { test, type ElectronApplication, type Page } from '@playwright/test';
import {
  parseChromiumPresentationTrace,
  summarizeChromiumDisplayClockTrace,
} from '../../../apps/desktop/scripts/lib/chromium-presentation-trace.mjs';
import { classifyChromiumSurfaceFrameBudget } from '../../../apps/desktop/scripts/lib/chromium-surface-frame-budget.mjs';
import { finishChromiumTrace } from '../../../apps/desktop/scripts/lib/pileup-native-trace.mjs';
import { withNativeWindowRecording } from '../fixtures/record-native-window';
import { attributeSequenceDrops } from './sequence-surface-drops.mjs';

export async function measureSequenceMotion(
  page: Page,
  gesture: () => Promise<unknown>,
  durationMs: number,
  app: ElectronApplication
) {
  if (!Number.isFinite(durationMs) || durationMs <= 0) throw new Error('Invalid gesture duration.');
  const id = randomUUID();
  const rendererMarker = `sequence-renderer-${id}`;
  const boundaries = {
    measurementStartSyncId: `sequence-start-${id}`,
    measurementEndSyncId: `sequence-end-${id}`,
  };
  const cdp = await page.context().newCDPSession(page);
  const traceName = `sequence-motion-${id}.trace.json.gz`;
  try {
    await cdp.send('Tracing.start', {
      traceConfig: {
        recordMode: 'recordUntilFull',
        traceBufferSizeInKb: 262144,
        includedCategories: [
          'cc',
          'benchmark',
          'gpu',
          'viz',
          'input',
          'latencyInfo',
          'blink.user_timing',
          'disabled-by-default-devtools.timeline.frame',
          'disabled-by-default-display.framedisplayed',
          'toplevel',
        ],
      },
      transferMode: 'ReturnAsStream',
      streamFormat: 'json',
    });
    const rawPath = test.info().outputPath(traceName);
    let capture;
    let elapsedMs;
    try {
      await page.evaluate((name) => {
        performance.mark(name);
        performance.clearMarks(name);
      }, rendererMarker);
      elapsedMs = await withNativeWindowRecording(app, page, `sequence-motion-${id}`, async () => {
        await cdp.send('Tracing.recordClockSyncMarker', {
          syncId: boundaries.measurementStartSyncId,
        });
        const start = performance.now();
        await gesture();
        const elapsed = performance.now() - start;
        await cdp.send('Tracing.recordClockSyncMarker', {
          syncId: boundaries.measurementEndSyncId,
        });
        return elapsed;
      });
      await delay(50);
    } finally {
      capture = await finishChromiumTrace(cdp, rawPath);
      await test.info().attach(traceName, {
        path: rawPath,
        contentType: 'application/gzip',
      });
    }

    const trace = {
      ...JSON.parse(gunzipSync(await readFile(rawPath)).toString('utf8')),
      dataLossOccurred: capture.dataLossOccurred,
    };
    const markers = trace.traceEvents.filter(
      (event: { name: string; pid: number }) =>
        event.name === rendererMarker && Number.isSafeInteger(event.pid)
    );
    if (markers.length !== 1)
      throw new Error(`Expected one renderer marker, found ${markers.length}.`);
    const surface = parseChromiumPresentationTrace(trace, {
      ...boundaries,
      targetPid: markers[0].pid,
    });
    const displayClock = summarizeChromiumDisplayClockTrace(trace, boundaries);
    const score = classifyChromiumSurfaceFrameBudget(surface, {
      requestedMeasurementDurationMs: durationMs,
      budgetMs: 16.7,
    });
    const dropAttribution = attributeSequenceDrops(surface, score, trace);
    const result = {
      measurementDurationSufficient: elapsedMs / durationMs >= 0.95,
      score,
      dropAttribution,
      displayClock,
      rawTraceAttachment: traceName,
    };
    await test.info().attach(`sequence-motion-${id}.json`, {
      body: Buffer.from(
        JSON.stringify({
          ...result,
          capture,
          elapsedMs,
          durationMs,
          boundaries,
          target: surface.target,
        })
      ),
      contentType: 'application/json',
    });
    return result;
  } finally {
    await cdp.detach();
  }
}
