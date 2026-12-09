#!/usr/bin/env node

import { exit } from 'node:process';
import { runLocalPageProbe } from './lib/local-page-probe.mjs';

async function browserProbe() {
  const api = window.electronAPI;
  const hasAgentSession = Boolean(
    api?.agentSession?.start &&
    api?.agentSession?.cancel &&
    api?.agentSession?.get &&
    api?.agentSession?.onEvent
  );
  const failures = [];

  if (!hasAgentSession) {
    failures.push('window.electronAPI.agentSession is missing.');
    return JSON.stringify({
      ok: false,
      title: document.title,
      url: location.href,
      hasAgentSession,
      failures,
    });
  }

  const missing = await api.agentSession.get('missing_live_agent_session');
  if (missing !== null) {
    failures.push('agentSession:get should return null for a missing session.');
  }

  const legacyReject = await api.agentSession.start({
    sessionId: 'live_invalid_permission',
    provider: 'codex-sdk',
    permissionMode: 'native-cli',
    prompt: 'hello',
    cwd: '/tmp',
    workspaceGrounding: 'required',
  });
  if (
    legacyReject?.ok !== false ||
    !String(legacyReject.error ?? '').includes('concrete authorityProfileId')
  ) {
    failures.push('legacy permissionMode start request was not rejected at IPC boundary.');
  }

  const unsupportedProfileReject = await api.agentSession.start({
    sessionId: 'live_unimplemented_read_only',
    provider: 'codex-sdk',
    authorityProfileId: 'codex-sdk:native-read-only',
    prompt: 'do not call a model',
    cwd: '/tmp',
    workspaceGrounding: 'required',
  });
  if (
    unsupportedProfileReject?.ok !== false ||
    !String(unsupportedProfileReject.error ?? '').includes('runtime permission mapping')
  ) {
    failures.push('unimplemented concrete authority profile did not fail before provider start.');
  }

  const tables = await api.db.select(
    `
      SELECT name
      FROM sqlite_master
      WHERE type = 'table'
        AND name IN ('agent_sessions', 'agent_trace_events', 'agent_output_artifacts')
      ORDER BY name
    `
  );
  const tableNames = tables.map((row) => row.name);
  for (const required of ['agent_output_artifacts', 'agent_sessions', 'agent_trace_events']) {
    if (!tableNames.includes(required)) failures.push(`missing SQLite table ${required}`);
  }

  const latestSessions = await api.db.select(
    `
      SELECT id, provider, authority_profile_id, status, cwd, terminal_reason
      FROM agent_sessions
      ORDER BY started_at DESC
      LIMIT 5
    `
  );

  return JSON.stringify({
    ok: failures.length === 0,
    title: document.title,
    url: location.href,
    hasAgentSession,
    missing,
    legacyReject,
    unsupportedProfileReject,
    tableNames,
    latestSessions,
    failures,
  });
}

runLocalPageProbe({
  defaultUrl: process.env.AGENT_SESSION_SMOKE_CDP_URL,
  command: 'probe:agent-session:live',
  filename: 'live-agent-session-smoke.mjs',
  probe: browserProbe,
}).catch((err) => {
  console.error(err instanceof Error ? err.stack : err);
  exit(1);
});
