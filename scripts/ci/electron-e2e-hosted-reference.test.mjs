import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { test } from 'node:test';

const require = createRequire(import.meta.url);
const { REFERENCE_IDS, parseSelection, plan, testTitle, verify } = require(
  './electron-e2e-hosted-reference.cjs'
);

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

test('the plan runs GRCh38 alone and every other reference exactly once', () => {
  const shards = plan();
  assert.equal(shards[0].references, 'grch38');
  assert.ok(shards.slice(1).every(({ references }) => references.split(',').length <= 4));
  assert.deepEqual(
    shards.flatMap(({ references }) => references.split(',')),
    [...REFERENCE_IDS]
  );
  assert.deepEqual(
    shards.map(({ shard }) => shard),
    shards.map((_, index) => index + 1)
  );
});

test('a selection must name known references in roster order', () => {
  assert.deepEqual(parseSelection(undefined), [...REFERENCE_IDS]);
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
