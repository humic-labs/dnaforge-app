import assert from 'node:assert/strict';
import { createHash, createHmac } from 'node:crypto';
import { parse, stringify } from 'yaml';

export const NATIVE_PLATFORMS = ['macos-arm64', 'macos-x64', 'windows-x64'];
export const NATIVE_STATE_SCHEMA = 'dnaforge.native-release.v1';
export const digest = (value) => createHash('sha256').update(value).digest('hex');
const CANDIDATE_VERSION = /^(\d+)\.(\d+)\.(\d+)(-rc\.\d+)?$/;

export function bindState(core) {
  return { ...core, bindingSha256: digest(JSON.stringify(core)) };
}

export function readState(text) {
  const value = JSON.parse(text);
  assert.ok(value && typeof value === 'object', 'Native release evidence is missing');
  const { bindingSha256, ...core } = value;
  assert.equal(bindingSha256, digest(JSON.stringify(core)), 'Native release binding changed');
  assert.equal(core.schema, NATIVE_STATE_SCHEMA, 'Native release schema is invalid');
  return value;
}

export function deriveRolloutId(key, transactionId, planBinding) {
  assert.ok(typeof key === 'string' && key.length >= 32, 'The canary rollout key is missing');
  assert.match(transactionId ?? '', /^\d+-\d+$/);
  assert.match(planBinding ?? '', /^[0-9a-f]{64}$/);
  const bytes = createHmac('sha256', key)
    .update(`dnaforge-native-canary\n${transactionId}\n${planBinding}`)
    .digest()
    .subarray(0, 16);
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = bytes.toString('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

export function manifestIdentity(text) {
  const value = parse(text);
  assert.match(value?.version ?? '', /^\d+\.\d+\.\d+$/);
  assert.equal(
    Object.hasOwn(value, 'dnaforgeCiRolloutIdSha256'),
    false,
    'Stable feed contains a canary'
  );
  assert.equal(
    Object.hasOwn(value, 'stagingPercentage'),
    false,
    'Stable feed has a percentage selector'
  );
  assert.ok(Array.isArray(value.files) && value.files.length > 0, 'Feed contains no payload');
  for (const file of value.files) {
    assert.equal(typeof file.url, 'string');
    assert.equal(
      Buffer.from(file.sha512 ?? '', 'base64').length,
      64,
      'Feed payload checksum is invalid'
    );
    assert.ok(Number.isSafeInteger(file.size) && file.size > 0, 'Feed payload size is invalid');
  }
  const primaryFileIndex = value.files.findIndex((file) => file.url === value.path);
  assert.ok(primaryFileIndex >= 0, 'Feed primary payload is absent');
  assert.equal(
    value.files[primaryFileIndex].sha512,
    value.sha512,
    'Feed primary checksum disagrees'
  );
  return {
    version: value.version,
    primaryFileIndex,
    files: value.files.map((file) => ({
      name: decodeURIComponent(
        new URL(file.url, 'https://feed.invalid/').pathname.split('/').pop()
      ),
      sha512: file.sha512,
      size: file.size,
    })),
  };
}

export function assertAuthorityParity(primary, fallback, candidateVersion) {
  const candidate = CANDIDATE_VERSION.exec(candidateVersion ?? '');
  assert.ok(candidate, 'Candidate version is malformed');
  const left = manifestIdentity(primary);
  const right = manifestIdentity(fallback);
  assert.deepEqual(left, right, 'Update authorities disagree about the predecessor');
  const current = left.version.split('.').map(Number);
  const difference = candidate
    .slice(1, 4)
    .map((part, index) => Number(part) - current[index])
    .find((part) => part !== 0);
  assert.ok(difference > 0, 'Candidate is not newer than the public predecessor');
  return left;
}

export function assertApprovedPredecessor(observed, approved) {
  assert.deepEqual(observed, approved, 'Public predecessor changed after the plan was prepared');
}

export function exactCanary(text, rolloutIdSha256) {
  assert.match(rolloutIdSha256 ?? '', /^[0-9a-f]{64}$/);
  const value = parse(text);
  value.stagingPercentage = 0;
  value.dnaforgeCiRolloutIdSha256 = rolloutIdSha256;
  return stringify(value);
}

export function createNativeTransaction(plan, previous, canary, rolloutIdSha256) {
  assert.equal(Object.hasOwn(plan, 'rolloutId'), false, 'A plan must not carry the rollout ID');
  assert.match(rolloutIdSha256 ?? '', /^[0-9a-f]{64}$/);
  const { bindingSha256: planBinding, ...core } = plan;
  return bindState({ ...core, planBinding, rolloutIdSha256, previous, canary });
}

export function nativePhaseMarker(transaction, phase, nonce) {
  return {
    key: `humic/updates/transactions/${transaction.id}/native-state.json`,
    text:
      JSON.stringify(
        bindState({
          schema: NATIVE_STATE_SCHEMA,
          id: transaction.id,
          version: transaction.version,
          planBinding: transaction.planBinding,
          phase,
          nonce,
        })
      ) + '\n',
  };
}

export function loadNativeTransaction(plan, { r2, mirror }) {
  const key = `humic/updates/transactions/${plan.id}/native-transaction.json`;
  const errors = [];
  for (const read of [() => r2.get(key)?.text, () => mirror.read(key)]) {
    let text;
    try {
      text = read();
    } catch (error) {
      errors.push(error);
      continue;
    }
    if (!text) continue;
    const value = readState(text);
    assert.equal(
      value.planBinding,
      plan.bindingSha256,
      'Native transaction belongs to another candidate'
    );
    return value;
  }
  if (errors.length) throw new AggregateError(errors, 'Native transaction could not be recovered');
  return null;
}

const NATIVE_PHASE_JOBS = ['activate', 'macos', 'windows', 'restore', 'certify'];

export const QUALIFICATION_JOBS = ['qualify_macos', 'qualify_telemetry', 'qualify_windows'];

export const RELEASE_CHECK_JOBS = [...QUALIFICATION_JOBS, 'updater_predecessor'];

export function validateReleaseCompletionWorkflow(workflow) {
  for (const name of RELEASE_CHECK_JOBS)
    assert.ok(
      workflow.jobs.stage?.needs.includes(name),
      'Release plan does not wait for install qualification: ' + name
    );
  for (const name of [
    'stage',
    'approve',
    'beta',
    'native_canary',
    'stable',
    'native_production',
    'finalize',
  ]) {
    const job = workflow.jobs[name];
    assert.match(
      job?.if ?? '',
      /!cancelled\(\)/u,
      'Release step inherits optional ancestor skips: ' + name
    );
    for (const dependency of job.needs)
      assert.ok(
        job.if.includes('needs.' + dependency + ".result == 'success'"),
        'Release step does not require successful ' + dependency + ': ' + name
      );
  }
  const verdict = workflow.jobs.release_verdict;
  assert.equal(verdict?.if, '${{ always() }}', 'Release must reject missing required steps');
  for (const name of [
    'select',
    'macos',
    'windows',
    ...RELEASE_CHECK_JOBS,
    'stage',
    'approve',
    'beta',
    'native_canary',
    'stable',
    'native_production',
    'finalize',
    'restore_stable',
  ])
    assert.ok(verdict.needs.includes(name), 'Release verdict omits ' + name);
}

export function validateNativeReleaseWorkflow(workflow, nativeWorkflow) {
  const jobs = workflow.jobs;
  for (const [name, mode] of [
    ['native_canary', 'canary'],
    ['native_production', 'production'],
    ['restore_stable', 'restore'],
  ]) {
    assert.equal(jobs[name]?.uses, './.github/workflows/desktop-native-update.yml', name);
    assert.equal(jobs[name].with.mode, mode, name);
  }
  assert.ok(jobs.native_canary.needs.includes('approve'));
  assert.ok(jobs.native_canary.needs.includes('beta'));
  assert.ok(jobs.stable.needs.includes('native_canary'));
  assert.ok(jobs.native_production.needs.includes('stable'));
  assert.ok(jobs.finalize?.needs.includes('native_production'));
  assert.ok(jobs.restore_stable.if.includes('always()'));
  assert.ok(jobs.restore_stable.if.includes("needs.native_canary.result == 'success'"));
  for (const name of ['stable', 'native_production']) {
    assert.ok(jobs.restore_stable.needs.includes(name));
    assert.ok(jobs.restore_stable.if.includes(`needs.${name}.result != 'success'`));
  }
  for (const name of NATIVE_PHASE_JOBS) assert.ok(nativeWorkflow.jobs[name], name);
  assert.ok(nativeWorkflow.jobs.restore.if.includes('always()'));
  assert.ok(nativeWorkflow.jobs.certify.if.includes('always()'));
  for (const job of Object.values(nativeWorkflow.jobs)) {
    assert.equal(job['continue-on-error'], undefined);
    for (const step of job.steps ?? []) assert.equal(step['continue-on-error'], undefined);
  }
}

export function requireNativeJobs(jobs, mode, { lanes = 'exercised' } = {}) {
  assert.ok(['canary', 'production'].includes(mode), 'Unknown native mode');
  assert.ok(['exercised', 'not-exercised'].includes(lanes), 'Unknown lane expectation');
  const named = (name) =>
    jobs.filter((job) => job.name === name || job.name.endsWith(` / ${name}`));
  const required = NATIVE_PLATFORMS.map((platform) => `native-${mode}-${platform}`);
  if (lanes === 'not-exercised') {
    for (const job of jobs)
      assert.ok(
        !/(^|\/ )native-(canary|production)-(macos|windows)/.test(job.name) ||
          job.conclusion === 'skipped',
        `Native update lane ran in a dry run: ${job.name}`
      );
    return [
      ...required.map((name) => ({ id: null, name, conclusion: 'not-exercised' })),
      ...(mode === 'canary' ? [requireSuccessfulJob(named, 'native-canary-restore')] : []),
    ];
  }
  if (mode === 'canary') required.push('native-canary-restore');
  return required.map((name) => requireSuccessfulJob(named, name));
}

function requireSuccessfulJob(named, name) {
  const matches = named(name);
  assert.equal(matches.length, 1, `Native update lane is missing or ambiguous: ${name}`);
  const job = matches[0];
  assert.equal(job.status, 'completed', `Native update lane is unfinished: ${name}`);
  assert.equal(job.conclusion, 'success', `Native update lane failed: ${name}`);
  return { id: job.id, name, conclusion: job.conclusion };
}

export function validateOwnedTransition(transaction, current, authorities = ['r2', 'mirror']) {
  for (const authority of authorities) {
    for (const [key, old] of Object.entries(transaction.previous[authority])) {
      const text = authority === 'r2' ? (old?.text ?? null) : old;
      const actual = current[authority][key];
      const allowed = [
        text,
        transaction.canary[authority][key],
        transaction.production[authority][key],
      ];
      assert.ok(
        allowed.includes(actual),
        `Foreign ${authority} update state prevents restoration: ${key}`
      );
    }
  }
}

export async function restoreNativeTransition(transaction, { r2, mirror, verify, marker }) {
  assert.ok(marker?.key && marker?.text, 'A fresh public restoration marker is required');
  const current = { r2: {}, mirror: {} };
  const objects = {};
  const errors = [];
  const available = [];
  const markers = {};
  for (const authority of ['r2', 'mirror']) {
    try {
      for (const key of Object.keys(transaction.previous[authority])) {
        if (authority === 'r2') {
          objects[key] = r2.get(key);
          current.r2[key] = objects[key]?.text ?? null;
        } else current.mirror[key] = mirror.read(key);
      }
      markers[authority] = authority === 'r2' ? r2.get(marker.key) : mirror.read(marker.key);
      available.push(authority);
    } catch (error) {
      errors.push(error);
    }
  }
  validateOwnedTransition(transaction, current, available);
  for (const authority of available) {
    const text = authority === 'r2' ? markers.r2?.text : markers.mirror;
    if (!text) continue;
    const value = readState(text);
    assert.equal(value.id, transaction.id, 'Foreign native state marker');
    assert.equal(
      value.planBinding,
      transaction.planBinding,
      'Native marker belongs to another candidate'
    );
  }
  if (available.includes('r2')) {
    for (const [key, old] of Object.entries(transaction.previous.r2)) {
      try {
        if (old?.text === current.r2[key]) continue;
        if (old) r2.putText(key, old.text, objects[key]?.etag);
        else if (objects[key]) r2.remove(key);
      } catch (error) {
        errors.push(error);
      }
    }
    try {
      r2.putText(marker.key, marker.text, markers.r2?.etag);
    } catch (error) {
      errors.push(error);
    }
  }
  if (available.includes('mirror')) {
    try {
      mirror.write(
        { ...transaction.previous.mirror, [marker.key]: marker.text },
        `Restore native update transaction ${transaction.id}`
      );
    } catch (error) {
      errors.push(error);
    }
  }
  try {
    await verify({
      r2: {
        ...Object.fromEntries(
          Object.entries(transaction.previous.r2).map(([key, old]) => [key, old?.text ?? null])
        ),
        [marker.key]: marker.text,
      },
      mirror: { ...transaction.previous.mirror, [marker.key]: marker.text },
    });
  } catch (error) {
    errors.push(error);
  }
  if (errors.length) throw new AggregateError(errors, 'Native update restoration is incomplete');
}
