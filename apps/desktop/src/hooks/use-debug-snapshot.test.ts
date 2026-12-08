// @vitest-environment jsdom
import { act, renderHook } from '@testing-library/react';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, expect, it, vi } from 'vitest';
import { useDebugSnapshot } from './use-debug-snapshot';

let root: string;
vi.mock('../platform', () => ({
  platform: () => ({
    path: { appDataDir: async () => root },
    fs: {
      mkdir,
      readTextFile: (path: string) => readFile(path, 'utf8'),
      writeTextFile: writeFile,
    },
  }),
}));

const timestamp = '2026-02-03T01:02:03.456Z';
const state = { openFiles: ['notes.md'], activeTab: 'notes' };

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), 'desktop-debug-snapshot-'));
  await mkdir(join(root, 'logs'));
});
afterEach(() => {
  vi.useRealTimers();
});
afterAll(async () => rm(root, { recursive: true, force: true }));

async function capture(note?: string) {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date(timestamp));
  const onCapture = vi.fn();
  const onError = vi.fn();
  const { result, unmount } = renderHook(() =>
    useDebugSnapshot({ getAppState: () => state, onCapture, onError })
  );
  let saved: { filePath: string } | null = null;
  await act(async () => {
    saved = await result.current.capture(note);
  });
  expect(result.current.isCapturing).toBe(false);
  const lastPath = result.current.lastSnapshotPath;
  unmount();
  return { onCapture, onError, saved, lastPath };
}

it('saves the current state and the last ten complete service records without rewriting the log', async () => {
  const log = join(root, 'logs', 'service-calls.jsonl');
  const entries = Array.from({ length: 13 }, (_, index) => ({ request: { index }, custom: index }));
  const original = entries.map((entry) => JSON.stringify(entry)).join('\n\n') + '\n';
  await writeFile(log, original);
  const { saved, lastPath, onCapture, onError } = await capture('report');
  const filePath = join(root, 'snapshots', 'debug-2026-02-03T01-02-03.456Z.json');
  expect(saved).toEqual({ filePath });
  expect(lastPath).toBe(filePath);
  expect(onCapture).toHaveBeenCalledWith(saved);
  expect(onError).not.toHaveBeenCalled();
  expect(JSON.parse(await readFile(filePath, 'utf8'))).toEqual({
    metadata: { capturedAt: timestamp, version: '1.0', note: 'report' },
    serviceCalls: entries.slice(-10),
    appState: state,
  });
  expect(await readFile(log, 'utf8')).toBe(original);
});

const oneEntry = { service: 'files', durationMs: 7 };
it.each([
  { name: 'missing', content: null, expected: [] },
  { name: 'empty', content: '', expected: [] },
  { name: 'malformed', content: 'null\nbad', expected: [] },
  { name: 'short', content: JSON.stringify(oneEntry), expected: [oneEntry] },
])('can save with a $name service log', async ({ content, expected }) => {
  const log = join(root, 'logs', 'service-calls.jsonl');
  if (content === null) await rm(log, { force: true });
  else await writeFile(log, content);
  const { lastPath } = await capture();
  const data = JSON.parse(await readFile(lastPath!, 'utf8'));
  expect(data.serviceCalls).toEqual(expected);
  expect(data.metadata).toEqual({ capturedAt: timestamp, version: '1.0' });
});

it('reports a file write failure and leaves the last path unset', async () => {
  const folder = join(root, 'snapshots');
  await rm(folder, { recursive: true, force: true });
  await writeFile(folder, 'occupied');
  try {
    const { saved, lastPath, onCapture, onError } = await capture();
    expect(saved).toBeNull();
    expect(lastPath).toBeNull();
    expect(onCapture).not.toHaveBeenCalled();
    expect(onError.mock.calls[0][0]).toMatchObject({ code: 'ENOTDIR' });
  } finally {
    await rm(folder);
  }
});
