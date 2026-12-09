import { EventEmitter } from 'node:events';
import { afterEach, beforeEach, vi } from 'vitest';
import { dbContract } from '../../shared/ipc/db.contract';
import { createClient } from '../../shared/ipc-contract';
import { registerDatabaseHandlers } from '../ipc/database';
import { createSchemaTestDb } from './schema-test-db';

const transport = vi.hoisted(() => ({
  handlers: new Map<string, (...args: unknown[]) => unknown>(),
  calls: [] as string[],
  sender: null as (EventEmitter & { id: number }) | null,
}));
vi.mock('electron', async () => ({
  ...(await import('../../test/fixtures/native-invoke-transport')).createNativeInvokeTransport(
    transport.handlers,
    () => transport.sender,
    (channel) => transport.calls.push(channel)
  ),
  app: { getPath: () => '/tmp', getVersion: () => 'test' },
  dialog: { showErrorBox: vi.fn() },
}));
vi.mock('../../platform', () => ({ platform: () => ({ db: createClient(dbContract) }) }));

export function useDatabaseCommandProfile(senderId: number) {
  let db: ReturnType<typeof createSchemaTestDb>;
  beforeEach(() => {
    db = createSchemaTestDb();
    transport.handlers.clear();
    transport.calls.length = 0;
    transport.sender = Object.assign(new EventEmitter(), { id: senderId });
    registerDatabaseHandlers(() => db);
  });
  afterEach(() => db.close());
  return {
    get db() {
      return db;
    },
    calls: transport.calls,
  };
}
