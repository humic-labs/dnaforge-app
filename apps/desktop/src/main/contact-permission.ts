import { app } from 'electron';
import { classifyInternalOperator } from '@waypoint/analytics-policy';
import { getActiveStoredSession, readSelectedAccountContextNow } from './auth/session-store';
import { resolvePublicTelemetryActorRequestContext } from './telemetry-actor-context';
import type { ContactSubmission } from '../shared/ipc/feedback.contract';

export function contactEndpoint(): string | null {
  if (!app.isPackaged) {
    const origin = process.env.WAYPOINT_WEB_BASE_URL;
    return origin && /^http:\/\/127\.0\.0\.1:\d{1,5}$/.test(origin)
      ? origin + '/api/desktop/contact'
      : null;
  }
  const actor = resolvePublicTelemetryActorRequestContext();
  if (
    actor.telemetryActor !== 'user' ||
    actor.telemetrySuppressed ||
    process.env.DNAFORGE_TELEMETRY_CANARY_ID ||
    process.env.WAYPOINT_TEST
  )
    return null;
  return 'https://app.dnaforge.com/api/desktop/contact';
}

export async function submitContact(
  input: ContactSubmission,
  installationId: string | null
): Promise<boolean> {
  try {
    const endpoint = contactEndpoint();
    if (!endpoint || !installationId || input.installationId !== installationId) return false;
    let session = await getActiveStoredSession();
    if (
      session &&
      session.accountId === input.accountId &&
      Date.parse(session.accessTokenExpiresAt) <= Date.now() + 15000
    ) {
      const { performRefresh } = await import('./auth/controller');
      if ((await performRefresh()).status !== 'refreshed') return false;
      session = await getActiveStoredSession();
    }
    const selected = readSelectedAccountContextNow();
    if (
      selected.kind === 'unavailable' ||
      (selected.kind === 'account' ? selected.accountId : null) !== input.accountId ||
      (session?.accountId ?? null) !== input.accountId ||
      (session && !session.accessToken) ||
      classifyInternalOperator(session?.email)
    )
      return false;
    const authority = session?.meaningfulActivityAuthority;
    if (
      authority &&
      (authority.actorKind === 'internal' ||
        authority.actorKind === 'test' ||
        authority.impersonated ||
        authority.executionMode !== 'interactive')
    )
      return false;
    const { email } = input;
    if (typeof email !== 'string' || !email.trim() || classifyInternalOperator(email)) return false;
    if (!('code' in input) && input.consent !== true) return false;
    const body =
      'code' in input
        ? { installationId, email, code: input.code }
        : {
            installationId,
            email,
            consent: true,
            activity: {
              days: input.activity.days,
              actions: input.activity.actions,
              lastActiveAt: input.activity.lastActiveAt,
            },
          };
    const response = await fetch(endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(session ? { Authorization: 'Bearer ' + session.accessToken } : {}),
      },
      body: JSON.stringify(body),
      redirect: 'error',
      signal: AbortSignal.timeout(15000),
    });
    if (response.status !== ('code' in input ? 200 : 202)) return false;
    const result: unknown = await response.json();
    return typeof result === 'object' && result !== null && 'ok' in result && result.ok === true;
  } catch {
    return false;
  }
}
