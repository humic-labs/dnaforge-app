import { afterEach, expect, it, vi } from 'vitest';
import { contactEndpoint, submitContact } from './contact-permission';

const accountId = '5e008141-930c-40f7-bdfe-5f3be04f5762';
const installationId = '6da4dbed-d0e2-4536-9d01-041099a92c8f';
const email = 'researcher@example.org';
const activity = { days: 2, actions: 4, lastActiveAt: '2026-12-01T14:00:00.000Z' };
const request = { accountId, installationId, email, consent: true as const, activity };
const session = {
  accountId,
  accessToken: 'synthetic',
  accessTokenExpiresAt: '2099-01-01T00:00:00.000Z',
};
const state = vi.hoisted(() => ({
  getSession: vi.fn(),
  selected: vi.fn(),
  actor: vi.fn(),
  refresh: vi.fn(),
}));
vi.mock('electron', () => ({ app: { isPackaged: true } }));
vi.mock('./auth/session-store', () => ({
  getActiveStoredSession: state.getSession,
  readSelectedAccountContextNow: state.selected,
}));
vi.mock('./auth/controller', () => ({ performRefresh: state.refresh }));
vi.mock('./telemetry-actor-context', () => ({
  resolvePublicTelemetryActorRequestContext: state.actor,
}));
afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetAllMocks();
});

it('suppresses non-user builds and rejects a different installation, account, or internal session', async () => {
  const post = vi.fn();
  vi.stubGlobal('fetch', post);
  state.actor.mockReturnValue({ telemetryActor: 'ci' });
  expect(contactEndpoint()).toBeNull();
  state.actor.mockReturnValue({ telemetryActor: 'user' });
  state.selected.mockReturnValue({ kind: 'account', accountId });
  state.getSession.mockResolvedValue(session);
  expect(await submitContact(request, 'other')).toBe(false);
  expect(await submitContact({ ...request, accountId: null }, installationId)).toBe(false);
  state.getSession.mockResolvedValue({
    ...session,
    meaningfulActivityAuthority: {
      actorKind: 'internal',
      executionMode: 'interactive',
      impersonated: false,
    },
  });
  expect(await submitContact(request, installationId)).toBe(false);
  expect(post).not.toHaveBeenCalled();
});

it('binds the selected account through refreshed credentials and sends only the expected fields', async () => {
  state.actor.mockReturnValue({ telemetryActor: 'user' });
  state.selected.mockReturnValue({ kind: 'account', accountId });
  state.getSession
    .mockResolvedValueOnce({ ...session, accessTokenExpiresAt: '2000-01-01T00:00:00Z' })
    .mockResolvedValue(session);
  state.refresh.mockResolvedValue({ status: 'refreshed' });
  const post = vi
    .fn()
    .mockResolvedValueOnce(Response.json({ ok: true }, { status: 202 }))
    .mockResolvedValueOnce(Response.json({ ok: true }));
  vi.stubGlobal('fetch', post);
  expect(await submitContact(request, installationId)).toBe(true);
  expect(post).toHaveBeenCalledWith(
    'https://app.dnaforge.com/api/desktop/contact',
    expect.objectContaining({
      headers: expect.objectContaining({ Authorization: 'Bearer synthetic' }),
      redirect: 'error',
      body: JSON.stringify({ installationId, email, consent: true, activity }),
    })
  );
  const code = '123456';
  expect(await submitContact({ installationId, accountId, email, code }, installationId)).toBe(
    true
  );
  expect(JSON.parse(post.mock.calls[1][1].body)).toEqual({ installationId, email, code });
});
