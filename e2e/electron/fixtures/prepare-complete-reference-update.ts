import { constants, cpSync, readdirSync, realpathSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { HOSTED_REFERENCE_CATALOG_V1 } from '../../../apps/desktop/src/main/reference-assets/hosted-reference-catalog';
import { createPortablePreparedReferenceHydrator } from '../../../apps/desktop/src/main/reference-assets/portable-prepared-reference-hydrator';
import { publishPortablePreparedReferenceSourceGenerationV1 } from '../../../apps/desktop/src/main/reference-assets/portable-prepared-reference-source-publication';
import { acquireReferenceAssetWriterLock } from '../../../apps/desktop/src/main/reference-assets/reference-asset-writer-lock';

const [baselineCacheRoot, targetRoot] = process.argv.slice(2);
if (!baselineCacheRoot || !targetRoot || readdirSync(targetRoot).length !== 0) {
  throw new Error(
    'Reference update proof requires a complete baseline and an empty private target cache.'
  );
}
const cacheRoot = realpathSync(targetRoot);
if (cacheRoot.includes('Library/Application Support/DNAForge/reference-assets')) {
  throw new Error('Reference update proof must not alter the shared reference cache.');
}
cpSync(baselineCacheRoot, cacheRoot, { recursive: true, mode: constants.COPYFILE_FICLONE });
const definition = HOSTED_REFERENCE_CATALOG_V1.find(({ id }) => id === 'grch38')!;
if (
  definition.contigs.length !== 24 ||
  definition.contigs.reduce((sum, member) => sum + member.lengthBp, 0) !== 3088269832
) {
  throw new Error('Reference update proof requires the complete GRCh38 assembly.');
}
const hydrator = createPortablePreparedReferenceHydrator({
  cacheRoot,
  assetBaseUrl: new URL('https://unused.invalid/'),
  fetchAsset: async () => {
    throw new Error('The baseline must use only the complete cloned cache.');
  },
});
const hydration = await hydrator.hydrate({
  definition: { ...definition, preparedBundle: { manifest: definition.preparedBundle!.manifest } },
  tiers: ['detail', 'search'],
});
const suffix =
  process.platform === 'darwin'
    ? process.arch === 'arm64'
      ? 'aarch64-apple-darwin'
      : 'x86_64-apple-darwin'
    : process.platform === 'linux'
      ? process.arch === 'arm64'
        ? 'aarch64-unknown-linux-musl'
        : 'x86_64-unknown-linux-musl'
      : 'x86_64-pc-windows-msvc.exe';
const helper =
  process.env.DNA_INDEXER_PATH ??
  resolve('apps/desktop/resources/helpers', `dna-indexer-${suffix}`);
const lease = await acquireReferenceAssetWriterLock(join(cacheRoot, 'grch38'), helper);
try {
  await publishPortablePreparedReferenceSourceGenerationV1({
    cacheRoot,
    definition,
    hydration,
    writerLease: lease,
  });
} finally {
  await lease.release();
}
