import { describe, expect, it } from 'vitest';

import { DirectApiTurnAuthority } from './direct-api-turn-authority';

const identity = { workflowId: 'conversation-1', runId: 'turn-1', turnId: 'turn-1' };

describe('DirectApiTurnAuthority', () => {
  it('binds workspace scope to owner and turn identity without a signed-in session', () => {
    const authority = new DirectApiTurnAuthority({
      idGenerator: () => 'direct-binding-1',
      now: () => 1_000,
    });

    const token = authority.issue(7, identity, '/workspace-a');
    expect(authority.authorizeScope(7, token, identity)).toEqual({
      workspacePath: '/workspace-a',
    });
    expect(() => authority.authorizeScope(8, token, identity)).toThrow(/invalid/i);
    expect(() => authority.authorizeScope(7, token, { ...identity, turnId: 'turn-other' })).toThrow(
      /invalid/i
    );
    expect(() =>
      authority.authorizeScope(7, token, { ...identity, workflowId: 'other-wf' })
    ).toThrow(/invalid/i);
  });

  it('supports workspace-less turns with null workspacePath', () => {
    const authority = new DirectApiTurnAuthority({ idGenerator: () => 'direct-binding-null' });
    const token = authority.issue(3, identity);
    expect(authority.authorizeScope(3, token, identity)).toEqual({ workspacePath: null });
  });

  it('drains and releases a turn binding atomically', () => {
    const authority = new DirectApiTurnAuthority({ idGenerator: () => 'direct-binding-drain' });
    const token = authority.issue(7, identity, '/workspace-a');

    expect(() => authority.beginDrain(8, token, identity)).toThrow(/invalid/i);
    expect(() => authority.beginDrain(7, token, identity)).not.toThrow();
    expect(() => authority.authorizeScope(7, token, identity)).toThrow(/draining/i);
    expect(() => authority.beginDrain(7, token, identity)).not.toThrow();

    authority.release(8, token);
    expect(() => authority.authorizeScope(7, token, identity)).toThrow(/draining/i);

    authority.release(7, token);
    expect(() => authority.beginDrain(7, token, identity)).toThrow(/invalid/i);
  });

  it('expires bindings and cancels only the targeted owner', () => {
    let now = 1_000;
    let seq = 0;
    const authority = new DirectApiTurnAuthority({
      idGenerator: () => `binding-${++seq}`,
      now: () => now,
      lifetimeMs: 50,
    });

    const expiredToken = authority.issue(7, identity, '/ws-1');
    const keptOtherOwner = authority.issue(8, identity, '/ws-2');
    now = 1_051;

    expect(() => authority.authorizeScope(7, expiredToken, identity)).toThrow(/expired/i);
    expect(() => authority.authorizeScope(8, keptOtherOwner, identity)).toThrow(/expired/i);

    now = 2_000;
    const ownerSevenToken = authority.issue(7, identity, '/ws-7');
    const ownerEightToken = authority.issue(8, identity, '/ws-8');

    expect(authority.cancelOwner(7)).toEqual([ownerSevenToken]);
    expect(() => authority.authorizeScope(7, ownerSevenToken, identity)).toThrow(/invalid/i);
    expect(authority.authorizeScope(8, ownerEightToken, identity)).toEqual({
      workspacePath: '/ws-8',
    });

    expect(authority.clear()).toEqual([ownerEightToken]);
    expect(() => authority.authorizeScope(8, ownerEightToken, identity)).toThrow(/invalid/i);
  });
});
