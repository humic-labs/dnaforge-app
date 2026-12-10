import assert from 'node:assert/strict';
import test from 'node:test';

import { expectedCanaryEvents } from './posthog-query.mjs';
import {
  buildProofCandidatesHogQl,
  expectedReleaseIdentity,
  requireReleaseTelemetryProof,
} from './require-release-telemetry-proof.mjs';

const GOOD = '30480000-0000-4000-8000-000000000001';
const BAD = '30480000-0000-4000-8000-000000000002';
const INSTALL_ID = '30480000-0000-4000-8000-000000000003';
const ACCOUNT_ID = '30480000-0000-4000-8000-000000000004';

function row(event, canaryId, overrides = {}) {
  const workflow = event === 'workflow_action_observed';
  const values = {
    buildTag: 'v0.9.8',
    appVersion: '0.9.8',
    releaseChannel: 'prod',
    ...overrides,
  };
  return [
    event,
    INSTALL_ID,
    values.releaseChannel,
    'macos',
    'production',
    true,
    values.appVersion,
    values.buildTag,
    workflow ? ACCOUNT_ID : INSTALL_ID,
    workflow ? 'annotation' : null,
    workflow ? 'create' : null,
    workflow ? 'created' : null,
    null,
    canaryId,
    event === 'tool_opened' ? 'agent_chat' : null,
    event === 'tool_opened' ? 'command_palette' : null,
    event === 'tool_opened' ? 'opened' : null,
    workflow ? 'identified' : null,
    'canary',
    null,
  ];
}

const session = (canaryId, overrides) =>
  expectedCanaryEvents().map((event) => row(event, canaryId, overrides));

function posthog(sessions) {
  const queries = [];
  return {
    queries,
    queryRows: async (query) => {
      queries.push(query);
      if (query.includes('GROUP BY canary_id')) return Object.keys(sessions).map((id) => [id]);
      const id = Object.keys(sessions).find((candidate) => query.includes(candidate));
      return sessions[id] ?? [];
    },
  };
}

test('derives the exact baked identity for stable and nightly versions', () => {
  assert.deepEqual(expectedReleaseIdentity('0.9.8'), {
    buildTag: 'v0.9.8',
    appVersion: '0.9.8',
    releaseChannel: 'prod',
  });
  assert.deepEqual(expectedReleaseIdentity('0.9.8-nightly.36537690982'), {
    buildTag: 'v0.9.8-nightly.36537690982',
    appVersion: '0.9.8-nightly.36537690982',
    releaseChannel: 'closed_beta',
  });
  assert.throws(() => expectedReleaseIdentity("0.9.8' OR 1=1"), /exact desktop version/);
});

test('searches production synthetic canary sessions for the exact build tag only', () => {
  const query = buildProofCandidatesHogQl('0.9.8');
  assert.match(query, /properties\.build_tag = 'v0\.9\.8'/);
  assert.match(query, /properties\.telemetry_actor = 'canary'/);
  assert.match(query, /properties\.environment = 'production'/);
});

test('passes on one complete session from the exact build', async () => {
  const result = await requireReleaseTelemetryProof({
    version: '0.9.8',
    platformFamily: 'macos',
    ...posthog({ [BAD]: session(BAD).slice(1), [GOOD]: session(GOOD) }),
  });
  assert.equal(result.ok, true);
  assert.equal(result.canaryId, GOOD);
});

test('no session at all fails: absence is never treated as success', async () => {
  const result = await requireReleaseTelemetryProof({
    version: '0.9.8',
    platformFamily: 'macos',
    ...posthog({}),
  });
  assert.equal(result.ok, false);
  assert.equal(result.candidates, 0);
});

test('fails on incomplete, rejected, or wrong-build sessions', async () => {
  const incomplete = session(GOOD).filter((candidate) => candidate[0] !== 'app_session_started');
  const rejected = [...session(GOOD), row('telemetry_payload_rejected', GOOD)];
  const wrongChannel = session(GOOD, { releaseChannel: 'closed_beta' });
  for (const rows of [incomplete, rejected, wrongChannel]) {
    const result = await requireReleaseTelemetryProof({
      version: '0.9.8',
      platformFamily: 'macos',
      ...posthog({ [GOOD]: rows }),
    });
    assert.equal(result.ok, false);
    assert.equal(result.rejected.length, 1);
  }
});
