import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { sha256File } from './desktop-publish-channel.mjs';
import { loadPublishedTransaction } from './desktop-native-release.mjs';
import { compiledUpdateAuthority } from '../lib/patch-update-feed-base.mjs';
import { deriveRolloutId, digest, readState } from '../lib/desktop-native-release-state.mjs';

export const ROLLOUT_ID_PLACEHOLDER = 'XXXXXXXX-XXXX-XXXX-XXXX-XXXXXXXXXXXX';

export function candidateName(platform, version) {
  return platform === 'windows-x64'
    ? `DNAForge-Setup-${version}.exe`
    : `DNAForge-${version}${platform === 'macos-arm64' ? '-arm64' : ''}-mac.zip`;
}

export function predecessorName(platform, version) {
  return platform === 'windows-x64'
    ? `DNAForge-Setup-${version}.exe`
    : `DNAForge-${version}${platform === 'macos-arm64' ? '-arm64' : ''}.dmg`;
}

export function rolloutIdFor(plan, transaction, key) {
  const rolloutId = deriveRolloutId(key, plan.id, plan.bindingSha256);
  assert.equal(
    digest(rolloutId),
    transaction.rolloutIdSha256,
    'The canary rollout key differs from the one that published the canary feed'
  );
  return rolloutId;
}

export function redactRolloutId(root, rolloutId) {
  const needles = [rolloutId.toLowerCase(), rolloutId.toUpperCase()].map((value) =>
    Buffer.from(value, 'utf8')
  );
  const placeholder = Buffer.from(ROLLOUT_ID_PLACEHOLDER, 'utf8');
  const redacted = [];
  const visit = (path) => {
    for (const entry of readdirSync(path, { withFileTypes: true })) {
      const full = join(path, entry.name);
      if (entry.isDirectory()) {
        visit(full);
        continue;
      }
      if (!entry.isFile()) continue;
      const bytes = readFileSync(full);
      let changed = false;
      for (const needle of needles) {
        for (let at = bytes.indexOf(needle); at !== -1; at = bytes.indexOf(needle, at)) {
          placeholder.copy(bytes, at);
          changed = true;
        }
      }
      if (changed) {
        writeFileSync(full, bytes);
        redacted.push(full);
      }
    }
  };
  visit(root);
  return redacted;
}

function findOne(root, name) {
  const found = [];
  const visit = (path) => {
    for (const entry of readdirSync(path, { withFileTypes: true })) {
      const full = join(path, entry.name);
      if (entry.isDirectory()) visit(full);
      else if (entry.name === name) found.push(full);
    }
  };
  visit(root);
  assert.equal(found.length, 1, `Expected exactly one ${name}`);
  return found[0];
}

function command(name, args, env = process.env) {
  const result = spawnSync(name, args, { stdio: 'inherit', env });
  if (result.error) throw result.error;
  assert.equal(result.status, 0, `${name} failed: ${result.status}`);
}

export function readAcceptanceIdentity(text) {
  return Object.fromEntries(
    text
      .trim()
      .split('\n')
      .map((line) => {
        const index = line.indexOf('=');
        assert.ok(index > 0, 'Native identity line is malformed');
        return [line.slice(0, index), line.slice(index + 1).trim()];
      })
  );
}

export async function downloadPredecessor(mirrorRepo, platform, previous) {
  const name = predecessorName(platform, previous);
  const dir = join(process.env.RUNNER_TEMP, 'native-previous');
  mkdirSync(dir, { recursive: true });
  const release = JSON.parse(
    execFileSync('gh', ['api', `repos/${mirrorRepo}/releases/tags/v${previous}`], {
      encoding: 'utf8',
    })
  );
  assert.equal(release.draft, false, 'The predecessor release is a draft');
  assert.equal(release.prerelease, false, 'The predecessor release is not a Stable release');
  const assets = release.assets.filter((asset) => asset.name === name);
  assert.equal(assets.length, 1, `The predecessor release has no single ${name}`);
  command('gh', ['release', 'download', `v${previous}`, '--repo', mirrorRepo, '--pattern', name, '--dir', dir]);
  const path = join(dir, name);
  assert.equal(
    assets[0].digest,
    `sha256:${await sha256File(path)}`,
    'Published predecessor bytes changed'
  );
  return path;
}

async function run(platform, mode, planPath, artifactsDir, evidenceDir) {
  assert.equal(process.env.GITHUB_ACTIONS, 'true');
  assert.equal(process.env.DNAFORGE_ACCEPTANCE_RUNNER_ENVIRONMENT, 'github-hosted');
  assert.ok(['canary', 'production'].includes(mode));
  const plan = readState(readFileSync(planPath, 'utf8'));
  assert.equal(plan.mode, 'customer', 'Native lanes run only for customer releases');
  assert.equal(plan.controllerRunId, process.env.GITHUB_RUN_ID);
  assert.equal(plan.controllerSha, process.env.GITHUB_SHA);
  const previous = plan.previous[platform]?.version;
  assert.ok(previous, `No bound predecessor for ${platform}`);
  const transaction = await loadPublishedTransaction(plan);
  const rolloutId =
    mode === 'canary' ? rolloutIdFor(plan, transaction, process.env.DESKTOP_CANARY_ROLLOUT_KEY) : '';
  if (rolloutId) console.log(`::add-mask::${rolloutId}`);
  mkdirSync(evidenceDir, { recursive: true });
  const name = candidateName(platform, plan.version);
  const candidatePath = join(artifactsDir, name);
  const expected = plan.payloads.find((payload) => payload.name === name);
  assert.ok(expected, 'Candidate payload is not bound by the plan');
  assert.equal(await sha256File(candidatePath), expected.sha256, 'Native candidate bytes changed');
  const previousPath = await downloadPredecessor(plan.mirror.repo, platform, previous);
  const expanded = join(process.env.RUNNER_TEMP, 'native-candidate');
  mkdirSync(expanded, { recursive: true });
  let asar;
  if (platform === 'windows-x64') {
    command('7z', ['x', candidatePath, `-o${expanded}`, '-y']);
    const archive = findOne(expanded, 'app-64.7z');
    const unpacked = join(expanded, 'application');
    command('7z', ['x', archive, `-o${unpacked}`, '-y']);
    asar = findOne(unpacked, 'app.asar');
  } else {
    command('ditto', ['-x', '-k', candidatePath, expanded]);
    asar = join(expanded, 'DNAForge.app/Contents/Resources/app.asar');
    for (const [kind, path] of [
      ['app', join(expanded, 'DNAForge.app')],
      ['dmg', previousPath],
    ])
      command(process.execPath, [
        'scripts/release/verify-macos-signed-artifact.mjs',
        kind,
        process.env.DNAFORGE_MAC_EXPECTED_SIGNER,
        path,
      ]);
  }
  const primaryFeedBase = `${plan.mirror.pagesUrl}/humic`;
  const fallbackFeedBase = `${transaction.fallback}/humic`;
  const asarSha256 = await sha256File(asar);
  const candidateFallback = compiledUpdateAuthority({
    asarPath: asar,
    position: 2,
    primaryFeedBase,
  });
  assert.ok(candidateFallback, 'Candidate does not seal its update authorities');
  const acceptanceMode = mode === 'canary' ? 'steady-state' : 'production';
  const env = {
    ...process.env,
    SOURCE_RUN_ID: plan.controllerRunId,
    SOURCE_SHA: plan.sourceSha,
    SOURCE_ATTEMPT_ID: `${plan.controllerRunId}-${process.env.GITHUB_RUN_ATTEMPT}`,
  };
  delete env.DESKTOP_CANARY_ROLLOUT_KEY;
  if (platform === 'windows-x64') {
    command(
      'pwsh',
      [
        '-NoLogo',
        '-NoProfile',
        '-File',
        'apps/desktop/scripts/verify-windows-public-update-from-previous-version.ps1',
        '-PreviousInstallerPath',
        previousPath,
        '-PreviousVersion',
        previous,
        '-CandidateVersion',
        plan.version,
        '-ExpectedCandidateAsarSha256',
        asarSha256,
        '-ExpectedCandidateInstallerSha256',
        expected.sha256,
        '-PrimaryUpdateFeedBase',
        primaryFeedBase,
        '-FallbackUpdateFeedBase',
        fallbackFeedBase,
        '-CandidateFallbackUpdateFeedBase',
        candidateFallback,
        '-CanaryMode',
        acceptanceMode,
        '-RolloutId',
        rolloutId,
        '-LogDir',
        evidenceDir,
        '-RestartThroughRenderer',
      ],
      env
    );
  } else {
    command(
      'bash',
      [
        'scripts/release/verify-update-from-previous-version.sh',
        plan.version,
        platform.slice('macos-'.length),
        previous,
      ],
      {
        ...env,
        PREVIOUS_DMG_PATH: previousPath,
        EXPECTED_CANDIDATE_ASAR_SHA256: asarSha256,
        PRIMARY_UPDATE_FEED_BASE: primaryFeedBase,
        FALLBACK_UPDATE_FEED_BASE: fallbackFeedBase,
        CANDIDATE_FALLBACK_UPDATE_FEED_BASE: candidateFallback,
        UPDATE_MIRROR_REPO: plan.mirror.repo,
        CANARY_MODE: acceptanceMode,
        ROLLOUT_ID: rolloutId,
        UPDATE_ACCEPTANCE_EVIDENCE_DIR: evidenceDir,
      }
    );
  }
  const values = readAcceptanceIdentity(
    readFileSync(join(evidenceDir, 'acceptance-identity.txt'), 'utf8')
  );
  for (const [key, value] of Object.entries({
    source_run_id: plan.controllerRunId,
    source_sha: plan.sourceSha,
    previous_version: previous,
    candidate_version: plan.version,
    acceptance_mode: acceptanceMode,
    user_data_preserved: 'true',
    candidate_app_asar_sha256: asarSha256,
    candidate_connection_refused_verified: 'true',
    fallback_payload_fresh: 'true',
    database_preserved: 'true',
    renderer_ready: 'true',
  }))
    assert.equal(values[key], value, `Native journey did not establish ${key}`);
  if (platform === 'windows-x64') assert.equal(values.restart_action, 'renderer');
}

async function redact(planPath, evidenceDir) {
  const plan = readState(readFileSync(planPath, 'utf8'));
  const transaction = await loadPublishedTransaction(plan, { attempts: 3, delayMs: 5000 });
  const rolloutId = rolloutIdFor(plan, transaction, process.env.DESKTOP_CANARY_ROLLOUT_KEY);
  console.log(`::add-mask::${rolloutId}`);
  mkdirSync(evidenceDir, { recursive: true });
  const files = redactRolloutId(evidenceDir, rolloutId);
  console.log(`Redacted the canary rollout ID from ${files.length} evidence files.`);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [operation, ...args] = process.argv.slice(2);
  (operation === 'redact' ? redact(...args) : run(operation, ...args)).catch((error) => {
    console.error(error);
    process.exitCode = 1;
  });
}
