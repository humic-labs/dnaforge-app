#!/usr/bin/env node

import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { verifyPlatformArtifact } from './desktop-publication-artifacts.mjs';
import { mirrorConfig, sha256File } from './desktop-publish-channel.mjs';
import { PLATFORMS, PublicMirror, currentStable } from './desktop-native-release.mjs';
import { downloadPredecessor, predecessorName as installerName } from './desktop-native-lane.mjs';
import { verifyTelemetryCanaryArtifact } from './telemetry-canary-artifact.mjs';
import { assessCanaryRows, forwardedCanaryRows } from './posthog-query.mjs';
import { canaryAccountId, expectedReleaseIdentity } from './require-release-telemetry-proof.mjs';
import { decodeIngestionEvents } from '../../tools/devops/analytics/posthog-ingestion-decode.mjs';

const env = process.env;
const VERSION = /^\d+\.\d+\.\d+(-rc\.\d+)?$/u;

export function releaseChannel(version) {
  assert.match(version ?? '', VERSION, 'Qualification requires an X.Y.Z or X.Y.Z-rc.N version');
  return version.includes('-') ? 'closed_beta' : 'prod';
}

export function requirePlaywrightPass(report, minimum = 1) {
  const stats = report?.stats;
  assert.ok(stats && typeof stats === 'object', 'Playwright report has no stats');
  assert.equal(stats.unexpected, 0, `Playwright reported ${stats.unexpected} failed tests`);
  assert.equal(stats.flaky, 0, `Playwright reported ${stats.flaky} flaky tests`);
  assert.equal(stats.skipped, 0, `Playwright skipped ${stats.skipped} tests`);
  assert.ok(
    stats.expected >= minimum,
    `Playwright passed ${stats.expected} tests; ${minimum} required`
  );
  return stats.expected;
}

function command(name, args, options = {}) {
  const result = spawnSync(name, args, { stdio: 'inherit', ...options });
  if (result.error) throw result.error;
  assert.equal(result.status, 0, `${name} failed with exit ${result.status}`);
}

function exportEnvironment(values) {
  for (const [key, value] of Object.entries(values)) {
    assert.ok(!String(value).includes('\n'), `Invalid environment value ${key}`);
    env[key] = String(value);
    appendFileSync(env.GITHUB_ENV, `${key}=${value}\n`);
  }
}

function evidence(name, value) {
  const dir = join(env.RUNNER_TEMP, 'evidence');
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, name), `${JSON.stringify(value, null, 2)}\n`);
}

async function verifiedInstaller(platform, dir) {
  const version = env.VERSION;
  releaseChannel(version);
  const { listed } = await verifyPlatformArtifact(dir, platform, version);
  const name = installerName(platform, version);
  const path = join(dir, name);
  return {
    path,
    identity: {
      platform,
      version,
      sourceSha: env.GITHUB_SHA,
      runId: env.GITHUB_RUN_ID,
      runAttempt: env.GITHUB_RUN_ATTEMPT,
      installer: name,
      installerSha256: listed.get(name),
      files: Object.fromEntries(listed),
    },
  };
}

function markBrowserDownload(path) {
  command('xattr', [
    '-w',
    'com.apple.quarantine',
    `0083;${Math.floor(Date.now() / 1000).toString(16)};DNAForgeQualify;${randomUUID().toUpperCase()}`,
    path,
  ]);
}

async function preparePublishedMacos() {
  assert.ok(['arm64', 'x64'].includes(env.ARCH), 'ARCH must be arm64 or x64');
  const platform = `macos-${env.ARCH}`;
  const { repo } = mirrorConfig();
  const candidate = await downloadPredecessor(repo, platform, env.VERSION);
  const previous = await downloadPredecessor(repo, platform, env.STABLE);
  markBrowserDownload(candidate);
  exportEnvironment({ CANDIDATE_DMG: candidate, PREVIOUS_DMG: previous });
}

export async function livePredecessors(reader, version) {
  const versions = new Set();
  for (const platform of Object.keys(PLATFORMS))
    versions.add((await currentStable(reader, platform, version)).version);
  return [...versions].sort();
}

async function preparePredecessors() {
  assert.match(env.VERSION ?? '', VERSION, 'VERSION must be a release version');
  const versions = await livePredecessors(new PublicMirror(mirrorConfig()), env.VERSION);
  evidence('updater-predecessors.json', { candidate: env.VERSION, predecessors: versions });
  exportEnvironment({ PREDECESSORS: versions.join(' ') });
}

async function prepareMacos(dir) {
  assert.ok(['arm64', 'x64'].includes(env.ARCH), 'ARCH must be arm64 or x64');
  const platform = `macos-${env.ARCH}`;
  const { path, identity } = await verifiedInstaller(platform, resolve(dir));
  const mirror = mirrorConfig();
  const stable = (await currentStable(new PublicMirror(mirror), platform, env.VERSION)).version;
  const previous = await downloadPredecessor(mirror.repo, platform, stable);
  markBrowserDownload(path);
  evidence('artifact-identity.json', {
    ...identity,
    previous: {
      version: stable,
      repository: mirror.repo,
      installer: installerName(platform, stable),
      installerSha256: await sha256File(previous),
    },
  });
  exportEnvironment({ CANDIDATE_DMG: path, PREVIOUS_DMG: previous, STABLE: stable });
}

function extractMacos() {
  const directory = join(env.RUNNER_TEMP, 'installed');
  const mount = join(directory, 'mount');
  const app = join(directory, 'DNAForge.app');
  mkdirSync(mount, { recursive: true });
  command('hdiutil', ['attach', '-nobrowse', '-readonly', '-mountpoint', mount, env.CANDIDATE_DMG]);
  try {
    command('ditto', [join(mount, 'DNAForge.app'), app]);
  } finally {
    command('hdiutil', ['detach', mount]);
  }
  exportEnvironment({ WAYPOINT_APP_PATH: app });
}

async function prepareTelemetry(dir) {
  const { path, identity } = await verifiedInstaller('macos-arm64', resolve(dir));
  const mount = join(env.RUNNER_TEMP, 'telemetry-mount');
  mkdirSync(mount, { recursive: true });
  command('hdiutil', ['attach', path, '-mountpoint', mount, '-nobrowse', '-readonly', '-quiet']);
  const asar = join(mount, 'DNAForge.app/Contents/Resources/app.asar');
  const buildTag = `v${env.VERSION}`;
  const report = verifyTelemetryCanaryArtifact({ asarPath: asar, expectedBuildTag: buildTag });
  assert.ok(report.ok, `Signed app cannot run the telemetry canary: ${report.failures.join('; ')}`);
  const canaryId = randomUUID();
  const accountId = randomUUID();
  evidence('telemetry-identity.json', {
    ...identity,
    buildTag,
    releaseChannel: releaseChannel(env.VERSION),
    environment: 'production',
    canaryId,
    accountId,
    ingestOrigin: report.host,
    publicProjectKeySha256Prefix: report.keyFingerprint,
    appAsarSha256: await sha256File(asar),
  });
  console.log(
    `Telemetry canary ${canaryId} for ${buildTag} via ${report.host}, project key sha256 ${report.keyFingerprint}`
  );
  exportEnvironment({
    WAYPOINT_APP_PATH: join(mount, 'DNAForge.app'),
    DNAFORGE_PACKAGED_APP_EXECUTABLE: join(mount, 'DNAForge.app/Contents/MacOS/DNAForge'),
    POSTHOG_API_KEY: report.apiKey,
    POSTHOG_UPSTREAM_HOST: report.host,
    DNAFORGE_TELEMETRY_CANARY_ID: canaryId,
    DNAFORGE_TELEMETRY_CANARY_ACCOUNT_ID: accountId,
    DNAFORGE_TELEMETRY_ENVIRONMENT: 'production',
    DNAFORGE_TELEMETRY_FORWARDED_REQUESTS: join(env.RUNNER_TEMP, 'telemetry-forwarded.jsonl'),
  });
}

function cleanupTelemetry() {
  const mount = join(env.RUNNER_TEMP, 'telemetry-mount');
  if (existsSync(join(mount, 'DNAForge.app'))) command('hdiutil', ['detach', mount]);
}

async function prepareWindows(dir) {
  const { path, identity } = await verifiedInstaller('windows-x64', resolve(dir));
  evidence('artifact-identity.json', identity);
  exportEnvironment({ INSTALLER: path });
}

function prepareDatabases(dir) {
  command(
    'uv',
    [
      'run',
      '--locked',
      '--project',
      'apps/api',
      'python',
      '-c',
      'import os\nfrom pathlib import Path\nfrom src.annotation.setup import download_databases, validate_databases\ndata_dir = Path(os.environ["WAYPOINT_DATA_DIR"]) / "annotation"\nif not validate_databases(data_dir) and not download_databases(data_dir).get("success"):\n raise RuntimeError("annotation database download failed")\nif not validate_databases(data_dir):\n raise RuntimeError(f"annotation databases invalid at {data_dir}")',
    ],
    { env: { ...env, WAYPOINT_DATA_DIR: resolve(dir), PYTHONPATH: resolve('apps/api') } }
  );
}

export function assessForwardedSession(lines, { version, canaryId, accountId }) {
  const requests = lines
    .split('\n')
    .filter(Boolean)
    .map((line) => JSON.parse(line));
  const events = requests.flatMap((request) =>
    decodeIngestionEvents({
      raw: Buffer.from(request.body, 'base64'),
      headers: request.headers,
      search: request.search,
    })
  );
  const rows = forwardedCanaryRows(events, canaryId);
  const identity = expectedReleaseIdentity(version);
  const summary = { requests: requests.length, events: events.length, canaryRows: rows.length };
  const sessionAccount = canaryAccountId(rows);
  if (sessionAccount !== accountId)
    return {
      ...summary,
      ok: false,
      failures: ['no single identified synthetic account matches the assigned canary account'],
    };
  const report = assessCanaryRows(rows, {
    canaryId,
    accountId,
    environment: 'production',
    appVersion: identity.appVersion,
    buildTag: identity.buildTag,
    platformFamily: 'macos',
    releaseChannel: identity.releaseChannel,
  });
  return { ...summary, ok: report.ok, failures: report.failures };
}

function requireTelemetrySession() {
  const result = assessForwardedSession(
    readFileSync(env.DNAFORGE_TELEMETRY_FORWARDED_REQUESTS, 'utf8'),
    {
      version: env.VERSION,
      canaryId: env.DNAFORGE_TELEMETRY_CANARY_ID,
      accountId: env.DNAFORGE_TELEMETRY_CANARY_ACCOUNT_ID,
    }
  );
  evidence('telemetry-session-assessment.json', result);
  assert.ok(
    result.ok,
    `The session PostHog accepted from this signed app would fail the release telemetry proof: ${result.failures.join('; ')}`
  );
  console.log(
    `The release telemetry checks pass on ${result.canaryRows} canary events PostHog accepted from this signed app`
  );
}

function requirePlaywright(path, minimum = '1') {
  const passed = requirePlaywrightPass(JSON.parse(readFileSync(path, 'utf8')), Number(minimum));
  console.log(`Playwright passed ${passed} tests with none skipped`);
}

const operations = {
  'prepare-macos': prepareMacos,
  'prepare-published-macos': preparePublishedMacos,
  'extract-macos': extractMacos,
  'prepare-telemetry': prepareTelemetry,
  'cleanup-telemetry': cleanupTelemetry,
  'prepare-windows': prepareWindows,
  'prepare-databases': prepareDatabases,
  'prepare-predecessors': preparePredecessors,
  'require-playwright': requirePlaywright,
  'require-telemetry-session': requireTelemetrySession,
};

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [operation, ...args] = process.argv.slice(2);
  Promise.resolve()
    .then(() => {
      assert.ok(
        Object.hasOwn(operations, operation ?? ''),
        `Unknown qualification operation: ${operation}`
      );
      return operations[operation](...args);
    })
    .catch((error) => {
      console.error(error.stack || error.message);
      process.exitCode = 1;
    });
}
