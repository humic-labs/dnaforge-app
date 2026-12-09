import '../../test/fixtures/database-electron';
import { afterEach, beforeEach, vi } from 'vitest';
import { createSchemaTestDb } from './schema-test-db';
import { ComputeJobRegistry } from '../compute/jobs';
import { createComputeIpcHandlers } from '../compute/ipc';

const platformBridge = vi.hoisted(() => ({
  listProviders: vi.fn(async () => [
    {
      id: 'tamarind',
      displayName: 'Tamarind Bio',
      summary: '',
      transport: 'mcp',
      authScheme: 'header',
      catalog: 'dynamic',
      jobModel: 'queue',
      cost: 'estimate',
      disclosure: 'x',
      retentionNote: 'x',
      cancellationMode: 'provider',
      cancellationNote: 'Queued or running work can be canceled.',
      docsUrl: 'https://d',
      keyPageUrl: null,
      termsUrl: 'https://t',
      privacyUrl: 'https://p',
      hasBinding: true,
      connected: true,
      lastVerifiedAt: null,
    },
  ]),
}));
function openJobRegistry() {
  const db = createSchemaTestDb();
  const deps = {
    db: () => db,
    sidecarFetch: async (): Promise<Response> => { throw new Error('Unexpected polling request'); },
    readCredential: async () => null,
    grantedCapabilities: () => [],
  };
  const registry = new ComputeJobRegistry(deps);
  const handlers = createComputeIpcHandlers({ ...deps, jobs: registry });
  return {
    ...handlers,
    recordJobIntent: vi.fn(handlers.recordJobIntent),
    markJobSubmitted: vi.fn(handlers.markJobSubmitted),
    markJobSubmissionUnknown: vi.fn(handlers.markJobSubmissionUnknown),
    markJobFailed: vi.fn(handlers.markJobFailed),
    markJobImported: vi.fn(handlers.markJobImported),
    close() {
      registry.stop();
      db.close();
    },
  };
}
let jobsBridge: ReturnType<typeof openJobRegistry>;
vi.mock('../../platform', () => ({
  platform: () => ({ compute: { ...jobsBridge, ...platformBridge } }),
}));

beforeEach(() => {
  jobsBridge = openJobRegistry();
});
afterEach(() => jobsBridge.close());

export { jobsBridge, platformBridge };
