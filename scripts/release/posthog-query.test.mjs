import assert from 'node:assert/strict';
import test from 'node:test';
import {
  assessCanaryRows,
  buildCanaryHogQl,
  expectedCanaryEvents,
  pollCanaryUntilComplete,
  PostHogQueryError,
  runPostHogQuery,
  validateFreshQueryResponse,
} from './posthog-query.mjs';

const CANARY_ID = '20010000-0000-4000-8000-000000000001';
const INSTALL_ID = '20010000-0000-4000-8000-000000000002';
const ACCOUNT_ID = '20010000-0000-4000-8000-000000000003';
const EXPECTED = {
  canaryId: CANARY_ID,
  accountId: ACCOUNT_ID,
  environment: 'staging',
  appVersion: '0.8.0',
  buildTag: 'v0.8.0-beta.1',
  platformFamily: 'macos',
  releaseChannel: 'closed_beta',
};

function canaryRow(event, overrides = {}) {
  const workflowEvent =
    event === 'workflow_action_observed' || event === 'meaningful_activity_completed';
  const values = {
    installId: INSTALL_ID,
    releaseChannel: 'closed_beta',
    platformFamily: 'macos',
    environment: 'staging',
    isSynthetic: true,
    appVersion: '0.8.0',
    buildTag: 'v0.8.0-beta.1',
    distinctId: workflowEvent ? ACCOUNT_ID : INSTALL_ID,
    workflow: workflowEvent ? 'annotation' : null,
    workflowAction: workflowEvent ? 'create' : null,
    workflowStatus: workflowEvent ? 'created' : null,
    featureArea: event === 'meaningful_activity_completed' ? 'scientific_workflow' : null,
    canaryId: CANARY_ID,
    toolId: event === 'tool_opened' ? 'agent_chat' : null,
    surface: event === 'tool_opened' ? 'command_palette' : null,
    action: event === 'tool_opened' ? 'opened' : null,
    identityKind: workflowEvent ? 'identified' : null,
    telemetryActor: 'canary',
    ciRunId: null,
    ...overrides,
  };
  return [
    event,
    values.installId,
    values.releaseChannel,
    values.platformFamily,
    values.environment,
    values.isSynthetic,
    values.appVersion,
    values.buildTag,
    values.distinctId,
    values.workflow,
    values.workflowAction,
    values.workflowStatus,
    values.featureArea,
    values.canaryId,
    values.toolId,
    values.surface,
    values.action,
    values.identityKind,
    values.telemetryActor,
    values.ciRunId,
  ];
}

test('builds a bounded canary query from a validated UUID', () => {
  const query = buildCanaryHogQl(CANARY_ID, 15);
  assert.match(query, /INTERVAL 15 MINUTE/);
  assert.match(query, new RegExp(CANARY_ID));
  assert.throws(() => buildCanaryHogQl("' OR 1=1 --"), /Invalid canary id/);
  assert.throws(() => buildCanaryHogQl(CANARY_ID, 121), /lookback/);
  assert.match(query, /properties\.app_version/);
  assert.match(query, /properties\.build_tag/);
  assert.match(query, /distinct_id/);
  assert.match(query, /properties\.workflow_action/);
  assert.match(query, /properties\.tool_id/);
  assert.match(query, /properties\.telemetry_canary_id/);
  assert.match(query, /properties\.identity_kind/);
  assert.match(query, /properties\.telemetry_actor/);
  assert.match(query, /properties\.ci_run_id/);
  assert.match(query, /coalesce\(toBool\(properties\.is_synthetic\), false\) = true/);
});

test('sends a read-only scoped HogQL request without putting auth in the URL', async () => {
  let request;
  const results = await runPostHogQuery({
    apiHost: 'https://us.posthog.com/path',
    projectId: '12345',
    personalApiKey: 'phx_read_only_test',
    query: 'SELECT 1',
    fetchImpl: async (url, options) => {
      request = { url, options };
      return new Response(JSON.stringify({ results: [[1]] }), { status: 200 });
    },
  });

  assert.deepEqual(results, [[1]]);
  assert.equal(request.url, 'https://us.posthog.com/api/projects/12345/query/');
  assert.equal(request.options.headers.Authorization, 'Bearer phx_read_only_test');
  assert.equal(request.url.includes('phx_read_only_test'), false);
  assert.deepEqual(JSON.parse(request.options.body), {
    query: {
      kind: 'HogQLQuery',
      query: 'SELECT 1',
      modifiers: { convertToProjectTimezone: false },
    },
  });
  await assert.rejects(
    runPostHogQuery({
      apiHost: 'http://posthog.example.test',
      projectId: '12345',
      personalApiKey: 'phx_read_only_test',
      query: 'SELECT 1',
      fetchImpl: async () => new Response('{}'),
    }),
    /HTTPS/
  );
  await assert.rejects(
    runPostHogQuery({
      apiHost: 'https://posthog.attacker.example',
      projectId: '12345',
      personalApiKey: 'phx_read_only_test',
      query: 'SELECT 1',
      fetchImpl: async () => new Response('{}'),
    }),
    /approved PostHog API origin/
  );
});

test('accepts a complete synthetic semantic session with one join identity', () => {
  assert.deepEqual(expectedCanaryEvents(), [
    'app_session_started',
    'screen_viewed',
    'tool_opened',
    'workflow_action_observed',
  ]);
  const rows = expectedCanaryEvents().map((event) => canaryRow(event));
  assert.deepEqual(assessCanaryRows(rows, EXPECTED), {
    ok: true,
    failures: [],
    eventNames: expectedCanaryEvents(),
    installId: INSTALL_ID,
    eventCounts: Object.fromEntries(expectedCanaryEvents().map((event) => [event, 1])),
  });
});

function canaryRowsWithAnonymousRestores() {
  const anonymousId = '20010000-0000-4000-8000-000000000004';
  return [
    ...expectedCanaryEvents().map((event) => canaryRow(event,
      event === 'app_session_started' ? { distinctId: anonymousId, identityKind: 'anonymous' } : {})),
    ...['appearance_display', 'appearance_webgl', 'appearance_palette'].map((workflow) =>
      canaryRow('workflow_action_observed', { workflow, workflowAction: 'restore',
        workflowStatus: 'started', distinctId: anonymousId, identityKind: 'anonymous' })),
  ];
}

test('accepts actual startup appearance restores sharing the anonymous session identity', () => {
  const report = assessCanaryRows(canaryRowsWithAnonymousRestores(), EXPECTED);
  assert.equal(report.ok, true, JSON.stringify(report.failures));
});

for (const [name, change] of [
  ['another anonymous identity', (rows) => { rows.at(-1)[8] = '20010000-0000-4000-8000-000000000005'; }],
  ['an unregistered appearance workflow', (rows) => { rows.at(-1)[9] = 'appearance_export'; }],
  ['an anonymous user change', (rows) => { rows.at(-1)[10] = 'change'; }],
  ['an anonymous annotation', (rows) => { rows.at(-1)[9] = 'annotation'; }],
  ['a malformed session identity', (rows) => { rows[0][8] = rows.at(-1)[8] = 'invalid'; }],
  ['a foreign installer', (rows) => { rows.at(-1)[1] = '20010000-0000-4000-8000-000000000005'; }],
  ['a wrong build', (rows) => { rows.at(-1)[7] = 'v0.7.0'; }],
  ['a non-synthetic restore', (rows) => { rows.at(-1)[5] = false; }],
]) {
  test(`retains strict telemetry checks for ${name}`, () => {
    const rows = canaryRowsWithAnonymousRestores(); change(rows);
    assert.equal(assessCanaryRows(rows, EXPECTED).ok, false);
  });
}

test('fails loudly on semantic loss, identity drift, bad dimensions, and raw-event regressions', () => {
  const report = assessCanaryRows(
    [
      canaryRow('app_session_started', {
        releaseChannel: 'unknown',
        environment: 'production',
        appVersion: '0.7.9',
        buildTag: 'v0.7.9',
      }),
      canaryRow('screen_viewed', {
        installId: '20010000-0000-4000-8000-000000000004',
        platformFamily: 'unknown',
        isSynthetic: false,
        telemetryActor: 'user',
      }),
      canaryRow('telemetry_payload_rejected'),
    ],
    EXPECTED
  );
  assert.equal(report.ok, false);
  assert.ok(report.failures.includes('missing tool_opened'));
  assert.ok(report.failures.includes('payload rejection reappeared'));
  assert.ok(
    report.failures.includes('semantic events do not share one valid pseudonymous install id')
  );
  assert.ok(report.failures.some((failure) => failure.includes('release channel')));
  assert.ok(report.failures.some((failure) => failure.includes('platform family')));
  assert.ok(report.failures.some((failure) => failure.includes('expected staging')));
  assert.ok(report.failures.some((failure) => failure.includes('not marked synthetic')));
  assert.ok(report.failures.some((failure) => failure.includes('telemetry actor')));
  assert.ok(report.failures.some((failure) => failure.includes('app version')));
  assert.ok(report.failures.some((failure) => failure.includes('build tag')));
});

test('rejects duplicate lifecycle events and nonempty-but-wrong dimensions', () => {
  const validRows = expectedCanaryEvents().map((event) =>
    canaryRow(event, {
      releaseChannel: 'wrong_but_nonempty',
      platformFamily: 'windows',
      appVersion: '9.9.9',
      buildTag: 'v9.9.9',
    })
  );
  const report = assessCanaryRows([validRows[0], ...validRows], EXPECTED);

  assert.equal(report.ok, false);
  assert.ok(report.failures.includes('app_session_started occurred 2 times, expected exactly 1'));
  assert.ok(report.failures.some((failure) => failure.includes('expected closed_beta')));
  assert.ok(report.failures.some((failure) => failure.includes('expected macos')));
  assert.ok(report.failures.some((failure) => failure.includes('expected 0.8.0')));
  assert.ok(report.failures.some((failure) => failure.includes('expected v0.8.0-beta.1')));
});

test('allows required Settings inspection but requires exactly one Ask AI open', () => {
  const rows = expectedCanaryEvents().map((event) => canaryRow(event));
  const settingsOpen = canaryRow('tool_opened', {
    distinctId: INSTALL_ID,
    toolId: 'settings',
    surface: 'sidebar',
  });
  const accepted = assessCanaryRows([...rows, settingsOpen], EXPECTED);

  assert.equal(accepted.ok, true);
  assert.equal(accepted.eventCounts.tool_opened, 2);

  const duplicateAskAi = assessCanaryRows([...rows, canaryRow('tool_opened')], EXPECTED);
  assert.equal(duplicateAskAi.ok, false);
  assert.ok(duplicateAskAi.failures.includes('Ask AI opened 2 times, expected exactly 1'));
});

test('allows an identified content-open result but requires one annotation-create result', () => {
  const rows = expectedCanaryEvents().map((event) => canaryRow(event));
  const contentOpen = canaryRow('workflow_action_observed', {
    workflow: 'content',
    workflowAction: 'open',
    workflowStatus: 'viewed',
  });
  assert.equal(assessCanaryRows([...rows, contentOpen], EXPECTED).ok, true);
  const duplicateAnnotation = assessCanaryRows(
    [...rows, canaryRow('workflow_action_observed')],
    EXPECTED
  );
  assert.ok(
    duplicateAnnotation.failures.includes('annotation-create result occurred 2 times, expected exactly 1')
  );
});

test('rejects a semantic event whose installation identifier is missing', () => {
  const rows = expectedCanaryEvents().map((event) =>
    canaryRow(event, { installId: event === 'screen_viewed' ? undefined : INSTALL_ID })
  );

  const report = assessCanaryRows(rows, EXPECTED);

  assert.equal(report.ok, false);
  assert.equal(report.installId, null);
  assert.ok(
    report.failures.includes('semantic events do not share one valid pseudonymous install id')
  );
});

test('rejects a synthetic meaningful event and a wrong or anonymous workflow result', () => {
  const rows = expectedCanaryEvents().map((event) =>
    event === 'workflow_action_observed'
      ? canaryRow(event, { workflowAction: 'open', distinctId: INSTALL_ID, identityKind: 'anonymous' })
      : canaryRow(event)
  );
  rows.push(canaryRow('meaningful_activity_completed'));
  const report = assessCanaryRows(rows, EXPECTED);

  assert.equal(report.ok, false);
  assert.ok(
    report.failures.includes('annotation-create result occurred 0 times, expected exactly 1')
  );
  assert.ok(
    report.failures.includes(
      'workflow_action_observed distinct identity does not match the synthetic account'
    )
  );
  assert.ok(report.failures.includes('workflow_action_observed identity kind is not identified'));
  assert.ok(report.failures.includes('synthetic canary emitted meaningful activity'));
});

test('bounded polling retries transient failures but fails fast on authentication errors', async () => {
  let clock = 0;
  let calls = 0;
  const rows = expectedCanaryEvents().map((event) => canaryRow(event));
  const report = await pollCanaryUntilComplete({
    expected: EXPECTED,
    timeoutMs: 1_000,
    pollMs: 10,
    settleMs: 0,
    now: () => clock,
    sleep: async (ms) => {
      clock += ms;
    },
    queryRows: async () => {
      calls += 1;
      if (calls === 1) throw new PostHogQueryError(429, 'rate limited');
      return rows;
    },
  });
  assert.equal(report.ok, true);
  assert.equal(calls, 2);

  calls = 0;
  await assert.rejects(
    pollCanaryUntilComplete({
      expected: EXPECTED,
      timeoutMs: 1_000,
      pollMs: 10,
      settleMs: 0,
      now: () => clock,
      sleep: async (ms) => {
        clock += ms;
      },
      queryRows: async () => {
        calls += 1;
        throw new PostHogQueryError(401, 'unauthorized');
      },
    }),
    /unauthorized/
  );
  assert.equal(calls, 1);
});

test('retries fetch transport TypeErrors but fails fast on programming TypeErrors', async () => {
  let clock = 0;
  let calls = 0;
  const rows = expectedCanaryEvents().map((event) => canaryRow(event));

  const report = await pollCanaryUntilComplete({
    expected: EXPECTED,
    timeoutMs: 1_000,
    pollMs: 10,
    settleMs: 0,
    now: () => clock,
    sleep: async (ms) => {
      clock += ms;
    },
    queryRows: async () => {
      calls += 1;
      if (calls === 1) throw new TypeError('fetch failed');
      return rows;
    },
  });
  assert.equal(report.ok, true);
  assert.equal(calls, 2);

  calls = 0;
  await assert.rejects(
    pollCanaryUntilComplete({
      expected: EXPECTED,
      timeoutMs: 1_000,
      pollMs: 10,
      settleMs: 0,
      now: () => clock,
      sleep: async (ms) => {
        clock += ms;
      },
      queryRows: async () => {
        calls += 1;
        throw new TypeError('Cannot read properties of undefined');
      },
    }),
    /Cannot read properties of undefined/
  );
  assert.equal(calls, 1);
});

test('requires a complete snapshot to remain stable before accepting exactly-once proof', async () => {
  let clock = 0;
  let calls = 0;
  const rows = expectedCanaryEvents().map((event) => canaryRow(event));

  const report = await pollCanaryUntilComplete({
    expected: EXPECTED,
    timeoutMs: 1_000,
    pollMs: 10,
    settleMs: 20,
    now: () => clock,
    sleep: async (ms) => {
      clock += ms;
    },
    queryRows: async () => {
      calls += 1;
      if (calls === 2) return [rows[0], ...rows];
      return rows;
    },
  });

  assert.equal(report.ok, true);
  assert.equal(calls, 5);
});

test('rejects a duplicate that arrives during the stable confirmation window', async () => {
  let clock = 0;
  let calls = 0;
  const rows = expectedCanaryEvents().map((event) => canaryRow(event));

  const report = await pollCanaryUntilComplete({
    expected: EXPECTED,
    timeoutMs: 50,
    pollMs: 10,
    settleMs: 20,
    now: () => clock,
    sleep: async (ms) => {
      clock += ms;
    },
    queryRows: async () => {
      calls += 1;
      return calls === 1 ? rows : [rows[0], ...rows];
    },
  });

  assert.equal(report.ok, false);
  assert.ok(report.failures.includes('app_session_started occurred 2 times, expected exactly 1'));
});

test('preserves the last transient error when a complete snapshot loses stability', async () => {
  let clock = 0;
  let calls = 0;
  const rows = expectedCanaryEvents().map((event) => canaryRow(event));

  const report = await pollCanaryUntilComplete({
    expected: EXPECTED,
    timeoutMs: 20,
    pollMs: 10,
    settleMs: 15,
    now: () => clock,
    sleep: async (ms) => {
      clock += ms;
    },
    queryRows: async () => {
      calls += 1;
      if (calls === 1) return rows;
      throw new PostHogQueryError(429, 'rate limited during confirmation');
    },
  });

  assert.equal(report.ok, false);
  assert.deepEqual(report.failures, [
    'complete snapshot did not remain stable for the confirmation window',
    'last transient query error: rate limited during confirmation',
  ]);
});

import { createServer } from 'node:http';

const started = Date.parse('2026-11-02T01:02:03.123Z');
const fresh = { results: [[1]], is_cached: false, last_refresh: '2026-11-02T01:02:03.123000Z' };
const defaultBody = '{"query":{"kind":"HogQLQuery","query":"SELECT 1","modifiers":{"convertToProjectTimezone":false}}}';

async function fixture(body, operation, status = 200, {
  clockOffsetMs = 0,
  responseDate = new Date(started).toUTCString(),
} = {}) {
  const requests = [];
  const server = createServer(async (request, response) => {
    let bytes = '';
    for await (const chunk of request) bytes += chunk;
    requests.push({ path: request.url, method: request.method, headers: request.headers, body: bytes });
    response.writeHead(status, { 'content-type': 'application/json', date: responseDate });
    response.end(JSON.stringify(body));
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const actualNow = Date.now;
  Date.now = () => started + clockOffsetMs;
  try {
    const call = options => runPostHogQuery({
      apiHost: 'https://us.posthog.com',
      projectId: 12345,
      personalApiKey: 'phx_local_fixture_only',
      query: 'SELECT 1',
      ...options,
      fetchImpl: (url, init) => {
        assert.equal(url, 'https://us.posthog.com/api/projects/12345/query/');
        return fetch(`http://127.0.0.1:${server.address().port}/api/projects/12345/query/`, init).then(response => {
          Date.now = () => started + clockOffsetMs + 1000;
          return response;
        });
      },
    });
    await operation(call, requests);
  } finally {
    Date.now = actualNow;
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
  }
}

test('ordinary omitted opt-in preserves exact request bytes and accepts old metadata-free response', async () => {
  await fixture({ results: [[1]] }, async (call, requests) => {
    assert.deepEqual(await call({}), [[1]]);
    assert.equal(requests[0].body, defaultBody);
    assert.equal(requests[0].method, 'POST');
    assert.equal(requests[0].headers.authorization, 'Bearer phx_local_fixture_only');
  });
});

test('explicit false preserves cached default behavior and exact request bytes', async () => {
  await fixture({ results: [], is_cached: true, last_refresh: '2020-01-01T00:00:00Z' }, async (call, requests) => {
    assert.deepEqual(await call({ requireFresh: false }), []);
    assert.equal(requests[0].body, defaultBody);
  });
});

test('fresh opt-in places force_blocking at the top level over actual local HTTP', async () => {
  await fixture(fresh, async (call, requests) => {
    assert.deepEqual(await call({ requireFresh: true }), [[1]]);
    assert.deepEqual(JSON.parse(requests[0].body), { query: JSON.parse(defaultBody).query, refresh: 'force_blocking' });
  });
});

for (const clockOffsetMs of [-300_000, 300_000]) {
  test(`fresh provider clock survives client offset ${clockOffsetMs} ms`, async () => {
    await fixture(fresh, async call => {
      assert.deepEqual(await call({ requireFresh: true }), [[1]]);
    }, 200, { clockOffsetMs });
  });
}

test('fresh provider response accepts the observed refresh 69 ms ahead of client receipt', async () => {
  await fixture({ ...fresh, last_refresh: '2026-11-02T01:02:04.192000Z' }, async call => {
    assert.deepEqual(await call({ requireFresh: true }), [[1]]);
  }, 200, { responseDate: new Date(started + 1000).toUTCString() });
});

for (const [label, body] of [
  ['cached despite current timestamp', { ...fresh, is_cached: true }],
  ['missing cache attestation', { results: [], last_refresh: fresh.last_refresh }],
  ['null cache attestation', { ...fresh, is_cached: null }],
  ['string false cache attestation', { ...fresh, is_cached: 'false' }],
  ['missing last_refresh', { results: [], is_cached: false }],
  ['null last_refresh', { ...fresh, last_refresh: null }],
  ['numeric last_refresh', { ...fresh, last_refresh: started }],
  ['malformed last_refresh', { ...fresh, last_refresh: 'yesterday' }],
  ['timezone-free last_refresh', { ...fresh, last_refresh: '2026-11-02T01:02:03.123' }],
  ['calendar rollover last_refresh', { ...fresh, last_refresh: '2026-11-31T01:02:03.123Z' }],
  ['non-UTC offset', { ...fresh, last_refresh: '2026-11-02T02:02:03.123000+01:00' }],
  ['more than six fraction digits', { ...fresh, last_refresh: '2026-11-02T01:02:03.1230001Z' }],
  ['future after response completion', { ...fresh, last_refresh: '2026-11-02T01:02:04.124Z' }],
  ['stale before the origin request frame', { ...fresh, last_refresh: '2026-11-02T01:01:59.999999Z' }],
  ['old cache with false flag', { ...fresh, last_refresh: '2026-11-01T01:02:03.123Z' }],
]) {
  test(`fresh opt-in rejects ${label}`, async () => {
    await fixture(body, async call => assert.rejects(call({ requireFresh: true }), /fresh|cache|refresh/i));
  });
}

for (const [label, last_refresh] of [
  ['equal millisecond boundary', '2026-11-02T01:02:03.123Z'],
  ['equal microsecond boundary', '2026-11-02T01:02:03.123000Z'],
  ['one microsecond after initiation', '2026-11-02T01:02:03.123001Z'],
  ['later server calculation', '2026-11-02T01:02:03.911592Z'],
]) {
  test(`fresh opt-in accepts ${label} and valid empty results`, async () => {
    await fixture({ results: [], is_cached: false, last_refresh }, async call => assert.deepEqual(await call({ requireFresh: true }), []));
  });
}

test('fresh validation receives the provider HTTP Date over actual transport', async () => {
  await fixture(fresh, async call => {
    const result = await call({ requireFresh: true });
    assert.deepEqual(result, [[1]]);
  });
});

const responseDate = new Date(started + 1000).toUTCString();

test('an aged HTTP response cannot reuse an old matching provider clock frame', () => {
  assert.throws(() => validateFreshQueryResponse(fresh, responseDate, 1000, '60'), /HTTP cache/);
  assert.throws(() => validateFreshQueryResponse(fresh, responseDate, 1000, 'invalid'), /HTTP cache/);
  assert.doesNotThrow(() => validateFreshQueryResponse(fresh, responseDate, 1000, '0'));
});

test('origin frame preserves microsecond stale and future rejection without local UTC', () => {
  const check = last_refresh => validateFreshQueryResponse({ ...fresh, last_refresh }, responseDate, 877);
  assert.doesNotThrow(() => check('2026-11-02T01:02:03.123000Z'));
  assert.doesNotThrow(() => check('2026-11-02T01:02:04.999999Z'));
  assert.throws(() => check('2026-11-02T01:02:03.122999Z'), /fresh request interval/);
  assert.throws(() => check('2026-11-02T01:02:05.000000Z'), /fresh request interval/);
});

for (const date of [undefined, null, 'yesterday', '2026-11-02T01:02:04Z', 'Mon, 31 Nov 2026 01:02:04 GMT']) {
  test(`fresh validation rejects invalid origin Date ${String(date)}`, () => {
    assert.throws(() => validateFreshQueryResponse(fresh, date, 1000), /HTTP Date/);
  });
}

for (const duration of [-1, NaN, Infinity]) {
  test(`fresh validation rejects invalid measured duration ${String(duration)}`, () => {
    assert.throws(() => validateFreshQueryResponse(fresh, responseDate, duration), /request duration/);
  });
}

test('HTTP rejection preserves typed status error in fresh mode', async () => {
  await fixture({ detail: 'fixture rate limit' }, async call => {
    await assert.rejects(call({ requireFresh: true }), error => error instanceof PostHogQueryError && error.status === 429);
  }, 429);
});

test('fresh metadata cannot substitute for a results array', async () => {
  await fixture({ ...fresh, results: null }, async call => assert.rejects(call({ requireFresh: true }), /results array/));
});
