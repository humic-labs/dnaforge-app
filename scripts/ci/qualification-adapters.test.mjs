import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { policy } from './merge-policy.mjs';

const script =
  process.env.DNAFORGE_QUALIFICATION_SCRIPT ??
  fileURLToPath(new URL('./qualification.mjs', import.meta.url));
const journeys = ['workspace', 'track', 'genome', 'canvas', 'chat', 'palettes'];

function fixture(t) {
  const root = mkdtempSync(path.join(os.tmpdir(), 'dnaforge-qualification-adapter-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const env = {
    ...process.env,
    GIT_AUTHOR_NAME: 'Qualification fixture',
    GIT_AUTHOR_EMAIL: 'qualification@example.invalid',
    GIT_COMMITTER_NAME: 'Qualification fixture',
    GIT_COMMITTER_EMAIL: 'qualification@example.invalid',
  };
  const git = (...args) => {
    const result = spawnSync('git', args, { cwd: root, encoding: 'utf8', env });
    assert.equal(result.status, 0, result.stderr);
    return result.stdout.trim();
  };
  git('init', '--quiet');
  writeFileSync(path.join(root, 'document.txt'), 'before\n');
  git('add', 'document.txt');
  const baseTree = git('write-tree');
  const baseSha = git('commit-tree', baseTree, '-m', 'Baseline fixture');
  writeFileSync(path.join(root, 'document.txt'), 'after\n');
  git('add', 'document.txt');
  const sourceTree = git('write-tree');
  const sourceSha = git('commit-tree', sourceTree, '-p', baseSha, '-m', 'Candidate fixture');
  git('update-ref', 'HEAD', sourceSha);
  const manifest = {
    version: 1,
    sourceSha,
    sourceTree,
    baseSha,
    controlSha: '3'.repeat(40),
    workflowSha: '7'.repeat(40),
    runId: '123456',
    attempt: 2,
    desktopShards: Array.from({ length: policy.desktop.shards }, (_, index) => index + 1),
    coverage: { nativeRequired: true, journeys: [...journeys] },
  };
  const manifestFile = path.join(root, 'manifest.json');
  writeFileSync(manifestFile, JSON.stringify(manifest));
  return { root, manifest, manifestFile, baseTree };
}

test('a release branch push plans under its own workflow revision only', (t) => {
  const f = fixture(t);
  const event = path.join(f.root, 'event.json');
  writeFileSync(event, '{}');
  const control = spawnSync('git', ['rev-parse', 'HEAD'], {
    cwd: path.dirname(script),
    encoding: 'utf8',
  }).stdout.trim();
  const workflowRef = 'humic-labs/dnaforge-app/.github/workflows/ci.yml@refs/heads/release/0.11';
  const plan = (workflowSha) =>
    spawnSync(process.execPath, [script, 'plan', '--root', f.root, '--out', f.manifestFile], {
      encoding: 'utf8',
      env: {
        ...process.env,
        CI_OWN_CONTROL: 'true',
        GITHUB_EVENT_NAME: 'push',
        GITHUB_EVENT_PATH: event,
        GITHUB_REF: 'refs/heads/release/0.11',
        GITHUB_SHA: f.manifest.sourceSha,
        GITHUB_WORKFLOW_SHA: workflowSha,
        GITHUB_WORKFLOW_REF: workflowRef,
        GITHUB_RUN_ID: '123456',
        GITHUB_RUN_ATTEMPT: '1',
        GITHUB_OUTPUT: '',
      },
    });
  assert.match(plan('7'.repeat(40)).stderr, /Own control differs from the workflow revision/u);
  const result = plan(control);
  assert.equal(result.status, 0, result.stderr);
  const planned = JSON.parse(readFileSync(f.manifestFile, 'utf8'));
  assert.equal(planned.lane, 'qualification');
  assert.equal(planned.controlSha, control);
  assert.equal(planned.controlRef, workflowRef);
});

function rawReceipt(f, command) {
  return {
    version: 1,
    kind: 'native',
    journey: 'workspace',
    sourceSha: command === 'bind-baseline' ? f.manifest.baseSha : f.manifest.sourceSha,
    sourceTree: command === 'bind-baseline' ? f.baseTree : f.manifest.sourceTree,
    controlSha: f.manifest.controlSha,
    workflowSha: f.manifest.workflowSha,
    runId: f.manifest.runId,
    runAttempt: String(f.manifest.attempt),
    status: 'passed',
  };
}

function invokeBinding(f, command, receipt) {
  const input = path.join(f.root, 'raw-receipt.json');
  const output = path.join(f.root, 'bound-receipt.json');
  const original = JSON.stringify(receipt);
  writeFileSync(input, original);
  const result = spawnSync(
    process.execPath,
    [
      script,
      command,
      '--root',
      f.root,
      '--manifest',
      f.manifestFile,
      '--receipt',
      input,
      '--out',
      output,
    ],
    { encoding: 'utf8' }
  );
  assert.equal(readFileSync(input, 'utf8'), original, 'Binding rewrote original evidence');
  return { ...result, output };
}

for (const command of ['bind-native', 'bind-baseline']) {
  test(`${command} preserves matching source and producer identities`, (t) => {
    const f = fixture(t);
    const receipt = rawReceipt(f, command);
    const result = invokeBinding(f, command, receipt);
    assert.equal(result.status, 0, result.stderr);
    const bound = JSON.parse(readFileSync(result.output, 'utf8'));
    for (const key of ['sourceSha', 'sourceTree', 'controlSha', 'runId'])
      assert.equal(bound[key], receipt[key]);
    assert.equal(bound.attempt, f.manifest.attempt);
    if (command === 'bind-baseline') {
      assert.equal(bound.kind, 'baseline-native');
      assert.equal(bound.candidateSha, f.manifest.sourceSha);
    }
  });

  const mismatches = [
    [
      'control revision',
      (receipt) => {
        receipt.controlSha = '4'.repeat(40);
      },
    ],
    [
      'workflow revision',
      (receipt) => {
        receipt.workflowSha = '4'.repeat(40);
      },
    ],
    [
      'workflow run',
      (receipt) => {
        receipt.runId = '123457';
      },
    ],
    [
      'workflow attempt',
      (receipt) => {
        receipt.runAttempt = '1';
      },
    ],
    [
      'source commit',
      (receipt) => {
        receipt.sourceSha = '5'.repeat(40);
      },
    ],
    [
      'source tree',
      (receipt) => {
        receipt.sourceTree = '6'.repeat(40);
      },
    ],
    [
      'missing control revision',
      (receipt) => {
        delete receipt.controlSha;
      },
    ],
    [
      'missing workflow revision',
      (receipt) => {
        delete receipt.workflowSha;
      },
    ],
    [
      'missing workflow run',
      (receipt) => {
        delete receipt.runId;
      },
    ],
    [
      'missing workflow attempt',
      (receipt) => {
        delete receipt.runAttempt;
      },
    ],
  ];
  for (const [name, mutate] of mismatches) {
    test(`${command} refuses ${name} without emitting a relabeled receipt`, (t) => {
      const f = fixture(t);
      const receipt = rawReceipt(f, command);
      mutate(receipt);
      const result = invokeBinding(f, command, receipt);
      assert.notEqual(
        result.status,
        0,
        `${command} accepted mismatched evidence: ${result.stdout}`
      );
      assert.equal(existsSync(result.output), false, 'Rejected evidence produced a bound receipt');
    });
  }
}

test('bind-baseline retains a settled failing baseline without calling it a passing journey', (t) => {
  const f = fixture(t);
  const receipt = {
    ...rawReceipt(f, 'bind-baseline'),
    status: 'failed',
    failure: { stage: 'setup', message: 'fixture could not start' },
  };
  const result = invokeBinding(f, 'bind-baseline', receipt);
  assert.equal(result.status, 0, result.stderr);
  const bound = JSON.parse(readFileSync(result.output, 'utf8'));
  assert.equal(bound.status, 'failed');
  assert.deepEqual(bound.failure, receipt.failure);
});

test('bind-native refuses a failing candidate journey', (t) => {
  const f = fixture(t);
  const result = invokeBinding(f, 'bind-native', {
    ...rawReceipt(f, 'bind-native'),
    status: 'failed',
  });
  assert.notEqual(result.status, 0);
  assert.equal(existsSync(result.output), false);
});

function assessNative(f, mutate) {
  const reports = [];
  for (const journey of journeys) {
    reports.push({ ...f.manifest, kind: 'native', journey, status: 'passed' });
    reports.push({
      ...f.manifest,
      kind: 'baseline-native',
      journey,
      sourceSha: f.manifest.baseSha,
      sourceTree: f.baseTree,
      candidateSha: f.manifest.sourceSha,
      status: 'passed',
    });
  }
  mutate(reports);
  const directory = path.join(f.root, 'reports');
  mkdirSync(directory);
  for (let index = 0; index < reports.length; index += 1)
    writeFileSync(path.join(directory, `${index}.json`), JSON.stringify(reports[index]));
  const output = path.join(f.root, 'native-summary.json');
  const result = spawnSync(
    process.execPath,
    [
      script,
      'assess',
      '--kind',
      'native',
      '--root',
      f.root,
      '--manifest',
      f.manifestFile,
      '--reports',
      directory,
      '--out',
      output,
    ],
    {
      encoding: 'utf8',
      env: {
        ...process.env,
        QUALIFICATION_NEEDS: JSON.stringify({
          plan: { result: 'success' },
          'native-journeys': { result: 'success' },
        }),
      },
    }
  );
  return { ...result, output };
}

test('native candidate qualification retains failed baseline evidence without requiring the old defect to pass', (t) => {
  const f = fixture(t);
  const result = assessNative(f, (reports) => {
    reports.find((report) => report.kind === 'baseline-native').status = 'failed';
  });
  assert.equal(result.status, 0, result.stderr);
  const summary = JSON.parse(readFileSync(result.output, 'utf8'));
  assert.equal(summary.status, 'passed');
  assert.equal(summary.native.baseline.filter((report) => report.status === 'failed').length, 1);
  assert.equal(summary.native.comparison, 'baseline-failure-needs-classification');
});

test('native candidate qualification rejects an unsettled baseline', (t) => {
  const f = fixture(t);
  const result = assessNative(f, (reports) => {
    reports.find((report) => report.kind === 'baseline-native').status = 'pending';
  });
  assert.notEqual(result.status, 0);
  assert.equal(existsSync(result.output), false);
});

test('a passing baseline never substitutes for a failed candidate journey', (t) => {
  const f = fixture(t);
  const result = assessNative(f, (reports) => {
    reports.find((report) => report.kind === 'native').status = 'failed';
  });
  assert.notEqual(result.status, 0);
  assert.equal(existsSync(result.output), false);
});

function planFixture(t, commits) {
  const root = mkdtempSync(path.join(os.tmpdir(), 'dnaforge-qualification-plan-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const env = {
    ...process.env,
    GIT_AUTHOR_NAME: 'Qualification fixture',
    GIT_AUTHOR_EMAIL: 'qualification@example.invalid',
    GIT_COMMITTER_NAME: 'Qualification fixture',
    GIT_COMMITTER_EMAIL: 'qualification@example.invalid',
  };
  const git = (...args) => {
    const result = spawnSync('git', args, { cwd: root, encoding: 'utf8', env });
    assert.equal(result.status, 0, result.stderr);
    return result.stdout.trim();
  };
  git('init', '--quiet');
  const shas = [];
  for (const files of commits) {
    for (const [file, content] of Object.entries(files)) {
      const target = path.join(root, file);
      mkdirSync(path.dirname(target), { recursive: true });
      writeFileSync(target, content);
      git('add', file);
    }
    const tree = git('write-tree');
    const parentArgs = shas.length ? ['-p', shas.at(-1)] : [];
    shas.push(git('commit-tree', tree, ...parentArgs, '-m', `Commit ${shas.length + 1}`));
  }
  git('update-ref', 'HEAD', shas.at(-1));
  return { root, shas, git };
}

function runPlan(f, { eventName, ref, eventPayload = {}, baseSha, runId = '200', extraEnv = {} }) {
  const eventPath = path.join(f.root, `event-${runId}-${eventName}.json`);
  const outPath = path.join(f.root, `manifest-${runId}-${eventName}.json`);
  const outputPath = path.join(f.root, `github-output-${runId}-${eventName}.txt`);
  writeFileSync(eventPath, JSON.stringify(eventPayload));
  writeFileSync(outputPath, '');
  const controlSha = spawnSync('git', ['rev-parse', 'HEAD'], {
    cwd: path.dirname(script),
    encoding: 'utf8',
  }).stdout.trim();
  const args = [script, 'plan', '--root', f.root, '--out', outPath];
  if (baseSha) args.push('--base', baseSha);
  const result = spawnSync(process.execPath, args, {
    encoding: 'utf8',
    env: {
      ...process.env,
      CI_OWN_CONTROL: 'false',
      GITHUB_EVENT_NAME: eventName,
      GITHUB_EVENT_PATH: eventPath,
      GITHUB_REF: ref,
      GITHUB_REPOSITORY: policy.repository.name,
      GITHUB_SHA: f.shas.at(-1),
      GITHUB_WORKFLOW_SHA: controlSha,
      GITHUB_WORKFLOW_REF: `${policy.repository.name}/.github/workflows/ci.yml@${ref}`,
      GITHUB_RUN_ID: runId,
      GITHUB_RUN_ATTEMPT: '1',
      GITHUB_OUTPUT: outputPath,
      GH_TOKEN: '',
      GITHUB_TOKEN: '',
      ...extraEnv,
    },
  });
  const outputs = existsSync(outputPath)
    ? Object.fromEntries(
        readFileSync(outputPath, 'utf8')
          .trim()
          .split('\n')
          .filter(Boolean)
          .map((line) => {
            const idx = line.indexOf('=');
            return [line.slice(0, idx), line.slice(idx + 1)];
          })
      )
    : {};
  const manifest = existsSync(outPath) ? JSON.parse(readFileSync(outPath, 'utf8')) : null;
  return { result, manifest, outputs, outPath };
}

test('plan on push to dev selects Linux-only coverage and resolves coalesced style_base via gh', (t) => {
  const f = planFixture(t, [
    { 'apps/desktop/src/App.tsx': 'v1\n' },
    { 'apps/desktop/src/App.tsx': 'v2\n' },
    { 'apps/desktop/src/App.tsx': 'v3\n' },
  ]);
  const [shaA, shaB, shaC] = f.shas;
  const binDir = path.join(f.root, 'fake-bin');
  mkdirSync(binDir);
  const callsLog = path.join(f.root, 'gh-calls.jsonl');
  const runsPayload = {
    workflow_runs: [
      { id: 200, status: 'in_progress', conclusion: null, event: 'push', head_branch: 'dev', head_sha: shaC },
      { id: 199, status: 'completed', conclusion: 'cancelled', event: 'push', head_branch: 'dev', head_sha: shaB },
      { id: 198, status: 'completed', conclusion: 'success', event: 'push', head_branch: 'dev', head_sha: shaA },
    ],
  };
  writeFileSync(
    path.join(binDir, 'gh'),
    `#!${process.execPath}
const fs = require('node:fs');
fs.appendFileSync(${JSON.stringify(callsLog)}, JSON.stringify(process.argv.slice(2)) + '\\n');
console.log(${JSON.stringify(JSON.stringify(runsPayload))});
`,
    { mode: 0o755 }
  );

  const planned = runPlan(f, {
    eventName: 'push',
    ref: `refs/heads/${policy.repository.defaultBranch}`,
    eventPayload: { before: shaB },
    runId: '200',
    extraEnv: {
      PATH: `${binDir}:${process.env.PATH}`,
      GH_TOKEN: 'test-token',
    },
  });
  assert.equal(planned.result.status, 0, planned.result.stderr);
  assert.equal(planned.manifest.desktopShards.length, policy.desktop.shards);
  assert.equal(planned.manifest.coverage.nativeRequired, false);
  assert.equal(planned.manifest.coverage.runFromSourceRequired, false);
  assert.deepEqual(planned.manifest.coverage.journeys, []);
  assert.equal(planned.manifest.coverage.nativeReason, 'dev-push-linux-only');
  assert.equal(planned.manifest.baseSha, shaB);
  assert.equal(planned.manifest.styleBaseSha, shaA);
  assert.equal(planned.outputs.native, 'false');
  assert.equal(planned.outputs.run_from_source, 'false');
  assert.equal(planned.outputs.base, shaB);
  assert.equal(planned.outputs.style_base, shaA);
  assert.deepEqual(JSON.parse(planned.outputs.journeys), policy.native.journeys);
  const calls = readFileSync(callsLog, 'utf8')
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line));
  assert.deepEqual(calls, [
    [
      'api',
      `repos/${policy.repository.name}/actions/workflows/ci.yml/runs?branch=${policy.repository.defaultBranch}&event=push&per_page=50`,
    ],
  ]);

  writeFileSync(path.join(binDir, 'gh'), `#!/bin/sh\nexit 1\n`, { mode: 0o755 });
  const fallbackBefore = runPlan(f, {
    eventName: 'push',
    ref: `refs/heads/${policy.repository.defaultBranch}`,
    eventPayload: { before: shaA },
    runId: '201',
    extraEnv: {
      PATH: `${binDir}:${process.env.PATH}`,
      GH_TOKEN: 'test-token',
    },
  });
  assert.equal(fallbackBefore.result.status, 0, fallbackBefore.result.stderr);
  assert.equal(fallbackBefore.manifest.styleBaseSha, shaA);
  assert.equal(fallbackBefore.outputs.style_base, shaA);

  const fallbackHeadParent = runPlan(f, {
    eventName: 'push',
    ref: `refs/heads/${policy.repository.defaultBranch}`,
    eventPayload: { before: 'f'.repeat(40) },
    runId: '202',
    extraEnv: {
      PATH: `${binDir}:${process.env.PATH}`,
      GH_TOKEN: 'test-token',
    },
  });
  assert.equal(fallbackHeadParent.result.status, 0, fallbackHeadParent.result.stderr);
  assert.equal(fallbackHeadParent.manifest.styleBaseSha, shaB);
  assert.equal(fallbackHeadParent.outputs.style_base, shaB);
});

for (const eventName of ['schedule', 'workflow_dispatch']) {
  test(`plan on ${eventName} forces native journeys and run-from-source even for docs-only commits`, (t) => {
    const f = planFixture(t, [{ 'README.md': 'v1\n' }, { 'README.md': 'v2\n' }]);
    const planned = runPlan(f, {
      eventName,
      ref: `refs/heads/${policy.repository.defaultBranch}`,
      runId: '300',
    });
    assert.equal(planned.result.status, 0, planned.result.stderr);
    assert.equal(planned.manifest.coverage.nativeRequired, true);
    assert.equal(planned.manifest.coverage.runFromSourceRequired, true);
    assert.deepEqual(planned.manifest.coverage.journeys, policy.native.journeys);
    assert.equal(planned.outputs.native, 'true');
    assert.equal(planned.outputs.run_from_source, 'true');
  });
}

for (const target of ['staging', 'prod']) {
  test(`plan preserves promotion pull_request and push behavior on ${target} without invoking gh`, (t) => {
    const f = planFixture(t, [
      { 'apps/desktop/src/App.tsx': 'v1\n', 'README.md': 'v1\n' },
      { 'apps/desktop/src/App.tsx': 'v2\n' },
    ]);
    const binDir = path.join(f.root, 'fail-gh');
    mkdirSync(binDir);
    writeFileSync(path.join(binDir, 'gh'), `#!/bin/sh\necho unexpected-gh >&2\nexit 9\n`, {
      mode: 0o755,
    });
    const extraEnv = { PATH: `${binDir}:${process.env.PATH}`, GH_TOKEN: 'test-token' };

    const prCode = runPlan(f, {
      eventName: 'pull_request',
      ref: 'refs/pull/267/merge',
      eventPayload: { pull_request: { base: { ref: target }, draft: false } },
      baseSha: f.shas[0],
      runId: '401',
      extraEnv,
    });
    assert.equal(prCode.result.status, 0, prCode.result.stderr);
    assert.equal(prCode.manifest.coverage.kind, 'code');
    assert.equal(prCode.manifest.coverage.nativeRequired, true);
    assert.equal(prCode.manifest.coverage.runFromSourceRequired, true);
    assert.deepEqual(prCode.manifest.coverage.journeys, policy.native.journeys);
    assert.equal(prCode.outputs.native, 'true');
    assert.equal(prCode.outputs.run_from_source, 'true');

    const pushCode = runPlan(f, {
      eventName: 'push',
      ref: `refs/heads/${target}`,
      eventPayload: { before: f.shas[0] },
      runId: '402',
      extraEnv,
    });
    assert.equal(pushCode.result.status, 0, pushCode.result.stderr);
    assert.equal(pushCode.manifest.coverage.nativeRequired, true);
    assert.equal(pushCode.manifest.coverage.runFromSourceRequired, true);
    assert.equal(pushCode.outputs.style_base, f.shas[0]);

    const docs = planFixture(t, [{ 'README.md': 'v1\n' }, { 'README.md': 'v2\n' }]);
    const prDocs = runPlan(docs, {
      eventName: 'pull_request',
      ref: 'refs/pull/268/merge',
      eventPayload: { pull_request: { base: { ref: target }, draft: false } },
      baseSha: docs.shas[0],
      runId: '403',
      extraEnv,
    });
    assert.equal(prDocs.result.status, 0, prDocs.result.stderr);
    assert.equal(prDocs.manifest.coverage.kind, 'documentation');
    assert.equal(prDocs.manifest.coverage.nativeRequired, false);
    assert.equal(prDocs.manifest.coverage.runFromSourceRequired, true);
    assert.deepEqual(prDocs.manifest.coverage.journeys, []);
    assert.equal(prDocs.outputs.native, 'false');
    assert.equal(prDocs.outputs.run_from_source, 'true');
  });
}

function assessAll(f, manifestOverride, needsOverride) {
  const manifestData = { ...f.manifest, ...manifestOverride };
  const manifestPath = path.join(f.root, 'assess-manifest.json');
  writeFileSync(manifestPath, JSON.stringify(manifestData));
  const reportsDir = path.join(f.root, 'all-reports');
  mkdirSync(reportsDir, { recursive: true });
  writeFileSync(
    path.join(reportsDir, 'desktop.json'),
    JSON.stringify({
      ...manifestData,
      kind: 'desktop-summary',
      status: 'passed',
      desktop: { files: 1, passed: 1, skipped: 0, pending: {}, shards: manifestData.desktopShards.length },
    })
  );
  writeFileSync(
    path.join(reportsDir, 'native.json'),
    JSON.stringify({
      ...manifestData,
      kind: 'native-summary',
      status: 'passed',
      native: manifestData.coverage?.nativeRequired
        ? { journeys: [...policy.native.journeys] }
        : { journeys: [], reason: manifestData.coverage?.reason ?? 'omitted' },
    })
  );
  const outPath = path.join(f.root, 'qualification.json');
  rmSync(outPath, { force: true });
  const result = spawnSync(
    process.execPath,
    [
      script,
      'assess',
      '--kind',
      'all',
      '--root',
      f.root,
      '--manifest',
      manifestPath,
      '--reports',
      reportsDir,
      '--out',
      outPath,
    ],
    {
      encoding: 'utf8',
      env: {
        ...process.env,
        QUALIFICATION_NEEDS: JSON.stringify({
          plan: { result: 'success' },
          desktop: { result: 'success' },
          sidecar: { result: 'success' },
          'run-from-source': { result: 'success' },
          native: { result: 'success' },
          controls: { result: 'success' },
          ...needsOverride,
        }),
      },
    }
  );
  return { result, outPath };
}

test('assess --kind all accepts skipped run-from-source on push to dev and enforces it on promotions, schedules and legacy manifests', (t) => {
  const f = fixture(t);
  const devCoverage = {
    kind: 'code',
    nativeRequired: false,
    runFromSourceRequired: false,
    journeys: [],
    nativeReason: 'dev-push-linux-only',
    reason: 'Development pushes run Linux qualification.',
  };
  const nativeReportsDir = path.join(f.root, 'empty-native-reports');
  mkdirSync(nativeReportsDir);
  const devManifestPath = path.join(f.root, 'dev-manifest.json');
  writeFileSync(devManifestPath, JSON.stringify({ ...f.manifest, coverage: devCoverage }));
  const nativeOut = path.join(f.root, 'dev-native-summary.json');
  const devNative = spawnSync(
    process.execPath,
    [
      script,
      'assess',
      '--kind',
      'native',
      '--root',
      f.root,
      '--manifest',
      devManifestPath,
      '--reports',
      nativeReportsDir,
      '--out',
      nativeOut,
    ],
    {
      encoding: 'utf8',
      env: {
        ...process.env,
        QUALIFICATION_NEEDS: JSON.stringify({
          plan: { result: 'success' },
          'native-journeys': { result: 'skipped' },
        }),
      },
    }
  );
  assert.equal(devNative.status, 0, devNative.stderr);

  const devAllPass = assessAll(
    f,
    { coverage: devCoverage },
    { 'run-from-source': { result: 'skipped' } }
  );
  assert.equal(devAllPass.result.status, 0, devAllPass.result.stderr);
  assert.equal(JSON.parse(readFileSync(devAllPass.outPath, 'utf8')).status, 'passed');

  const devAllUnexpectedRun = assessAll(
    f,
    { coverage: devCoverage },
    { 'run-from-source': { result: 'success' } }
  );
  assert.notEqual(devAllUnexpectedRun.result.status, 0);
  assert.equal(existsSync(devAllUnexpectedRun.outPath), false);

  const requiredCoverage = {
    kind: 'code',
    nativeRequired: true,
    runFromSourceRequired: true,
    journeys: [...policy.native.journeys],
  };
  const requiredSkipped = assessAll(
    f,
    { coverage: requiredCoverage },
    { 'run-from-source': { result: 'skipped' } }
  );
  assert.notEqual(requiredSkipped.result.status, 0);
  assert.equal(existsSync(requiredSkipped.outPath), false);

  const requiredPass = assessAll(
    f,
    { coverage: requiredCoverage },
    { 'run-from-source': { result: 'success' } }
  );
  assert.equal(requiredPass.result.status, 0, requiredPass.result.stderr);

  const legacyCoverage = {
    kind: 'code',
    nativeRequired: true,
    journeys: [...policy.native.journeys],
  };
  const legacySkipped = assessAll(
    f,
    { coverage: legacyCoverage },
    { 'run-from-source': { result: 'skipped' } }
  );
  assert.notEqual(legacySkipped.result.status, 0);
  assert.equal(existsSync(legacySkipped.outPath), false);

  const legacyPass = assessAll(
    f,
    { coverage: legacyCoverage },
    { 'run-from-source': { result: 'success' } }
  );
  assert.equal(legacyPass.result.status, 0, legacyPass.result.stderr);

  const malformedFlag = assessAll(
    f,
    { coverage: { ...requiredCoverage, runFromSourceRequired: 'false' } },
    { 'run-from-source': { result: 'skipped' } }
  );
  assert.notEqual(malformedFlag.result.status, 0);
  assert.equal(existsSync(malformedFlag.outPath), false);
});
