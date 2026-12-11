import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { proposedRules, selectRequiredWork } from './merge-policy.mjs';

const repositoryName = 'humic-labs/dnaforge-app';
const route = `repos/${repositoryName}`;
const publisher = (check) => (check === 'Electron E2E' ? 5792306 : 15368);
const head = '1'.repeat(40);
const base = '2'.repeat(40);
const source = '3'.repeat(40);
const tree = '4'.repeat(40);
const mergedSha = '5'.repeat(40);
const cla = 'Every commit agrees to the CLA';
const preflightPath = '.github/workflows/pr-preflight.yml';
const broadPath = '.github/workflows/ci.yml';
const claPath = '.github/workflows/cla.yml';

function observedFixture(target) {
  const repository = { id: 1454956566, full_name: repositoryName };
  const development = target === 'dev';
  const names = development
    ? [cla, 'PR Preflight']
    : [cla, 'Promotion qualification', 'Electron E2E'];
  const paths = [development ? preflightPath : broadPath, claPath];
  const candidate = {
    number: 99,
    node_id: 'PR_example',
    state: 'open',
    draft: false,
    labels: [],
    auto_merge: null,
    head: { sha: head, repo: { id: repository.id } },
    base: { ref: target, sha: base, repo: { id: repository.id } },
  };
  const rules = [
    { type: 'deletion' },
    { type: 'non_fast_forward' },
    {
      type: 'pull_request',
      parameters: {
        required_approving_review_count: 0,
        require_code_owner_review: false,
        require_last_push_approval: false,
        require_extra_approval_for_unattributed_changes: false,
        allowed_merge_methods: [development ? 'squash' : 'merge'],
      },
    },
    {
      type: 'required_status_checks',
      parameters: {
        strict_required_status_checks_policy: false,
        required_status_checks: names.map((context) => ({
          context,
          integration_id: publisher(context),
        })),
      },
    },
    ...(development
      ? [
          {
            type: 'merge_queue',
            parameters: { grouping_strategy: 'ALLGREEN', merge_method: 'SQUASH' },
          },
        ]
      : []),
  ];
  const runs = paths.map((path, index) => ({
    id: 10 + index,
    run_attempt: 2,
    event: 'pull_request',
    path,
    head_sha: head,
    workflow_url: `https://api.github.com/${route}/actions/workflows/${501 + index}`,
    check_suite_id: 20 + index,
    repository,
    status: 'completed',
    conclusion: 'success',
    html_url: `https://github.com/${repository.full_name}/actions/runs/${10 + index}`,
  }));
  const checks = names.map((name, index) => ({
    id: 30 + index,
    name,
    head_sha: head,
    check_suite: { id: name === cla ? 21 : name === 'Electron E2E' ? 22 : 20 },
    app: { id: publisher(name) },
    status: 'completed',
    conclusion: 'success',
    details_url: `https://github.com/${repository.full_name}/actions/runs/${name === cla ? 11 : 10}/job/${30 + index}`,
  }));
  const jobs = Object.fromEntries(
    runs.map((run) => [
      run.id,
      checks
        .filter((check) => check.check_suite.id === run.check_suite_id)
        .map((check) => ({
          name: check.name,
          check_run_url: `https://api.github.com/check-runs/${check.id}`,
          status: 'completed',
          conclusion: 'success',
        })),
    ])
  );
  const observation = {
    repository,
    rules,
    runs,
    checks,
    jobs,
    errors: [],
    changedPaths: ['apps/desktop/src/App.tsx'],
    sourceCommit: {
      sha: source,
      commit: { tree: { sha: tree } },
      parents: [{ sha: base }, { sha: head }],
    },
    ancestry: { base: 'identical', control: 'identical' },
    promotion: {
      sourceSha: head,
      sourceTree: tree,
      headTree: tree,
      upstreamSha: head,
      ancestry: 'identical',
    },
  };
  if (!development) {
    observation.qualification = qualificationReport(broadPath);
    const external = checks.find((check) => check.name === 'Electron E2E');
    bindElectronReceipt(external, candidate, repository);
  }
  return { candidate, observation };
}

function qualificationReport(workflow) {
  return {
    version: 1,
    status: 'passed',
    runId: '10',
    attempt: 2,
    sourceSha: source,
    sourceTree: tree,
    baseSha: base,
    controlSha: base,
    controlRef: `${repositoryName}/${workflow}@refs/heads/dev`,
    coverage: {
      kind: 'code',
      nativeRequired: true,
      journeys: ['workspace', 'track', 'genome', 'canvas', 'chat', 'palettes'],
    },
    desktop: { files: 5, passed: 20 },
  };
}

function bindElectronReceipt(external, candidate, repository) {
  const receipt = {
    schema: 'dnaforge.public-electron-qualification.v2',
    repository: repository.full_name,
    repositoryId: repository.id,
    pullRequest: candidate.number,
    target: candidate.base.ref,
    headSha: head,
    baseSha: base,
    mergeSha: source,
    treeSha: tree,
    proofSha256: 'c'.repeat(64),
    rosterSha256: 'a'.repeat(64),
    evidenceSha256: 'b'.repeat(64),
    status: 'passed',
    counts: { passed: 20, skipped: 0, flaky: 0, failedAttempts: 0, reports: 2 },
  };
  const text = JSON.stringify(receipt);
  external.output = { text };
  external.external_id = `${receipt.schema}:${createHash('sha256').update(text).digest('hex')}`;
  external.details_url = `https://github.com/humic-labs/dnaforge-app/commit/${head}/checks`;
}

function startPreflight(observation, retainPreviousRun) {
  const previous = observation.runs.find((run) => run.path === preflightPath);
  const fresh = {
    ...previous,
    id: previous.id + 100,
    check_suite_id: previous.check_suite_id + 100,
  };
  fresh.html_url = `https://github.com/${repositoryName}/actions/runs/${fresh.id}`;
  const earlierCheck = observation.checks.find((check) => check.name === 'PR Preflight');
  const check = {
    ...earlierCheck,
    id: earlierCheck.id + 100,
    check_suite: { id: fresh.check_suite_id },
  };
  check.details_url = `${fresh.html_url}/job/${check.id}`;
  if (!retainPreviousRun) {
    observation.runs = observation.runs.filter((run) => run !== previous);
    observation.checks = observation.checks.filter((item) => item !== earlierCheck);
  }
  observation.runs.push(fresh);
  observation.checks.push(check);
  observation.jobs[fresh.id] = [
    {
      ...observation.jobs[previous.id][0],
      check_run_url: `https://api.github.com/check-runs/${check.id}`,
    },
  ];
}

export function deliveryProvider({ candidate, observation }, { retainPreviousRun = false } = {}) {
  const target = candidate.base.ref;
  const calls = [],
    writes = [],
    artifactRuns = [];
  let queued = false,
    merged = false;
  const harness = { candidate, observation, calls, writes, artifactRuns, mergeAfterEnqueue: true };
  const api = (path, options = {}) => {
    calls.push({ path, ...options });
    if (path === 'graphql') {
      const query = options.body.query;
      if (query.startsWith('mutation')) writes.push({ path, ...options });
      if (query.includes('markPullRequestReadyForReview')) {
        candidate.draft = false;
        startPreflight(observation, retainPreviousRun);
        return {
          data: {
            markPullRequestReadyForReview: {
              pullRequest: { id: candidate.node_id, isDraft: false, headRefOid: head },
            },
          },
        };
      }
      if (query.includes('enqueuePullRequest')) {
        queued = true;
        return {
          data: { enqueuePullRequest: { mergeQueueEntry: { id: 'QUEUE_99', state: 'QUEUED' } } },
        };
      }
      if (queued && harness.mergeAfterEnqueue) merged = true;
      return {
        data: {
          repository: {
            pullRequest: {
              state: merged ? 'MERGED' : 'OPEN',
              headRefOid: head,
              merged,
              mergeCommit: merged ? { oid: mergedSha } : null,
              mergeQueueEntry: queued && !merged ? { id: 'QUEUE_99', state: 'QUEUED' } : null,
            },
          },
        },
      };
    }
    if (options.method === 'PUT') {
      assert.equal(path, `${route}/pulls/99/merge`);
      writes.push({ path, ...options });
      merged = true;
      return { merged: true, sha: mergedSha };
    }
    assert.equal(options.method ?? 'GET', 'GET');
    if (path === route) return observation.repository;
    if (path === `${route}/pulls/99`)
      return {
        ...structuredClone(candidate),
        ...(merged ? { merged: true, state: 'closed', merge_commit_sha: mergedSha } : {}),
      };
    if (path.startsWith(`${route}/branches/`))
      return { commit: { sha: merged ? mergedSha : candidate.base.sha } };
    if (path === `${route}/rules/branches/${target}`) return observation.rules;
    if (path.includes('/files?')) return observation.changedPaths.map((filename) => ({ filename }));
    if (path.includes('/actions/runs?'))
      return { workflow_runs: structuredClone(observation.runs) };
    if (path.includes('/check-runs?')) return { check_runs: observation.checks };
    const job = /\/runs\/(\d+)\/attempts\/2\/jobs\?/u.exec(path);
    if (job) return { jobs: observation.jobs[job[1]] };
    if (path.includes('/commits/')) {
      const sha = path.split('/').at(-1);
      return sha === observation.sourceCommit.sha
        ? observation.sourceCommit
        : { sha, commit: { tree: { sha: observation.promotion.sourceTree } } };
    }
    if (path.includes('/compare/'))
      return { status: 'identical', merge_base_commit: { sha: mergedSha } };
    throw new Error(`Unexpected request ${path}`);
  };
  return Object.assign(harness, {
    api,
    readArtifact: (run) => {
      assert.notEqual(target, 'dev', 'Development admission must not download broad qualification');
      artifactRuns.push(run.id);
      return { value: observation.qualification, artifact: { id: 99 } };
    },
  });
}

export function deliveryFixture(target = 'dev') {
  const fixture = observedFixture(target);
  fixture.candidate.head.ref = 'feature/example';
  fixture.candidate.expectedHead = head;
  if (target !== 'dev') fixture.candidate.expectedSource = head;
  return fixture;
}

export function qualifiedFixture(target = 'staging') {
  const fixture = observedFixture(target);
  fixture.observation.rules = proposedRules().repositories.find(
    (item) => item.target === target
  ).body.rules;
  fixture.observation.qualification ??= qualificationReport(preflightPath);
  fixture.observation.qualification.coverage = selectRequiredWork(fixture.observation.changedPaths);
  return fixture;
}
