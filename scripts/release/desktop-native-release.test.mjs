import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { parse } from 'yaml';
import {
  QUALIFICATION_JOBS,
  RELEASE_CHECK_JOBS,
  bindState,
  nativePhaseMarker,
  validateNativeReleaseWorkflow,
  validateReleaseCompletionWorkflow,
} from '../lib/desktop-native-release-state.mjs';
import {
  latestJobAttempts,
  prepareProductionActivation,
  renderPlanSummary,
  requireReleaseAdmission,
  selectNativeArtifacts,
} from './desktop-native-release.mjs';
import {
  ROLLOUT_ID_PLACEHOLDER,
  candidateName,
  predecessorName,
  readAcceptanceIdentity,
  redactRolloutId,
} from './desktop-native-lane.mjs';

const load = (path) => parse(readFileSync(path, 'utf8'));
const release = () => load('.github/workflows/desktop-release.yml');
const native = () => load('.github/workflows/desktop-native-update.yml');
const RUNNERS = new Set(['ubuntu-latest', 'macos-latest', 'macos-15-intel', 'windows-latest']);
const CUSTOMER_SECRETS = /secrets\.(R2_BUCKET_NAME|R2_ACCESS_KEY_ID|R2_SECRET_ACCESS_KEY)\b/;
const CANDIDATE_SECRETS = /secrets\.CANDIDATE_R2_(ACCESS_KEY_ID|SECRET_ACCESS_KEY)\b/;
const WRITE_SECRETS = /secrets\.(R2_ACCESS_KEY_ID|R2_SECRET_ACCESS_KEY|CANDIDATE_R2_ACCESS_KEY_ID|CANDIDATE_R2_SECRET_ACCESS_KEY|UPDATE_MIRROR_APP_PRIVATE_KEY)\b/;

function withContext(values, run) {
  const saved = Object.fromEntries(Object.keys(values).map((key) => [key, process.env[key]]));
  Object.assign(process.env, values);
  try {
    return run();
  } finally {
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
}

const QUALIFY_EXPORTS = [
  ...new Set(
    [...readFileSync('scripts/release/desktop-qualify.mjs', 'utf8').matchAll(/exportEnvironment\(\{([^}]*)\}\)/g)]
      .flatMap(([, body]) => [...body.matchAll(/\b([A-Z][A-Z0-9_]*):/g)].map(([, key]) => key))
  ),
];

function sameStepEnvironmentReads(run) {
  const writes = [...run.matchAll(/(?:echo\s+|["'])([A-Z][A-Z0-9_]*)=/g)]
    .filter(() => run.includes('GITHUB_ENV'))
    .map((match) => [match[1], match.index + match[0].length]);
  for (const match of run.matchAll(/desktop-qualify\.mjs/g))
    for (const key of QUALIFY_EXPORTS) writes.push([key, match.index + match[0].length]);
  return writes
    .filter(([key, end]) => new RegExp(`\\$(?:\\{|env:)?${key}\\b`).test(run.slice(end)))
    .map(([key]) => key);
}

test('no step reads a value it exports through GITHUB_ENV, which only reaches later steps', () => {
  assert.ok(QUALIFY_EXPORTS.includes('WAYPOINT_APP_PATH') && QUALIFY_EXPORTS.includes('INSTALLER'));
  assert.deepEqual(
    sameStepEnvironmentReads('node scripts/release/desktop-qualify.mjs extract-macos\nverify "$WAYPOINT_APP_PATH"'),
    ['WAYPOINT_APP_PATH']
  );
  assert.deepEqual(sameStepEnvironmentReads('echo "STAGE=$stage" >> "$GITHUB_ENV"\nls "$STAGE"'), ['STAGE']);
  for (const workflow of [release(), native()])
    for (const [id, job] of Object.entries(workflow.jobs))
      for (const step of job.steps ?? [])
        assert.deepEqual(sameStepEnvironmentReads(step.run ?? ''), [], `${id}: ${step.name ?? step.run}`);
});

test('release jobs run only after every predecessor succeeded and the verdict sees every phase', () => {
  const workflow = release();
  validateReleaseCompletionWorkflow(workflow);
  validateNativeReleaseWorkflow(workflow, native());
  for (const phase of ['native_canary', 'native_production', 'restore_stable']) {
    const broken = structuredClone(workflow);
    delete broken.jobs[phase];
    assert.throws(() => validateNativeReleaseWorkflow(broken, native()));
  }
  const unguarded = structuredClone(workflow);
  unguarded.jobs.stable.needs = ['select', 'beta'];
  assert.throws(() => validateNativeReleaseWorkflow(unguarded, native()));
  const optional = structuredClone(workflow);
  optional.jobs.finalize.if = "${{ needs.native_production.result == 'success' }}";
  assert.throws(() => validateReleaseCompletionWorkflow(optional), /optional ancestor/);
  for (const name of RELEASE_CHECK_JOBS) {
    const unqualified = structuredClone(workflow);
    unqualified.jobs.stage.needs = unqualified.jobs.stage.needs.filter((need) => need !== name);
    assert.throws(() => validateReleaseCompletionWorkflow(unqualified), /install qualification/);
    const ignored = structuredClone(workflow);
    ignored.jobs.stage.if = ignored.jobs.stage.if.replace(`&& needs.${name}.result == 'success' `, '');
    assert.throws(() => validateReleaseCompletionWorkflow(ignored), /does not require successful/);
  }
});

test('install qualification uses this run\'s artifacts with no environment, secret or write scope', () => {
  const { jobs } = release();
  const artifact = /^desktop-(macos-\$\{\{ matrix\.arch \}\}|macos-arm64|windows-x64)-\$\{\{ needs\.select\.outputs\.version \}\}$/;
  for (const id of QUALIFICATION_JOBS) {
    const job = jobs[id];
    assert.equal(job.environment, undefined, `${id} waits for an environment approval`);
    assert.deepEqual(job.permissions, { contents: 'read' }, id);
    assert.ok(!/secrets\./.test(JSON.stringify(job)), `${id} references a secret`);
    assert.match(job.if, /^\$\{\{ !cancelled\(\) && needs\.select\.outputs\.publication != 'none' /, id);
    for (const need of job.needs) assert.ok(job.if.includes(`needs.${need}.result == 'success'`), `${id} ignores ${need}`);
    const downloads = job.steps.filter((step) => step.uses?.startsWith('actions/download-artifact@'));
    assert.equal(downloads.length, 1, id);
    assert.match(downloads[0].with.name, artifact, id);
    assert.deepEqual(Object.keys(downloads[0].with).sort(), ['name', 'path'], `${id} downloads from another run`);
    assert.ok(job.steps.some((step) => /desktop-qualify\.mjs prepare-(macos|telemetry|windows) /.test(step.run ?? '')), id);
    const upload = job.steps.find((step) => step.uses?.startsWith('actions/upload-artifact@'));
    assert.equal(upload?.if, 'always()', id);
    assert.equal(upload.with['retention-days'], 90, id);
  }
  assert.deepEqual(
    jobs.qualify_macos.strategy.matrix.include.map((lane) => [lane.arch, lane.runner]),
    [
      ['arm64', 'macos-latest'],
      ['x64', 'macos-15-intel'],
    ]
  );
  assert.equal(jobs.qualify_telemetry['runs-on'], 'macos-latest');
  assert.equal(jobs.qualify_windows['runs-on'], 'windows-latest');
  const steps = (id) => JSON.stringify(jobs[id].steps);
  for (const script of [
    'verify-macos-direct-download-install.sh',
    'verify-macos-signed-artifact.mjs dmg',
    'verify-macos-signed-artifact.mjs app',
    'verify-packaged-app.sh',
    'playwright.packaged-sequence-recovery.config.ts',
  ])
    assert.ok(steps('qualify_macos').includes(script), script);
  assert.ok(steps('qualify_telemetry').includes('telemetry-ingestion-canary.e2e.ts'));
  assert.ok(steps('qualify_windows').includes("-notlike '*Humic Labs Inc.*'"));
  assert.ok(steps('qualify_windows').includes('verify-windows-install-smoke.ps1'));
  const windowsRuns = jobs.qualify_windows.steps.map((step) => step.run ?? '');
  const pinnedPython = windowsRuns.findIndex((run) =>
    run.includes('(Get-Content apps/api/.python-version -Raw).Trim()') &&
    run.includes('ci-setup-secure-python.mjs --version $python --arch x64')
  );
  assert.ok(pinnedPython >= 0, 'Windows qualification installs the Python the sidecar pins');
  assert.ok(
    pinnedPython < windowsRuns.findIndex((run) => run.includes('prepare-databases')),
    'the pinned Python is installed before uv prepares the annotation databases'
  );
  for (const id of ['beta', 'stable', 'finalize'])
    assert.ok(JSON.stringify(jobs[id].steps).includes('require-release-telemetry-proof.mjs'), id);
  for (const [id, offline] of [['macos', '"${sync[@]}" --offline ||'], ['windows', 'uv @sync --offline']])
    assert.ok(jobs[id].steps.some((step) => step.run?.includes(offline)), `${id} re-syncs the sidecar environment from the build cache first`);
  for (const [id, firstUse] of [['macos', 'Rebuild native modules'], ['windows', 'Build native tools']]) {
    const steps = jobs[id].steps;
    const download = steps.findIndex((step) => step.run?.includes('node node_modules/electron/install.js'));
    assert.ok(download >= 0 && /for delay in( \d+){2,}/.test(steps[download].run), `${id} retries the Electron download`);
    assert.equal(steps[download].env.electron_config_cache, steps[download - 1].with.path, `${id} downloads into the restored Electron cache`);
    assert.ok(download < steps.findIndex((step) => step.name === firstUse), `${id} downloads Electron before ${firstUse} loads it`);
  }
});

test('the nightly on dev saves the Electron download cache that release tags restore', () => {
  const electronSteps = (steps) => steps.slice(steps.findIndex((step) => step.id === 'electron')).slice(0, 4);
  const nightly = electronSteps(load('.github/workflows/nightly-build.yml').jobs.build.steps);
  assert.equal(nightly[0]?.id, 'electron');
  for (const id of ['macos', 'windows']) assert.deepEqual(nightly, electronSteps(release().jobs[id].steps), id);
});

test('the release telemetry checks judge the signed app session before the production approval', () => {
  const { jobs } = release();
  const steps = jobs.qualify_telemetry.steps;
  const drive = steps.findIndex((step) => step.run?.includes('e2e/electron/telemetry-ingestion-canary.e2e.ts'));
  const check = steps.findIndex((step) => step.run === 'node scripts/release/desktop-qualify.mjs require-telemetry-session');
  assert.ok(drive >= 0 && check > drive, 'the checks read the session the canary test just drove');
  assert.equal(steps[check].if, undefined, 'a failed session cannot be skipped');
  assert.deepEqual(jobs.approve.needs, ['select', 'stage']);
  assert.ok(jobs.stage.needs.includes('qualify_telemetry') && jobs.stage.if.includes("needs.qualify_telemetry.result == 'success'"));
});

test('the live Stable updater is checked against real network failures before the release plan', () => {
  const { jobs } = release();
  const job = jobs.updater_predecessor;
  assert.equal(job['runs-on'], 'ubuntu-latest');
  assert.equal(job.environment, undefined);
  assert.deepEqual(job.permissions, { contents: 'read' });
  assert.ok(!/secrets\./.test(JSON.stringify(job)));
  assert.equal(job.needs, 'select');
  assert.match(job.if, /^\$\{\{ !cancelled\(\) && needs\.select\.outputs\.publication != 'none' && needs\.select\.result == 'success' \}\}$/);
  assert.equal(job.steps[0].with['fetch-depth'], 0, 'the predecessor tag must be fetched');
  const runs = job.steps.map((step) => step.run ?? '');
  const find = runs.findIndex((run) => run === 'node scripts/release/desktop-qualify.mjs prepare-predecessors');
  const probe = runs.findIndex((run) => run.includes('scripts/updater-network-probe.mjs --predecessor-ref "v$version"'));
  assert.ok(find >= 0 && probe > find, 'the probe runs for the predecessors just read from the live feeds');
  assert.equal(job.steps[probe].if, undefined, 'a failed probe cannot be skipped');
  assert.ok(jobs.stage.needs.includes('updater_predecessor'));
  assert.ok(jobs.stage.if.includes("needs.updater_predecessor.result == 'success'"));
});

test('native acceptance keeps independent Mac architectures, Windows and unconditional rollback', () => {
  const workflow = native();
  assert.deepEqual(
    workflow.jobs.macos.strategy.matrix.include.map((lane) => [lane.arch, lane.runner]),
    [
      ['arm64', 'macos-latest'],
      ['x64', 'macos-15-intel'],
    ]
  );
  assert.equal(workflow.jobs.windows['runs-on'], 'windows-latest');
  assert.ok(workflow.jobs.restore.if.includes('always()'));
  assert.equal(workflow.jobs.restore.name, 'native-${{ inputs.mode }}-restore');
  for (const job of Object.values(workflow.jobs)) {
    assert.equal(job['continue-on-error'], undefined);
    for (const step of job.steps ?? []) assert.equal(step['continue-on-error'], undefined);
  }
});

test('the workflows use only the approved hosted runner labels', () => {
  for (const workflow of [release(), native()]) {
    for (const [id, job] of Object.entries(workflow.jobs)) {
      if (job.uses) continue;
      const labels = String(job['runs-on']).startsWith('${{')
        ? job.strategy.matrix.include.map((lane) => lane.runner)
        : [job['runs-on']];
      for (const label of labels) assert.ok(RUNNERS.has(label), `${id} runs on ${label}`);
    }
  }
});

const BUILD_JOBS = new Set(['macos', 'windows']);

function stepsWithSecrets(workflow) {
  return Object.entries(workflow.jobs)
    .filter(([id, job]) => !(BUILD_JOBS.has(id) && job.environment?.includes?.('desktop-signing')))
    .flatMap(([id, job]) =>
    (job.steps ?? []).map((step) => [id, job, JSON.stringify({ env: step.env, with: step.with })])
  );
}

const PUBLISHERS = new Set(['desktop-production', 'desktop-publish']);

test('a dry run can never receive customer write credentials', () => {
  for (const workflow of [release(), native()]) {
    for (const [id, , text] of stepsWithSecrets(workflow)) {
      for (const match of text.matchAll(/"[A-Z_]+":"\$\{\{[^"]*\}\}"/g)) {
        const expression = match[0];
        if (CUSTOMER_SECRETS.test(expression))
          assert.match(
            expression,
            /publication == 'customer' && secrets\.(R2_BUCKET_NAME|R2_ACCESS_KEY_ID|R2_SECRET_ACCESS_KEY) \|\|/,
            `${id}: ${expression}`
          );
        if (CANDIDATE_SECRETS.test(expression))
          assert.match(expression, /publication == 'dry-run' && secrets\.CANDIDATE_R2_/, `${id}: ${expression}`);
      }
    }
    const mirrorTokens = Object.entries(workflow.jobs).flatMap(([id, job]) =>
      (job.steps ?? []).filter((step) => step.uses?.startsWith('actions/create-github-app-token@')).map((step) => [id, step])
    );
    for (const [id, step] of mirrorTokens)
      assert.match(step.if ?? '', /publication == 'customer'/, `${id} mints a mirror token in a dry run`);
  }
});

test('only approved jobs hold write credentials; plans, lanes and certification are credential-free', () => {
  const approvedWriters = {
    release: ['beta', 'stable', 'finalize'],
    native: ['activate', 'restore'],
  };
  for (const [name, workflow] of [
    ['release', release()],
    ['native', native()],
  ]) {
    for (const [id, job] of Object.entries(workflow.jobs)) {
      const text = JSON.stringify(job.steps ?? []);
      if (name === 'release' && BUILD_JOBS.has(id)) {
        assert.ok(!CUSTOMER_SECRETS.test(text) && !/UPDATE_MIRROR_APP_PRIVATE_KEY/.test(text), `${id} build holds publication credentials`);
        continue;
      }
      if (!WRITE_SECRETS.test(text)) continue;
      assert.ok(approvedWriters[name].includes(id), `${name}.${id} holds write credentials`);
      const environment = String(job.environment?.name ?? job.environment);
      if (name === 'release') assert.ok(PUBLISHERS.has(environment), `${name}.${id}: ${environment}`);
      else assert.match(environment, /inputs\.publisher_environment/, `${name}.${id}`);
    }
  }
  const lanes = native().jobs;
  for (const id of ['macos', 'windows', 'certify']) assert.ok(!WRITE_SECRETS.test(JSON.stringify(lanes[id])), id);
  assert.ok(!WRITE_SECRETS.test(JSON.stringify(release().jobs.stage)));
  assert.equal(release().jobs.stage.environment, undefined);
});

test('every publication writer runs only after the production approval', () => {
  const { jobs } = release();
  const nativeJobs = native().jobs;
  assert.equal(jobs.approve.environment.name, 'desktop-production');
  const publisher = jobs.beta.environment;
  assert.equal(publisher, 'desktop-publish', 'writers use the reviewer-less publish environment behind one approval');
  for (const id of ['stable', 'finalize']) assert.equal(jobs[id].environment, publisher, id);
  for (const id of ['native_canary', 'native_production', 'restore_stable'])
    assert.equal(jobs[id].with.publisher_environment, publisher, id);
  const upstream = (id, seen = new Set()) => {
    for (const need of [].concat(jobs[id].needs ?? []))
      if (!seen.has(need)) {
        seen.add(need);
        upstream(need, seen);
      }
    return seen;
  };
  for (const id of ['beta', 'native_canary', 'stable', 'native_production', 'finalize', 'restore_stable'])
    assert.ok(upstream(id).has('approve'), `${id} can run before the production approval`);
  assert.match(jobs.beta.if, /needs\.approve\.result == 'success'/);
  assert.equal(nativeJobs.activate.environment, "${{ inputs.mode != 'production' && inputs.publisher_environment || '' }}");
  assert.equal(nativeJobs.restore.environment, '${{ inputs.publisher_environment }}');
  for (const id of ['macos', 'windows', 'certify']) assert.equal(nativeJobs[id].environment, undefined, id);
});

test('canary lane evidence is uploaded only after the rollout ID was redacted', () => {
  const jobs = native().jobs;
  for (const id of ['macos', 'windows']) {
    const steps = jobs[id].steps;
    const lane = steps.findIndex((step) => /desktop-native-lane\.mjs ("macos-|windows-x64)/.test(step.run ?? ''));
    const redact = steps.findIndex((step) => step.id === 'redact');
    const upload = steps.findIndex((step) => step.uses?.startsWith('actions/upload-artifact@'));
    assert.ok(lane >= 0 && redact > lane && upload > redact, id);
    assert.match(steps[redact].run, /desktop-native-lane\.mjs redact/);
    assert.equal(steps[upload].if, "always() && (inputs.mode != 'canary' || steps.redact.outcome == 'success')");
    assert.equal(jobs[id].if, "inputs.mode != 'restore' && inputs.publication == 'customer'");
  }
});

test('redaction replaces every copy of the rollout ID without moving bytes', () => {
  const root = mkdtempSync(join(tmpdir(), 'evidence-'));
  const id = '0123abcd-ef01-4234-8567-89abcdef0123';
  mkdirSync(join(root, 'logs'));
  writeFileSync(join(root, 'logs', 'main.log'), `install-id=${id}\nagain ${id.toUpperCase()}\n`);
  writeFileSync(join(root, 'profile.bin'), Buffer.concat([Buffer.from([0, 1]), Buffer.from(id), Buffer.from([2])]));
  writeFileSync(join(root, 'clean.txt'), 'nothing here');
  const changed = redactRolloutId(root, id);
  assert.equal(changed.length, 2);
  const log = readFileSync(join(root, 'logs', 'main.log'), 'utf8');
  assert.equal(log, `install-id=${ROLLOUT_ID_PLACEHOLDER}\nagain ${ROLLOUT_ID_PLACEHOLDER}\n`);
  const bytes = readFileSync(join(root, 'profile.bin'));
  assert.equal(bytes.length, 2 + id.length + 1);
  assert.ok(!bytes.includes(Buffer.from(id)));
});

test('the release plan and its summary never carry the rollout ID', () => {
  const plan = bindState({
    schema: 'dnaforge.native-release.v1',
    version: '1.2.3',
    mode: 'customer',
    prefix: '',
    sourceSha: 'a'.repeat(40),
    controllerRunId: '7',
    attempt: '1',
    mirror: { repo: 'example/updates', pagesUrl: 'https://example.github.io/updates' },
    previous: { 'macos-arm64': { version: '1.2.2' } },
    payloads: [{ name: 'DNAForge-1.2.3-arm64.dmg', sha256: 'b'.repeat(64), size: 1 }],
  });
  const summary = renderPlanSummary(plan);
  assert.match(summary, /Desktop release plan 1\.2\.3/);
  assert.match(summary, /\| macos-arm64 \| 1\.2\.2 \|/);
  assert.doesNotMatch(JSON.stringify(plan) + summary, /rollout/i);
  const dryRun = renderPlanSummary({ ...plan, mode: 'dry-run', prefix: 'dryrun/1.2.3-rc.1/run-7-1/' });
  assert.match(dryRun, /plan-only/);
});

test('admission requires the protected approval of this exact tag run', () => {
  const state = { repository: 'example/app', controllerRunId: '7', controllerSha: 'c'.repeat(40), id: '7-1', version: '1.2.3' };
  const run = { head_sha: state.controllerSha, path: '.github/workflows/desktop-release.yml@refs/tags/v1.2.3', event: 'push', head_branch: 'v1.2.3' };
  const approve = { name: 'approve', status: 'completed', conclusion: 'success' };
  withContext({ GITHUB_ACTIONS: 'true', GITHUB_REPOSITORY: 'example/app', GITHUB_RUN_ID: '7', GITHUB_SHA: state.controllerSha }, () => {
    assert.doesNotThrow(() => requireReleaseAdmission(state, { run, jobs: [approve] }));
    assert.throws(() => requireReleaseAdmission(state, { run, jobs: [] }), /approval is missing/);
    assert.throws(() => requireReleaseAdmission(state, { run, jobs: [{ ...approve, conclusion: 'failure' }] }), /did not succeed/);
    assert.throws(() => requireReleaseAdmission(state, { run: { ...run, event: 'workflow_dispatch' }, jobs: [approve] }), /tag push/);
    assert.throws(() => requireReleaseAdmission(state, { run: { ...run, head_branch: 'v1.2.4' }, jobs: [approve] }), /another tag/);
    assert.throws(() => requireReleaseAdmission(state, { run: { ...run, path: '.github/workflows/other.yml' }, jobs: [approve] }), /another workflow/);
  });
  withContext({ GITHUB_ACTIONS: 'true', GITHUB_REPOSITORY: 'fork/app', GITHUB_RUN_ID: '7', GITHUB_SHA: state.controllerSha }, () => {
    assert.throws(() => requireReleaseAdmission(state, { run, jobs: [approve] }), /another repository/);
  });
});

test('a rerun is judged by the latest attempt of each job', () => {
  const latest = latestJobAttempts([
    [{ name: 'native-canary-windows-x64', conclusion: 'success' }],
    [
      { name: 'native-canary-windows-x64', conclusion: 'failure' },
      { name: 'approve', conclusion: 'success' },
    ],
  ]);
  assert.deepEqual(latest.map((job) => [job.name, job.conclusion]), [
    ['native-canary-windows-x64', 'success'],
    ['approve', 'success'],
  ]);
});

test('a rebuilt platform uses the artifact the rerun downloaded', () => {
  const sha = (c) => `sha256:${c.repeat(64)}`;
  const artifacts = [
    { id: 30, name: 'desktop-windows-x64-1.2.3', digest: sha('c'), expired: false },
    { id: 10, name: 'desktop-windows-x64-1.2.3', digest: sha('a'), expired: false },
    { id: 11, name: 'desktop-macos-arm64-1.2.3', digest: sha('b'), expired: false },
    { id: 12, name: 'desktop-macos-x64-1.2.3', digest: sha('d'), expired: false },
    { id: 40, name: 'desktop-macos-x64-1.2.3', digest: sha('e'), expired: true },
  ];
  assert.deepEqual(selectNativeArtifacts(artifacts, '1.2.3'), {
    'macos-arm64': { name: 'desktop-macos-arm64-1.2.3', apiDigest: 'b'.repeat(64), id: 11 },
    'macos-x64': { name: 'desktop-macos-x64-1.2.3', apiDigest: 'd'.repeat(64), id: 12 },
    'windows-x64': { name: 'desktop-windows-x64-1.2.3', apiDigest: 'c'.repeat(64), id: 30 },
  });
  assert.throws(() => selectNativeArtifacts(artifacts.slice(1), '1.2.4'), /missing: desktop-macos-arm64-1\.2\.4/);
});

test('production activation starts only from a restored canary both authorities agree on', () => {
  const transaction = {
    id: '7-1',
    version: '1.2.3',
    planBinding: 'p'.repeat(64),
    previous: { r2: { feed: { text: 'old', etag: 'e' } }, mirror: { feed: 'old' } },
  };
  const restored = nativePhaseMarker(transaction, 'restored', 'n1');
  const stores = (r2Text, mirrorText) => ({
    r2: { get: (key) => (key === restored.key && r2Text ? { text: r2Text, etag: 'm' } : null) },
    mirror: { read: (key) => (key === restored.key ? mirrorText : null) },
  });
  const next = { mirror: {} };
  const extra = {};
  const expected = prepareProductionActivation({ transaction, ...stores(restored.text, restored.text), next, extra });
  assert.equal(JSON.parse(extra[restored.key]).phase, 'production');
  assert.equal(next.mirror[restored.key], extra[restored.key]);
  assert.deepEqual(expected.r2[restored.key], { text: restored.text, etag: 'm' });
  const canary = nativePhaseMarker(transaction, 'canary', 'n2');
  assert.throws(() => prepareProductionActivation({ transaction, ...stores(canary.text, canary.text), next: { mirror: {} }, extra: {} }));
  assert.throws(() => prepareProductionActivation({ transaction, ...stores(restored.text, null), next: { mirror: {} }, extra: {} }), /disagrees/);
  assert.throws(() => prepareProductionActivation({ transaction, ...stores(null, null), next: { mirror: {} }, extra: {} }), /no public phase marker/);
});

test('lanes install the bound candidate over the matching public predecessor', () => {
  assert.equal(candidateName('macos-arm64', '1.2.3'), 'DNAForge-1.2.3-arm64-mac.zip');
  assert.equal(candidateName('macos-x64', '1.2.3'), 'DNAForge-1.2.3-mac.zip');
  assert.equal(candidateName('windows-x64', '1.2.3'), 'DNAForge-Setup-1.2.3.exe');
  assert.equal(predecessorName('macos-x64', '1.2.2'), 'DNAForge-1.2.2.dmg');
  assert.equal(predecessorName('macos-arm64', '1.2.2'), 'DNAForge-1.2.2-arm64.dmg');
  assert.deepEqual(readAcceptanceIdentity('a=1\nb=x=y\n'), { a: '1', b: 'x=y' });
  assert.throws(() => readAcceptanceIdentity('malformed'), /malformed/);
});
