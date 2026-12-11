import assert from 'node:assert/strict';
import test from 'node:test';
import { latestShardDirectories } from './electron-e2e-report.mjs';

test('a selective rerun contributes its newest blob and keeps other shards', () => {
  const unchanged = [
    'electron-e2e-Linux-2-attempt-1',
    'browser-e2e-1-attempt-1',
    'electron-e2e-hosted-1-attempt-1',
  ];
  const latest = 'electron-e2e-macOS-1-attempt-10';
  const inputs = ['electron-e2e-report', latest, ...unchanged, 'electron-e2e-macOS-1-attempt-2'];
  for (const directories of [inputs, [...inputs].reverse()]) {
    assert.deepEqual(latestShardDirectories(directories).sort(), [...unchanged, latest].sort());
  }
});
