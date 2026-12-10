import { randomUUID } from 'node:crypto';
import type { HostedAiTurnIdentity } from '../hosted-ai-turn-authority';

interface DirectApiTurnBinding extends HostedAiTurnIdentity {
  readonly ownerId: number;
  readonly workspacePath: string | null;
  readonly expiresAt: number;
  state: 'active' | 'draining';
}

export interface DirectApiTurnAuthorityDependencies {
  readonly idGenerator?: () => string;
  readonly now?: () => number;
  readonly lifetimeMs?: number;
}

const DEFAULT_LIFETIME_MS = 2 * 60 * 60 * 1_000;
const MAX_BINDINGS = 256;

function sameIdentity(left: HostedAiTurnIdentity, right: HostedAiTurnIdentity): boolean {
  return (
    left.workflowId === right.workflowId &&
    left.runId === right.runId &&
    left.turnId === right.turnId
  );
}

export class DirectApiTurnAuthority {
  private readonly bindings = new Map<string, DirectApiTurnBinding>();

  constructor(private readonly deps: DirectApiTurnAuthorityDependencies = {}) {}

  issue(
    ownerId: number,
    identity: HostedAiTurnIdentity,
    workspacePath: string | null = null
  ): string {
    this.prune();
    if (this.bindings.size >= MAX_BINDINGS) {
      throw new Error('Too many Direct API turn bindings are active.');
    }
    const token = this.deps.idGenerator?.() ?? randomUUID();
    if (!token || token.length > 256 || this.bindings.has(token)) {
      throw new Error('Could not create a Direct API turn binding.');
    }
    this.bindings.set(token, {
      ownerId,
      ...identity,
      workspacePath,
      expiresAt: this.now() + (this.deps.lifetimeMs ?? DEFAULT_LIFETIME_MS),
      state: 'active',
    });
    return token;
  }

  authorizeScope(
    ownerId: number,
    token: string,
    identity: HostedAiTurnIdentity
  ): { readonly workspacePath: string | null } {
    const binding = this.bindings.get(token);
    if (!binding || binding.ownerId !== ownerId || !sameIdentity(binding, identity)) {
      throw new Error('The Direct API turn binding is invalid.');
    }
    if (binding.state !== 'active') {
      throw new Error('The Direct API turn binding is draining.');
    }
    if (binding.expiresAt <= this.now()) {
      this.bindings.delete(token);
      throw new Error('The Direct API turn binding has expired.');
    }
    return { workspacePath: binding.workspacePath };
  }

  beginDrain(ownerId: number, token: string, identity: HostedAiTurnIdentity): void {
    const binding = this.bindings.get(token);
    if (!binding || binding.ownerId !== ownerId || !sameIdentity(binding, identity)) {
      throw new Error('The Direct API turn binding is invalid.');
    }
    if (binding.expiresAt <= this.now()) {
      this.bindings.delete(token);
      throw new Error('The Direct API turn binding has expired.');
    }
    binding.state = 'draining';
  }

  release(ownerId: number, token: string): void {
    if (this.bindings.get(token)?.ownerId === ownerId) this.bindings.delete(token);
  }

  cancelOwner(ownerId: number): string[] {
    const revoked: string[] = [];
    for (const [token, binding] of this.bindings) {
      if (binding.ownerId !== ownerId) continue;
      this.bindings.delete(token);
      revoked.push(token);
    }
    return revoked;
  }

  clear(): string[] {
    const revoked = [...this.bindings.keys()];
    this.bindings.clear();
    return revoked;
  }

  private now(): number {
    return this.deps.now?.() ?? Date.now();
  }

  private prune(): void {
    const now = this.now();
    for (const [token, binding] of this.bindings) {
      if (binding.expiresAt <= now) this.bindings.delete(token);
    }
  }
}
