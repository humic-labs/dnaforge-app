import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  R2,
  PublicR2,
  assertPublishableVersion,
  channelManifests,
  createMirror,
  fetchPublicText,
  latestJson,
  mirrorConfig,
  moveChannelManifests,
  publicationTarget,
  verifiedPayloads,
  verifyAuthorities,
} from './desktop-publish-channel.mjs';
import {
  NATIVE_STATE_SCHEMA,
  NATIVE_PLATFORMS,
  bindState,
  readState,
  digest,
  deriveRolloutId,
  assertApprovedPredecessor,
  assertAuthorityParity,
  exactCanary,
  requireNativeJobs,
  restoreNativeTransition,
  createNativeTransaction,
  nativePhaseMarker,
  loadNativeTransaction,
} from '../lib/desktop-native-release-state.mjs';

export const PLATFORMS = {
  'macos-arm64': 'humic/updates/stable/arm64/latest-mac.yml',
  'macos-x64': 'humic/updates/stable/x64/latest-mac.yml',
  'windows-x64': 'humic/updates/stable/x64/latest.yml',
};
export const RELEASE_WORKFLOW = '.github/workflows/desktop-release.yml';
export const keyFor = (id, file) => `humic/updates/transactions/${id}/${file}.json`;

function githubJson(endpoint) {
  return JSON.parse(
    execFileSync('gh', ['api', endpoint], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 })
  );
}
const api = (state, endpoint) => githubJson(`repos/${state.repository}/${endpoint}`);

export function requireContext(state, env = process.env) {
  assert.equal(env.GITHUB_ACTIONS, 'true', 'Native release mutation requires GitHub Actions');
  assert.equal(state.repository, env.GITHUB_REPOSITORY, 'Native proof belongs to another repository');
  assert.equal(state.controllerRunId, env.GITHUB_RUN_ID, 'Native proof belongs to another run');
  assert.equal(state.controllerSha, env.GITHUB_SHA, 'Native proof belongs to another commit');
  assert.match(state.id, /^\d+-\d+$/);
}

function checkedState(path) {
  const state = readState(readFileSync(path, 'utf8'));
  requireContext(state);
  return state;
}

function jobsFor(state, attempt) {
  const jobs = [];
  for (let page = 1; ; page++) {
    const response = api(
      state,
      `actions/runs/${state.controllerRunId}/attempts/${attempt}/jobs?per_page=100&page=${page}`
    );
    jobs.push(...response.jobs);
    if (jobs.length >= response.total_count || response.jobs.length === 0) return jobs;
  }
}

export function latestJobAttempts(attempts) {
  const seen = new Map();
  for (const jobs of attempts) for (const job of jobs) if (!seen.has(job.name)) seen.set(job.name, job);
  return [...seen.values()];
}

function currentJobs(state, attempt = process.env.GITHUB_RUN_ATTEMPT) {
  const attempts = [];
  for (let value = Number(attempt); value >= 1; value -= 1) attempts.push(jobsFor(state, value));
  return latestJobAttempts(attempts);
}

export function requireReleaseAdmission(state, { run, jobs } = {}) {
  requireContext(state);
  run ??= api(state, `actions/runs/${state.controllerRunId}`);
  assert.equal(run.head_sha, state.controllerSha, 'The release run names another commit');
  assert.equal(run.path.split('@')[0], RELEASE_WORKFLOW, 'The release run is another workflow');
  assert.equal(run.event, 'push', 'Release publication requires a tag push');
  assert.equal(run.head_branch, `v${state.version}`, 'The release run belongs to another tag');
  const matches = (jobs ?? currentJobs(state)).filter((job) => job.name === 'approve');
  assert.equal(matches.length, 1, 'Protected release approval is missing');
  assert.equal(matches[0].status, 'completed', 'Protected release approval is unfinished');
  assert.equal(matches[0].conclusion, 'success', 'Protected release approval did not succeed');
}

export function selectNativeArtifacts(artifacts, version) {
  return Object.fromEntries(
    NATIVE_PLATFORMS.map((platform) => {
      const name = `desktop-${platform}-${version}`;
      const matches = artifacts.filter((item) => item.name === name && !item.expired);
      assert.ok(matches.length > 0, `Native artifact is missing: ${name}`);
      const item = matches.reduce((latest, next) => (next.id > latest.id ? next : latest));
      assert.match(item.digest ?? '', /^sha256:[0-9a-f]{64}$/);
      return [platform, { name, apiDigest: item.digest.slice(7), id: item.id }];
    })
  );
}

export function officialArtifacts(state, version) {
  const response = api(state, `actions/runs/${state.controllerRunId}/artifacts?per_page=100`);
  assert.ok(response.total_count <= 100, 'Artifact roster requires explicit pagination');
  return selectNativeArtifacts(response.artifacts, version);
}

async function payloadIdentity(dir, version) {
  return (await verifiedPayloads(dir, version)).map(({ name, sha256, size }) => ({
    name,
    sha256,
    size,
  }));
}

function laneExpectation(plan) {
  return plan.mode === 'dry-run' ? 'not-exercised' : 'exercised';
}

function requireTarget(plan) {
  const target = publicationTarget();
  assert.equal(plan.mode, target.mode, 'The plan was prepared for another publication mode');
  assert.equal(plan.prefix, target.prefix, 'The plan was prepared for another publication prefix');
  assertPublishableVersion(target, plan.version);
  return target;
}

function boundMirrorConfig(plan) {
  assert.deepEqual(mirrorConfig(), plan.mirror, 'The update mirror differs from the plan');
  return plan.mirror;
}

export class PublicMirror {
  constructor(config) {
    this.config = config;
  }
  readPublic(path, { fresh = false } = {}) {
    const suffix = fresh ? `?native_update=${Date.now()}` : '';
    return fetchPublicText(`${this.config.pagesUrl}/${path}${suffix}`);
  }
}

export async function currentStable(reader, platform, version) {
  const key = PLATFORMS[platform];
  assert.ok(key, `Unknown desktop platform: ${platform}`);
  const primary = await reader.readPublic(key);
  const fresh = await reader.readPublic(key, { fresh: true });
  assert.ok(primary, `The public stable feed is missing: ${key}`);
  assert.equal(primary, fresh, 'Primary stable feed is stale');
  return assertAuthorityParity(primary, fresh, version);
}

export async function loadPublishedTransaction(plan, { attempts = 30, delayMs = 10_000 } = {}) {
  const mirror = new PublicMirror(plan.mirror);
  let failure;
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    try {
      const text = await mirror.readPublic(keyFor(plan.id, 'native-transaction'), { fresh: true });
      assert.ok(text, 'The public native transaction is not visible yet');
      const transaction = readState(text);
      assert.equal(transaction.id, plan.id, 'Public native transaction names another plan');
      assert.equal(transaction.planBinding, plan.bindingSha256, 'Public native transaction belongs to another candidate');
      return transaction;
    } catch (error) {
      failure = error;
      if (attempt + 1 < attempts) await new Promise((resolve) => setTimeout(resolve, delayMs));
    }
  }
  throw failure;
}

export async function prepareNativeRelease({ version, dir, output, env = process.env }) {
  const mode = env.DESKTOP_PUBLICATION_MODE;
  assert.ok(mode === 'customer' || mode === 'dry-run', 'DESKTOP_PUBLICATION_MODE is required');
  const prefix = env.DESKTOP_PUBLICATION_PREFIX ?? '';
  assertPublishableVersion(
    { dryRun: mode === 'dry-run', prefix },
    version
  );
  const config = mirrorConfig(env);
  const context = {
    repository: env.GITHUB_REPOSITORY,
    controllerRunId: env.GITHUB_RUN_ID,
    controllerSha: env.GITHUB_SHA,
    version,
  };
  const artifacts = officialArtifacts(context, version);
  const payloads = await payloadIdentity(dir, version);
  const reader = new PublicMirror(config);
  const previous = {};
  for (const platform of Object.keys(PLATFORMS))
    previous[platform] = await currentStable(reader, platform, version);
  const productionMirror = channelManifests(
    'stable',
    dir,
    version,
    'https://feed.invalid',
    `https://github.com/${config.repo}/releases/download/v${version}`
  ).mirror;
  const plan = bindState({
    schema: NATIVE_STATE_SCHEMA,
    id: `${env.GITHUB_RUN_ID}-${env.GITHUB_RUN_ATTEMPT}`,
    repository: env.GITHUB_REPOSITORY,
    controllerRunId: env.GITHUB_RUN_ID,
    controllerSha: env.GITHUB_SHA,
    attempt: env.GITHUB_RUN_ATTEMPT,
    mode,
    prefix,
    version,
    sourceSha: env.GITHUB_SHA,
    mirror: config,
    artifacts,
    payloads,
    previous,
    productionMirror,
  });
  requireContext(plan, env);
  mkdirSync(output, { recursive: true });
  writeFileSync(join(output, 'native-plan.json'), JSON.stringify(plan, null, 2) + '\n');
  writeFileSync(join(output, 'approval.md'), renderPlanSummary(plan) + '\n');
  return plan;
}

export function renderPlanSummary(plan) {
  const lines = [
    `## Desktop release plan ${plan.version}`,
    '',
    `Mode: **${plan.mode}**${plan.mode === 'dry-run' ? ` (writes only to the candidates bucket under \`${plan.prefix}\`; the update mirror is plan-only)` : ''}.`,
    `Commit \`${plan.sourceSha}\`, run ${plan.controllerRunId} attempt ${plan.attempt}, plan \`${plan.bindingSha256}\`.`,
    `Update mirror: \`${plan.mirror.repo}\`.`,
    '',
    '| Platform | Current Stable |',
    '| --- | --- |',
    ...Object.entries(plan.previous).map(([platform, value]) => `| ${platform} | ${value.version} |`),
    '',
    '| Payload | SHA-256 | Bytes |',
    '| --- | --- | ---: |',
    ...plan.payloads.map((p) => `| ${p.name} | \`${p.sha256}\` | ${p.size} |`),
  ];
  return lines.join('\n');
}

function productionManifests(plan, dir, fallback) {
  const next = channelManifests(
    'stable',
    dir,
    plan.version,
    `${fallback}/desktop/${plan.version}`,
    `https://github.com/${plan.mirror.repo}/releases/download/v${plan.version}`
  );
  assert.deepEqual(next.mirror, plan.productionMirror, 'Mirror manifests differ from the plan');
  return {
    r2: {
      ...next.r2,
      'stable/latest.json': latestJson(plan.version, plan.payloads, new Date().toISOString()),
    },
    mirror: next.mirror,
  };
}

function canaryRolloutIdSha256(plan, env = process.env) {
  if (plan.mode === 'dry-run') return digest(randomUUID());
  return digest(deriveRolloutId(env.DESKTOP_CANARY_ROLLOUT_KEY, plan.id, plan.bindingSha256));
}

function ownedMarker(transaction, r2, mirror) {
  const key = nativePhaseMarker(transaction, 'unused', 'unused').key;
  const current = { r2: r2.get(key), mirror: mirror?.read(key) ?? null };
  for (const text of [current.r2?.text, current.mirror]) {
    if (!text) continue;
    const value = readState(text);
    assert.equal(value.id, transaction.id, 'Foreign native state marker');
    assert.equal(
      value.planBinding,
      transaction.planBinding,
      'Native marker belongs to another candidate'
    );
  }
  return { key, ...current };
}

export function prepareProductionActivation({ transaction, r2, mirror, next, extra }) {
  const current = ownedMarker(transaction, r2, mirror);
  assert.ok(current.r2?.text, 'Canary restoration has no public phase marker');
  assert.equal(current.r2.text, current.mirror, 'Canary restoration metadata disagrees');
  assert.equal(readState(current.r2.text).phase, 'restored');
  const marker = nativePhaseMarker(transaction, 'production', randomUUID());
  next.mirror[marker.key] = marker.text;
  extra[marker.key] = marker.text;
  return {
    r2: { ...transaction.previous.r2, [marker.key]: current.r2 },
    mirror: { ...transaction.previous.mirror, [marker.key]: current.mirror },
  };
}

export async function verifyProductionState(transaction, { r2, mirror }, options = {}) {
  const key = nativePhaseMarker(transaction, 'unused', 'unused').key;
  const text = await r2.readPublic(key, { fresh: true });
  assert.ok(text, 'Production activation marker is missing');
  const marker = readState(text);
  assert.equal(marker.id, transaction.id, 'Foreign native state marker');
  assert.equal(marker.planBinding, transaction.planBinding, 'Native marker belongs to another candidate');
  assert.equal(marker.phase, 'production');
  return verifyAuthorities(
    {
      r2: { ...transaction.production.r2, [key]: text },
      mirror: { ...transaction.production.mirror, [key]: text },
    },
    { r2, mirror },
    { attempts: 30, delayMs: 5000, cacheBust: true, ...options }
  );
}

async function activate(plan, dir, r2, mirror) {
  requireReleaseAdmission(plan);
  assert.deepEqual(officialArtifacts(plan, plan.version), plan.artifacts, 'Native artifacts changed');
  assert.deepEqual(await payloadIdentity(dir, plan.version), plan.payloads, 'Candidate payloads changed');
  const rolloutIdSha256 = canaryRolloutIdSha256(plan);
  const transactionKey = keyFor(plan.id, 'native-transaction');
  const stored = r2.get(transactionKey);
  let transaction;
  if (stored) {
    transaction = readState(stored.text);
    assert.equal(transaction.planBinding, plan.bindingSha256);
    if (plan.mode === 'customer')
      assert.equal(transaction.rolloutIdSha256, rolloutIdSha256, 'The canary rollout key changed');
  } else {
    const fallback = r2.publicUrl;
    const production = productionManifests(plan, dir, fallback);
    const previous = { r2: {}, mirror: {} };
    for (const key of Object.keys(production.r2)) {
      previous.r2[key] = r2.get(key);
      assert.ok(previous.r2[key], `Missing stable rollback object: ${key}`);
    }
    for (const key of Object.keys(production.mirror)) {
      previous.mirror[key] = mirror.read(key);
      assert.ok(previous.mirror[key], `Missing stable rollback object: ${key}`);
    }
    for (const [platform, key] of Object.entries(PLATFORMS)) {
      assertApprovedPredecessor(
        assertAuthorityParity(previous.mirror[key], previous.r2[key].text, plan.version),
        plan.previous[platform]
      );
    }
    const canary = { r2: {}, mirror: {} };
    for (const authority of ['r2', 'mirror']) {
      for (const [key, text] of Object.entries(production[authority])) {
        if (key.startsWith('humic/') && key.endsWith('.yml'))
          canary[authority][key] = exactCanary(text, rolloutIdSha256);
      }
    }
    transaction = createNativeTransaction(
      { ...plan, fallback, production },
      previous,
      canary,
      rolloutIdSha256
    );
    const path = join(process.env.RUNNER_TEMP, 'native-transaction.json');
    writeFileSync(path, JSON.stringify(transaction, null, 2) + '\n');
    r2.putOnce(transactionKey, path, digest(readFileSync(path)));
  }
  const current = ownedMarker(transaction, r2, mirror);
  const marker = nativePhaseMarker(transaction, 'canary', randomUUID());
  const transactionText = JSON.stringify(transaction, null, 2) + '\n';
  const previousMirrorTransaction = mirror.read(transactionKey);
  assert.ok(
    previousMirrorTransaction === null || previousMirrorTransaction === transactionText,
    'Foreign public native transaction'
  );
  const next = {
    r2: transaction.canary.r2,
    mirror: {
      ...transaction.canary.mirror,
      [marker.key]: marker.text,
      [transactionKey]: transactionText,
    },
  };
  await moveChannelManifests({
    channel: 'stable',
    version: plan.version,
    next,
    extra: { [marker.key]: marker.text },
    r2,
    mirror,
    expectedPrevious: {
      r2: { ...transaction.previous.r2, [marker.key]: current.r2 },
      mirror: {
        ...transaction.previous.mirror,
        [marker.key]: current.mirror,
        [transactionKey]: previousMirrorTransaction,
      },
    },
    verify: () =>
      verifyAuthorities(
        { r2: { ...next.r2, [marker.key]: marker.text }, mirror: next.mirror },
        { r2, mirror },
        { attempts: 30, delayMs: 5000, cacheBust: true }
      ),
  });
  return transaction;
}

function storedTransaction(plan, r2) {
  const transaction = readState(r2.get(keyFor(plan.id, 'native-transaction'))?.text ?? 'null');
  assert.equal(transaction.planBinding, plan.bindingSha256, 'Native transaction belongs to another candidate');
  return transaction;
}

export async function requireCanaryAcceptance({ r2, version, dir, env = process.env }) {
  assert.ok(env.DESKTOP_NATIVE_PLAN, 'Stable publication requires the native update plan');
  const plan = checkedState(env.DESKTOP_NATIVE_PLAN);
  assert.equal(plan.version, version);
  assert.equal(plan.mode, r2.target.mode, 'The plan was prepared for another publication mode');
  assert.equal(plan.prefix, r2.prefix, 'The plan was prepared for another publication prefix');
  requireReleaseAdmission(plan);
  assert.deepEqual(await payloadIdentity(dir, version), plan.payloads, 'Stable payloads differ from the plan');
  const transaction = storedTransaction(plan, r2);
  requireNativeJobs(currentJobs(plan), 'canary', { lanes: laneExpectation(plan) });
  return transaction;
}

async function main() {
  const [mode, version, dir, path] = process.argv.slice(2);
  if (mode === 'prepare') return prepareNativeRelease({ version, dir, output: path });
  const plan = checkedState(path);
  assert.equal(plan.version, version);
  if (mode.startsWith('certify-')) {
    const acceptanceMode = mode.slice('certify-'.length);
    const lanes = laneExpectation(plan);
    const jobs = requireNativeJobs(currentJobs(plan), acceptanceMode, { lanes });
    const receipt = bindState({
      schema: NATIVE_STATE_SCHEMA,
      mode: acceptanceMode,
      planBinding: plan.bindingSha256,
      verificationAttempt: process.env.GITHUB_RUN_ATTEMPT,
      lanes,
      jobs,
    });
    writeFileSync(
      join(process.env.RUNNER_TEMP, `native-${acceptanceMode}-receipt.json`),
      JSON.stringify(receipt, null, 2) + '\n'
    );
    console.log(
      lanes === 'exercised'
        ? `Native ${acceptanceMode} update accepted on ${jobs.length} lanes.`
        : `DRY RUN: native ${acceptanceMode} installed-update lanes were NOT exercised.`
    );
    return;
  }
  if (mode === 'check-production') {
    if (plan.mode === 'dry-run') {
      console.log('DRY RUN: the public production feeds were not moved, so there is nothing public to check.');
      return;
    }
    requireReleaseAdmission(plan);
    requireNativeJobs(currentJobs(plan), 'canary');
    const transaction = await loadPublishedTransaction(plan);
    return verifyProductionState(transaction, {
      r2: new PublicR2(transaction.fallback),
      mirror: new PublicMirror(plan.mirror),
    });
  }
  const target = requireTarget(plan);
  const config = boundMirrorConfig(plan);
  const r2 = new R2(target);
  if (mode === 'activate')
    return activate(
      plan,
      dir,
      r2,
      createMirror(target, version, 'stable', { r2, prerelease: true, config })
    );
  let instance;
  const getMirror = () =>
    (instance ??= createMirror(target, version, 'stable', { r2, prerelease: true, config }));
  const mirror = {
    read: (key) => getMirror().read(key),
    write: (changes, message) => getMirror().write(changes, message),
    readPublic: (key, options) => getMirror().readPublic(key, options),
  };
  if (mode === 'restore') {
    const transaction = loadNativeTransaction(plan, { r2, mirror });
    if (!transaction) {
      console.log('No native transaction was recorded; the stable feeds were never moved.');
      return;
    }
    return restoreNativeTransition(transaction, {
      r2,
      mirror,
      marker: nativePhaseMarker(transaction, 'restored', randomUUID()),
      verify: (expected) =>
        verifyAuthorities(expected, { r2, mirror }, { attempts: 30, delayMs: 5000, cacheBust: true }),
    });
  }
  if (mode === 'finalize') {
    requireReleaseAdmission(plan);
    assert.deepEqual(await payloadIdentity(dir, version), plan.payloads, 'Final payloads differ from the plan');
    const transaction = storedTransaction(plan, r2);
    requireNativeJobs(currentJobs(plan), 'production', { lanes: laneExpectation(plan) });
    await verifyProductionState(transaction, { r2, mirror });
    getMirror().markLatest();
    return;
  }
  throw new Error(`Unknown native release operation: ${mode}`);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    console.error(error);
    process.exitCode = 1;
  });
}
