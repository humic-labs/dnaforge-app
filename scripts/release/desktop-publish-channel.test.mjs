import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { parse } from 'yaml';

import {
  MirrorPlan,
  R2,
  compareVersions,
  downloadName,
  feedFiles,
  latestJson,
  mirrorConfig,
  moveChannelManifests,
  parseArgs,
  payloadNames,
  publicationTarget,
  assertPublishableVersion,
  rewriteManifest,
  stagePayloads,
} from './desktop-publish-channel.mjs';
import { collectArtifacts, seedDryRun } from './desktop-publication-artifacts.mjs';

const built = `version: 0.9.3
files:
  - url: DNAForge-0.9.3-arm64-mac.zip
    sha512: abc
    size: 10
path: DNAForge-0.9.3-arm64-mac.zip
sha512: abc
releaseDate: '2026-09-23T00:00:00.000Z'
`;

const credentials = {
  R2_ACCOUNT_ID: 'account',
  R2_PUBLIC_URL: 'https://downloads.example/',
  CANDIDATE_R2_BUCKET_NAME: 'candidates',
};
const dryRunEnv = {
  ...credentials,
  DESKTOP_PUBLICATION_MODE: 'dry-run',
  R2_BUCKET_NAME: 'candidates',
  DESKTOP_PUBLICATION_PREFIX: 'dryrun/1.2.3-rc.1/run-77-2/',
};

test('a dry run can target only its own prefix in the candidates bucket', () => {
  const target = publicationTarget(dryRunEnv);
  assert.deepEqual(target, {
    mode: 'dry-run',
    dryRun: true,
    prefix: 'dryrun/1.2.3-rc.1/run-77-2/',
    accountId: 'account',
    bucket: 'candidates',
    publicUrl: 'https://downloads.example',
  });
  assert.doesNotThrow(() => assertPublishableVersion(target, '1.2.3-rc.1'));
  assert.throws(() => assertPublishableVersion(target, '1.2.3'), /only X.Y.Z-rc.N/);
  assert.throws(() => assertPublishableVersion(target, '1.2.3-rc.2'), /another version/);
  assert.throws(
    () => publicationTarget({ ...dryRunEnv, R2_BUCKET_NAME: 'customer' }),
    /only to the candidates bucket/
  );
  for (const prefix of ['', 'dryrun/1.2.3-rc.1/', '../stable/', 'dryrun/1.2.3-rc.1/run-77-2'])
    assert.throws(
      () => publicationTarget({ ...dryRunEnv, DESKTOP_PUBLICATION_PREFIX: prefix }),
      /prefix/
    );
  const r2 = new R2(target);
  assert.equal(r2.key('humic/updates/stable/x64/latest.yml'), 'dryrun/1.2.3-rc.1/run-77-2/humic/updates/stable/x64/latest.yml');
  assert.throws(() => r2.key('../stable/latest.json'), /unsafe/);
});

test('customer publication writes the customer bucket root and only final versions', () => {
  const env = { ...credentials, DESKTOP_PUBLICATION_MODE: 'customer', R2_BUCKET_NAME: 'customer' };
  const target = publicationTarget(env);
  assert.equal(target.prefix, '');
  assert.doesNotThrow(() => assertPublishableVersion(target, '1.2.3'));
  assert.throws(() => assertPublishableVersion(target, '1.2.3-rc.1'), /only X.Y.Z/);
  assert.throws(
    () => publicationTarget({ ...env, R2_BUCKET_NAME: 'candidates' }),
    /must not target the candidates bucket/
  );
  assert.throws(
    () => publicationTarget({ ...env, DESKTOP_PUBLICATION_PREFIX: 'dryrun/x/' }),
    /bucket root/
  );
  assert.throws(() => publicationTarget({ ...env, DESKTOP_PUBLICATION_MODE: '' }), /customer or dry-run/);
});

test('the update mirror is configurable and defaults to its Pages URL', () => {
  assert.deepEqual(mirrorConfig({}), {
    repo: 'humic-labs/dnaforge-update-mirror',
    pagesUrl: 'https://humic-labs.github.io/dnaforge-update-mirror',
  });
  assert.deepEqual(mirrorConfig({ UPDATE_MIRROR_REPO: 'Example/updates' }), {
    repo: 'Example/updates',
    pagesUrl: 'https://example.github.io/updates',
  });
  assert.equal(
    mirrorConfig({ UPDATE_MIRROR_PAGES_URL: 'https://updates.example/' }).pagesUrl,
    'https://updates.example'
  );
  assert.throws(() => mirrorConfig({ UPDATE_MIRROR_REPO: 'no-owner' }), /owner\/name/);
});

test('R2 distinguishes a missing object from permission and network failures', () => {
  const r2 = Object.create(R2.prototype);
  r2.prefix = '';
  r2.s3 = () => ({ status: 254, stderr: 'An error occurred (404) when calling the HeadObject operation: Not Found' });
  assert.equal(r2.head('feed'), null);
  assert.equal(r2.get('feed'), null);
  for (const stderr of ['An error occurred (403): Forbidden', 'Could not connect to the endpoint URL']) {
    r2.s3 = () => ({ status: 254, stderr });
    assert.throws(() => r2.head('feed'), /could not be read/);
    assert.throws(() => r2.get('feed'), /could not be read/);
  }
});

test('manifests point at absolute payload URLs and keep digests', () => {
  const out = parse(rewriteManifest(built, 'https://r2.example/desktop/0.9.3', '0.9.3'));
  assert.equal(out.files[0].url, 'https://r2.example/desktop/0.9.3/DNAForge-0.9.3-arm64-mac.zip');
  assert.equal(out.path, out.files[0].url);
  assert.equal(out.files[0].sha512, 'abc');
  assert.throws(() => rewriteManifest(built, 'https://r2.example', '0.9.4'), /not 0.9.4/);
});

test('Humic builds read their own feed root; Windows is also kept on the legacy root', () => {
  assert.deepEqual(Object.keys(feedFiles('beta')), [
    'humic/updates/beta/arm64/latest-mac.yml',
    'humic/updates/beta/x64/latest-mac.yml',
    'humic/updates/beta/arm64/latest.yml',
    'humic/updates/beta/x64/latest.yml',
    'updates/beta/arm64/latest.yml',
    'updates/beta/x64/latest.yml',
  ]);
  assert.equal(
    Object.keys(feedFiles('stable')).some((f) => f.startsWith('updates/') && f.endsWith('latest-mac.yml')),
    false
  );
});

test('payload names match what electron-builder produces', () => {
  const names = payloadNames('0.9.3-rc.2');
  assert.deepEqual(names.windows, ['DNAForge-Setup-0.9.3-rc.2.exe', 'DNAForge-Setup-0.9.3-rc.2.exe.blockmap']);
  assert.equal(names['macos-x64'][0], 'DNAForge-0.9.3-rc.2.dmg');
});

test('versions order like semver, release candidates before the release', () => {
  assert.ok(compareVersions('0.9.3', '0.9.2') > 0);
  assert.ok(compareVersions('0.9.3-rc.1', '0.9.3') < 0);
  assert.ok(compareVersions('0.9.3-rc.10', '0.9.3-rc.9') > 0);
  assert.equal(compareVersions('0.9.3', '0.9.3'), 0);
});

test('arguments are validated before anything is touched', () => {
  assert.throws(() => parseArgs(['--channel', 'nightly', '--version', '0.9.3', '--dir', 'x']), /--channel/);
  assert.throws(() => parseArgs(['--channel', 'stable', '--version', '0.9.3-beta.1', '--dir', 'x']), /malformed/);
  assert.throws(() => parseArgs(['--channel', 'stable', '--version', '0.9.3', '--stage-only']), /unknown argument/);
  assert.deepEqual(parseArgs(['--channel', 'beta', '--version', '0.9.3', '--dir', 'x', '--rollback']), {
    channel: 'beta',
    version: '0.9.3',
    dir: 'x',
    rollback: true,
  });
});

test('download copies use the arch-qualified names the download page reads', () => {
  assert.equal(downloadName('DNAForge-0.9.3.dmg', '0.9.3'), 'DNAForge-0.9.3-x64.dmg');
  assert.equal(downloadName('DNAForge-0.9.3-arm64.dmg', '0.9.3'), 'DNAForge-0.9.3-arm64.dmg');
  assert.equal(downloadName('DNAForge-Setup-0.9.3.exe', '0.9.3'), 'DNAForge-Setup-0.9.3.exe');
});

test('latest.json lists installers by download name with key, digest and byte size', () => {
  const out = JSON.parse(
    latestJson(
      '0.9.3',
      [
        { name: 'DNAForge-0.9.3.dmg', sha256: 'a', size: 10 },
        { name: 'DNAForge-0.9.3-arm64.dmg', sha256: 'b', size: 11 },
        { name: 'DNAForge-Setup-0.9.3.exe', sha256: 'c', size: 12 },
        { name: 'DNAForge-0.9.3-mac.zip', sha256: 'd', size: 13 },
      ],
      '2026-09-23T00:00:00.000Z'
    )
  );
  assert.deepEqual(Object.keys(out.files).sort(), [
    'DNAForge-0.9.3-arm64.dmg',
    'DNAForge-0.9.3-x64.dmg',
    'DNAForge-Setup-0.9.3.exe',
  ]);
  assert.deepEqual(out.files['DNAForge-0.9.3-x64.dmg'], { key: 'desktop/0.9.3/DNAForge-0.9.3.dmg', sha256: 'a', size: 10 });
});

function memoryR2({ dryRun = false } = {}) {
  const values = new Map();
  const etags = new Map();
  let writes = 0;
  return {
    values,
    dryRun,
    publicUrl: 'https://r2.example',
    head: (key) => (values.has(key) ? { ETag: etags.get(key) } : null),
    get(key) {
      return values.has(key) ? { text: values.get(key), etag: etags.get(key) } : null;
    },
    getFile(key) {
      if (!values.has(key)) return null;
      const path = join(mkdtempSync(join(tmpdir(), 'memory-r2-')), 'object');
      writeFileSync(path, values.get(key));
      return { path, etag: etags.get(key) };
    },
    putText(key, text, etag) {
      assert.equal(etag, etags.get(key), `conditional write for ${key}`);
      values.set(key, Buffer.isBuffer(text) ? text.toString('utf8') : text);
      etags.set(key, `write-${++writes}`);
    },
    putOnce(key, path) {
      if (values.has(key)) return;
      values.set(key, readFileSync(path, 'utf8'));
      etags.set(key, `write-${++writes}`);
    },
    remove(key) {
      values.delete(key);
      etags.delete(key);
    },
    async sha256Public(key) {
      return createHash('sha256').update(values.get(key)).digest('hex');
    },
  };
}

function channelStores(catalog) {
  const feeds = Object.keys(feedFiles('stable'));
  const r2 = memoryR2();
  for (const key of feeds) r2.putText(key, 'version: 0.9.14\n');
  if (catalog !== null) r2.putText('stable/latest.json', catalog);
  const mirrorValues = new Map(feeds.map((key) => [key, 'version: 0.9.14\n']));
  return {
    r2,
    mirrorValues,
    next: {
      r2: Object.fromEntries(feeds.map((key) => [key, 'version: 0.9.15\n'])),
      mirror: Object.fromEntries(feeds.map((key) => [key, 'version: 0.9.15\n'])),
    },
    extra: { 'stable/latest.json': '{"version":"0.9.15"}\n' },
    mirror: {
      read: (key) => mirrorValues.get(key) ?? null,
      write(changes) {
        for (const [key, text] of Object.entries(changes)) {
          if (text === null) mirrorValues.delete(key);
          else mirrorValues.set(key, text);
        }
      },
    },
  };
}

for (const catalog of ['{\n  "version": "0.9.14"\n}\n', null]) {
  test(`failed stable publish restores feeds and ${catalog === null ? 'removes a newly created' : 'restores the exact previous'} download catalog`, async () => {
    const stores = channelStores(catalog);
    const beforeR2 = new Map(stores.r2.values);
    const beforeMirror = new Map(stores.mirrorValues);
    await assert.rejects(
      moveChannelManifests({
        ...stores,
        channel: 'stable',
        version: '0.9.15',
        rollback: false,
        verify: async () => {
          assert.equal(stores.r2.values.get('stable/latest.json'), stores.extra['stable/latest.json']);
          throw new Error('public manifest readback failed');
        },
      }),
      /public manifest readback failed/
    );
    assert.deepEqual(stores.r2.values, beforeR2);
    assert.deepEqual(stores.mirrorValues, beforeMirror);
  });
}

test('successful stable publication reads back the download catalog and every updater feed', async () => {
  const stores = channelStores('{"version":"0.9.14"}\n');
  let expected;
  await moveChannelManifests({
    ...stores,
    channel: 'stable',
    version: '0.9.15',
    rollback: false,
    verify: async (value) => {
      expected = value;
    },
  });
  assert.equal(expected.r2['stable/latest.json'], stores.extra['stable/latest.json']);
  assert.equal(Object.keys(expected.r2).length, Object.keys(stores.next.r2).length + 1);
  assert.deepEqual(expected.mirror, stores.next.mirror);
  for (const [key, text] of Object.entries(expected.r2)) assert.equal(stores.r2.values.get(key), text);
});

test('a channel never moves backwards without an explicit rollback', async () => {
  const stores = channelStores(null);
  for (const key of Object.keys(stores.next.r2)) stores.r2.putText(key, 'version: 0.9.16\n', stores.r2.get(key).etag);
  await assert.rejects(
    moveChannelManifests({ ...stores, channel: 'stable', version: '0.9.15', verify: async () => {} }),
    /needs --rollback/
  );
});

test('a dry-run mirror records intended changes in the dry-run prefix and never pushes', async () => {
  const r2 = memoryR2({ dryRun: true });
  const mirror = new MirrorPlan('1.2.3-rc.1', 'beta', {
    r2,
    config: { repo: 'example/updates', pagesUrl: 'https://example.github.io/updates' },
    clone: false,
  });
  mirror.uploadOnce([{ name: 'DNAForge-1.2.3-rc.1.dmg', sha256: 'a'.repeat(64) }]);
  assert.throws(
    () => mirror.uploadOnce([{ name: 'DNAForge-1.2.3-rc.1.dmg', sha256: 'b'.repeat(64) }]),
    /different bytes/
  );
  mirror.write({ 'humic/updates/beta/x64/latest.yml': 'version: 1.2.3-rc.1\n' }, 'beta');
  assert.equal(await mirror.readPublic('humic/updates/beta/x64/latest.yml'), 'version: 1.2.3-rc.1\n');
  mirror.write({ 'humic/updates/beta/x64/latest.yml': null }, 'restore');
  assert.equal(mirror.read('humic/updates/beta/x64/latest.yml'), null);
  mirror.markLatest();
  const release = JSON.parse(r2.values.get('mirror-plan/releases/v1.2.3-rc.1.json'));
  assert.deepEqual(release, {
    prerelease: false,
    latest: true,
    assets: { 'DNAForge-1.2.3-rc.1.dmg': 'a'.repeat(64) },
  });
});

test('dry-run payload staging verifies R2 bytes and does not read the public mirror', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'payloads-'));
  const path = join(dir, 'DNAForge-1.2.3-rc.1.dmg');
  writeFileSync(path, 'installer');
  const sha256 = createHash('sha256').update('installer').digest('hex');
  const r2 = memoryR2({ dryRun: true });
  const uploads = [];
  await stagePayloads({
    r2,
    mirror: { uploadOnce: (files) => uploads.push(...files), payloadBaseUrl: () => assert.fail('mirror read') },
    version: '1.2.3-rc.1',
    channel: 'stable',
    payloads: [{ name: 'DNAForge-1.2.3-rc.1.dmg', path, sha256 }],
  });
  assert.equal(r2.values.get('desktop/1.2.3-rc.1/DNAForge-1.2.3-rc.1.dmg'), 'installer');
  assert.equal(r2.values.get('v1.2.3-rc.1/DNAForge-1.2.3-rc.1-x64.dmg'), 'installer');
  assert.equal(uploads.length, 1);
});

test('a dry run seeds byte copies of the customer feeds and skips absent ones', async () => {
  const r2 = memoryR2({ dryRun: true });
  const fetched = [];
  const seeded = await seedDryRun({
    r2,
    fetchBytes: async (url) => {
      fetched.push(url);
      return url.endsWith('stable/latest.json') ? null : Buffer.from(`copy of ${url}`);
    },
  });
  assert.equal(seeded.length, 6);
  assert.equal(r2.values.get('humic/updates/stable/x64/latest.yml'), 'copy of https://r2.example/humic/updates/stable/x64/latest.yml');
  assert.equal(r2.values.has('stable/latest.json'), false);
  assert.ok(fetched.every((url) => url.startsWith('https://r2.example/')));
  assert.deepEqual(await seedDryRun({ r2, fetchBytes: async (url) => (url.endsWith('.json') ? null : Buffer.from(`copy of ${url}`)) }), []);
  await assert.rejects(seedDryRun({ r2, fetchBytes: async () => Buffer.from('changed') }), /differs/);
  await assert.rejects(seedDryRun({ r2: memoryR2(), fetchBytes: async () => null }), /Only a dry run/);
});

function signedArtifacts(version, { tamper = false, stray = false } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'artifacts-'));
  const layout = {
    'macos-arm64': ['SHA256SUMS-macos-arm64', [`DNAForge-${version}-arm64.dmg`, `DNAForge-${version}-arm64-mac.zip`, `DNAForge-${version}-arm64-mac.zip.blockmap`, 'latest-mac-arm64.yml', 'container-integrity.json']],
    'macos-x64': ['SHA256SUMS-macos-x64', [`DNAForge-${version}.dmg`, `DNAForge-${version}-mac.zip`, `DNAForge-${version}-mac.zip.blockmap`, 'latest-mac-x64.yml', 'container-integrity.json']],
    'windows-x64': ['SHA256SUMS-windows-x64', [`DNAForge-Setup-${version}.exe`, `DNAForge-Setup-${version}.exe.blockmap`, 'latest.yml']],
  };
  for (const [platform, [sums, files]] of Object.entries(layout)) {
    const dir = join(root, `desktop-${platform}-${version}`);
    mkdirSync(dir);
    const lines = files.map((name) => {
      const bytes = `${platform}/${name}`;
      writeFileSync(join(dir, name), bytes);
      return `${createHash('sha256').update(bytes).digest('hex')}  ${name}`;
    });
    writeFileSync(join(dir, sums), `${lines.join('\r\n')}\r\n`);
    if (tamper && platform === 'windows-x64') writeFileSync(join(dir, files[0]), 'tampered');
    if (stray && platform === 'macos-x64') writeFileSync(join(dir, 'unlisted.dmg'), 'stray');
  }
  return root;
}

test('collected artifacts match their SHA256SUMS and flatten without name collisions', async () => {
  const root = signedArtifacts('1.2.3');
  const out = join(root, 'flat');
  const files = await collectArtifacts(root, out, '1.2.3');
  assert.equal(files.length, 14);
  assert.ok(!files.includes('container-integrity.json'));
  assert.equal(readFileSync(join(out, 'DNAForge-Setup-1.2.3.exe'), 'utf8'), 'windows-x64/DNAForge-Setup-1.2.3.exe');
  await assert.rejects(collectArtifacts(signedArtifacts('1.2.3', { tamper: true }), join(root, 'a'), '1.2.3'), /does not match/);
  await assert.rejects(collectArtifacts(signedArtifacts('1.2.3', { stray: true }), join(root, 'b'), '1.2.3'), /not in SHA256SUMS/);
});
