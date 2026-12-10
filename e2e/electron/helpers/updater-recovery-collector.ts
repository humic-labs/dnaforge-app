import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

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
  const importEsm = new Function('specifier', 'return import(specifier)') as (
    specifier: string
  ) => Promise<{
    startPostHogTestCollector(options: {
      apiKey: string;
      allowedOrigin: string;
    }): Promise<UpdaterRecoveryCollector>;
  }>;
  const { startPostHogTestCollector } = await importEsm(
    pathToFileURL(join(__dirname, '../../../tools/devops/analytics/posthog-test-collector.mjs'))
      .href
  );
  return startPostHogTestCollector({ apiKey, allowedOrigin: 'file://' });
}
