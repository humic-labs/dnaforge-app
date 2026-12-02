import assert from 'node:assert/strict';
import { test } from 'vitest';
import { pileupTimingWaivedForTree, sourceCheckPileupBlockers } from './pileup-performance.mjs';

const passing = [
  'source',
  'journey',
  'viewport',
  'presentation',
  'annotation',
  'annotations',
  'loading',
  'js-cadence',
  'cache',
  'retained-heap',
].map((id) => ({ id, required: true, status: 'pass', failures: [] }));

function withCheck(id, status, required = true) {
  return {
    status: status === 'pass' ? 'pass' : status,
    checks: passing.map((check) =>
      check.id === id ? { ...check, status, required, failures: [`${id}:${status}`] } : check
    ),
  };
}

test('over-budget loading and cadence are reported without blocking the source check', () => {
  const result = {
    status: 'fail',
    checks: passing.map((check) =>
      check.id === 'loading' || check.id === 'js-cadence'
        ? { ...check, status: 'fail', failures: [`${check.id}:budget-exceeded`] }
        : check
    ),
  };
  assert.deepEqual(sourceCheckPileupBlockers(result), []);
});

test('functional and resource failures still block the source check', () => {
  for (const id of [
    'source',
    'journey',
    'viewport',
    'presentation',
    'annotations',
    'cache',
    'retained-heap',
  ])
    assert.deepEqual(sourceCheckPileupBlockers(withCheck(id, 'fail')), [id]);
});

test('unqualified timing measurements still block the source check', () => {
  assert.deepEqual(sourceCheckPileupBlockers(withCheck('loading', 'unqualified')), ['loading']);
  assert.deepEqual(sourceCheckPileupBlockers(withCheck('js-cadence', 'unqualified')), [
    'js-cadence',
  ]);
});

test('optional checks and a missing result are handled explicitly', () => {
  assert.deepEqual(
    sourceCheckPileupBlockers(withCheck('native-presentation', 'unqualified', false)),
    []
  );
  assert.deepEqual(sourceCheckPileupBlockers(null), ['result']);
  assert.deepEqual(sourceCheckPileupBlockers({ status: 'pass', checks: passing }), []);
});

test('the timing waiver applies only to the exact named tree', () => {
  const tree = 'a'.repeat(40);
  assert.equal(pileupTimingWaivedForTree(tree, tree), true);
  assert.equal(pileupTimingWaivedForTree(tree, 'b'.repeat(40)), false);
  assert.equal(pileupTimingWaivedForTree('', ''), false);
  assert.equal(pileupTimingWaivedForTree(undefined, tree), false);
  assert.equal(pileupTimingWaivedForTree('main', 'main'), false);
});
