export interface CollectionReadToken {
  readonly runtime: number;
  readonly request: number;
}

export interface CollectionWriteToken {
  readonly runtime: number;
  readonly request: number;
}

export interface CollectionStoreRuntime {
  currentRuntime(): number;
  beginRead(): CollectionReadToken;
  isCurrentRead(token: CollectionReadToken): boolean;
  isCurrentRuntime(runtime: number): boolean;
  hasPendingWrites(): boolean;
  beginWrite(): CollectionWriteToken;
  finishWrite(token: CollectionWriteToken, entityId?: string): boolean;
  failWrite(token: CollectionWriteToken): boolean;
  clearAcknowledgments(): void;
  invalidateRuntime(): void;
  reset(): void;
}

export function createCollectionStoreRuntime(): CollectionStoreRuntime {
  let runtimeGeneration = 0;
  let requestSequence = 0;
  let pendingWrites = 0;
  const acknowledgedWrites = new Map<string, number>();

  return {
    currentRuntime() {
      return runtimeGeneration;
    },
    beginRead() {
      return {
        runtime: runtimeGeneration,
        request: ++requestSequence,
      };
    },
    isCurrentRead(token) {
      return token.runtime === runtimeGeneration && token.request === requestSequence;
    },
    isCurrentRuntime(runtime) {
      return runtime === runtimeGeneration;
    },
    hasPendingWrites() {
      return pendingWrites > 0;
    },
    beginWrite() {
      const runtime = runtimeGeneration;
      pendingWrites += 1;
      const request = ++requestSequence;
      return { runtime, request };
    },
    finishWrite(token, entityId) {
      if (token.runtime !== runtimeGeneration) return false;
      pendingWrites -= 1;
      requestSequence += 1;
      if (entityId === undefined) return true;
      const accepted = token.request > (acknowledgedWrites.get(entityId) ?? -1);
      if (accepted) acknowledgedWrites.set(entityId, token.request);
      return accepted;
    },
    failWrite(token) {
      if (token.runtime !== runtimeGeneration) return false;
      pendingWrites -= 1;
      requestSequence += 1;
      return true;
    },
    clearAcknowledgments() {
      acknowledgedWrites.clear();
    },
    invalidateRuntime() {
      runtimeGeneration += 1;
      requestSequence += 1;
      pendingWrites = 0;
      acknowledgedWrites.clear();
    },
    reset() {
      runtimeGeneration += 1;
      requestSequence += 1;
      pendingWrites = 0;
      acknowledgedWrites.clear();
    },
  };
}
