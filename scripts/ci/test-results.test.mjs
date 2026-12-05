import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { cargoTests, collect, jobTests, junitTests, summary } from './test-results.mjs';

const sha = 'a'.repeat(40);
const base = 'b'.repeat(40);
const vitest = (name, ...tests) => ({
  testResults: [
    {
      name,
      status: tests.some(([, status]) => status === 'failed') ? 'failed' : 'passed',
      message: '',
      assertionResults: tests.map(([title, status, ancestorTitles = []]) => ({
        ancestorTitles,
        title,
        status,
        duration: 1.6,
        failureMessages: status === 'failed' ? ['expected 1 to be 2'] : [],
      })),
    },
  ],
});

test('pytest results keep each case, its outcome and its decoded message', () => {
  const xml = `<testsuites><testsuite><testcase classname="tests.test_a" name="test_ok" time="0.029" /><testcase classname="tests.test_a" name="test_fail" time="0.5"><failure message="AssertionError: a &lt;b&gt; &amp; 'c'&#10;x">&gt; body</failure></testcase><testcase classname="tests.test_a" name="test_skip" time="0"><skipped type="pytest.skip" message="nope">x</skipped></testcase><testcase classname="tests.test_a" name="test_param[q&quot;z]" time="0" /><testcase classname="tests.test_a" name="test_setup" time="0"><error message="failed on setup">E</error></testcase></testsuite></testsuites>`;
  assert.deepEqual(
    junitTests('python', xml).map(({ name, status, durationMs, message }) => [
      name,
      status,
      durationMs,
      message,
    ]),
    [
      ['test_ok', 'passed', 29, undefined],
      ['test_fail', 'failed', 500, "AssertionError: a <b> & 'c'\nx"],
      ['test_skip', 'skipped', 0, undefined],
      ['test_param[q"z]', 'passed', 0, undefined],
      ['test_setup', 'failed', 0, 'failed on setup'],
    ]
  );
});

test('Rust results name each test by its crate and test target', () => {
  const log = [
    '     Running unittests src/lib.rs (target/debug/build/dna-indexer/7b1a/out/dna_indexer-7b1ad4b4881130af)',
    'test tests::parses ... ok',
    'test tests::slow has been running for over 60 seconds',
    'test tests::slow ... FAILED',
    '     Running tests/cli_e2e.rs (target/debug/deps/cli_e2e-3e290b6f69180837)',
    'test refseq ... ignored, needs network',
    '   Doc-tests dna_indexer',
    'test src/lib.rs - parse (line 5) ... ok',
    'test result: ok. 1 passed; 0 failed',
  ].join('\n');
  assert.deepEqual(
    cargoTests(log).map(({ file, name, status }) => [file, name, status]),
    [
      ['dna-indexer/src/lib.rs', 'tests::parses', 'passed'],
      ['dna-indexer/src/lib.rs', 'tests::slow', 'failed'],
      ['cli_e2e/tests/cli_e2e.rs', 'refseq', 'skipped'],
      ['dna_indexer/doc', 'src/lib.rs - parse (line 5)', 'passed'],
    ]
  );
  assert.throws(() => cargoTests('test orphan ... ok'), /precedes its test binary/u);
});

test('finished jobs and their named steps are recorded; unfinished jobs are left out', () => {
  const jobs = [
    {
      name: 'Run the app from source on macOS',
      status: 'completed',
      conclusion: 'failure',
      steps: [
        { name: 'Set up job', conclusion: 'success' },
        { name: 'Check shared UI appearance', conclusion: 'success' },
        { name: 'Run the app from source and wait until it is up', conclusion: 'failure' },
        { name: 'Post Run actions/checkout@x', conclusion: 'success' },
        { name: 'Complete job', conclusion: 'success' },
      ],
    },
    { name: 'Native journey chat', status: 'completed', conclusion: 'cancelled', steps: [] },
    { name: 'Record test results', status: 'in_progress', conclusion: null, steps: [] },
  ];
  assert.deepEqual(
    jobTests(jobs).map(({ suite, name, status }) => [suite, name, status]),
    [
      ['job', '', 'failed'],
      ['step', 'Check shared UI appearance', 'passed'],
      ['step', 'Run the app from source and wait until it is up', 'failed'],
      ['job', '', 'missing'],
    ]
  );
});

test('one file records every suite of the run and marks discovered files that never reported', (t) => {
  const root = mkdtempSync(path.join(tmpdir(), 'test-results-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const reports = path.join(root, 'reports');
  const put = (file, value) => {
    mkdirSync(path.dirname(path.join(reports, file)), { recursive: true });
    writeFileSync(
      path.join(reports, file),
      typeof value === 'string' ? value : JSON.stringify(value)
    );
  };
  put('candidate/manifest.json', { sourceSha: sha, baseSha: base });
  put('desktop-inventory/inventory.json', {
    sourceSha: sha,
    files: ['src/a.test.ts', 'src/b.test.ts'],
  });
  const shard = {
    kind: 'desktop',
    sourceSha: sha,
    result: vitest(
      'src/a.test.ts',
      ['same', 'passed', ['group']],
      ['same', 'passed', ['group']],
      ['breaks', 'failed']
    ),
  };
  put('desktop-shard-1/report.json', shard);
  put('desktop-shard-1/report.json.vitest.json', shard.result);
  put(
    'test-results-packages/core/x/ci-test-results.json',
    vitest(path.join(root, 'packages/core/x/src/x.test.ts'), ['works', 'skipped'])
  );
  put(
    'test-results-sidecar/rust.log',
    '     Running unittests src/main.rs (target/debug/deps/dna_coverage-8bae6cb10cc0af31)\ntest reads ... ok\n'
  );
  put(
    'test-results-sidecar/python.xml',
    '<testcase classname="tests.test_b" name="test_b" time="0.001"/>'
  );
  const result = collect({
    reports,
    root,
    jobs: [{ name: 'Package unit tests', status: 'completed', conclusion: 'success', steps: [] }],
  });
  assert.equal(result.sourceSha, sha);
  assert.equal(result.baseSha, base);
  assert.deepEqual(
    result.tests.map(({ suite, file, name, status }) => [suite, file, name, status]),
    [
      ['desktop', 'apps/desktop/src/a.test.ts', '', 'failed'],
      ['desktop', 'apps/desktop/src/a.test.ts', 'group > same', 'passed'],
      ['desktop', 'apps/desktop/src/a.test.ts', 'group > same #2', 'passed'],
      ['desktop', 'apps/desktop/src/a.test.ts', 'breaks', 'failed'],
      ['desktop', 'apps/desktop/src/b.test.ts', '', 'missing'],
      ['packages', 'packages/core/x/src/x.test.ts', '', 'passed'],
      ['packages', 'packages/core/x/src/x.test.ts', 'works', 'skipped'],
      ['rust', 'dna_coverage/src/main.rs', 'reads', 'passed'],
      ['python', 'tests.test_b', 'test_b', 'passed'],
      ['job', 'Package unit tests', '', 'passed'],
    ]
  );
  assert.equal(result.tests[3].message, 'expected 1 to be 2');
  assert.equal(result.tests[1].message, undefined);
  assert.deepEqual(result.counts, { passed: 6, failed: 2, skipped: 1, missing: 1 });
  assert.match(summary(result), /missing: desktop apps\/desktop\/src\/b\.test\.ts/u);

  put('desktop-shard-1/report.json', { ...shard, sourceSha: base });
  assert.throws(() => collect({ reports, root, jobs: [] }), /another source/u);
});
