import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach } from 'vitest';
import { createTestDb } from '../../__tests__/test-db';
import { AgentStateCapsuleStore, createAgentStateCapsuleTable } from '../agent-state-capsule';
import { resolveCodexAppServerBinary } from '../app-server-binary';
import { HOSTED_CODEX_MODEL_SLUG } from '../app-server-config';
import {
  startHostedSession,
  type HostedSession,
  type HostedSessionOptions,
} from '../hosted-session';

export function liveSessionFixture(prefix: string) {
  let root: string | undefined;
  let db: ReturnType<typeof createTestDb> | undefined;
  let session: HostedSession | undefined;

  afterEach(async () => {
    try {
      await session?.close();
    } finally {
      db?.close();
      if (root) rmSync(root, { recursive: true, force: true });
      session = undefined;
      db = undefined;
      root = undefined;
    }
  });

  return async (options: Pick<HostedSessionOptions, 'runId' | 'step' | 'requestTimeoutMs'>) => {
    root = mkdtempSync(join(tmpdir(), prefix));
    db = createTestDb();
    createAgentStateCapsuleTable(db);
    const store = new AgentStateCapsuleStore(db);
    session = await startHostedSession({
      binary: resolveCodexAppServerBinary(),
      rootDir: root,
      model: HOSTED_CODEX_MODEL_SLUG,
      store,
      handshakeTimeoutMs: 30_000,
      requestTimeoutMs: 120_000,
      ...options,
    });
    return { session, store };
  };
}
