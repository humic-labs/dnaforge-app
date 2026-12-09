import type { AnalyticsOutboxAuthority } from '../analytics-outbox';
import { createAnalyticsEventOutboxTable } from '../analytics-outbox-schema';
import { createTestDb } from './test-db';

export function createOutboxDb() {
  const db = createTestDb();
  createAnalyticsEventOutboxTable(db);
  return db;
}

export function createOutboxAuthority(): AnalyticsOutboxAuthority {
  return {
    origin: {
      consentScope: '55700000-0000-4000-8000-000000000001',
      contextId: '55700000-0000-4000-8000-000000000002',
      processId: '55700000-0000-4000-8000-000000000003',
      classification: 'private',
    },
    context: {
      distinctId: '55700000-0000-4000-8000-000000000004',
      sessionId: '55700000-0000-4000-8000-000000000005',
      kind: 'anonymous',
      generation: 1,
    },
    runtimeProperties: { telemetry_actor: 'dev' },
  };
}
