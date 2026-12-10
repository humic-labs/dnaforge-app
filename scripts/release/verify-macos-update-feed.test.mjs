import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import {
  assertCandidateNewer,
  verifyMacUpdateFeed,
  verifyMacUpdateFeedDirectory,
  verifyMacUpdateFeedFileAgainstPublicArtifacts,
} from './verify-macos-update-feed.mjs';

test('the Mac preflight passes each authority only its own immutable artifact base', () => {
  const script = readFileSync('scripts/release/verify-update-from-previous-version.sh', 'utf8');
  const start = script.indexOf('node scripts/release/verify-macos-update-feed.mjs --assert-newer');
  const end = script.indexOf('\nrestore_previous_public_app', start);
  const result = spawnSync(
    'bash',
    ['-c', `set -euo pipefail\nnode() { printf '%s\\n' "$*"; }\n${script.slice(start, end)}`],
    {
      encoding: 'utf8',
      env: {
        PATH: process.env.PATH,
        CANDIDATE_VERSION: '0.8.6',
        PREVIOUS_VERSION: '0.8.3',
        ARCH: 'x64',
        CANARY_MODE: 'steady-state',
        UPDATE_MIRROR_REPO: 'example-org/update-mirror',
        PRIMARY_UPDATE_FEED_BASE: 'https://example-org.github.io/update-mirror',
        FALLBACK_UPDATE_FEED_BASE: 'https://fallback.example/humic',
      },
    }
  );
  assert.equal(result.status, 0, result.stderr);
  const calls = result.stdout.trim().split('\n');
  assert.match(
    calls[1],
    /--allowed-absolute-artifact-base-url https:\/\/github.com\/example-org\/update-mirror\/releases\/download\/v0\.8\.6\//
  );
  assert.match(
    calls[2],
    /--allowed-absolute-artifact-base-url https:\/\/fallback\.example\/desktop\/0\.8\.6\//
  );
});

function sha512(bytes) {
  return createHash('sha512').update(bytes).digest('base64');
}

function fixtureManifest({
  version = '0.8.0',
  zipName = 'DNAForge-0.8.0-arm64-mac.zip',
  zipBytes = Buffer.from('signed updater zip'),
  zipSize = zipBytes.length,
  zipSha512 = sha512(zipBytes),
  dmgName = 'DNAForge-0.8.0-arm64.dmg',
  dmgBytes = Buffer.from('pre-staple dmg'),
} = {}) {
  return {
    version,
    files: [
      { url: zipName, sha512: zipSha512, size: zipSize },
      { url: dmgName, sha512: sha512(dmgBytes), size: dmgBytes.length },
    ],
    path: zipName,
    sha512: zipSha512,
    releaseDate: '2026-08-03T12:00:00.000Z',
  };
}

function manifestYaml(manifest) {
  const lines = [`version: ${manifest.version}`, 'files:'];
  for (const file of manifest.files) {
    lines.push(`  - url: ${file.url}`, `    sha512: ${file.sha512}`, `    size: ${file.size}`);
    if (file.blockMapSize !== undefined) lines.push(`    blockMapSize: ${file.blockMapSize}`);
  }
  lines.push(
    `path: ${manifest.path}`,
    `sha512: ${manifest.sha512}`,
    `releaseDate: '${manifest.releaseDate}'`
  );
  return `${lines.join('\n')}\n`;
}

function mockFeedFetch({
  manifest = fixtureManifest(),
  artifactBytes = Buffer.from('signed updater zip'),
  artifactStatus = 200,
  contentLength = artifactBytes.length,
} = {}) {
  const manifestUrl = 'https://releases.example/updates/staging/arm64/latest-mac.yml';
  const artifactUrl = new URL(manifest.path, manifestUrl).href;
  const requests = [];
  const fetchImpl = async (url) => {
    const href = String(url);
    requests.push(href);
    if (href === manifestUrl) {
      return new Response(manifestYaml(manifest), {
        status: 200,
        headers: { 'content-type': 'application/yaml' },
      });
    }
    if (href === artifactUrl) {
      return new Response(artifactStatus === 200 ? artifactBytes : 'missing', {
        status: artifactStatus,
        headers: { 'content-length': String(contentLength) },
      });
    }
    return new Response('unexpected', { status: 404 });
  };
  return { manifestUrl, artifactUrl, requests, fetchImpl };
}

test('remote feed verification proves every declared URL, byte count, and SHA-512', async () => {
  const artifactBytes = Buffer.from('signed updater zip');
  const manifest = fixtureManifest({ zipBytes: artifactBytes });
  manifest.files = [manifest.files[0]];
  const mock = mockFeedFetch({ manifest, artifactBytes });

  const result = await verifyMacUpdateFeed({
    manifestUrl: mock.manifestUrl,
    expectedVersion: '0.8.0',
    fetchImpl: mock.fetchImpl,
  });

  assert.equal(result.version, '0.8.0');
  assert.deepEqual(result.artifacts, [
    {
      url: mock.artifactUrl,
      size: artifactBytes.length,
      sha512: sha512(artifactBytes),
    },
  ]);
  assert.deepEqual(mock.requests, [mock.manifestUrl, mock.artifactUrl]);
});

test('remote feed verification permits only an explicitly bound immutable release directory', async () => {
  const artifactBytes = Buffer.from('signed updater zip');
  const allowedBase =
    'https://github.com/humic-labs/dnaforge-update-mirror/releases/download/v0.8.0/';
  const artifactUrl = `${allowedBase}DNAForge-0.8.0-arm64-mac.zip`;
  const manifest = fixtureManifest({ zipName: artifactUrl, zipBytes: artifactBytes });
  manifest.files = [manifest.files[0]];
  const mock = mockFeedFetch({ manifest, artifactBytes });

  const result = await verifyMacUpdateFeed({
    manifestUrl: mock.manifestUrl,
    expectedVersion: '0.8.0',
    allowedAbsoluteArtifactBaseUrl: allowedBase,
    fetchImpl: mock.fetchImpl,
  });
  assert.equal(result.artifacts[0].url, artifactUrl);

  for (const rejectedUrl of [
    'https://github.com/humic-labs/other/releases/download/v0.8.0/DNAForge-0.8.0-arm64-mac.zip',
    'https://github.com/humic-labs/dnaforge-update-mirror/releases/download/v0.8.1/DNAForge-0.8.0-arm64-mac.zip',
    `${artifactUrl}?unbound=1`,
  ]) {
    const rejected = fixtureManifest({ zipName: rejectedUrl, zipBytes: artifactBytes });
    rejected.files = [rejected.files[0]];
    const rejectedMock = mockFeedFetch({ manifest: rejected, artifactBytes });
    await assert.rejects(
      verifyMacUpdateFeed({
        manifestUrl: rejectedMock.manifestUrl,
        expectedVersion: '0.8.0',
        allowedAbsoluteArtifactBaseUrl: allowedBase,
        fetchImpl: rejectedMock.fetchImpl,
      }),
      /outside the allowed immutable release directory/i
    );
  }
});

test('origin-loaded manifest verification fetches only versioned artifacts from the public CDN', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'dna1921-origin-manifest-'));
  const artifactBytes = Buffer.from('signed updater zip');
  const manifest = fixtureManifest({ zipBytes: artifactBytes });
  manifest.files = [manifest.files[0]];
  const manifestPath = join(directory, 'latest-mac.yml');
  writeFileSync(manifestPath, manifestYaml(manifest));
  const artifactBaseUrl = 'https://releases.example/updates/staging/arm64/';
  const artifactUrl = new URL(manifest.path, artifactBaseUrl).href;
  const requests = [];

  const result = await verifyMacUpdateFeedFileAgainstPublicArtifacts({
    manifestPath,
    artifactBaseUrl,
    expectedVersion: '0.8.0',
    fetchImpl: async (url) => {
      requests.push(String(url));
      return new Response(artifactBytes, {
        status: String(url) === artifactUrl ? 200 : 404,
        headers: { 'content-length': String(artifactBytes.length) },
      });
    },
  });

  assert.equal(result.version, '0.8.0');
  assert.deepEqual(requests, [artifactUrl]);
  assert.equal(result.artifacts[0].sha512, sha512(artifactBytes));
});

test('remote feed verification rejects a manifest for the wrong version', async () => {
  const artifactBytes = Buffer.from('signed updater zip');
  const manifest = fixtureManifest({ version: '0.7.9', zipBytes: artifactBytes });
  manifest.files = [manifest.files[0]];
  const mock = mockFeedFetch({ manifest, artifactBytes });

  await assert.rejects(
    verifyMacUpdateFeed({
      manifestUrl: mock.manifestUrl,
      expectedVersion: '0.8.0',
      fetchImpl: mock.fetchImpl,
    }),
    /is v0\.7\.9, expected v0\.8\.0/i
  );
});

test('remote feed verification rejects artifact paths outside the feed directory', async () => {
  const artifactBytes = Buffer.from('signed updater zip');
  const manifest = fixtureManifest({ zipName: '../unapproved.zip', zipBytes: artifactBytes });
  manifest.files = [manifest.files[0]];
  const mock = mockFeedFetch({ manifest, artifactBytes });

  await assert.rejects(
    verifyMacUpdateFeed({
      manifestUrl: mock.manifestUrl,
      expectedVersion: '0.8.0',
      fetchImpl: mock.fetchImpl,
    }),
    /artifact must be a feed-relative filename/i
  );
  assert.deepEqual(mock.requests, [mock.manifestUrl]);
});

test('remote feed verification rejects a declared URL that returns 404', async () => {
  const artifactBytes = Buffer.from('signed updater zip');
  const manifest = fixtureManifest({ zipBytes: artifactBytes });
  manifest.files = [manifest.files[0]];
  const mock = mockFeedFetch({ manifest, artifactBytes, artifactStatus: 404 });

  await assert.rejects(
    verifyMacUpdateFeed({
      manifestUrl: mock.manifestUrl,
      expectedVersion: '0.8.0',
      fetchImpl: mock.fetchImpl,
    }),
    /declared update URL.*HTTP 404/i
  );
});

test('remote feed verification rejects a Content-Length mismatch', async () => {
  const artifactBytes = Buffer.from('signed updater zip');
  const manifest = fixtureManifest({ zipBytes: artifactBytes });
  manifest.files = [manifest.files[0]];
  const mock = mockFeedFetch({
    manifest,
    artifactBytes,
    contentLength: artifactBytes.length + 7,
  });

  await assert.rejects(
    verifyMacUpdateFeed({
      manifestUrl: mock.manifestUrl,
      expectedVersion: '0.8.0',
      fetchImpl: mock.fetchImpl,
    }),
    /Content-Length.*expected/i
  );
});

test('remote feed verification rejects a delivered-byte mismatch', async () => {
  const declaredBytes = Buffer.from('signed updater zip');
  const servedBytes = Buffer.from('truncated');
  const manifest = fixtureManifest({ zipBytes: declaredBytes });
  manifest.files = [manifest.files[0]];
  const mock = mockFeedFetch({
    manifest,
    artifactBytes: servedBytes,
    contentLength: declaredBytes.length,
  });

  await assert.rejects(
    verifyMacUpdateFeed({
      manifestUrl: mock.manifestUrl,
      expectedVersion: '0.8.0',
      fetchImpl: mock.fetchImpl,
    }),
    /delivered.*bytes.*expected/i
  );
});

test('remote feed verification rejects bytes whose SHA-512 differs from the manifest', async () => {
  const declaredBytes = Buffer.from('signed updater zip');
  const servedBytes = Buffer.from('corrupt updater zip');
  const manifest = fixtureManifest({
    zipBytes: declaredBytes,
    zipSize: servedBytes.length,
  });
  manifest.files = [manifest.files[0]];
  const mock = mockFeedFetch({ manifest, artifactBytes: servedBytes });

  await assert.rejects(
    verifyMacUpdateFeed({
      manifestUrl: mock.manifestUrl,
      expectedVersion: '0.8.0',
      fetchImpl: mock.fetchImpl,
    }),
    /SHA-512.*expected/i
  );
});

test('remote feed verification rejects a cross-origin artifact declaration', async () => {
  const artifactBytes = Buffer.from('signed updater zip');
  const manifest = fixtureManifest({ zipBytes: artifactBytes });
  manifest.files = [{ ...manifest.files[0], url: 'https://attacker.example/update.zip' }];
  manifest.path = manifest.files[0].url;
  const mock = mockFeedFetch({ manifest, artifactBytes });

  await assert.rejects(
    verifyMacUpdateFeed({
      manifestUrl: mock.manifestUrl,
      expectedVersion: '0.8.0',
      fetchImpl: mock.fetchImpl,
    }),
    /feed-relative filename/i
  );
});

test('remote feed verification rejects a missing primary files row', async () => {
  const artifactBytes = Buffer.from('signed updater zip');
  const manifest = fixtureManifest({ zipBytes: artifactBytes });
  manifest.files = [{ ...manifest.files[0], url: 'other.zip' }];
  const mock = mockFeedFetch({ manifest, artifactBytes });

  await assert.rejects(
    verifyMacUpdateFeed({
      manifestUrl: mock.manifestUrl,
      expectedVersion: '0.8.0',
      fetchImpl: mock.fetchImpl,
    }),
    /path .* is not present in files/i
  );
});

test('remote feed verification rejects a malformed files row', async () => {
  const manifestUrl = 'https://releases.example/updates/staging/arm64/latest-mac.yml';
  const malformedManifest = [
    'version: 0.8.0',
    'files:',
    '  - null',
    'path: update.zip',
    'sha512: unused',
    '',
  ].join('\n');

  await assert.rejects(
    verifyMacUpdateFeed({
      manifestUrl,
      expectedVersion: '0.8.0',
      fetchImpl: async () => new Response(malformedManifest, { status: 200 }),
    }),
    /files\[0\] must be a mapping/i
  );
});

test('remote feed verification rejects a top-level hash mismatch', async () => {
  const artifactBytes = Buffer.from('signed updater zip');
  const manifest = fixtureManifest({ zipBytes: artifactBytes });
  manifest.files = [manifest.files[0]];
  manifest.sha512 = 'wrong-top-level-hash';
  const mock = mockFeedFetch({ manifest, artifactBytes });

  await assert.rejects(
    verifyMacUpdateFeed({
      manifestUrl: mock.manifestUrl,
      expectedVersion: '0.8.0',
      fetchImpl: mock.fetchImpl,
    }),
    /top-level sha512 does not match/i
  );
});

test('remote feed verification rejects an omitted Content-Length', async () => {
  const artifactBytes = Buffer.from('signed updater zip');
  const manifest = fixtureManifest({ zipBytes: artifactBytes });
  manifest.files = [manifest.files[0]];
  const manifestUrl = 'https://releases.example/updates/staging/arm64/latest-mac.yml';
  const artifactUrl = new URL(manifest.path, manifestUrl).href;

  await assert.rejects(
    verifyMacUpdateFeed({
      manifestUrl,
      expectedVersion: '0.8.0',
      fetchImpl: async (url) =>
        String(url) === manifestUrl
          ? new Response(manifestYaml(manifest), { status: 200 })
          : new Response(artifactBytes, { status: String(url) === artifactUrl ? 200 : 404 }),
    }),
    /omitted Content-Length/i
  );
});

test('remote feed verification rejects an artifact response without a body', async () => {
  const artifactBytes = Buffer.from('signed updater zip');
  const manifest = fixtureManifest({ zipBytes: artifactBytes });
  manifest.files = [manifest.files[0]];
  const manifestUrl = 'https://releases.example/updates/staging/arm64/latest-mac.yml';

  await assert.rejects(
    verifyMacUpdateFeed({
      manifestUrl,
      expectedVersion: '0.8.0',
      fetchImpl: async (url) =>
        String(url) === manifestUrl
          ? new Response(manifestYaml(manifest), { status: 200 })
          : new Response(null, {
              status: 200,
              headers: { 'content-length': String(artifactBytes.length) },
            }),
    }),
    /returned no response body/i
  );
});

test('local snapshot verification binds promotion to the downloaded bytes', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'dna1921-promotion-snapshot-'));
  const artifactBytes = Buffer.from('signed updater zip');
  const manifest = fixtureManifest({ zipBytes: artifactBytes });
  manifest.files = [manifest.files[0]];
  const manifestPath = join(directory, 'latest-mac.yml');
  const artifactPath = join(directory, manifest.path);
  writeFileSync(manifestPath, manifestYaml(manifest));
  writeFileSync(artifactPath, artifactBytes);

  const result = await verifyMacUpdateFeedDirectory({
    manifestPath,
    artifactDirectory: directory,
    expectedVersion: '0.8.0',
  });
  assert.equal(result.artifacts[0].sha512, sha512(artifactBytes));

  writeFileSync(artifactPath, Buffer.from('same staging key, different bytes'));
  await assert.rejects(
    verifyMacUpdateFeedDirectory({
      manifestPath,
      artifactDirectory: directory,
      expectedVersion: '0.8.0',
    }),
    /snapshot artifact.*(?:bytes|SHA-512).*expected/i
  );
});

test('local snapshot verification rejects unsafe and missing artifact paths', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'dna1921-promotion-paths-'));
  const artifactBytes = Buffer.from('signed updater zip');
  const manifestPath = join(directory, 'latest-mac.yml');
  const unsafe = fixtureManifest({
    zipName: '../outside.zip',
    zipBytes: artifactBytes,
  });
  unsafe.files = [unsafe.files[0]];
  writeFileSync(manifestPath, manifestYaml(unsafe));

  await assert.rejects(
    verifyMacUpdateFeedDirectory({
      manifestPath,
      artifactDirectory: directory,
      expectedVersion: '0.8.0',
    }),
    /feed-relative filename/i
  );

  const missing = fixtureManifest({ zipBytes: artifactBytes });
  missing.files = [missing.files[0]];
  writeFileSync(manifestPath, manifestYaml(missing));
  await assert.rejects(
    verifyMacUpdateFeedDirectory({
      manifestPath,
      artifactDirectory: directory,
      expectedVersion: '0.8.0',
    }),
    /snapshot artifact .* does not exist/i
  );
});

test('candidate version ordering rejects equal, older, and malformed releases', () => {
  assert.doesNotThrow(() => assertCandidateNewer('0.8.0', '0.7.9'));
  assert.throws(() => assertCandidateNewer('0.8.0', '0.8.0'), /must be newer/i);
  assert.throws(() => assertCandidateNewer('0.7.9', '0.8.0'), /must be newer/i);
  assert.throws(() => assertCandidateNewer('not-semver', '0.7.9'), /valid semver/i);
  assert.throws(() => assertCandidateNewer('0.8.0', 'not-semver'), /valid semver/i);
});
