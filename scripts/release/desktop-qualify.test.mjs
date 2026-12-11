import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { gzipSync } from 'node:zlib';
import { currentStable } from './desktop-native-release.mjs';
import {
  assessForwardedSession,
  livePredecessors,
  releaseChannel,
  requirePlaywrightPass,
} from './desktop-qualify.mjs';

function windowsArtifact(root, version, { tamper = false } = {}) {
  const dir = join(root, 'candidate');
  mkdirSync(dir, { recursive: true });
  const files = [
    `DNAForge-Setup-${version}.exe`,
    `DNAForge-Setup-${version}.exe.blockmap`,
    'latest.yml',
  ];
  const lines = files.map((name) => {
    writeFileSync(join(dir, name), `bytes of ${name}`);
    return `${createHash('sha256').update(`bytes of ${name}`).digest('hex')}  ${name}`;
  });
  writeFileSync(join(dir, 'SHA256SUMS-windows-x64'), `${lines.join('\n')}\n`);
  if (tamper) writeFileSync(join(dir, files[0]), 'replaced');
  return dir;
}

function prepareWindows(root, dir, version) {
  const githubEnv = join(root, 'github-env');
  writeFileSync(githubEnv, '');
  const result = spawnSync(
    process.execPath,
    ['scripts/release/desktop-qualify.mjs', 'prepare-windows', dir],
    {
      encoding: 'utf8',
      env: {
        ...process.env,
        VERSION: version,
        RUNNER_TEMP: root,
        GITHUB_ENV: githubEnv,
        GITHUB_SHA: 'a'.repeat(40),
        GITHUB_RUN_ID: '7',
        GITHUB_RUN_ATTEMPT: '1',
      },
    }
  );
  return { ...result, githubEnv: readFileSync(githubEnv, 'utf8') };
}

test('a Windows installer is handed on only after it matches its SHA256SUMS', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'desktop-qualify-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const dir = windowsArtifact(root, '1.2.3-rc.4');
  const result = prepareWindows(root, dir, '1.2.3-rc.4');
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.githubEnv, `INSTALLER=${join(dir, 'DNAForge-Setup-1.2.3-rc.4.exe')}\n`);
  const identity = JSON.parse(
    readFileSync(join(root, 'evidence', 'artifact-identity.json'), 'utf8')
  );
  assert.equal(identity.installer, 'DNAForge-Setup-1.2.3-rc.4.exe');
  assert.equal(identity.sourceSha, 'a'.repeat(40));
  assert.equal(
    identity.installerSha256,
    createHash('sha256').update('bytes of DNAForge-Setup-1.2.3-rc.4.exe').digest('hex')
  );

  const tampered = mkdtempSync(join(tmpdir(), 'desktop-qualify-'));
  t.after(() => rmSync(tampered, { recursive: true, force: true }));
  const refused = prepareWindows(
    tampered,
    windowsArtifact(tampered, '1.2.3', { tamper: true }),
    '1.2.3'
  );
  assert.equal(refused.status, 1);
  assert.match(refused.stderr, /does not match SHA256SUMS-windows-x64/);
  assert.equal(refused.githubEnv, '');
});

test('qualification accepts only customer and dry-run versions and names their channel', () => {
  assert.equal(releaseChannel('1.2.3'), 'prod');
  assert.equal(releaseChannel('1.2.3-rc.4'), 'closed_beta');
  for (const version of ['1.2.3-beta.1', 'v1.2.3', '0.0.0-rc', ''])
    assert.throws(() => releaseChannel(version), /X\.Y\.Z/);
});

function forwardedSession({ mainIdentity, restoreIdentity, accountId }) {
  const canaryId = '20010000-0000-4000-8000-000000000001';
  const common = {
    pseudonymous_install_id: '20010000-0000-4000-8000-000000000002',
    release_channel: 'closed_beta',
    platform_family: 'macos',
    environment: 'production',
    is_synthetic: true,
    app_version: '1.2.3-rc.4',
    build_tag: 'v1.2.3-rc.4',
    telemetry_canary_id: canaryId,
    telemetry_actor: 'canary',
  };
  const at = (second) => new Date(Date.UTC(2026, 0, 1, 0, 0, second)).toISOString();
  const main = {
    api_key: 'phc_test',
    batch: [
      {
        event: 'app_session_started',
        distinct_id: mainIdentity,
        timestamp: at(1),
        properties: { ...common, identity_kind: 'anonymous' },
      },
      ...['appearance_display', 'appearance_webgl', 'appearance_palette'].map((workflow) => ({
        event: 'workflow_action_observed',
        distinct_id: restoreIdentity,
        timestamp: at(3),
        properties: {
          ...common,
          workflow,
          workflow_action: 'restore',
          workflow_status: 'completed',
          identity_kind: 'anonymous',
        },
      })),
      {
        event: 'workflow_action_observed',
        distinct_id: accountId,
        timestamp: at(9),
        properties: {
          ...common,
          workflow: 'annotation',
          workflow_action: 'create',
          workflow_status: 'created',
          identity_kind: 'identified',
        },
      },
      {
        event: 'app_session_started',
        distinct_id: accountId,
        timestamp: at(9),
        properties: { ...common, telemetry_canary_id: '20010000-0000-4000-8000-000000000009' },
      },
    ],
  };
  const window = [
    {
      event: 'tool_opened',
      timestamp: at(8),
      properties: {
        ...common,
        distinct_id: accountId,
        tool_id: 'agent_chat',
        surface: 'command_palette',
        action: 'opened',
        identity_kind: 'identified',
      },
    },
    {
      event: 'screen_viewed',
      timestamp: at(2),
      properties: { ...common, distinct_id: restoreIdentity, identity_kind: 'anonymous' },
    },
  ];
  return [
    {
      search: '',
      headers: { 'content-type': 'application/json', 'content-encoding': '' },
      body: Buffer.from(JSON.stringify(main)).toString('base64'),
    },
    {
      search: '?compression=gzip-js&ver=1',
      headers: { 'content-type': 'text/plain', 'content-encoding': '' },
      body: gzipSync(JSON.stringify(window)).toString('base64'),
    },
  ]
    .map((request) => `${JSON.stringify(request)}\n`)
    .join('');
}

test('the release telemetry checks run on the session PostHog accepted, before approval', () => {
  const accountId = '20010000-0000-4000-8000-000000000003';
  const anonymous = '20010000-0000-4000-8000-000000000004';
  const fallback = '20010000-0000-4000-8000-000000000005';
  const assess = (session, account = accountId) =>
    assessForwardedSession(session, {
      version: '1.2.3-rc.4',
      canaryId: '20010000-0000-4000-8000-000000000001',
      accountId: account,
    });

  const shared = assess(
    forwardedSession({ mainIdentity: anonymous, restoreIdentity: anonymous, accountId })
  );
  assert.deepEqual(shared, { requests: 2, events: 8, canaryRows: 7, ok: true, failures: [] });

  const split = assess(
    forwardedSession({ mainIdentity: fallback, restoreIdentity: anonymous, accountId })
  );
  assert.equal(split.ok, false);
  assert.ok(
    split.failures.includes(
      'workflow_action_observed distinct identity does not match the synthetic account'
    ),
    split.failures.join('; ')
  );

  const foreign = assess(
    forwardedSession({ mainIdentity: anonymous, restoreIdentity: anonymous, accountId }),
    fallback
  );
  assert.equal(foreign.ok, false);
  assert.match(foreign.failures[0], /assigned canary account/);

  assert.throws(
    () => assess('{"search":"","headers":{},"body":"bm90IGpzb24="}\n'),
    /could not be decoded/
  );
});

test('a Playwright report qualifies only when every selected test ran and passed', () => {
  const stats = (values) => ({
    stats: { expected: 1, unexpected: 0, flaky: 0, skipped: 0, ...values },
  });
  assert.equal(requirePlaywrightPass(stats({})), 1);
  assert.throws(() => requirePlaywrightPass(stats({ expected: 0, skipped: 1 })), /skipped 1/);
  assert.throws(() => requirePlaywrightPass(stats({ expected: 0 })), /0 tests; 1 required/);
  assert.throws(() => requirePlaywrightPass(stats({ unexpected: 1 })), /1 failed/);
  assert.throws(() => requirePlaywrightPass(stats({ flaky: 1 })), /1 flaky/);
  assert.throws(() => requirePlaywrightPass({}), /no stats/);
});

test('the install-over predecessor is the current Stable both reads agree on', async () => {
  const sha512 = Buffer.alloc(64, 7).toString('base64');
  const feed = (version) =>
    `version: ${version}\nfiles:\n  - url: DNAForge-${version}-arm64-mac.zip\n    sha512: ${sha512}\n    size: 10\npath: DNAForge-${version}-arm64-mac.zip\nsha512: ${sha512}\n`;
  const reader = (first, second = first) => ({
    readPublic: async (key, { fresh = false } = {}) => {
      assert.equal(key, 'humic/updates/stable/arm64/latest-mac.yml');
      return fresh ? second : first;
    },
  });
  assert.equal(
    (await currentStable(reader(feed('1.2.2')), 'macos-arm64', '1.2.3-rc.1')).version,
    '1.2.2'
  );
  await assert.rejects(
    currentStable(reader(feed('1.2.2'), feed('1.2.1')), 'macos-arm64', '1.2.3'),
    /stale/
  );
  await assert.rejects(currentStable(reader(feed('1.2.3')), 'macos-arm64', '1.2.3'), /not newer/);
  await assert.rejects(currentStable(reader(null), 'macos-arm64', '1.2.3'), /missing/);
});

test('the updater check covers the live Stable on every platform feed', async () => {
  const sha512 = Buffer.alloc(64, 7).toString('base64');
  const feed = (version) =>
    `version: ${version}\nfiles:\n  - url: DNAForge-${version}.zip\n    sha512: ${sha512}\n    size: 10\npath: DNAForge-${version}.zip\nsha512: ${sha512}\n`;
  const reader = (versions) => ({
    readPublic: async (key) => (versions[key] === undefined ? null : feed(versions[key])),
  });
  const keys = [
    'humic/updates/stable/arm64/latest-mac.yml',
    'humic/updates/stable/x64/latest-mac.yml',
    'humic/updates/stable/x64/latest.yml',
  ];
  const all = (version) => Object.fromEntries(keys.map((key) => [key, version]));
  assert.deepEqual(await livePredecessors(reader(all('1.2.2')), '1.2.3-rc.1'), ['1.2.2']);
  assert.deepEqual(
    await livePredecessors(reader({ ...all('1.2.2'), [keys[2]]: '1.2.1' }), '1.2.3'),
    ['1.2.1', '1.2.2']
  );
  await assert.rejects(
    livePredecessors(reader({ ...all('1.2.2'), [keys[1]]: undefined }), '1.2.3'),
    /missing/
  );
  await assert.rejects(livePredecessors(reader(all('1.2.3')), '1.2.3'), /not newer/);
});
