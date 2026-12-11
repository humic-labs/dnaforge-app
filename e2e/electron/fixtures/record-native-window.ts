import { test, type ElectronApplication, type Page } from '@playwright/test';
import { execFile, spawn } from 'node:child_process';
import { once } from 'node:events';
import { join } from 'node:path';
import { promisify } from 'node:util';

export async function withNativeWindowRecording<T>(
  app: ElectronApplication,
  page: Page,
  label: string,
  run: () => Promise<T>
): Promise<T> {
  const info = test.info();
  const handle = await app.browserWindow(page);
  const source = await handle.evaluate((window) => window.getMediaSourceId());
  await handle.dispose();
  const id = /^window:(\d+):\d+$/.exec(source)?.[1];
  if (!id) throw new Error(`Unsupported Electron window capture source: ${source}`);

  const recorder = info.outputPath('record-native-window');
  const path = info.outputPath(`${label}.mov`);
  await promisify(execFile)('clang', [
    '-fobjc-arc',
    '-mmacosx-version-min=15.0',
    '-framework',
    'AppKit',
    '-framework',
    'AVFoundation',
    '-framework',
    'CoreGraphics',
    '-framework',
    'CoreMedia',
    '-framework',
    'Foundation',
    '-framework',
    'ScreenCaptureKit',
    join(__dirname, 'record-native-window.m'),
    '-o',
    recorder,
  ]);
  const child = spawn(recorder, [id, path], { stdio: 'pipe' });
  let diagnostic = '';
  child.stderr.setEncoding('utf8').on('data', (text) => {
    diagnostic += text;
  });
  const closed = once(child, 'close');
  const ended = closed.then(([code, signal]) => {
    if (code !== 0)
      throw new Error(`Window recording failed (${code ?? signal}): ${diagnostic.trim()}`);
  });
  const startup = AbortSignal.timeout(20_000);
  try {
    await Promise.race([
      once(child.stdout, 'data', { signal: startup }).then(([chunk]) => {
        if (String(chunk).trim() !== 'recording')
          throw new Error('Unexpected window recorder response.');
      }),
      ended.then(() => {
        throw new Error('Window recorder closed before starting.');
      }),
    ]);
    try {
      return await run();
    } finally {
      child.stdin.end();
      const timeout = setTimeout(() => child.kill('SIGKILL'), 20_000);
      try {
        await ended;
        await info.attach(label, { path, contentType: 'video/quicktime' });
      } finally {
        clearTimeout(timeout);
      }
    }
  } finally {
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
    await closed;
  }
}
