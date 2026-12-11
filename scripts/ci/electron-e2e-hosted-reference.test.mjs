import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { test } from 'node:test';

const require = createRequire(import.meta.url);
const {
  QUARANTINE,
  REFERENCE_IDS,
  checkQuarantine,
  parseSelection,
  plan,
  testTitle,
  verdict,
  verify,
} = require('./electron-e2e-hosted-reference.cjs');
const RUNNABLE = REFERENCE_IDS.filter((id) => !Object.hasOwn(QUARANTINE, id));

const SPEC = 'electron/hosted-reference-install.e2e.ts';

function report(specs) {
  return { suites: [{ specs }], errors: [] };
}

function spec(referenceId, statuses = ['passed']) {
  return {
    file: SPEC,
    title: testTitle(referenceId),
    tests: [{ results: statuses.map((status) => ({ status })) }],
  };
}

test('the plan runs GRCh38 alone and every reference not quarantined exactly once', () => {
  const shards = plan();
  assert.equal(shards[0].references, 'grch38');
  assert.ok(shards.slice(1).every(({ references }) => references.split(',').length <= 4));
  assert.deepEqual(
    shards.flatMap(({ references }) => references.split(',')),
    RUNNABLE
  );
  assert.deepEqual(
    shards.map(({ shard }) => shard),
    shards.map((_, index) => index + 1)
  );
});

test('a quarantined reference runs only when it is named', () => {
  assert.ok(Object.hasOwn(QUARANTINE, 'nibenKlab'));
  assert.ok(!RUNNABLE.includes('nibenKlab'));
  assert.deepEqual(plan('nibenKlab'), [{ shard: 1, references: 'nibenKlab' }]);
  assert.deepEqual(plan('grch38,nibenKlab'), [
    { shard: 1, references: 'grch38' },
    { shard: 2, references: 'nibenKlab' },
  ]);
});

test('a quarantine entry needs a roster reference, an owner, a reason and a date', () => {
  const entry = { owner: '@someone', since: '2026-12-11', reason: 'why' };
  assert.throws(() => checkQuarantine({ hg99: entry }), /not in the roster: hg99/);
  for (const field of ['owner', 'reason', 'since'])
    assert.throws(
      () => checkQuarantine({ ce11: { ...entry, [field]: ' ' } }),
      new RegExp(`ce11 needs a ${field}`)
    );
});

test('the verdict reports a quarantined reference as quarantined, never as passed', () => {
  const { reason } = QUARANTINE.nibenKlab;
  const passed = verdict([], ['sacCer3']);
  assert.equal(passed[0], 'Hosted-reference acceptance passed: sacCer3');
  assert.ok(passed.some((line) => line.startsWith(`Quarantined, not run: nibenKlab: ${reason}`)));
  assert.ok(!passed[0].includes('nibenKlab'));
  assert.deepEqual(verdict([], ['nibenKlab']), [
    'Hosted-reference acceptance passed: nibenKlab',
    'nibenKlab passed while quarantined: delete its quarantine entry',
  ]);
  assert.deepEqual(verdict(['x: failed'], ['nibenKlab']), [
    'Hosted-reference acceptance did not pass:',
    'x: failed',
  ]);
});

test('a selection must name known references in roster order', () => {
  assert.deepEqual(parseSelection(undefined), RUNNABLE);
  assert.deepEqual(parseSelection('nibenKlab'), ['nibenKlab']);
  assert.deepEqual(parseSelection('sacCer3,ce11'), ['sacCer3', 'ce11']);
  assert.throws(() => parseSelection('ce11,sacCer3'), /roster order/);
  assert.throws(() => parseSelection('sacCer3,sacCer3'), /repeats/);
  assert.throws(() => parseSelection('hg99'), /Unknown hosted reference: hg99/);
});

test('a shard passes only when each selected reference passed once', () => {
  assert.deepEqual(verify(report([spec('sacCer3'), spec('ce11')]), ['sacCer3', 'ce11']), []);
});

test('a skipped, failed, retried, missing or extra reference fails the shard', () => {
  assert.deepEqual(verify(report([spec('sacCer3', ['skipped'])]), ['sacCer3']), [
    `${testTitle('sacCer3')}: skipped`,
  ]);
  assert.deepEqual(verify(report([spec('sacCer3', ['failed', 'passed'])]), ['sacCer3']), [
    `${testTitle('sacCer3')}: failed, passed`,
  ]);
  assert.deepEqual(verify(report([]), ['sacCer3']), [`${testTitle('sacCer3')}: ran 0 times`]);
  assert.deepEqual(verify(report([spec('sacCer3'), spec('ce11')]), ['sacCer3']), [
    `${testTitle('ce11')}: not selected for this shard`,
  ]);
});
