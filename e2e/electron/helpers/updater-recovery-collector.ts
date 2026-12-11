import { loadPostHogTestCollector } from './load-posthog-test-collector';

type Event = { event?: string; properties?: Record<string, unknown> };
export type UpdaterRecoveryCollector = {
  url: string;
  cursor(): number;
  eventsSince(after?: number): Event[];
  requestsSince(after?: number): Array<{ responseStatus: number }>;
  trafficSince(after?: number): Array<{ path: string; category?: string }>;
  waitForAcceptedEvent(
    predicate: (event: Event) => boolean,
    options?: { after?: number; timeoutMs?: number }
  ): Promise<Event>;
  waitForTrafficQuiet(options?: { quietMs?: number }): Promise<number>;
  findLeaks(values: string[], options?: { ignoreReplay?: boolean }): unknown[];
  close(): Promise<void>;
};

export async function startUpdaterRecoveryCollector(
  apiKey: string
): Promise<UpdaterRecoveryCollector> {
  const { startPostHogTestCollector } = await loadPostHogTestCollector();
  return startPostHogTestCollector({ apiKey, allowedOrigin: 'file://' });
}
