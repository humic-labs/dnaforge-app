import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

export interface CapturedPostHogEvent extends Record<string, unknown> {
  event: string;
  timestamp?: string;
  distinct_id?: string;
  properties: Record<string, unknown>;
}

export interface PostHogTestCollector {
  holdRateLimit(): () => void;
  volume(): {
    requestCount: number;
    eventCount: number;
    replayRequestCount: number;
    rawBytes: number;
    decodedBytes: number;
    replayDecodedBytes: number;
  };
  url: string;
  cursor(): number;
  trafficCursor(): number;
  eventsSince(after?: number): CapturedPostHogEvent[];
  requestsSince(after?: number): Array<{
    index: number;
    responseStatus: number;
    decodeError: string;
    events: Array<{ value: CapturedPostHogEvent }>;
    parsed?: unknown;
    nestedReplay?: Array<{ value: unknown }>;
  }>;
  trafficSince(after?: number): Array<{ path: string; category?: string; parsed?: unknown }>;
  rateLimitNext(count?: number): void;
  waitForEvent(
    eventOrPredicate: string | ((event: CapturedPostHogEvent) => boolean),
    options?: { after?: number; timeoutMs?: number }
  ): Promise<CapturedPostHogEvent>;
  waitForAcceptedEvent(
    eventOrPredicate: string | ((event: CapturedPostHogEvent) => boolean),
    options?: { after?: number; timeoutMs?: number }
  ): Promise<CapturedPostHogEvent>;
  expectNoEvent(
    eventOrPredicate: string | ((event: CapturedPostHogEvent) => boolean),
    options?: { after?: number; quietMs?: number }
  ): Promise<void>;
  waitForTrafficQuiet(options?: {
    after?: number;
    quietMs?: number;
    timeoutMs?: number;
  }): Promise<number>;
  findLeaks(
    sentinels: string[],
    options?: { after?: number; trafficAfter?: number; ignoreReplay?: boolean }
  ): unknown[];
  close(): Promise<void>;
}

const importCollector = new Function('specifier', 'return import(specifier)') as (
  specifier: string
) => Promise<typeof import('../../../tools/devops/analytics/posthog-test-collector.mjs')>;

export function loadPostHogTestCollector() {
  return importCollector(
    pathToFileURL(join(__dirname, '../../../tools/devops/analytics/posthog-test-collector.mjs')).href
  );
}
