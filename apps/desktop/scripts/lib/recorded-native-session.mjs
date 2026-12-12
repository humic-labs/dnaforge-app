import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { chromium } from 'playwright';
import { finalizeJourneyRecording } from './native-journey-recording.mjs';

export function prepareRecordedSession({ phased = false, ...details }) {
  const options = { out: { type: 'string' } };
  if (phased) options.phase = { type: 'string', default: 'transitions' };
  const { values } = parseArgs({ options });
  assert.ok(values.out, 'Use --out with an absolute durable evidence directory');
  if (phased) assert.ok(['transitions', 'restored'].includes(values.phase));
  const out = resolve(values.out);
  const stage = phased ? join(out, values.phase) : out;
  mkdirSync(join(stage, 'frames'), { recursive: true });
  const root = resolve(
    process.env.DNAFORGE_VERIFY_ROOT ??
      resolve(dirname(fileURLToPath(import.meta.url)), '../../../..')
  );
  const receipt = {
    ...details,
    ...(phased ? { phase: values.phase } : {}),
    sourceCommit: execFileSync('git', ['rev-parse', 'HEAD'], {
      cwd: root,
      encoding: 'utf8',
    }).trim(),
    startedAt: new Date().toISOString(),
    steps: [],
    pageErrors: [],
    frames: [],
  };
  return { appDir: join(root, 'apps/desktop'), out, root, stage, receipt };
}

export async function runRecordedSession(
  { appDir, directory, receipt, onGuardStatus, beforeStop, video, failureKey = 'error' },
  drive
) {
  let browser;
  let page;
  let cdp;
  try {
    const status = execFileSync(
      process.execPath,
      ['scripts/dev-single-instance-guard.cjs', '--status'],
      { cwd: appDir, encoding: 'utf8', timeout: 15000 }
    );
    onGuardStatus?.(status);
    assert.match(status, /^ELECTRON_DEV_(?:HEALTHY|ATTACHED)$/mu);
    const renderer = status.match(/Desktop renderer:\s*(http:\/\/[^\s]+)/u)?.[1];
    const endpoint = status.match(/DevTools\/CDP:\s*(http:\/\/127\.0\.0\.1:\d+)/u)?.[1];
    assert.ok(renderer && endpoint);
    browser = await chromium.connectOverCDP(endpoint);
    page = browser
      .contexts()
      .flatMap((c) => c.pages())
      .find((p) => new URL(p.url()).origin === new URL(renderer).origin);
    assert.ok(page);
    receipt.renderer = renderer;
    if (receipt.pageErrors) page.on('pageerror', (error) => receipt.pageErrors.push(error.message));
    async function startRecording() {
      cdp = await page.context().newCDPSession(page);
      cdp.on('Page.screencastFrame', (frame) => {
        const file = `frames/${String(receipt.frames.length).padStart(6, '0')}.jpg`;
        writeFileSync(join(directory, file), Buffer.from(frame.data, 'base64'));
        receipt.frames.push({ file, timestamp: frame.metadata.timestamp });
        void cdp.send('Page.screencastFrameAck', { sessionId: frame.sessionId }).catch(() => {});
      });
      await cdp.send('Page.startScreencast', { format: 'jpeg', quality: 85, everyNthFrame: 1 });
    }
    await drive(page, startRecording);
    receipt.status = 'passed';
  } catch (error) {
    receipt.status = 'failed';
    receipt[failureKey] = error.stack ?? String(error);
    process.exitCode = 1;
  } finally {
    if (page && beforeStop) await beforeStop(page);
    if (cdp) await cdp.send('Page.stopScreencast').catch(() => {});
    try {
      finalizeJourneyRecording(directory, receipt, { video });
      if (receipt.status !== 'passed') process.exitCode = 1;
      if (receipt.mediaError) console.error(receipt.mediaError);
    } finally {
      await browser?.close();
    }
  }
}
