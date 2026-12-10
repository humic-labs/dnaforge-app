#!/usr/bin/env node

import { pathToFileURL } from 'node:url';

import {
  assessCanaryRows,
  buildCanaryWindowHogQl,
  runPostHogQuery,
} from './posthog-query.mjs';

const VERSION_RE = /^[0-9]+\.[0-9]+\.[0-9]+(?:-[A-Za-z0-9.-]+)?$/u;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u;
export const PROOF_LOOKBACK_DAYS = 30;
const CANDIDATE_LIMIT = 10;

export function expectedReleaseIdentity(version) {
  if (typeof version !== 'string' || !VERSION_RE.test(version)) {
    throw new Error(`--version must be an exact desktop version (got ${String(version)})`);
  }
  return {
    buildTag: `v${version}`,
    appVersion: version,
    releaseChannel: version.includes('-') ? 'closed_beta' : 'prod',
  };
}

export function buildProofCandidatesHogQl(version, lookbackDays = PROOF_LOOKBACK_DAYS) {
  const { buildTag } = expectedReleaseIdentity(version);
  return `SELECT properties.telemetry_canary_id AS canary_id, max(timestamp) AS last_seen
FROM events
WHERE timestamp > now() - INTERVAL ${lookbackDays} DAY
  AND properties.telemetry_actor = 'canary'
  AND coalesce(toBool(properties.is_synthetic), false) = true
  AND properties.environment = 'production'
  AND properties.build_tag = '${buildTag}'
GROUP BY canary_id
ORDER BY last_seen DESC
LIMIT ${CANDIDATE_LIMIT}`;
}

export function canaryAccountId(rows) {
  const ids = new Set(
    rows
      .filter((row) => row?.[17] === 'identified' && typeof row?.[8] === 'string')
      .map((row) => row[8])
  );
  return ids.size === 1 ? [...ids][0] : null;
}

export async function requireReleaseTelemetryProof({ version, platformFamily, queryRows }) {
  const identity = expectedReleaseIdentity(version);
  const candidates = (await queryRows(buildProofCandidatesHogQl(version)))
    .map((row) => row?.[0])
    .filter((id) => typeof id === 'string' && UUID_RE.test(id));
  const rejected = [];
  for (const canaryId of candidates) {
    const rows = await queryRows(buildCanaryWindowHogQl(canaryId, PROOF_LOOKBACK_DAYS));
    const accountId = canaryAccountId(rows);
    if (!accountId) {
      rejected.push(`${canaryId}: no single identified synthetic account`);
      continue;
    }
    const report = assessCanaryRows(rows, {
      canaryId,
      accountId,
      environment: 'production',
      appVersion: identity.appVersion,
      buildTag: identity.buildTag,
      platformFamily,
      releaseChannel: identity.releaseChannel,
    });
    if (report.ok) return { ok: true, canaryId, buildTag: identity.buildTag, rejected };
    rejected.push(`${canaryId}: ${report.failures.join('; ')}`);
  }
  return { ok: false, buildTag: identity.buildTag, candidates: candidates.length, rejected };
}

function parseArgs(argv) {
  const parsed = {};
  for (let index = 0; index < argv.length; index += 2) {
    const key = argv[index];
    const value = argv[index + 1];
    if (!key?.startsWith('--') || value === undefined) {
      throw new Error(`Malformed argument ${key ?? '(missing)'}`);
    }
    parsed[key.slice(2)] = value;
  }
  return parsed;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const projectId = process.env.POSTHOG_PROJECT_ID;
  const personalApiKey = process.env.POSTHOG_PERSONAL_API_KEY;
  if (!personalApiKey) {
    throw new Error('POSTHOG_PERSONAL_API_KEY is missing: telemetry cannot be proven, so nothing may publish');
  }
  const result = await requireReleaseTelemetryProof({
    version: args.version,
    platformFamily: args['platform-family'] ?? 'macos',
    queryRows: (query) =>
      runPostHogQuery({ requireFresh: true,
        apiHost: process.env.POSTHOG_API_HOST || 'https://us.posthog.com',
        projectId,
        personalApiKey,
        query,
      }).then((response) => response.results ?? response),
  });
  if (result.ok) {
    console.log(`RELEASE_TELEMETRY_PROOF_PASS build_tag=${result.buildTag} canary_id=${result.canaryId}`);
    return;
  }
  console.error(
    `::error::RELEASE_TELEMETRY_PROOF_FAIL build_tag=${result.buildTag}: PostHog production has no complete ` +
      `synthetic session from this exact build (${result.candidates} candidate session(s) in ` +
      `${PROOF_LOOKBACK_DAYS} days). A qualification run must drive this exact signed installer ` +
      'and produce the proof first. Nothing publishes without it.'
  );
  for (const reason of result.rejected) console.error(`  rejected ${reason}`);
  process.exitCode = 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await main().catch((error) => {
    console.error(`::error::${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 1;
  });
}
