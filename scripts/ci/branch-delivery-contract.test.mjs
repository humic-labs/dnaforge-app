import assert from 'node:assert/strict';
import { deliveryFixture, deliveryProvider } from './delivery-fixture.mjs';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import test from 'node:test';

const root =
  process.env.DNAFORGE_DELIVERY_SUBJECT_ROOT || fileURLToPath(new URL('../..', import.meta.url));
const subject = (name) => import(pathToFileURL(resolve(root, 'scripts/ci', name)).href);
const policyModule = await subject('merge-policy.mjs');
const delivery = await subject('deliver.mjs');
const preflight = await subject('preflight.mjs').catch((error) => {
  if (error.code === 'ERR_MODULE_NOT_FOUND') return {};
  throw error;
});
const head = '1'.repeat(40);
const base = '2'.repeat(40);
const source = '3'.repeat(40);
const tree = '4'.repeat(40);
const merged = '5'.repeat(40);
const cla = 'Every commit agrees to the CLA';
const preflightPath = '.github/workflows/pr-preflight.yml';
function assess(f) {
  return policyModule.assessQualification(f.candidate, f.observation);
}

function apiHarness() {
  return {
    ...deliveryProvider(deliveryFixture(), { retainPreviousRun: true }),
    expectedHead: head,
    localHead: head,
    localStatus: '',
    sleep: async () => {},
    now: () => 0,
    pollIntervalMs: 1,
    maxWaitMs: 10,
    maxRequests: 100,
  };
}

function requireFunction(module, name) {
  assert.equal(typeof module[name], 'function', `Missing public operation ${name}`);
  return module[name];
}

test('branch policy distinguishes development from both promotion boundaries', () => {
  assert.equal(policyModule.policy.repository.defaultBranch, 'dev');
  const branchPolicy = requireFunction(policyModule, 'branchPolicy');
  assert.deepEqual(branchPolicy('dev').requiredChecks, [cla, 'PR Preflight']);
  assert.equal(branchPolicy('dev').queue, true);
  for (const [target, upstream] of [
    ['staging', 'dev'],
    ['prod', 'staging'],
  ]) {
    assert.equal(branchPolicy(target).upstream, upstream);
    assert.equal(branchPolicy(target).queue, false);
    assert.deepEqual(branchPolicy(target).requiredChecks, [
      cla,
      'Promotion qualification',
      'Electron E2E',
    ]);
  }
  assert.throws(() => branchPolicy('stable'));
  assert.throws(() => branchPolicy('main'));
});

test('proposed rules require automated checks without any approving-review or bypass actor', () => {
  const proposal = policyModule.proposedRules();
  assert.deepEqual(proposal.repositories.map((r) => r.target).sort(), ['dev', 'prod', 'staging']);
  for (const { target, body } of proposal.repositories) {
    assert.deepEqual(body.bypass_actors, []);
    assert.deepEqual(body.conditions.ref_name.include, [`refs/heads/${target}`]);
    const pr = body.rules.find((r) => r.type === 'pull_request').parameters;
    assert.equal(pr.required_approving_review_count, 0);
    assert.equal(pr.require_code_owner_review, false);
    assert.equal(pr.require_last_push_approval, false);
    assert.equal(pr.require_extra_approval_for_unattributed_changes, false);
    assert.equal(
      body.rules.some((r) => r.type === 'merge_queue'),
      target === 'dev'
    );
  }
});

test('qualified development needs fast checks but no broad report or private tracker', () => {
  const f = deliveryFixture();
  assert.equal('qualification' in f.observation, false);
  assert.equal(assess(f).state, 'qualified');
});

for (const [name, mutate] of [
  ['missing fast check', (f) => f.observation.checks.pop()],
  [
    'skipped fast check',
    (f) => {
      f.observation.checks[1].conclusion = 'skipped';
    },
  ],
  [
    'wrong check publisher',
    (f) => {
      f.observation.checks[1].app.id = 1;
    },
  ],
  [
    'old attempt without current job',
    (f) => {
      const run = f.observation.runs.find((entry) => entry.path === preflightPath);
      f.observation.jobs[run.id] = [];
    },
  ],
  [
    'missing queue',
    (f) => {
      f.observation.rules = f.observation.rules.filter((r) => r.type !== 'merge_queue');
    },
  ],
  [
    'wrong branch',
    (f) => {
      f.candidate.base.ref = 'main';
    },
  ],
  [
    'explicit hold',
    (f) => {
      f.candidate.labels = [{ name: 'DO-NOT-MERGE' }];
    },
  ],
  [
    'stale head',
    (f) => {
      f.candidate.expectedHead = 'f'.repeat(40);
    },
  ],
  [
    'new failing run',
    (f) => {
      const run = f.observation.runs.find((entry) => entry.path === preflightPath);
      f.observation.runs.push({ ...run, id: 100, conclusion: 'failure' });
    },
  ],
]) {
  test(`development refuses ${name}`, () => {
    const f = deliveryFixture();
    mutate(f);
    assert.notEqual(assess(f).state, 'qualified');
  });
}

test('prepare preserves a draft without writing GitHub state', () => {
  const h = apiHarness();
  h.candidate.draft = true;
  const result = delivery.inspectPullRequest(99, h);
  assert.notEqual(result.decision.state, 'qualified');
  assert.equal(h.candidate.draft, true);
  assert.deepEqual(h.writes, []);
});

test('deliver is an ordinary CLI operation without a separate authorization flag', () => {
  const parsed = delivery.parseArguments(['deliver', '--pr', '99', '--expected-head', head]);
  assert.equal(parsed.command, 'deliver');
  assert.equal(parsed.options.expectedHead, head);
});

test('ordinary delivery readies the exact development PR, queues once and verifies its merge', async () => {
  const deliver = requireFunction(delivery, 'deliverPullRequest');
  const h = apiHarness();
  h.candidate.draft = true;
  const result = await deliver(99, h);
  assert.equal(result.delivery.state, 'merged');
  assert.equal(result.delivery.mergeCommit, merged);
  const mutations = h.writes.filter((w) => /mutation/u.test(w.body?.query ?? ''));
  assert.equal(mutations.length, 2);
  assert.match(mutations[0].body.query, /markPullRequestReadyForReview/u);
  assert.match(mutations[1].body.query, /enqueuePullRequest/u);
  assert.equal(mutations[1].body.variables.head, head);
  assert.doesNotMatch(JSON.stringify(mutations), /autoMerge|jump|bypass/u);
});

for (const [name, change] of [
  [
    'held development',
    (h) => {
      h.candidate.labels = [{ name: 'hold' }];
    },
  ],
  [
    'staging promotion',
    (h) => {
      h.candidate.base.ref = 'staging';
    },
  ],
  [
    'production promotion',
    (h) => {
      h.candidate.base.ref = 'prod';
    },
  ],
  [
    'stale local head',
    (h) => {
      h.localHead = 'a'.repeat(40);
    },
  ],
  [
    'dirty checkout',
    (h) => {
      h.localStatus = ' M source.ts';
    },
  ],
]) {
  test(`ordinary delivery cannot mutate ${name}`, async () => {
    const deliver = requireFunction(delivery, 'deliverPullRequest');
    const h = apiHarness();
    change(h);
    try {
      const result = await deliver(99, h);
      assert.notEqual(result.delivery?.state, 'merged');
    } catch (error) {
      assert.match(error.message, /hold|development|target|head|checkout|clean|staging|prod/iu);
    }
    assert.deepEqual(h.writes, []);
  });
}

for (const target of ['staging', 'prod']) {
  test(`${target} qualifies the exact upstream source with broad and Electron suite evidence`, () => {
    assert.equal(assess(deliveryFixture(target)).state, 'qualified');
  });
  for (const [name, mutate] of [
    [
      'only public native journeys',
      (f) => {
        f.observation.checks = f.observation.checks.filter((c) => c.name !== 'Electron E2E');
      },
    ],
    [
      'failed Electron check',
      (f) => {
        f.observation.checks.find((c) => c.name === 'Electron E2E').conclusion = 'failure';
      },
    ],
    [
      'skipped Electron check',
      (f) => {
        f.observation.checks.find((c) => c.name === 'Electron E2E').conclusion = 'skipped';
      },
    ],
    [
      'wrong Electron publisher',
      (f) => {
        f.observation.checks.find((c) => c.name === 'Electron E2E').app.id = 7;
      },
    ],
    [
      'Electron check for another head',
      (f) => {
        f.observation.checks.find((c) => c.name === 'Electron E2E').head_sha = 'a'.repeat(40);
      },
    ],
    [
      'Electron check from a different workflow',
      (f) => {
        f.observation.checks[2].check_suite.id = 21;
      },
    ],
    [
      'missing Electron workflow',
      (f) => {
        f.observation.runs.pop();
      },
    ],
    [
      'failed Electron workflow',
      (f) => {
        f.observation.runs[2].conclusion = 'failure';
      },
    ],
    [
      'Electron run for a different pull request',
      (f) => {
        f.observation.runs[2].pull_requests[0].number++;
      },
    ],
    [
      'Electron run against an earlier base',
      (f) => {
        f.observation.runs[2].pull_requests[0].base.sha = 'f'.repeat(40);
      },
    ],
    [
      'Electron result without macOS groups',
      (f) => {
        f.observation.jobs[12].pop();
      },
    ],
    [
      'skipped Linux shard',
      (f) => {
        f.observation.jobs[12][1].conclusion = 'skipped';
      },
    ],
    [
      'result from a prior Electron attempt',
      (f) => {
        f.observation.jobs[12].shift();
      },
    ],
    [
      'source outside upstream',
      (f) => {
        f.observation.promotion.ancestry = 'diverged';
      },
    ],
    [
      'changed candidate tree',
      (f) => {
        f.observation.promotion.headTree = 'a'.repeat(40);
      },
    ],
    [
      'changed tested tree',
      (f) => {
        f.observation.qualification.sourceTree = 'a'.repeat(40);
      },
    ],
    [
      'different requested source',
      (f) => {
        f.candidate.expectedSource = 'a'.repeat(40);
      },
    ],
  ]) {
    test(`${target} refuses ${name}`, () => {
      const f = deliveryFixture(target);
      mutate(f);
      assert.notEqual(assess(f).state, 'qualified');
    });
  }
}

const lanes = [
  [
    'pull_request',
    { pull_request: { base: { ref: 'dev' }, draft: true } },
    'refs/pull/99/merge',
    'draft',
  ],
  [
    'pull_request',
    { pull_request: { base: { ref: 'dev' }, draft: false } },
    'refs/pull/99/merge',
    'development',
  ],
  [
    'merge_group',
    { merge_group: { base_ref: 'refs/heads/dev' } },
    'refs/heads/gh-readonly-queue/dev/example',
    'development',
  ],
  [
    'pull_request',
    { pull_request: { base: { ref: 'staging' }, draft: false } },
    'refs/pull/99/merge',
    'qualification',
  ],
  [
    'pull_request',
    { pull_request: { base: { ref: 'prod' }, draft: false } },
    'refs/pull/99/merge',
    'qualification',
  ],
  ['push', {}, 'refs/heads/dev', 'qualification'],
  ['push', {}, 'refs/heads/staging', 'qualification'],
  ['push', {}, 'refs/heads/prod', 'qualification'],
  ['schedule', {}, 'refs/heads/dev', 'qualification'],
  ['workflow_dispatch', {}, 'refs/heads/dev', 'qualification'],
];
for (const [eventName, event, ref, expected] of lanes) {
  test(`${eventName} ${event.pull_request?.base.ref ?? ref} selects ${expected}`, () => {
    assert.equal(requireFunction(preflight, 'ciLane')(eventName, event, ref), expected);
  });
}
for (const [eventName, event, ref] of [
  ['pull_request', {}, 'refs/pull/99/merge'],
  ['merge_group', {}, 'refs/heads/gh-readonly-queue/dev/example'],
  ['push', {}, 'refs/heads/main'],
  ['workflow_dispatch', {}, 'refs/heads/unclassified'],
  ['unknown', {}, 'refs/heads/dev'],
]) {
  test(`refuses ambiguous CI lane ${eventName} ${ref}`, () => {
    const lane = requireFunction(preflight, 'ciLane');
    assert.throws(() => lane(eventName, event, ref));
  });
}

const projects = [
  {
    name: '@waypoint/desktop',
    path: 'apps/desktop',
    dependencies: ['@waypoint/core'],
    typecheck: true,
  },
  { name: '@waypoint/core', path: 'packages/core/example', dependencies: [], typecheck: true },
  { name: '@waypoint/other', path: 'packages/core/other', dependencies: [], typecheck: true },
];

test('affected type selection includes reverse dependents and desktop coverage', () => {
  const select = requireFunction(preflight, 'selectPreflightWork');
  const result = select(['packages/core/example/src/index.ts'], projects);
  assert.deepEqual([...result.typecheckProjects].sort(), ['@waypoint/core', '@waypoint/desktop']);
  assert.equal(result.desktopRequired, true);
});

test('unknown or global input changes conservatively select all type projects and desktop', () => {
  const select = requireFunction(preflight, 'selectPreflightWork');
  for (const path of ['pnpm-lock.yaml', 'unexpected/new-build-input']) {
    const result = select([path], projects);
    assert.deepEqual([...result.typecheckProjects].sort(), projects.map((p) => p.name).sort());
    assert.equal(result.desktopRequired, true);
  }
});

test('documentation and Python-only changes explicitly omit unrelated desktop checks', () => {
  const select = requireFunction(preflight, 'selectPreflightWork');
  for (const path of ['docs/example.md', 'apps/api/example.py']) {
    const result = select([path], projects);
    assert.equal(result.desktopRequired, false);
    assert.deepEqual(result.typecheckProjects, []);
  }
  assert.throws(() => select([], projects));
});

function preflightReports() {
  const identity = {
    sourceSha: source,
    sourceTree: tree,
    baseSha: base,
    controlSha: base,
    controlRef: 'humic-labs/dnaforge-app/.github/workflows/pr-preflight.yml@refs/heads/dev',
    runId: '10',
    attempt: 2,
  };
  const file = 'apps/desktop/src/example.test.ts';
  const manifest = {
    ...identity,
    desktopShards: ['1/1'],
    preflight: {
      draft: false,
      desktopRequired: true,
      typecheckProjects: ['@waypoint/desktop'],
    },
  };
  const needs = Object.fromEntries(
    ['plan', 'syntax', 'typecheck', 'desktop-discovery', 'desktop-tests', 'controls'].map(
      (name) => [name, { result: 'success' }]
    )
  );
  const reports = [
    { ...identity, kind: 'inventory', files: [file] },
    { ...identity, kind: 'syntax', status: 'passed', files: ['apps/desktop/src/example.ts'] },
    { ...identity, kind: 'typecheck', status: 'passed', projects: ['@waypoint/desktop'] },
    {
      ...identity,
      kind: 'desktop',
      shard: '1/1',
      shards: 1,
      expectedFiles: [file],
      result: {
        success: true,
        numFailedTests: 0,
        numFailedTestSuites: 0,
        numPassedTests: 1,
        numPendingTests: 0,
        numTodoTests: 0,
        numTotalTests: 1,
        testResults: [
          {
            name: file,
            status: 'passed',
            assertionResults: [{ status: 'passed', fullName: 'works' }],
          },
        ],
      },
    },
  ];
  return { manifest, needs, reports, expectedFiles: [file], skipBudget: {} };
}

test('preflight accepts complete actual reports for every selected boundary', () => {
  const result = requireFunction(preflight, 'assessPreflight')(preflightReports());
  assert.equal(result.status, 'passed');
  assert.equal(result.desktop.passed, 1);
});
for (const [name, mutate] of [
  [
    'missing desktop report',
    (f) => {
      f.reports = f.reports.filter((r) => r.kind !== 'desktop');
    },
  ],
  [
    'empty inventory',
    (f) => {
      f.reports.find((r) => r.kind === 'inventory').files = [];
      f.expectedFiles = [];
    },
  ],
  [
    'empty passed tests',
    (f) => {
      f.reports.find((r) => r.kind === 'desktop').result.numPassedTests = 0;
    },
  ],
  [
    'missing selected typecheck',
    (f) => {
      f.reports.find((r) => r.kind === 'typecheck').projects = [];
    },
  ],
  [
    'stale report source',
    (f) => {
      f.reports[0].sourceSha = head;
    },
  ],
  [
    'skipped required job',
    (f) => {
      f.needs['desktop-tests'].result = 'skipped';
    },
  ],
]) {
  test(`preflight refuses ${name}`, () => {
    const assessPreflight = requireFunction(preflight, 'assessPreflight');
    const f = preflightReports();
    mutate(f);
    assert.throws(() => assessPreflight(f));
  });
}

test('promotion qualification accepts coverage receipts with runFromSourceRequired enabled', () => {
  for (const target of ['staging', 'prod']) {
    const f = deliveryFixture(target);
    f.observation.qualification.coverage.runFromSourceRequired = true;
    assert.equal(assess(f).state, 'qualified');
  }
});

test('ci.yml coalesces queued dev pushes without cancelling in-progress runs and keeps per-SHA staging/prod concurrency', () => {
  const workflow = readFileSync(resolve(root, '.github/workflows/ci.yml'), 'utf8');
  const concurrency = workflow.match(/^concurrency:\s*\n((?:^ {2}.*(?:\n|$))+)/mu)?.[1];
  assert.ok(concurrency, 'Missing top-level concurrency configuration');
  const group = concurrency.match(/^ {2}group:\s*(.+)$/mu)?.[1]?.trim();
  const cancel = concurrency.match(/^ {2}cancel-in-progress:\s*(.+)$/mu)?.[1]?.trim();
  assert.equal(
    group,
    "ci-${{ github.workflow_ref }}-${{ github.event_name }}-${{ github.event_name == 'push' && github.ref != 'refs/heads/dev' && github.sha || github.ref }}"
  );
  assert.equal(cancel, "${{ github.event_name == 'pull_request' }}");

  const evaluateGroup = (eventName, ref, sha) =>
    `ci-wf-${eventName}-${eventName === 'push' && ref !== 'refs/heads/dev' ? sha : ref}`;
  assert.equal(
    evaluateGroup('push', 'refs/heads/dev', 'a'.repeat(40)),
    evaluateGroup('push', 'refs/heads/dev', 'b'.repeat(40))
  );
  assert.notEqual(
    evaluateGroup('push', 'refs/heads/staging', 'a'.repeat(40)),
    evaluateGroup('push', 'refs/heads/staging', 'b'.repeat(40))
  );
  assert.notEqual(
    evaluateGroup('push', 'refs/heads/prod', 'a'.repeat(40)),
    evaluateGroup('push', 'refs/heads/prod', 'b'.repeat(40))
  );
});

test('ci.yml schedules nightly qualification, gates macOS runners on plan outputs, wires style_base and retains main-result', () => {
  const workflow = readFileSync(resolve(root, '.github/workflows/ci.yml'), 'utf8');
  const jobBlock = (name) => {
    const match = workflow.match(
      new RegExp(`^ {2}${name}:\\s*\\n((?:(?:^ {4}.*|^\\s*$)(?:\\n|$))+)`, 'mu')
    );
    assert.ok(match, `Missing ${name} job`);
    return match[1];
  };

  assert.match(workflow, /^ {2}schedule:\s*\n {4}- cron: '17 8 \* \* \*'/mu);
  assert.match(workflow, /^ {2}workflow_dispatch: \{\}/mu);
  assert.match(workflow, /^permissions:\s*\n {2}contents: read\n/mu);

  const plan = jobBlock('plan');
  const planPerms = plan.match(/^ {4}permissions:\s*\n((?:^ {6}.*(?:\n|$))+)/mu)?.[1];
  assert.ok(planPerms, 'plan job must declare least-privilege permissions');
  assert.deepEqual(
    planPerms
      .trim()
      .split('\n')
      .map((line) => line.trim())
      .sort(),
    ['actions: read', 'contents: read']
  );
  assert.match(plan, /^ {6}run_from_source: \$\{\{ steps\.plan\.outputs\.run_from_source \}\}/mu);
  assert.match(plan, /^ {6}style_base: \$\{\{ steps\.plan\.outputs\.style_base \}\}/mu);
  assert.match(plan, /^ {10}GH_TOKEN: \$\{\{ github\.token \}\}/mu);

  const helpersMacos = jobBlock('helpers-macos');
  assert.match(helpersMacos, /^ {4}needs:\s*\n {6}- plan$/mu);
  assert.match(
    helpersMacos,
    /^ {4}if: needs\.plan\.outputs\.native == 'true' \|\| needs\.plan\.outputs\.run_from_source == 'true'$/mu
  );

  const runFromSource = jobBlock('run-from-source');
  assert.match(runFromSource, /^ {4}needs:\s*\n {6}- plan\s*\n {6}- helpers-macos$/mu);
  assert.match(runFromSource, /^ {4}if: needs\.plan\.outputs\.run_from_source == 'true'$/mu);

  const desktopBuild = jobBlock('desktop-build');
  assert.match(desktopBuild, /STYLING_BASE_SHA: \$\{\{ needs\.plan\.outputs\.style_base \|\|/u);

  const mainResult = jobBlock('main-result');
  assert.match(mainResult, /name: Retain integration failure ownership/u);
});

function workflowJob(workflow, name) {
  const jobsStart = workflow.search(/^jobs:\s*$/mu);
  assert.ok(jobsStart >= 0, 'Missing jobs section');
  const jobsSection = workflow.slice(jobsStart);
  const match = new RegExp(`^  ${name}:\\s*\\n((?:(?:^ {4}.*|^)\\n?)+)`, 'mu').exec(jobsSection);
  assert.ok(match, `Missing workflow job ${name}`);
  return match[1];
}

function yamlBlockList(job, key) {
  const match = new RegExp(`^    ${key}:\\s*\\n((?:^      - .*\\n?)+)`, 'mu').exec(job);
  assert.ok(match, `Missing ${key} list`);
  return match[1]
    .trim()
    .split('\n')
    .map((line) => line.replace(/^\s*-\s*/u, '').trim());
}

function yamlBlockMap(job, key) {
  const match = new RegExp(`^    ${key}:\\s*\\n((?:^      [^\\s:]+:.*\\n?)+)`, 'mu').exec(job);
  assert.ok(match, `Missing ${key} map`);
  return Object.fromEntries(
    match[1]
      .trim()
      .split('\n')
      .map((line) => {
        const index = line.indexOf(':');
        return [line.slice(0, index).trim(), line.slice(index + 1).trim()];
      })
  );
}

test('pr-preflight workflow exposes all plan outputs and wires path-scoped jobs and styling guard', () => {
  const workflow = readFileSync(resolve(root, preflightPath), 'utf8');

  const plan = workflowJob(workflow, 'plan');
  const outputs = yamlBlockMap(plan, 'outputs');
  const expectedOutputs = [
    'control',
    'controls',
    'desktop',
    'desktop_mode',
    'draft',
    'packages',
    'python',
    'rust',
    'shards',
  ];
  assert.deepEqual(Object.keys(outputs).sort(), expectedOutputs);
  for (const key of expectedOutputs) {
    assert.equal(outputs[key], `\${{ steps.plan.outputs.${key} }}`);
  }

  const helpers = workflowJob(workflow, 'helpers');
  assert.deepEqual(yamlBlockList(helpers, 'needs'), ['plan']);
  assert.match(
    helpers,
    /^ {4}if: needs\.plan\.outputs\.draft == 'false' && \(needs\.plan\.outputs\.desktop == 'true' \|\| needs\.plan\.outputs\.python == 'true'\)$/mu
  );
  assert.match(helpers, /^ {4}uses: \.\/\.github\/workflows\/rust-helpers\.yml$/mu);

  const typecheck = workflowJob(workflow, 'typecheck');
  assert.match(typecheck, /^ {4}if: needs\.plan\.outputs\.draft == 'false'$/mu);
  assert.match(
    typecheck,
    /STYLING_BASE_SHA: \$\{\{ github\.event\.merge_group\.base_sha \|\| github\.event\.pull_request\.base\.sha \}\}/u
  );
  assert.match(typecheck, /\[\[ "\$STYLING_BASE_SHA" =~ \^\[0-9a-f\]\{40\}\$ \]\]/u);
  assert.match(typecheck, /git fetch --no-tags origin "\$STYLING_BASE_SHA"/u);
  assert.match(typecheck, /node --test scripts\/guard-ui-styling\.test\.mjs/u);
  assert.match(typecheck, /node scripts\/guard-ui-styling\.mjs --base "\$STYLING_BASE_SHA"/u);

  const rustTests = workflowJob(workflow, 'rust-tests');
  assert.match(rustTests, /^ {4}name: Rust workspace tests$/mu);
  assert.deepEqual(yamlBlockList(rustTests, 'needs'), ['plan']);
  assert.match(
    rustTests,
    /^ {4}if: needs\.plan\.outputs\.draft == 'false' && needs\.plan\.outputs\.rust == 'true'$/mu
  );
  assert.match(rustTests, /Swatinem\/rust-cache@[a-f0-9]{40}/u);
  assert.match(
    rustTests,
    /shared-key: rust-workspace-test-\$\{\{ runner\.os \}\}-\$\{\{ runner\.arch \}\}/u
  );
  assert.match(rustTests, /cargo test --workspace --locked/u);

  const pythonTests = workflowJob(workflow, 'python-tests');
  assert.match(pythonTests, /^ {4}name: Python sidecar tests$/mu);
  assert.deepEqual(yamlBlockList(pythonTests, 'needs'), ['plan', 'helpers']);
  assert.match(
    pythonTests,
    /^ {4}if: needs\.plan\.outputs\.draft == 'false' && needs\.plan\.outputs\.python == 'true'$/mu
  );
  assert.match(pythonTests, /astral-sh\/setup-uv@[a-f0-9]{40}/u);
  assert.match(pythonTests, /enable-cache: true/u);
  assert.match(pythonTests, /cache-dependency-glob: apps\/api\/uv\.lock/u);
  assert.match(pythonTests, /cache-suffix: dev/u);
  assert.match(
    pythonTests,
    /node scripts\/ci-setup-secure-python\.mjs --version "\$\(cat apps\/api\/\.python-version\)" --arch "\$RUNNER_ARCH"/u
  );
  assert.match(pythonTests, /name: rust-helpers-\$\{\{ runner\.os \}\}/u);
  assert.match(pythonTests, /path: apps\/desktop\/resources\/helpers/u);
  assert.match(pythonTests, /DNA_INDEXER_PATH=/u);
  assert.match(pythonTests, /DNA_COVERAGE_PATH=/u);
  assert.match(pythonTests, /uv sync --frozen --extra dev --python "\$VIRTUAL_ENV\/bin\/python"/u);
  assert.match(pythonTests, /uv run --frozen pytest -n auto --dist loadscope -q/u);

  const preflightJob = workflowJob(workflow, 'preflight');
  assert.match(preflightJob, /^ {4}name: PR Preflight$/mu);
  assert.deepEqual(yamlBlockList(preflightJob, 'needs').sort(), [
    'controls',
    'desktop-discovery',
    'desktop-tests',
    'plan',
    'python-tests',
    'rust-tests',
    'syntax',
    'typecheck',
  ]);
});
