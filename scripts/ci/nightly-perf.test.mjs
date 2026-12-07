import assert from 'node:assert/strict';
import { mkdtempSync, rmdirSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  compare,
  median,
  medians,
  pileupSample,
  readPileupCadenceFailure,
} from './nightly-perf.mjs';

const result = (overrides = {}) => ({
  checks: [
    { id: 'journey', required: true, status: 'pass' },
    {
      id: 'loading',
      required: true,
      status: 'fail',
      metrics: {
        phases: [
          { label: 'cold-open-4000bp', elapsedMs: 5415, limitMs: 5000 },
          { label: 'zoom-26612bp', elapsedMs: 1083, limitMs: 1000 },
        ],
      },
    },
    { id: 'native-presentation', required: false, status: 'unqualified' },
    ...(overrides.extra ?? []),
  ],
});

test('a run over the old fixed limits still yields its timings', () => {
  assert.deepEqual(pileupSample(result()), {
    'pileup cold-open-4000bp': 5415,
    'pileup zoom-26612bp': 1083,
  });
});

test('a run whose journey did not complete yields no timings', () => {
  assert.equal(
    pileupSample(result({ extra: [{ id: 'viewport', required: true, status: 'fail' }] })),
    null
  );
  assert.equal(pileupSample({}), null);
});

test('only failed cadence phases carry the frame evidence from the matching source', (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), 'nightly-cadence-'));
  const file = path.join(dir, 'pileup-performance-journey.json');
  const sha = 'a'.repeat(40);
  const failed = { label: 'warm-0-26612bp-away', maxRafGapMs: 272, maxLongTaskMs: 0 };
  const passed = { label: 'warm-1-26612bp-away', maxRafGapMs: 20, maxLongTaskMs: 0 };
  const cadence = {
    rafIntervalsMs: [16, 272, 16],
    longAnimationFrames: { status: 'available', entries: [{ startMs: 20, durationMs: 272 }] },
  };
  const failures = [`${failed.label}:animation-gap-budget-exceeded`];
  const sample = result({
    extra: [{ id: 'js-cadence', status: 'fail', failures, metrics: { phases: [failed, passed] } }],
  });

  t.after(() => rmdirSync(dir));
  assert.deepEqual(readPileupCadenceFailure(sample, dir, sha), {
    failures,
    phases: [{ ...failed, cadence: null }],
  });
  writeFileSync(
    file,
    JSON.stringify({
      source: { commit: sha, runtimeCommit: sha, sourceModified: false, runtimeModified: false },
      phases: [
        { label: failed.label, cadence },
        { label: passed.label, cadence },
      ],
    })
  );
  try {
    assert.deepEqual(readPileupCadenceFailure(sample, dir, sha), {
      failures,
      phases: [{ ...failed, cadence }],
    });
    assert.equal(readPileupCadenceFailure(sample, dir, 'b'.repeat(40)).phases[0].cadence, null);
    assert.equal(readPileupCadenceFailure(result(), dir, sha), null);
  } finally {
    unlinkSync(file);
  }
});

test('medians ignore missing samples', () => {
  assert.equal(median([3, 1, 2]), 2);
  assert.equal(median([4, 1, 3, 2]), 2.5);
  assert.equal(median([]), null);
  assert.deepEqual(medians([{ a: 1, b: 9 }, { a: 3 }, { a: 2, b: 7 }]), { a: 2, b: 8 });
});

test('a metric fails only when both more than 25% and more than 50 ms slower', () => {
  const rows = compare(
    { relative: 120, absolute: 1100, both: 1300, faster: 900, fresh: 10 },
    { relative: 80, absolute: 1000, both: 1000, faster: 1000 }
  );
  assert.deepEqual(
    rows.map(({ metric, regressed }) => [metric, regressed]),
    [
      ['relative', false],
      ['absolute', false],
      ['both', true],
      ['faster', false],
      ['fresh', false],
    ]
  );
});
