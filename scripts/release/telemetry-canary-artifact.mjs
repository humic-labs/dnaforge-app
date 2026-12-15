import { createHash } from 'node:crypto';
import { readPackagedMainGraph, readReleaseBuildTag } from '../lib/packaged-main-graph.mjs';

export const POSTHOG_INGEST_ORIGIN = 'https://us.i.posthog.com';
const APPROVED_INGEST_ORIGINS = new Set([POSTHOG_INGEST_ORIGIN, 'https://eu.i.posthog.com']);
const RELEASE_TAG = /^v[0-9]+\.[0-9]+\.[0-9]+(?:-[A-Za-z0-9.-]+)?$/u;
const PUBLIC_PROJECT_KEY = /(["'`])(phc_[A-Za-z0-9_-]{4,256})\1/gu;
const REQUIRED_MARKERS = [
  ['DNAFORGE_TELEMETRY_CANARY_ID', 'packaged telemetry canary ID boundary is missing'],
  ['DNAFORGE_TELEMETRY_ENVIRONMENT', 'packaged telemetry environment boundary is missing'],
  ['DNAFORGE_TELEMETRY_CANARY_PROXY_TOKEN', 'packaged runtime canary boundary marker is missing'],
  [
    'Ignoring packaged PostHog override outside the loopback boundary',
    'packaged remote-override rejection marker is missing',
  ],
  [
    'DNAFORGE_PACKAGED_CANARY_AUTH=loopback::TELEMETRY_CANARY_AUTH_V1::END',
    'packaged canary loopback-auth authority is missing',
  ],
];

export function bakedPublicProjectKey(mainBundle) {
  const keys = new Set([...mainBundle.matchAll(PUBLIC_PROJECT_KEY)].map((match) => match[2]));
  return keys.size === 1 ? [...keys][0] : null;
}

export function assessTelemetryCanaryArtifact({
  mainBundle,
  expectedBuildTag,
  expectedHost = POSTHOG_INGEST_ORIGIN,
}) {
  if (typeof mainBundle !== 'string' || mainBundle.length === 0) {
    throw new Error('Packaged main bundle is empty');
  }
  if (typeof expectedBuildTag !== 'string' || !RELEASE_TAG.test(expectedBuildTag)) {
    throw new Error('Expected build tag must be an exact vN.N.N or prerelease tag');
  }
  let host;
  try {
    host = new URL(expectedHost).origin;
  } catch {
    throw new Error('Expected PostHog ingest host is malformed');
  }
  if (!APPROVED_INGEST_ORIGINS.has(host)) {
    throw new Error('Expected PostHog ingest host is not an approved origin');
  }
  const failures = REQUIRED_MARKERS.filter(([marker]) => !mainBundle.includes(marker)).map(
    ([, failure]) => failure
  );
  if (!mainBundle.includes(host)) {
    failures.push('approved ordinary PostHog ingest origin is not baked into app.asar');
  }
  const apiKey = bakedPublicProjectKey(mainBundle);
  if (!apiKey) failures.push('app.asar does not carry exactly one public PostHog project key');
  let buildTag = null;
  try {
    buildTag = readReleaseBuildTag(mainBundle);
  } catch {}
  if (buildTag !== expectedBuildTag) {
    failures.push(`packaged release build tag differs from ${expectedBuildTag}`);
  }
  return {
    ok: failures.length === 0,
    failures,
    host,
    buildTag: expectedBuildTag,
    apiKey,
    keyFingerprint: apiKey ? createHash('sha256').update(apiKey).digest('hex').slice(0, 12) : null,
  };
}

export function verifyTelemetryCanaryArtifact({ asarPath, expectedBuildTag, expectedHost }) {
  if (typeof asarPath !== 'string' || asarPath.length === 0) throw new Error('Missing app.asar');
  const mainBundle = readPackagedMainGraph(asarPath).buffer.toString('utf8');
  return assessTelemetryCanaryArtifact({ mainBundle, expectedBuildTag, expectedHost });
}
