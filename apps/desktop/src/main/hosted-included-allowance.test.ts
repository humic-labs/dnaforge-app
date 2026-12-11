import { test } from 'vitest';
import assert from 'node:assert/strict';
import { readHostedIncludedAllowance } from './hosted-included-allowance';

const session = {
  accountId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1',
  desktopSessionId: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb1',
  accessToken: 'unit-only-token',
};
const observedAt = Date.parse('2026-10-31T23:59:00Z');
const observation = {
  status: 'observed',
  accountId: session.accountId,
  desktopSessionId: session.desktopSessionId,
  environment: 'production',
  unit: 'microusd',
  observedAt,
  periodStart: '2026-10-01',
  periodEnd: '2026-11-01',
  remainingIncludedMicros: 0,
};

function readAfterSessionCheck(value: typeof observation, elapsed: number) {
  let now = value.observedAt;
  let reads = 0;
  return readHostedIncludedAllowance({
    gateway: new URL('https://unit.invalid'),
    now: () => now,
    getSession: async () => {
      if (++reads === 2) now += elapsed;
      return session;
    },
    fetch: async () => Response.json(value),
  });
}

test('allowance must remain fresh after the final asynchronous session check', async () => {
  const value = { ...observation, observedAt: Date.parse('2026-10-25T12:00:00Z') };
  assert.deepEqual(await readAfterSessionCheck(value, 60_001), {
    status: 'unavailable',
    code: 'invalid_observation',
  });
});

test('a still-fresh allowance cannot outlive its monthly period during the session check', async () => {
  const value = { ...observation, observedAt: Date.parse('2026-10-31T23:59:59.999Z') };
  assert.deepEqual(await readAfterSessionCheck(value, 1), {
    status: 'unavailable',
    code: 'invalid_observation',
  });
});

test('a current zero allowance remains an observation at the freshness boundary', async () => {
  const value = { ...observation, observedAt: Date.parse('2026-10-25T12:00:00Z') };
  assert.deepEqual(await readAfterSessionCheck(value, 60_000), value);
});
