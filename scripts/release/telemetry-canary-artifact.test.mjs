import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { readReleaseBuildTag } from '../lib/packaged-main-graph.mjs';
import {
  assessTelemetryCanaryArtifact,
  bakedPublicProjectKey,
  verifyTelemetryCanaryArtifact,
} from './telemetry-canary-artifact.mjs';

const { createPackage } = createRequire(import.meta.url)('@electron/asar');

const KEY = 'phc_public_project_token_for_tests';
const HOST = 'https://us.i.posthog.com';
const TAG = 'v1.2.3';

function bundle({ key = KEY, tag = TAG, omit = '' } = {}) {
  return [
    `const bakedKey = ${JSON.stringify(key)};`,
    `const bakedHost = ${JSON.stringify(HOST)};`,
    'process.env.DNAFORGE_TELEMETRY_CANARY_ID;',
    'process.env.DNAFORGE_TELEMETRY_ENVIRONMENT;',
    'process.env.DNAFORGE_TELEMETRY_CANARY_PROXY_TOKEN;',
    "console.warn('[analytics] Ignoring packaged PostHog override outside the loopback boundary.');",
    "const authority = 'DNAFORGE_PACKAGED_CANARY_AUTH=loopback::TELEMETRY_CANARY_AUTH_V1::END';",
    `const stamp = 'DNAFORGE_BUILD_TAG=${tag}::TELEMETRY_PROVENANCE_V1::END';`,
  ]
    .filter((line) => !omit || !line.includes(omit))
    .join('\n');
}

test('reads the one baked public project key and accepts a complete canary boundary', () => {
  const report = assessTelemetryCanaryArtifact({ mainBundle: bundle(), expectedBuildTag: TAG });
  assert.equal(report.ok, true, report.failures.join('; '));
  assert.equal(report.apiKey, KEY);
  assert.equal(report.host, HOST);
  assert.match(report.keyFingerprint, /^[0-9a-f]{12}$/);
  assert.ok(!report.failures.join(' ').includes(KEY));
});

test('fails closed when the key is missing, ambiguous or the build tag differs', () => {
  assert.deepEqual(
    assessTelemetryCanaryArtifact({ mainBundle: bundle({ key: '' }), expectedBuildTag: TAG })
      .failures,
    ['app.asar does not carry exactly one public PostHog project key']
  );
  const twoKeys = `${bundle()}\nconst other = "phc_another_public_project_token";`;
  assert.equal(bakedPublicProjectKey(twoKeys), null);
  assert.equal(
    assessTelemetryCanaryArtifact({ mainBundle: twoKeys, expectedBuildTag: TAG }).ok,
    false
  );
  assert.equal(bakedPublicProjectKey('const pattern = /^phc_[A-Za-z0-9_-]{4,256}$/;'), null);
  assert.deepEqual(
    assessTelemetryCanaryArtifact({ mainBundle: bundle({ tag: 'v1.2.2' }), expectedBuildTag: TAG })
      .failures,
    ['packaged release build tag differs from v1.2.3']
  );
});

test('requires every packaged canary boundary and the ordinary ingest origin independently', () => {
  for (const [omit, failure] of [
    ['DNAFORGE_TELEMETRY_CANARY_ID', 'packaged telemetry canary ID boundary is missing'],
    ['DNAFORGE_TELEMETRY_ENVIRONMENT', 'packaged telemetry environment boundary is missing'],
    ['CANARY_PROXY_TOKEN', 'packaged runtime canary boundary marker is missing'],
    ['outside the loopback boundary', 'packaged remote-override rejection marker is missing'],
    ['TELEMETRY_CANARY_AUTH_V1', 'packaged canary loopback-auth authority is missing'],
    ['bakedHost', 'approved ordinary PostHog ingest origin is not baked into app.asar'],
  ])
    assert.deepEqual(
      assessTelemetryCanaryArtifact({ mainBundle: bundle({ omit }), expectedBuildTag: TAG })
        .failures,
      [failure],
      omit
    );
});

test('rejects malformed tags and unapproved ingest origins', () => {
  assert.throws(
    () => assessTelemetryCanaryArtifact({ mainBundle: bundle(), expectedBuildTag: '1.2.3' }),
    /exact vN\.N\.N/
  );
  assert.throws(
    () =>
      assessTelemetryCanaryArtifact({
        mainBundle: bundle(),
        expectedBuildTag: TAG,
        expectedHost: 'https://ingest.attacker.example',
      }),
    /not an approved origin/
  );
  assert.throws(
    () => readReleaseBuildTag(`${bundle()}\n${bundle({ tag: 'v9.9.9' })}`),
    /one exact/
  );
});

test('reads the complete reachable main graph of a packaged app.asar', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'telemetry-canary-asar-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const source = join(root, 'source');
  const main = join(source, 'out', 'main');
  mkdirSync(main, { recursive: true });
  writeFileSync(join(source, 'package.json'), JSON.stringify({ main: 'out/main/index.js' }));
  writeFileSync(join(main, 'index.js'), 'import "./product.js";\n');
  writeFileSync(join(main, 'product.js'), bundle({ tag: 'v1.2.3-rc.4' }));
  const archive = join(root, 'app.asar');
  await createPackage(source, archive);
  const report = verifyTelemetryCanaryArtifact({
    asarPath: archive,
    expectedBuildTag: 'v1.2.3-rc.4',
  });
  assert.equal(report.ok, true, report.failures.join('; '));
  assert.equal(report.apiKey, KEY);
});
