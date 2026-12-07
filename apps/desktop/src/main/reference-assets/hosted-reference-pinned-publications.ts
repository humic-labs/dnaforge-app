import {
  ce11,
  sacCer3,
  tair10,
} from './catalog-data/hosted-reference-prepared-publications.v1.json';
import type { HostedReferencePreparedBundleAssetV1 } from './hosted-reference-prepared-bundle-contract';

const publications = { ce11, sacCer3, tair10 };

export function pinnedHostedReferenceBundle(id: keyof typeof publications) {
  const { manifest, firstViewPack, fullTierShards } = publications[id];
  return Object.freeze<HostedReferencePreparedBundleAssetV1>({
    manifest: { ...manifest },
    firstViewPack: {
      ...firstViewPack,
      format: 'dnaforge-portable-prepared-reference-first-view-pack.br.v1',
      tiers: ['shell', 'view'],
    },
    fullTierShards: {
      ...fullTierShards,
      contract: 'dnaforge-portable-prepared-reference-full-tier-shards.v1',
      tiers: ['detail', 'search'],
      individualObjectIds: [...fullTierShards.individualObjectIds],
      shards: fullTierShards.shards.map((shard) => ({
        ...shard,
        format: 'dnaforge-portable-prepared-reference-full-tier-shard.br.v1',
      })),
    },
  });
}
