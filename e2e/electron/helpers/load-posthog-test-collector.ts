import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const importCollector = new Function('specifier', 'return import(specifier)') as (
  specifier: string
) => Promise<typeof import('../../../tools/devops/analytics/posthog-test-collector.mjs')>;

export function loadPostHogTestCollector() {
  return importCollector(
    pathToFileURL(join(__dirname, '../../../tools/devops/analytics/posthog-test-collector.mjs')).href
  );
}
