import { loadPostHogTestCollector, type PostHogTestCollector } from './load-posthog-test-collector';

export type UpdaterRecoveryCollector = PostHogTestCollector;

export async function startUpdaterRecoveryCollector(
  apiKey: string
): Promise<UpdaterRecoveryCollector> {
  const { startPostHogTestCollector } = await loadPostHogTestCollector();
  return startPostHogTestCollector({ apiKey, allowedOrigin: 'file://' });
}
