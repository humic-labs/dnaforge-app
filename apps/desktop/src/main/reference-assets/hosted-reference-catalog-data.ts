import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import type { HostedReferenceCatalogDefinitionV1 } from './hosted-reference-catalog-types';
import type { HostedReferencePreparedBundleAssetV1 } from './hosted-reference-prepared-bundle-contract';

function deepFreeze<T>(value: T): T {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const entry of Object.values(value as Record<string, unknown>)) {
      deepFreeze(entry);
    }
  }
  return value;
}

function resolveDataFile(fileName: string): string {
  const currentDir = dirname(fileURLToPath(import.meta.url));
  for (const candidate of [
    join(currentDir, 'reference-catalog', fileName),
    join(currentDir, '..', 'reference-catalog', fileName),
    join(currentDir, 'catalog-data', fileName),
  ]) {
    if (existsSync(candidate)) return candidate;
  }
  throw new Error(`Hosted-reference catalog data file is missing: ${fileName}`);
}

let cachedRolloutSources: ReadonlyArray<HostedReferenceCatalogDefinitionV1> | null = null;
let cachedPreparedPublications: Readonly<
  Record<string, HostedReferencePreparedBundleAssetV1>
> | null = null;

export function loadHostedReferenceRolloutSourcesV1(): ReadonlyArray<HostedReferenceCatalogDefinitionV1> {
  if (!cachedRolloutSources) {
    const filePath = resolveDataFile('hosted-reference-rollout-sources.v1.json');
    cachedRolloutSources = deepFreeze(
      JSON.parse(readFileSync(filePath, 'utf8')) as HostedReferenceCatalogDefinitionV1[]
    );
  }
  return cachedRolloutSources;
}

export function loadHostedReferencePreparedPublicationsV1(): Readonly<
  Record<string, HostedReferencePreparedBundleAssetV1>
> {
  if (!cachedPreparedPublications) {
    const filePath = resolveDataFile('hosted-reference-prepared-publications.v1.json');
    cachedPreparedPublications = deepFreeze(
      JSON.parse(readFileSync(filePath, 'utf8')) as Record<
        string,
        HostedReferencePreparedBundleAssetV1
      >
    );
  }
  return cachedPreparedPublications;
}

export function requireHostedReferencePreparedBundleV1(
  id: string
): HostedReferencePreparedBundleAssetV1 {
  const bundle = loadHostedReferencePreparedPublicationsV1()[id];
  if (!bundle) {
    throw new Error(`Prepared hosted-reference publication ${id} is missing.`);
  }
  return bundle;
}
