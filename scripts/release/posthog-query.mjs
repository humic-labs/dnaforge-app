const SAFE_UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const SAFE_ENVIRONMENTS = new Set(['staging', 'production']);
const APPROVED_POSTHOG_API_ORIGINS = new Set(['https://us.posthog.com', 'https://eu.posthog.com']);
const EXPECTED_CANARY_EVENTS = [
  'app_session_started',
  'screen_viewed',
  'tool_opened',
  'workflow_action_observed',
];
const EXACTLY_ONCE_EVENTS = new Set(['app_session_started']);
const IDENTIFIED_CANARY_EVENTS = new Set(['workflow_action_observed']);
const ANONYMOUS_RESTORE_WORKFLOWS = new Set([
  'appearance_display',
  'appearance_webgl',
  'appearance_palette',
]);

const CANARY_ROW_LIMIT = 100;
const CANARY_ROW_COLUMNS = [
  'event',
  'properties.pseudonymous_install_id',
  'properties.release_channel',
  'properties.platform_family',
  'properties.environment',
  'properties.is_synthetic',
  'properties.app_version',
  'properties.build_tag',
  'distinct_id',
  'properties.workflow',
  'properties.workflow_action',
  'properties.workflow_status',
  'properties.feature_area',
  'properties.telemetry_canary_id',
  'properties.tool_id',
  'properties.surface',
  'properties.action',
  'properties.identity_kind',
  'properties.telemetry_actor',
  'properties.ci_run_id',
];

export class PostHogQueryError extends Error {
  constructor(status, message) {
    super(message);
    this.name = 'PostHogQueryError';
    this.status = status;
  }
}

export async function runPostHogQuery({
  apiHost,
  projectId,
  personalApiKey,
  query,
  signal,
  requireFresh = false,
  fetchImpl = fetch,
}) {
  const normalizedHost = normalizeApiHost(apiHost);
  if (!/^[1-9][0-9]*$/.test(String(projectId))) throw new Error('Invalid PostHog project id');
  if (typeof personalApiKey !== 'string' || personalApiKey.length < 8) {
    throw new Error('POSTHOG_PERSONAL_API_KEY is missing');
  }
  if (typeof query !== 'string' || query.length === 0) throw new Error('HogQL query is missing');
  if (typeof requireFresh !== 'boolean') throw new Error('Query freshness flag must be boolean');

  const requestStartedAt = requireFresh ? performance.now() : 0;
  const response = await fetchImpl(`${normalizedHost}/api/projects/${projectId}/query/`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${personalApiKey}`,
      'Content-Type': 'application/json',
    },

    body: JSON.stringify({
      query: { kind: 'HogQLQuery', query, modifiers: { convertToProjectTimezone: false } },
      ...(requireFresh ? { refresh: 'force_blocking' } : {}),
    }),
    signal,
  });
  const text = await response.text();
  const requestDurationMs = requireFresh ? performance.now() - requestStartedAt : 0;
  let body;
  try {
    body = text ? JSON.parse(text) : null;
  } catch {
    body = null;
  }
  if (!response.ok) {
    const detail = body?.detail || body?.error || response.statusText || 'unknown error';
    throw new PostHogQueryError(
      response.status,
      `PostHog query failed (${response.status}): ${detail}`
    );
  }
  if (!Array.isArray(body?.results)) throw new Error('PostHog query returned no results array');
  if (requireFresh) {
    validateFreshQueryResponse(
      body,
      response.headers.get('date'),
      requestDurationMs,
      response.headers.get('age')
    );
  }
  return body.results;
}

export function validateFreshQueryResponse(body, responseDate, requestDurationMs, responseAge) {
  if (body.is_cached !== false) throw new Error('PostHog fresh query lacks uncached attestation');
  if (responseAge != null && (!/^\d+$/.test(responseAge) || Number(responseAge) !== 0)) {
    throw new Error('PostHog fresh query has an aged or invalid HTTP cache response');
  }
  const match = typeof body.last_refresh === 'string'
    ? /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.(\d{1,6}))?Z$/.exec(body.last_refresh)
    : null;
  if (!match) throw new Error('PostHog fresh query has invalid refresh timestamp');
  const refreshedAt = Date.parse(body.last_refresh);
  const normalized = `${body.last_refresh.slice(0, 19)}.${(match[1] ?? '').padEnd(3, '0').slice(0, 3)}Z`;
  if (!Number.isFinite(refreshedAt) || new Date(refreshedAt).toISOString() !== normalized) {
    throw new Error('PostHog fresh query has invalid refresh calendar');
  }
  const originDate = typeof responseDate === 'string' ? Date.parse(responseDate) : NaN;
  if (!Number.isFinite(originDate) || new Date(originDate).toUTCString() !== responseDate) {
    throw new Error('PostHog fresh query has invalid HTTP Date');
  }
  if (!Number.isFinite(requestDurationMs) || requestDurationMs < 0) {
    throw new Error('PostHog fresh query has invalid request duration');
  }
  const earliestRefresh = originDate - Math.ceil(requestDurationMs);
  const latestRefreshExclusive = originDate + 1000;
  if (refreshedAt < earliestRefresh || refreshedAt >= latestRefreshExclusive) {
    throw new Error(
      `PostHog refresh timestamp is outside the fresh request interval: refresh=${body.last_refresh}, HTTP Date=${responseDate}, durationMs=${requestDurationMs.toFixed(3)}`
    );
  }
}

export function buildCanaryHogQl(canaryId, lookbackMinutes = 20) {
  const normalizedId = requireUuid(canaryId, 'canary id');
  if (!Number.isInteger(lookbackMinutes) || lookbackMinutes < 1 || lookbackMinutes > 120) {
    throw new Error('Canary lookback must be an integer from 1 to 120 minutes');
  }
  return canaryRowsHogQl(normalizedId, `${lookbackMinutes} MINUTE`);
}

export function buildCanaryWindowHogQl(canaryId, lookbackDays) {
  const normalizedId = requireUuid(canaryId, 'canary id');
  if (!Number.isInteger(lookbackDays) || lookbackDays < 1 || lookbackDays > 30) {
    throw new Error('Canary lookback must be an integer from 1 to 30 days');
  }
  return canaryRowsHogQl(normalizedId, `${lookbackDays} DAY`);
}

function canaryRowsHogQl(normalizedId, interval) {
  return `SELECT ${CANARY_ROW_COLUMNS.join(', ')}
FROM events
WHERE timestamp > now() - INTERVAL ${interval}
  AND properties.telemetry_canary_id = '${normalizedId}'
  AND properties.telemetry_actor = 'canary'
  AND coalesce(toBool(properties.is_synthetic), false) = true
ORDER BY timestamp ASC
LIMIT ${CANARY_ROW_LIMIT}`;
}

export function forwardedCanaryRows(events, canaryId) {
  const normalizedId = requireUuid(canaryId, 'canary id');
  return events
    .map((event, index) => {
      const at = Date.parse(event?.timestamp);
      return { event, index, at: Number.isFinite(at) ? at : Number.MAX_SAFE_INTEGER };
    })
    .filter(({ event }) => {
      const properties = event?.properties ?? {};
      return (
        properties.telemetry_canary_id === normalizedId &&
        properties.telemetry_actor === 'canary' &&
        (properties.is_synthetic === true || properties.is_synthetic === 'true')
      );
    })
    .sort((a, b) => a.at - b.at || a.index - b.index)
    .slice(0, CANARY_ROW_LIMIT)
    .map(({ event }) =>
      CANARY_ROW_COLUMNS.map((column) => {
        if (column === 'event') return event.event ?? null;
        if (column === 'distinct_id')
          return event.distinct_id ?? event.properties.distinct_id ?? null;
        return event.properties[column.slice('properties.'.length)] ?? null;
      })
    );
}

export function assessCanaryRows(
  rows,
  { canaryId, accountId, environment, appVersion, buildTag, platformFamily, releaseChannel }
) {
  const normalizedCanaryId = requireUuid(canaryId, 'canary id');
  const normalizedAccountId = requireUuid(accountId, 'canary account id');
  if (!SAFE_ENVIRONMENTS.has(environment)) throw new Error('Invalid canary environment');
  for (const [label, value] of [
    ['app version', appVersion],
    ['build tag', buildTag],
    ['platform family', platformFamily],
    ['release channel', releaseChannel],
  ]) {
    if (typeof value !== 'string' || value.length === 0) throw new Error(`Invalid ${label}`);
  }
  const failures = [];
  const events = rows.map((row) => row?.[0]).filter((event) => typeof event === 'string');
  const eventCounts = Object.fromEntries(
    EXPECTED_CANARY_EVENTS.map((event) => [
      event,
      events.filter((candidate) => candidate === event).length,
    ])
  );
  for (const expected of EXPECTED_CANARY_EVENTS) {
    if (!events.includes(expected)) failures.push(`missing ${expected}`);
    if (EXACTLY_ONCE_EVENTS.has(expected) && eventCounts[expected] !== 1) {
      failures.push(`${expected} occurred ${eventCounts[expected]} times, expected exactly 1`);
    }
  }
  if (!events.includes('app_session_started') && events.includes('interaction_observed')) {
    failures.push('firehose starved semantic session start');
  }
  if (events.includes('telemetry_payload_rejected')) failures.push('payload rejection reappeared');
  if (events.includes('meaningful_activity_completed')) {
    failures.push('synthetic canary emitted meaningful activity');
  }

  const semanticRows = rows.filter((row) => EXPECTED_CANARY_EVENTS.includes(row?.[0]));
  const anonymousSession = semanticRows.find(
    (row) => row?.[0] === 'app_session_started' && row?.[17] === 'anonymous'
  );
  const anonymousSessionId = anonymousSession?.[8];
  const installIds = new Set(semanticRows.map((row) => row?.[1]));
  const soleInstallId = installIds.size === 1 ? [...installIds][0] : null;
  const validInstallId =
    typeof soleInstallId === 'string' && SAFE_UUID_RE.test(soleInstallId) ? soleInstallId : null;
  if (validInstallId === null) {
    failures.push('semantic events do not share one valid pseudonymous install id');
  }
  for (const row of semanticRows) {
    if (row?.[2] !== releaseChannel) {
      failures.push(
        `${row?.[0]} release channel is ${String(row?.[2])}, expected ${releaseChannel}`
      );
    }
    if (row?.[3] !== platformFamily) {
      failures.push(
        `${row?.[0]} platform family is ${String(row?.[3])}, expected ${platformFamily}`
      );
    }
    if (row?.[4] !== environment) {
      failures.push(`${row?.[0]} environment is ${String(row?.[4])}, expected ${environment}`);
    }
    if (row?.[5] !== true) failures.push(`${row?.[0]} is not marked synthetic`);
    if (row?.[18] !== 'canary') {
      failures.push(`${row?.[0]} telemetry actor is ${String(row?.[18])}, expected canary`);
    }
    if (row?.[19] !== null && row?.[19] !== undefined && row?.[19] !== '') {
      failures.push(`${row?.[0]} canary unexpectedly carries a CI run id`);
    }
    if (row?.[6] !== appVersion) {
      failures.push(`${row?.[0]} app version is ${String(row?.[6])}, expected ${appVersion}`);
    }
    if (row?.[7] !== buildTag) {
      failures.push(`${row?.[0]} build tag is ${String(row?.[7])}, expected ${buildTag}`);
    }
    if (row?.[13] !== normalizedCanaryId) {
      failures.push(`${row?.[0]} canary id does not match the requested session`);
    }
    const anonymousRestore =
      row?.[0] === 'workflow_action_observed' &&
      ANONYMOUS_RESTORE_WORKFLOWS.has(row?.[9]) &&
      row?.[10] === 'restore' &&
      row?.[17] === 'anonymous' &&
      typeof anonymousSessionId === 'string' &&
      SAFE_UUID_RE.test(anonymousSessionId) &&
      row?.[8] === anonymousSessionId;
    const requiresIdentifiedAccount = IDENTIFIED_CANARY_EVENTS.has(row?.[0]) && !anonymousRestore;
    if (requiresIdentifiedAccount && row?.[8] !== normalizedAccountId) {
      failures.push(`${row?.[0]} distinct identity does not match the synthetic account`);
    }
    if (requiresIdentifiedAccount && row?.[17] !== 'identified') {
      failures.push(`${row?.[0]} identity kind is not identified`);
    }
  }

  const annotationRows = semanticRows.filter(
    (row) =>
      row?.[0] === 'workflow_action_observed' &&
      row?.[9] === 'annotation' &&
      row?.[10] === 'create' &&
      row?.[11] === 'created'
  );
  if (annotationRows.length !== 1) {
    failures.push(
      `annotation-create result occurred ${annotationRows.length} times, expected exactly 1`
    );
  }
  const askAiRows = semanticRows.filter(
    (row) =>
      row?.[0] === 'tool_opened' &&
      row?.[14] === 'agent_chat' &&
      row?.[15] === 'command_palette' &&
      row?.[16] === 'opened'
  );
  if (askAiRows.length !== 1) {
    failures.push(`Ask AI opened ${askAiRows.length} times, expected exactly 1`);
  }

  return {
    ok: failures.length === 0,
    failures: [...new Set(failures)],
    eventNames: events,
    installId: validInstallId,
    eventCounts,
  };
}

export async function pollCanaryUntilComplete({
  expected,
  queryRows,
  timeoutMs,
  pollMs,
  settleMs,
  now = Date.now,
  sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
}) {
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) throw new Error('Invalid canary timeout');
  if (!Number.isFinite(pollMs) || pollMs <= 0) throw new Error('Invalid canary poll interval');
  const effectiveSettleMs = settleMs ?? Math.min(15_000, timeoutMs / 2);
  if (
    !Number.isFinite(effectiveSettleMs) ||
    effectiveSettleMs < 0 ||
    effectiveSettleMs >= timeoutMs
  ) {
    throw new Error('Invalid canary settle interval');
  }
  const deadline = now() + timeoutMs;
  let report = {
    ok: false,
    failures: ['no query completed'],
    eventNames: [],
    installId: null,
    eventCounts: {},
  };
  let lastTransientError = '';
  let healthySince = null;

  while (now() < deadline) {
    try {
      const rows = await queryRows({ remainingMs: Math.max(1, deadline - now()) });
      report = assessCanaryRows(rows, expected);
      lastTransientError = '';
      if (report.ok) {
        healthySince ??= now();
        if (now() - healthySince >= effectiveSettleMs) return report;
      } else {
        healthySince = null;
      }
    } catch (error) {
      if (!isRetryableQueryError(error)) throw error;
      lastTransientError = error instanceof Error ? error.message : String(error);
      healthySince = null;
    }

    const remainingMs = deadline - now();
    if (remainingMs <= 0) break;
    await sleep(Math.min(pollMs, remainingMs));
  }

  if (lastTransientError) {
    report.failures = [...report.failures, `last transient query error: ${lastTransientError}`];
  }
  if (report.ok) {
    report = {
      ...report,
      ok: false,
      failures: [
        'complete snapshot did not remain stable for the confirmation window',
        ...(lastTransientError ? [`last transient query error: ${lastTransientError}`] : []),
      ],
    };
  }
  return report;
}

export function expectedCanaryEvents() {
  return [...EXPECTED_CANARY_EVENTS];
}

function normalizeApiHost(value) {
  try {
    const url = new URL(value || 'https://us.posthog.com');
    if (!APPROVED_POSTHOG_API_ORIGINS.has(url.origin)) throw new Error();
    return url.origin;
  } catch {
    throw new Error(
      'Invalid PostHog API host: HTTPS and an approved PostHog API origin are required'
    );
  }
}

function isRetryableQueryError(error) {
  if (error instanceof PostHogQueryError) {
    return error.status === 408 || error.status === 429 || error.status >= 500;
  }
  if (error instanceof Error && error.name === 'AbortError') return true;

  return error instanceof TypeError && error.message === 'fetch failed';
}

function requireUuid(value, label) {
  if (typeof value !== 'string' || !SAFE_UUID_RE.test(value)) {
    throw new Error(`Invalid ${label}`);
  }
  return value.toLowerCase();
}
