// @vitest-environment node
import { useDatabaseCommandProfile } from '../main/__tests__/database-command-profile';
import { describe, expect, it, vi } from 'vitest';
import {
  deliverPendingMeaningfulActivityReceipts,
  meaningfulActivityPendingRetentionMs,
  storePendingMeaningfulActivityReceipt,
} from './meaningful-activity-pending';

const ACCOUNT_ID = '550e8400-e29b-41d4-a716-446655440001';
const ACTION_ID = '550e8400-e29b-41d4-a716-446655440002';
const APP_SESSION_ID = '550e8400-e29b-41d4-a716-446655440003';
const LATER_SESSION_ID = '550e8400-e29b-41d4-a716-446655440004';
const externalAuthority = {
  actorKind: 'external' as const,
  executionMode: 'interactive' as const,
  impersonated: false,
};

const profile = useDatabaseCommandProfile(1);

async function store() {
  await storePendingMeaningfulActivityReceipt(
    {
      actionId: ACTION_ID,
      workflow: 'hosted_ai',
      action: 'complete',
      status: 'stopped',
      initiatedAtMs: 1_000,
      qualifiedAtMs: 2_000,
      valueDelivered: true,
      appSessionId: APP_SESSION_ID,
    },
    { now: () => 2_000 }
  );
}

describe('meaningful activity pending receipts', () => {
  it('binds a same-session receipt once and preserves the initiation timestamp', async () => {
    await store();
    const emit = vi.fn(() => true);

    await expect(
      deliverPendingMeaningfulActivityReceipts({
        accountId: ACCOUNT_ID,
        appSessionId: APP_SESSION_ID,
        authority: externalAuthority,
        binding: 'same_session',
        emit,
        dependencies: { now: () => 3_000 },
      })
    ).resolves.toBe(1);
    expect(emit).toHaveBeenCalledWith(
      expect.objectContaining({
        action_id: ACTION_ID,
        initiated_at_ms: 1_000,
        qualified_at_ms: 2_000,
        historical: false,
        identity_resolution: 'direct_session',
        $insert_id: ACTION_ID,
      })
    );
    expect(
      profile.db
        .prepare(
          'SELECT upload_state,bound_account_id FROM meaningful_activity_pending WHERE action_id=?'
        )
        .get(ACTION_ID)
    ).toMatchObject({
      upload_state: 'sent',
      bound_account_id: ACCOUNT_ID,
    });
    await expect(
      deliverPendingMeaningfulActivityReceipts({
        accountId: ACCOUNT_ID,
        appSessionId: APP_SESSION_ID,
        authority: externalAuthority,
        binding: 'same_session',
        emit,
        dependencies: { now: () => 4_000 },
      })
    ).resolves.toBe(0);
  });

  it('requires explicit confirmation before binding older activity', async () => {
    await store();
    const emit = vi.fn(() => true);
    const base = {
      accountId: ACCOUNT_ID,
      appSessionId: LATER_SESSION_ID,
      authority: externalAuthority,
      binding: 'explicit' as const,
      emit,
      dependencies: { now: () => 3_000 },
    };

    await expect(deliverPendingMeaningfulActivityReceipts(base)).resolves.toBe(0);
    await expect(
      deliverPendingMeaningfulActivityReceipts({ ...base, explicitConfirmation: true })
    ).resolves.toBe(1);
    expect(emit).toHaveBeenCalledWith(
      expect.objectContaining({ historical: true, identity_resolution: 'linked_later' })
    );
  });

  it('delivers internal receipts labelled actor_kind=internal', async () => {
    await store();
    const emit = vi.fn(() => true);
    await expect(
      deliverPendingMeaningfulActivityReceipts({
        accountId: ACCOUNT_ID,
        appSessionId: APP_SESSION_ID,
        authority: { ...externalAuthority, actorKind: 'internal' },
        binding: 'same_session',
        emit,
        dependencies: { now: () => 3_000 },
      })
    ).resolves.toBe(1);
    expect(emit).toHaveBeenCalledWith(expect.objectContaining({ actor_kind: 'internal' }));
  });

  it('expires unbound receipts and rejects test or inferred identity', async () => {
    await store();
    const emit = vi.fn(() => true);
    await expect(
      deliverPendingMeaningfulActivityReceipts({
        accountId: ACCOUNT_ID,
        appSessionId: APP_SESSION_ID,
        authority: { ...externalAuthority, actorKind: 'test' },
        binding: 'same_session',
        emit,
        dependencies: { now: () => 3_000 },
      })
    ).resolves.toBe(0);
    await expect(
      deliverPendingMeaningfulActivityReceipts({
        accountId: ACCOUNT_ID,
        appSessionId: APP_SESSION_ID,
        authority: externalAuthority,
        binding: 'same_session',
        emit,
        dependencies: { now: () => 2_000 + meaningfulActivityPendingRetentionMs + 1 },
      })
    ).resolves.toBe(0);
    expect(
      profile.db
        .prepare('SELECT upload_state FROM meaningful_activity_pending WHERE action_id=?')
        .pluck()
        .get(ACTION_ID)
    ).toBe('expired');
    await expect(
      deliverPendingMeaningfulActivityReceipts({
        accountId: 'installation-identity',
        appSessionId: APP_SESSION_ID,
        authority: externalAuthority,
        binding: 'same_session',
        emit,
        dependencies: { now: () => 3_000 },
      })
    ).resolves.toBe(0);
    expect(emit).not.toHaveBeenCalled();
  });
});
