import assert from 'node:assert/strict';
import test from 'node:test';
import { policy, selectRequiredWork } from './merge-policy.mjs';
import {
  expectedFilesFromInventory,
  inspectDesktopReports,
  inspectNativeReports,
  partitionAffectedInventory,
  selectQualificationCoverage,
  selectStyleBase,
} from './qualification.mjs';

const journeys = ['workspace', 'track', 'genome', 'canvas', 'chat', 'palettes'];
const desktopShards = Array.from({ length: policy.desktop.shards }, (_, index) => index + 1);

function manifest() {
  return {
    sourceSha: '1'.repeat(40),
    sourceTree: '2'.repeat(40),
    controlSha: '3'.repeat(40),
    runId: '123456',
    attempt: 1,
    desktopShards: [...desktopShards],
  };
}

function desktopFixture() {
  const source = manifest();
  const expectedFiles = source.desktopShards.map(
    (shard) => `apps/desktop/src/feature-${shard}.test.ts`
  );
  const reports = source.desktopShards.map((shard) => {
    const name = expectedFiles[shard - 1];
    return {
      kind: 'desktop',
      ...source,
      shard,
      shards: source.desktopShards.length,
      expectedFiles: [name],
      result: {
        success: true,
        numTotalTestSuites: 1,
        numPassedTestSuites: 1,
        numFailedTestSuites: 0,
        numPendingTestSuites: 0,
        numRuntimeErrorTestSuites: 0,
        numTotalTests: 1,
        numPassedTests: 1,
        numFailedTests: 0,
        numPendingTests: 0,
        numTodoTests: 0,
        testResults: [
          {
            name,
            status: 'passed',
            message: '',
            assertionResults: [
              {
                ancestorTitles: ['document'],
                fullName: 'document persists a save',
                title: 'persists a save',
                status: 'passed',
                failureMessages: [],
              },
            ],
          },
        ],
      },
    };
  });
  return { manifest: source, reports, expectedFiles, skipBudget: {} };
}

function nativeFixture() {
  const source = manifest();
  return {
    manifest: source,
    journeys: [...journeys],
    reports: journeys.map((journey) => ({
      kind: 'native',
      ...source,
      journey,
      status: 'passed',
    })),
  };
}

function freeze(value) {
  if (value && typeof value === 'object') {
    Object.values(value).forEach(freeze);
    Object.freeze(value);
  }
  return value;
}

function addPendingTest(input, count = 1) {
  const report = input.reports[0];
  report.result.numTotalTests += count;
  report.result.numPendingTests += count;
  for (let index = 0; index < count; index += 1) {
    report.result.testResults[0].assertionResults.push({
      ancestorTitles: ['document'],
      fullName: `document requires native fixture ${index}`,
      title: `requires native fixture ${index}`,
      status: 'pending',
      failureMessages: [],
    });
  }
}

test('desktop qualification accepts a complete source-bound sharded run without mutating it', () => {
  const input = desktopFixture();
  const original = structuredClone(input);
  assert.doesNotThrow(() => inspectDesktopReports(freeze(input)));
  assert.deepEqual(input, original);
});

test('desktop qualification accepts reports in a different arrival order', () => {
  const input = desktopFixture();
  input.reports.reverse();
  assert.doesNotThrow(() => inspectDesktopReports(input));
});

test('desktop qualification preserves an explicit existing per-file skip allowance', () => {
  const input = desktopFixture();
  addPendingTest(input);
  input.skipBudget[input.expectedFiles[0]] = 1;
  assert.doesNotThrow(() => inspectDesktopReports(input));
});

const invalidReportIdentityCases = [
  [
    'different source commit',
    (input) => {
      input.reports[0].sourceSha = '4'.repeat(40);
    },
  ],
  [
    'different source tree',
    (input) => {
      input.reports[0].sourceTree = '4'.repeat(40);
    },
  ],
  [
    'different control revision',
    (input) => {
      input.reports[0].controlSha = '4'.repeat(40);
    },
  ],
  [
    'different run',
    (input) => {
      input.reports[0].runId = '123457';
    },
  ],
  [
    'different run attempt',
    (input) => {
      input.reports[0].attempt = 2;
    },
  ],
  [
    'missing source identity',
    (input) => {
      delete input.reports[0].sourceSha;
    },
  ],
];

const invalidDesktopCases = [
  ['missing shard', (input) => input.reports.pop()],
  ['duplicate shard', (input) => input.reports.push(structuredClone(input.reports[0]))],
  [
    'unexpected shard number',
    (input) => {
      input.reports[0].shard = input.manifest.desktopShards.length + 1;
    },
  ],
  [
    'wrong shard count',
    (input) => {
      input.reports[0].shards = input.manifest.desktopShards.length + 1;
    },
  ],
  ...invalidReportIdentityCases,
  [
    'wrong report kind',
    (input) => {
      input.reports[0].kind = 'native';
    },
  ],
  [
    'empty independent inventory',
    (input) => {
      input.expectedFiles = [];
    },
  ],
  [
    'duplicate independent inventory entry',
    (input) => {
      input.expectedFiles.push(input.expectedFiles[0]);
    },
  ],
  [
    'empty shard selection',
    (input) => {
      input.reports[0].expectedFiles = [];
    },
  ],
  [
    'duplicate shard selection entry',
    (input) => {
      input.reports[0].expectedFiles.push(input.expectedFiles[0]);
    },
  ],
  [
    'unreported selected file',
    (input) => {
      input.reports[0].result.testResults = [];
    },
  ],
  [
    'file missing from independent inventory',
    (input) => {
      input.expectedFiles.pop();
    },
  ],
  [
    'independent file omitted by all shards',
    (input) => {
      input.expectedFiles.push('apps/desktop/src/omitted.test.ts');
    },
  ],
  [
    'unselected result file',
    (input) => {
      input.reports[0].result.testResults[0].name = 'apps/desktop/src/unselected.test.ts';
    },
  ],
  [
    'file executed by two shards',
    (input) => {
      input.reports[1].expectedFiles = [...input.reports[0].expectedFiles];
      input.reports[1].result = structuredClone(input.reports[0].result);
    },
  ],
  [
    'absent test report',
    (input) => {
      delete input.reports[0].result;
    },
  ],
  [
    'failed test report',
    (input) => {
      input.reports[0].result.success = false;
    },
  ],
  [
    'failed test count despite claimed success',
    (input) => {
      input.reports[0].result.numFailedTests = 1;
    },
  ],
  [
    'runtime error despite claimed success',
    (input) => {
      input.reports[0].result.numRuntimeErrorTestSuites = 1;
    },
  ],
  [
    'failed suite despite claimed success',
    (input) => {
      input.reports[0].result.testResults[0].status = 'failed';
    },
  ],
  [
    'failed assertion despite claimed success',
    (input) => {
      input.reports[0].result.testResults[0].assertionResults[0].status = 'failed';
    },
  ],
  [
    'zero collected tests',
    (input) => {
      input.reports[0].result.numTotalTests = 0;
      input.reports[0].result.numPassedTests = 0;
      input.reports[0].result.testResults[0].assertionResults = [];
    },
  ],
  [
    'claimed tests without assertions',
    (input) => {
      input.reports[0].result.testResults[0].assertionResults = [];
    },
  ],
  [
    'unexpected pending test',
    (input) => {
      addPendingTest(input);
    },
  ],
  [
    'pending tests exceeding allowance',
    (input) => {
      addPendingTest(input, 2);
      input.skipBudget[input.expectedFiles[0]] = 1;
    },
  ],
  [
    'another file cannot donate its skip allowance',
    (input) => {
      addPendingTest(input);
      input.skipBudget[input.expectedFiles[1]] = 1;
    },
  ],
  [
    'malformed source identity',
    (input) => {
      input.manifest.sourceSha = 'not-a-commit';
    },
  ],
  [
    'duplicate manifest shard',
    (input) => {
      input.manifest.desktopShards[1] = 1;
    },
  ],
];

for (const [name, mutate] of invalidDesktopCases) {
  test(`desktop qualification rejects ${name}`, () => {
    const input = desktopFixture();
    mutate(input);
    assert.throws(() => inspectDesktopReports(input));
  });
}

test('native qualification accepts exactly the required six journeys without mutating them', () => {
  const input = nativeFixture();
  const original = structuredClone(input);
  assert.doesNotThrow(() => inspectNativeReports(freeze(input)));
  assert.deepEqual(input, original);
});

test('native qualification accepts journey reports in a different arrival order', () => {
  const input = nativeFixture();
  input.reports.reverse();
  assert.doesNotThrow(() => inspectNativeReports(input));
});

const invalidNativeCases = [
  ['missing journey', (input) => input.reports.pop()],
  ['duplicate journey', (input) => input.reports.push(structuredClone(input.reports[0]))],
  [
    'unexpected journey',
    (input) => {
      input.reports[0].journey = 'unselected';
    },
  ],
  [
    'empty required roster',
    (input) => {
      input.journeys = [];
    },
  ],
  ['duplicate required journey', (input) => input.journeys.push(input.journeys[0])],
  [
    'failed journey',
    (input) => {
      input.reports[0].status = 'failed';
    },
  ],
  [
    'skipped journey',
    (input) => {
      input.reports[0].status = 'skipped';
    },
  ],
  [
    'cancelled journey',
    (input) => {
      input.reports[0].status = 'cancelled';
    },
  ],
  [
    'pending journey',
    (input) => {
      input.reports[0].status = 'pending';
    },
  ],
  [
    'missing journey status',
    (input) => {
      delete input.reports[0].status;
    },
  ],
  [
    'wrong report kind',
    (input) => {
      input.reports[0].kind = 'desktop';
    },
  ],
  ...invalidReportIdentityCases,
];

for (const [name, mutate] of invalidNativeCases) {
  test(`native qualification rejects ${name}`, () => {
    const input = nativeFixture();
    mutate(input);
    assert.throws(() => inspectNativeReports(input));
  });
}

function inventoryFixture() {
  const source = manifest();
  const files = source.desktopShards.map((shard) => `src/feature-${shard}.test.ts`);
  const shards = Object.fromEntries(
    source.desktopShards.map((shard) => [String(shard), [files[shard - 1]]])
  );
  return {
    manifest: source,
    inventory: { ...source, kind: 'inventory', files, shards },
    shard: 3,
  };
}

test('inventory shard lookup returns exact persisted shard files without mutating input', () => {
  const input = inventoryFixture();
  const original = structuredClone(input);
  assert.deepEqual(expectedFilesFromInventory(freeze(input)), ['src/feature-3.test.ts']);
  assert.deepEqual(input, original);
});

test('inventory shard lookup returns null for legacy inventories without per-shard lists', () => {
  const input = inventoryFixture();
  delete input.inventory.shards;
  assert.equal(expectedFilesFromInventory(input), null);
});

const invalidInventoryShardCases = [
  [
    'wrong kind',
    (input) => {
      input.inventory.kind = 'desktop';
    },
  ],
  [
    'source commit mismatch',
    (input) => {
      input.inventory.sourceSha = '4'.repeat(40);
    },
  ],
  [
    'source tree mismatch',
    (input) => {
      input.inventory.sourceTree = '4'.repeat(40);
    },
  ],
  [
    'unknown requested shard',
    (input) => {
      input.shard = input.manifest.desktopShards.length + 1;
    },
  ],
  [
    'non-object shards map',
    (input) => {
      input.inventory.shards = [];
    },
  ],
  [
    'missing shard key',
    (input) => {
      delete input.inventory.shards[String(input.manifest.desktopShards.at(-1))];
    },
  ],
  [
    'extra shard key',
    (input) => {
      input.inventory.shards[String(input.manifest.desktopShards.length + 1)] = [
        'src/feature-1.test.ts',
      ];
    },
  ],
  [
    'empty shard partition',
    (input) => {
      input.inventory.shards['1'] = [];
    },
  ],
  [
    'duplicate file across shards',
    (input) => {
      input.inventory.shards['2'] = [...input.inventory.shards['1']];
    },
  ],
  [
    'undeclared shard file',
    (input) => {
      input.inventory.shards['1'] = ['src/unlisted.test.ts'];
    },
  ],
  [
    'omitted inventory file',
    (input) => {
      input.inventory.files.push('src/omitted.test.ts');
    },
  ],
];

for (const [name, mutate] of invalidInventoryShardCases) {
  test(`inventory shard lookup rejects ${name}`, () => {
    const input = inventoryFixture();
    mutate(input);
    assert.throws(() => expectedFilesFromInventory(input));
  });
}

test('push to dev selects Linux-only qualification without macOS native journeys or run-from-source', () => {
  const codeCoverage = selectQualificationCoverage({
    eventName: 'push',
    ref: `refs/heads/${policy.repository.defaultBranch}`,
    changed: ['apps/desktop/src/App.tsx'],
    policy,
    selectRequiredWork,
  });
  assert.equal(codeCoverage.kind, 'code');
  assert.equal(codeCoverage.nativeRequired, false);
  assert.equal(codeCoverage.runFromSourceRequired, false);
  assert.deepEqual(codeCoverage.journeys, []);
  assert.equal(codeCoverage.nativeReason, 'dev-push-linux-only');

  const docsCoverage = selectQualificationCoverage({
    eventName: 'push',
    ref: `refs/heads/${policy.repository.defaultBranch}`,
    changed: ['docs/ci/merge-policy.md'],
    policy,
    selectRequiredWork,
  });
  assert.equal(docsCoverage.kind, 'documentation');
  assert.equal(docsCoverage.nativeRequired, false);
  assert.equal(docsCoverage.runFromSourceRequired, false);
  assert.deepEqual(docsCoverage.journeys, []);
  assert.equal(docsCoverage.nativeReason, 'dev-push-linux-only');

  const emptyCoverage = selectQualificationCoverage({
    eventName: 'push',
    ref: `refs/heads/${policy.repository.defaultBranch}`,
    changed: [],
    policy,
    selectRequiredWork,
  });
  assert.equal(emptyCoverage.nativeRequired, false);
  assert.equal(emptyCoverage.runFromSourceRequired, false);
  assert.deepEqual(emptyCoverage.journeys, []);
  assert.equal(emptyCoverage.nativeReason, 'dev-push-linux-only');
});

for (const eventName of ['schedule', 'workflow_dispatch']) {
  test(`${eventName} forces native journeys and run-from-source even on documentation-only commits`, () => {
    for (const changed of [['README.md'], ['docs/ci/merge-policy.md'], []]) {
      const coverage = selectQualificationCoverage({
        eventName,
        ref: `refs/heads/${policy.repository.defaultBranch}`,
        changed,
        policy,
        selectRequiredWork,
      });
      assert.equal(coverage.nativeRequired, true);
      assert.equal(coverage.runFromSourceRequired, true);
      assert.deepEqual(coverage.journeys, policy.native.journeys);
    }
  });
}

for (const [eventName, ref] of [
  ['pull_request', 'refs/pull/267/merge'],
  ['push', 'refs/heads/staging'],
  ['push', 'refs/heads/prod'],
  ['push', 'refs/heads/main'],
  ['push', 'refs/heads/release/0.11'],
]) {
  test(`${eventName} on ${ref} preserves changed-path native selection and always requires run-from-source`, () => {
    const codeCoverage = selectQualificationCoverage({
      eventName,
      ref,
      changed: ['apps/desktop/src/App.tsx'],
      policy,
      selectRequiredWork,
    });
    assert.equal(codeCoverage.kind, 'code');
    assert.equal(codeCoverage.nativeRequired, true);
    assert.equal(codeCoverage.runFromSourceRequired, true);
    assert.deepEqual(codeCoverage.journeys, policy.native.journeys);

    const docsCoverage = selectQualificationCoverage({
      eventName,
      ref,
      changed: ['README.md', 'docs/ci/merge-policy.md'],
      policy,
      selectRequiredWork,
    });
    assert.equal(docsCoverage.kind, 'documentation');
    assert.equal(docsCoverage.nativeRequired, false);
    assert.equal(docsCoverage.runFromSourceRequired, true);
    assert.deepEqual(docsCoverage.journeys, []);
  });
}

test('style base on push to dev selects the last completed non-cancelled ancestor run', () => {
  const shaA = 'a'.repeat(40);
  const shaB = 'b'.repeat(40);
  const shaC = 'c'.repeat(40);
  const shaD = 'd'.repeat(40);
  const shaForce = 'e'.repeat(40);
  const ancestors = new Set([shaA, shaB, shaC]);

  assert.equal(
    selectStyleBase({
      eventName: 'push',
      ref: 'refs/heads/dev',
      defaultBranch: 'dev',
      sourceSha: shaD,
      baseSha: shaC,
      eventBefore: shaC,
      runId: '105',
      runs: [
        { id: 106, status: 'completed', conclusion: 'success', event: 'push', head_branch: 'dev', head_sha: shaB },
        { id: 105, status: 'in_progress', conclusion: null, event: 'push', head_branch: 'dev', head_sha: shaD },
        { id: 104, status: 'completed', conclusion: 'cancelled', event: 'push', head_branch: 'dev', head_sha: shaC },
        { id: 103, status: 'completed', conclusion: 'skipped', event: 'push', head_branch: 'dev', head_sha: shaC },
        { id: 102, status: 'in_progress', conclusion: null, event: 'push', head_branch: 'dev', head_sha: shaB },
        { id: 101, status: 'completed', conclusion: 'failure', event: 'push', head_branch: 'dev', head_sha: shaForce },
        { id: 100, status: 'completed', conclusion: 'success', event: 'push', head_branch: 'dev', head_sha: shaD },
        { id: 99, status: 'completed', conclusion: 'failure', event: 'push', head_branch: 'dev', head_sha: shaA },
      ],
      isAncestor: (candidate) => ancestors.has(candidate),
    }),
    shaA
  );

  assert.equal(
    selectStyleBase({
      eventName: 'push',
      ref: 'refs/heads/dev',
      defaultBranch: 'dev',
      sourceSha: shaD,
      baseSha: shaC,
      eventBefore: shaB,
      runId: '105',
      runs: [],
      isAncestor: (candidate) => ancestors.has(candidate),
    }),
    shaB
  );

  assert.equal(
    selectStyleBase({
      eventName: 'push',
      ref: 'refs/heads/dev',
      defaultBranch: 'dev',
      sourceSha: shaD,
      baseSha: shaC,
      eventBefore: shaForce,
      runId: '105',
      runs: [{ id: 101, status: 'completed', conclusion: 'success', event: 'push', head_branch: 'dev', head_sha: shaForce }],
      isAncestor: (candidate) => ancestors.has(candidate),
    }),
    shaC
  );

  assert.equal(
    selectStyleBase({
      eventName: 'push',
      ref: 'refs/heads/dev',
      defaultBranch: 'dev',
      sourceSha: shaD,
      baseSha: shaC,
      eventBefore: '0'.repeat(40),
      runId: '105',
      runs: [],
      isAncestor: (candidate) => ancestors.has(candidate),
    }),
    shaC
  );
});

test('style base preserves existing event.before and base behavior for non-dev events', () => {
  const shaA = 'a'.repeat(40);
  const shaB = 'b'.repeat(40);
  const shaC = 'c'.repeat(40);
  assert.equal(
    selectStyleBase({
      eventName: 'push',
      ref: 'refs/heads/staging',
      defaultBranch: 'dev',
      sourceSha: shaC,
      baseSha: shaB,
      eventBefore: shaA,
      runId: '200',
      runs: [{ id: 199, status: 'completed', conclusion: 'success', head_sha: shaB }],
    }),
    shaA
  );
  assert.equal(
    selectStyleBase({
      eventName: 'push',
      ref: 'refs/heads/prod',
      defaultBranch: 'dev',
      sourceSha: shaC,
      baseSha: shaB,
      eventBefore: '0'.repeat(40),
      runId: '200',
    }),
    shaB
  );
  for (const eventName of ['pull_request', 'merge_group', 'schedule', 'workflow_dispatch']) {
    assert.equal(
      selectStyleBase({
        eventName,
        ref: 'refs/heads/dev',
        defaultBranch: 'dev',
        sourceSha: shaC,
        baseSha: shaB,
        eventBefore: shaA,
        runId: '200',
      }),
      shaB
    );
  }
});

test('affected inventory partition validates discovered membership and distributes deterministically across shards', () => {
  const discoveredFiles = [
    'src/a.test.ts',
    'src/b.test.ts',
    'src/c.test.ts',
    'src/d.test.ts',
    'src/e.test.ts',
  ];
  const partitioned = partitionAffectedInventory({
    discoveredFiles,
    requestedFiles: ['src/d.test.ts', 'src/a.test.ts', 'src/c.test.ts'],
    desktopShards: [1, 2],
  });
  assert.deepEqual(partitioned, {
    selection: 'affected',
    files: ['src/a.test.ts', 'src/c.test.ts', 'src/d.test.ts'],
    shards: {
      1: ['src/a.test.ts', 'src/d.test.ts'],
      2: ['src/c.test.ts'],
    },
  });
  assert.throws(() =>
    partitionAffectedInventory({
      discoveredFiles,
      requestedFiles: ['src/missing.test.ts'],
      desktopShards: [1],
    })
  );
  assert.throws(() =>
    partitionAffectedInventory({
      discoveredFiles,
      requestedFiles: [],
      desktopShards: [1],
    })
  );
  assert.throws(() =>
    partitionAffectedInventory({
      discoveredFiles,
      requestedFiles: ['src/a.test.ts'],
      desktopShards: [1, 2],
    })
  );
});
