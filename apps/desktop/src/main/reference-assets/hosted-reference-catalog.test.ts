import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

import { HOSTED_REFERENCE_BUILD_CATALOG_V1 } from './hosted-reference-build-catalog';
import {
  DEFAULT_HOSTED_REFERENCE_ASSET_BASE_URL,
  HOSTED_REFERENCE_CATALOG_V1,
  hostedReferenceCatalogEntryV1,
} from './hosted-reference-catalog';

interface ExpectedCatalogShard {
  sha256: string;
  byteLength: number;
  rosterSha256: string;
  memberCount: number;
  uncompressedByteLength: number;
}

const publications: Record<string, { fullTierShards: { shards: ExpectedCatalogShard[] } }> =
  JSON.parse(
    readFileSync(
      new URL('./catalog-data/hosted-reference-prepared-publications.v1.json', import.meta.url),
      'utf8'
    )
  );

function pinnedShardMetadata(assembly: string, expectedSha256: string): ExpectedCatalogShard[] {
  const shards = publications[assembly]!.fullTierShards.shards.map(
    ({ sha256, byteLength, rosterSha256, memberCount, uncompressedByteLength }) => ({
      sha256,
      byteLength,
      rosterSha256,
      memberCount,
      uncompressedByteLength,
    })
  );
  const digest = createHash('sha256').update(JSON.stringify(shards)).digest('hex');
  expect(digest, `Published shard metadata for ${assembly}`).toBe(expectedSha256);
  return shards;
}

function expectedFullTierShards<
  T extends {
    bundleManifestSha256: string;
    bundleFingerprint: string;
    shards: ExpectedCatalogShard[];
  },
>(bundle: T) {
  return {
    ...bundle,
    shards: bundle.shards.map((shard, shardIndex) => ({
      ...shard,
      format: 'dnaforge-portable-prepared-reference-full-tier-shard.br.v1',
      relativePath: `objects/sha256/${shard.sha256.slice(0, 2)}/${shard.sha256}`,
      bundleManifestSha256: bundle.bundleManifestSha256,
      bundleFingerprint: bundle.bundleFingerprint,
      shardIndex,
      shardCount: bundle.shards.length,
    })),
  };
}

describe('hosted reference catalog', () => {
  it('pins the nibenKlab provenance in the active hosted catalog', () => {
    expect(HOSTED_REFERENCE_CATALOG_V1.find(({ id }) => id === 'nibenKlab')).toMatchObject({
      provenance: {
        provider: 'NCBI GenBank + Figshare',
        datasetId: 'GCA_034376525.1; 10.6084/m9.figshare.25441192.v1',
        datasetVersion: 'ASM3437652v1; v1',
      },
    });
  });

  it('pins production GRCh38 to immutable admitted sources and the 24 primary chromosomes', () => {
    expect(DEFAULT_HOSTED_REFERENCE_ASSET_BASE_URL).toBe(
      'https://references.dnaforge.com/reference-genomes/v1/'
    );
    expect(HOSTED_REFERENCE_CATALOG_V1.map(({ id }) => id)).toEqual([
      'grch38',
      'sacCer3',
      'ce11',
      'mm39',
      'grcz12tu',
      'dm6',
      'xenTro10',
      'tair10',
      'agis1',
      'zmB73v5',
      't2tMmu8v2',
      'rheMac10',
      'mPanTro3v21',
      'mGorGor1v21',
      'mOryCun11',
      'oarRambouilletV3',
      'equCabTbT2t',
      'hs1',
      'rn8',
      'rn7',
      'danRer11',
      'pombeAsm294v3',
      'xenLae10',
      'grcg7b',
      'canFam4',
      'hg19',
      'mm10',
      'susScrHxylV2',
      'arsUcd2',
      'criGriPicrh1',
      'panTro6',
      'medakaHdRr31',
      'grcz12ab',
      'galGal6',
      'canFam6',
      'canFam3',
      'susScr11',
      'bosTau9',
      'pomBase',
      'tomatoSlmR21',
      'irgsp1',
      'soybeanV4',
      'ntK326',
      'kphaffiiGs115',
      'kphaffiiCbs7435',
      'candidaSC5314',
      'anidulansFgscA4',
      'pfalciparum3d7',
      'agambiaeF1',
      'sarsCov2WuhanHu1',
      't2tMfa8v11',
      'sbicolorNcbiv3',
      'wheatRefseqV21',
      'ecoliK12Mg1655',
      'ecoliBl21De3',
      'bacillus168',
      'pputidaKt2440',
      'cglutamicumAtcc13032',
      'scoelicolorA32',
      'mtbH37Rv',
      'paeruginosaPao1',
      'saureusNctc8325',
      'salmonellaLt2',
      'saureusUsa300Fpr3757',
      'nibenKlab',
    ]);
    expect(HOSTED_REFERENCE_BUILD_CATALOG_V1).toBe(HOSTED_REFERENCE_CATALOG_V1);
    expect(
      HOSTED_REFERENCE_CATALOG_V1.every(({ preparedBundle }) => preparedBundle !== undefined)
    ).toBe(true);
    const preparedBuild = HOSTED_REFERENCE_BUILD_CATALOG_V1.filter(
      ({ preparedBundle }) => preparedBundle !== undefined
    );
    expect(preparedBuild).toHaveLength(HOSTED_REFERENCE_CATALOG_V1.length);
    expect(new Set(preparedBuild.map(({ id }) => id))).toEqual(
      new Set(HOSTED_REFERENCE_CATALOG_V1.map(({ id }) => id))
    );
    for (const entry of HOSTED_REFERENCE_CATALOG_V1) {
      expect(preparedBuild.find(({ id }) => id === entry.id)).toBe(entry);
    }
    expect(
      HOSTED_REFERENCE_CATALOG_V1.map(
        ({ id, preparedBundle }) => [id, preparedBundle?.legacyLayerIdentityContract] as const
      )
    ).toEqual([
      ['grch38', undefined],
      ['sacCer3', undefined],
      ['ce11', undefined],
      ['mm39', undefined],
      ['grcz12tu', undefined],
      ['dm6', undefined],
      ['xenTro10', undefined],
      ['tair10', undefined],
      ['agis1', undefined],
      ['zmB73v5', undefined],
      ['t2tMmu8v2', undefined],
      ['rheMac10', undefined],
      ['mPanTro3v21', undefined],
      ['mGorGor1v21', undefined],
      ['mOryCun11', undefined],
      ['oarRambouilletV3', undefined],
      ['equCabTbT2t', undefined],
      ['hs1', undefined],
      ['rn8', undefined],
      ['rn7', undefined],
      ['danRer11', undefined],
      ['pombeAsm294v3', undefined],
      ['xenLae10', undefined],
      ['grcg7b', undefined],
      ['canFam4', undefined],
      ['hg19', undefined],
      ['mm10', undefined],
      ['susScrHxylV2', undefined],
      ['arsUcd2', undefined],
      ['criGriPicrh1', undefined],
      ['panTro6', undefined],
      ['medakaHdRr31', undefined],
      ['grcz12ab', undefined],
      ['galGal6', undefined],
      ['canFam6', undefined],
      ['canFam3', undefined],
      ['susScr11', undefined],
      ['bosTau9', undefined],
      ['pomBase', undefined],
      ['tomatoSlmR21', undefined],
      ['irgsp1', undefined],
      ['soybeanV4', undefined],
      ['ntK326', undefined],
      ['kphaffiiGs115', undefined],
      ['kphaffiiCbs7435', undefined],
      ['candidaSC5314', undefined],
      ['anidulansFgscA4', undefined],
      ['pfalciparum3d7', undefined],
      ['agambiaeF1', undefined],
      ['sarsCov2WuhanHu1', undefined],
      ['t2tMfa8v11', undefined],
      ['sbicolorNcbiv3', undefined],
      ['wheatRefseqV21', undefined],
      ['ecoliK12Mg1655', undefined],
      ['ecoliBl21De3', undefined],
      ['bacillus168', undefined],
      ['pputidaKt2440', undefined],
      ['cglutamicumAtcc13032', undefined],
      ['scoelicolorA32', undefined],
      ['mtbH37Rv', undefined],
      ['paeruginosaPao1', undefined],
      ['saureusNctc8325', undefined],
      ['salmonellaLt2', undefined],
      ['saureusUsa300Fpr3757', undefined],
      ['nibenKlab', undefined],
    ]);
    expect(
      HOSTED_REFERENCE_BUILD_CATALOG_V1.filter(({ preparedBundle }) => !preparedBundle).every(
        ({ preparedBundle }) => preparedBundle?.legacyLayerIdentityContract === undefined
      )
    ).toBe(true);
    const grch38 = HOSTED_REFERENCE_CATALOG_V1.find(({ id }) => id === 'grch38')!;
    expect(grch38).toMatchObject({
      id: 'grch38',
      name: 'GRCh38 (human)',
      organism: 'Homo sapiens',
      taxId: 9_606,
      assembly: 'GRCh38.p14',
      sources: {
        fasta: {
          relativePath:
            'grch38/GCF_000001405.40/c798efbf2cb51c6d/GRCh38.p14.primary-assembly.fa.gz',
          sha256: 'c798efbf2cb51c6d01b6a759e6c3cf5b48d3b58b95f7ea2fcd0f3e03cde5ae61',
          byteLength: 934_116_592,
        },
        annotations: {
          relativePath:
            'grch38/GCF_000001405.40/6f6da659257e9573/GRCh38.p14.primary-assembly.gff3.gz',
          sha256: '6f6da659257e957387360de699ee3f45206ada3edd5fc233399773fc98db7d16',
          byteLength: 101_588_741,
        },
      },
      preparedBundle: {
        manifest: {
          relativePath:
            'objects/sha256/67/67f652f20e326553d2207016cff36ad4a4bba35ee7f214b7c65914ae82bc1783',
          sha256: '67f652f20e326553d2207016cff36ad4a4bba35ee7f214b7c65914ae82bc1783',
          byteLength: 524703,
        },
        fullTierShards: expectedFullTierShards({
          contract: 'dnaforge-portable-prepared-reference-full-tier-shards.v1',
          bundleManifestSha256: '67f652f20e326553d2207016cff36ad4a4bba35ee7f214b7c65914ae82bc1783',
          bundleFingerprint: '2631f0a843e0f74191ef0b53c4e4c6757c5a0439bd41f257ac6d95c0d4d8ea26',
          tiers: ['detail', 'search'],
          rosterSha256: 'ac410258243c5a584b4e3466d14465d7e96028b5e2a89979d4d4862b59b6f5b2',
          memberCount: 441,
          individualObjectIds: [
            'chr1-fasta',
            'chr10-fasta',
            'chr11-fasta',
            'chr12-fasta',
            'chr2-fasta',
            'chr3-fasta',
            'chr4-fasta',
            'chr5-fasta',
            'chr6-fasta',
            'chr7-fasta',
            'chr8-fasta',
            'chr9-fasta',
            'chrX-fasta',
            'scene-payload-light-67fdb9926f2ae5c67f80',
            'scene-payload-light-99f6bdabec3df26b65a1',
            'scene-payload-light-b836054b8c6c9a55dfea',
            'scene-payload-light-d5691a1b86a4c7d43143',
            'annotation-search-payload',
            'protein-search-payload',
          ],
          shards: pinnedShardMetadata(
            'grch38',
            '06bff9d7e3a8509b0f13f8da8946dc4ab6875859f6d7368fa2c86b46bb333d0f'
          ),
        }),
      },
      provenance: {
        provider: 'NCBI RefSeq',
        datasetId: 'GCF_000001405.40',
        datasetVersion: 'GRCh38.p14',
        sourceUrl: 'https://www.ncbi.nlm.nih.gov/datasets/genome/GCF_000001405.40/',
        license: 'NCBI public-domain data',
        attribution: 'National Center for Biotechnology Information (NCBI)',
      },
    });
    expect(grch38.contigs.map(({ chrom, lengthBp }) => [chrom, lengthBp])).toEqual([
      ['chr1', 248_956_422],
      ['chr2', 242_193_529],
      ['chr3', 198_295_559],
      ['chr4', 190_214_555],
      ['chr5', 181_538_259],
      ['chr6', 170_805_979],
      ['chr7', 159_345_973],
      ['chr8', 145_138_636],
      ['chr9', 138_394_717],
      ['chr10', 133_797_422],
      ['chr11', 135_086_622],
      ['chr12', 133_275_309],
      ['chr13', 114_364_328],
      ['chr14', 107_043_718],
      ['chr15', 101_991_189],
      ['chr16', 90_338_345],
      ['chr17', 83_257_441],
      ['chr18', 80_373_285],
      ['chr19', 58_617_616],
      ['chr20', 64_444_167],
      ['chr21', 46_709_983],
      ['chr22', 50_818_468],
      ['chrX', 156_040_895],
      ['chrY', 57_227_415],
    ]);
    expect(grch38.contigs.map(({ aliases }) => aliases?.refseq)).toEqual([
      'NC_000001.11',
      'NC_000002.12',
      'NC_000003.12',
      'NC_000004.12',
      'NC_000005.10',
      'NC_000006.12',
      'NC_000007.14',
      'NC_000008.11',
      'NC_000009.12',
      'NC_000010.11',
      'NC_000011.10',
      'NC_000012.12',
      'NC_000013.11',
      'NC_000014.9',
      'NC_000015.10',
      'NC_000016.10',
      'NC_000017.11',
      'NC_000018.10',
      'NC_000019.10',
      'NC_000020.11',
      'NC_000021.9',
      'NC_000022.11',
      'NC_000023.11',
      'NC_000024.10',
    ]);
    expect(
      grch38.contigs.every(
        (contig) =>
          contig.sourceSeqId === contig.chrom &&
          contig.displayName === contig.chrom &&
          contig.role === 'assembled-molecule' &&
          contig.aliases?.ucsc === contig.chrom &&
          contig.aliases?.ensembl === contig.chrom.slice(3) &&
          contig.circular === false
      )
    ).toBe(true);
    expect(grch38.contigs.reduce((sum, contig) => sum + contig.lengthBp, 0)).toBe(3_088_269_832);
    expect(HOSTED_REFERENCE_CATALOG_V1.some((entry) => /puc19/i.test(entry.id))).toBe(false);
  });

  it('pins sacCer3 to its exact NCBI assembly and promoted prepared publication', () => {
    const sacCer3 = HOSTED_REFERENCE_CATALOG_V1.find(({ id }) => id === 'sacCer3');

    expect(sacCer3).toMatchObject({
      name: 'Saccharomyces cerevisiae (sacCer3)',
      organism: 'Saccharomyces cerevisiae S288C',
      taxId: 559_292,
      assembly: 'GCF_000146045.2',
      sources: {
        fasta: {
          relativePath: 'sacCer3/GCF_000146045.2/fe42735d3e6242f/GCF_000146045.2_R64_genomic.fna',
          sha256: 'fe42735d3e6242f8c40b457a232940e34ef15eb4502717e54a34ed118face4c1',
          byteLength: 12_310_392,
        },
        annotations: {
          relativePath: 'sacCer3/GCF_000146045.2/228ea6918fc034e8/genomic.gff',
          sha256: '228ea6918fc034e80a34f87d30729c0a8caeb019861baef7d14878324a0d7b8c',
          byteLength: 12_464_547,
        },
      },
      preparedBundle: {
        manifest: {
          relativePath:
            'objects/sha256/5f/5f0670dc842c9ea3eabb5836e8d85f8e31a70e8cb83bf31c217ccc7b9cb82686',
          sha256: '5f0670dc842c9ea3eabb5836e8d85f8e31a70e8cb83bf31c217ccc7b9cb82686',
          byteLength: 266711,
        },
        firstViewPack: {
          format: 'dnaforge-portable-prepared-reference-first-view-pack.br.v1',
          relativePath:
            'objects/sha256/5a/5a0acf68f7fba84fbd0e84c12825469b22ddc711020befc7edfa4d8b97798efe',
          sha256: '5a0acf68f7fba84fbd0e84c12825469b22ddc711020befc7edfa4d8b97798efe',
          byteLength: 586934,
          bundleManifestSha256: '5f0670dc842c9ea3eabb5836e8d85f8e31a70e8cb83bf31c217ccc7b9cb82686',
          bundleFingerprint: '42c7550275b5f626188a030dd26ed65506ad926d52d6e0e1713875ba25a18a5f',
          tiers: ['shell', 'view'],
          rosterSha256: '7cbcf8e15bc6d224ad217b0e976195824f7ed7d034292dca45c2b4547debe9d3',
          memberCount: 212,
          uncompressedByteLength: 4985104,
        },
        fullTierShards: expectedFullTierShards({
          contract: 'dnaforge-portable-prepared-reference-full-tier-shards.v1',
          bundleManifestSha256: '5f0670dc842c9ea3eabb5836e8d85f8e31a70e8cb83bf31c217ccc7b9cb82686',
          bundleFingerprint: '42c7550275b5f626188a030dd26ed65506ad926d52d6e0e1713875ba25a18a5f',
          tiers: ['detail', 'search'],
          rosterSha256: 'bd7fb638b145acbb26baa38bdea9f7cc408e231bc2e9c4da03566aee80d954c6',
          memberCount: 247,
          individualObjectIds: [],
          shards: pinnedShardMetadata(
            'sacCer3',
            '8f6ff6fced07309d65d0e0b095000aecb8ecaca9d852bbed47b279a59e5aec51'
          ),
        }),
      },
    });
    expect(sacCer3?.contigs).toHaveLength(17);
    expect(sacCer3?.contigs.reduce((sum, contig) => sum + contig.lengthBp, 0)).toBe(12_157_105);
    expect(sacCer3?.contigs.at(-1)).toMatchObject({
      chrom: 'chrM',
      sourceSeqId: 'NC_001224.1',
      role: 'mitochondrion',
      circular: true,
    });
  });

  it('pins ce11 to its exact NCBI assembly and promoted prepared publication', () => {
    const ce11 = HOSTED_REFERENCE_CATALOG_V1.find(({ id }) => id === 'ce11');

    expect(ce11).toMatchObject({
      name: 'C. elegans (ce11 / WBcel235)',
      organism: 'Caenorhabditis elegans',
      taxId: 6_239,
      assembly: 'GCF_000002985.6',
      sources: {
        fasta: {
          relativePath:
            'ce11/GCF_000002985.6/739d1fb774ef9f5a/GCF_000002985.6_WBcel235_genomic.fna',
          sha256: '739d1fb774ef9f5a2de12fd16de3e559201d00d69502b7013d820584d9369220',
          byteLength: 101_540_352,
        },
        annotations: {
          relativePath: 'ce11/GCF_000002985.6/b6296b398ce09b94/genomic.gff',
          sha256: 'b6296b398ce09b944696d7519d5013886e3ee2172760a6a6849774afc116334d',
          byteLength: 174_184_304,
        },
      },
      preparedBundle: {
        manifest: {
          relativePath:
            'objects/sha256/2e/2e0279435ecb3b17434899460d8d107ad8d34dc1db878de74609b0b7e018257c',
          sha256: '2e0279435ecb3b17434899460d8d107ad8d34dc1db878de74609b0b7e018257c',
          byteLength: 77764,
        },
        firstViewPack: {
          format: 'dnaforge-portable-prepared-reference-first-view-pack.br.v1',
          relativePath:
            'objects/sha256/a1/a174a80a10f489d8bb81f785bb122f1e30b1f151abed7c0783ad75baf2173de6',
          sha256: 'a174a80a10f489d8bb81f785bb122f1e30b1f151abed7c0783ad75baf2173de6',
          byteLength: 3536885,
          bundleManifestSha256: '2e0279435ecb3b17434899460d8d107ad8d34dc1db878de74609b0b7e018257c',
          bundleFingerprint: 'e2a1dd3164b02f6d9bbbdb739ca10bea03c00e772e817e2832b6a90b095d679a',
          tiers: ['shell', 'view'],
          rosterSha256: '74d5572a4b25d304e78b79d799f886c80464535edc10c8d04b6fa090705dac30',
          memberCount: 56,
          uncompressedByteLength: 19603060,
        },
        fullTierShards: expectedFullTierShards({
          contract: 'dnaforge-portable-prepared-reference-full-tier-shards.v1',
          bundleManifestSha256: '2e0279435ecb3b17434899460d8d107ad8d34dc1db878de74609b0b7e018257c',
          bundleFingerprint: 'e2a1dd3164b02f6d9bbbdb739ca10bea03c00e772e817e2832b6a90b095d679a',
          tiers: ['detail', 'search'],
          rosterSha256: '0fb7306057f2c4b928abf3e01643b2b9b3b1de3939b49f0e9932eba5c253c377',
          memberCount: 83,
          individualObjectIds: [
            'scene-payload-light-453649a62106359a724c',
            'annotation-search-payload',
          ],
          shards: pinnedShardMetadata(
            'ce11',
            'e1337977da60bf102a73e14ca5acdf068cf197dfeac88289d327ff255be8ef16'
          ),
        }),
      },
      provenance: {
        provider: 'WormBase',
        datasetId: 'GCF_000002985.6',
        datasetVersion: 'WormBase WS298',
      },
    });
    expect(ce11?.contigs).toHaveLength(7);
    expect(ce11?.contigs.reduce((sum, contig) => sum + contig.lengthBp, 0)).toBe(100_286_401);
    expect(
      ce11?.contigs.map(({ chrom, sourceSeqId, displayName }) => [chrom, sourceSeqId, displayName])
    ).toEqual([
      ['chrI', 'NC_003279.8', 'I'],
      ['chrII', 'NC_003280.10', 'II'],
      ['chrIII', 'NC_003281.10', 'III'],
      ['chrIV', 'NC_003282.8', 'IV'],
      ['chrV', 'NC_003283.11', 'V'],
      ['chrX', 'NC_003284.9', 'X'],
      ['chrM', 'NC_001328.1', 'MT'],
    ]);
    expect(ce11?.contigs.at(-1)).toMatchObject({
      aliases: {
        refseq: 'NC_001328.1',
        genbank: 'X54252.1',
        ucsc: 'chrM',
        ensembl: 'MT',
      },
      role: 'mitochondrion',
      circular: true,
    });
  });

  it('pins tair10 to the exact verified prepared publication', () => {
    const tair10 = HOSTED_REFERENCE_CATALOG_V1.find(({ id }) => id === 'tair10');

    expect(tair10).toMatchObject({
      id: 'tair10',
      provenance: {
        datasetId: 'GCF_000001735.4',
      },
      preparedBundle: {
        manifest: {
          relativePath:
            'objects/sha256/1b/1b210e17ba8de7fab73fd1f5ad4e35ac961935ebc7fce6ccf7ac710397f6f316',
          sha256: '1b210e17ba8de7fab73fd1f5ad4e35ac961935ebc7fce6ccf7ac710397f6f316',
          byteLength: 60433,
        },
        firstViewPack: {
          format: 'dnaforge-portable-prepared-reference-first-view-pack.br.v1',
          relativePath:
            'objects/sha256/17/17faeaa3aee7cd8edc3471af1043a8c52ec15244ffe6d0c184d83a70859dea14',
          sha256: '17faeaa3aee7cd8edc3471af1043a8c52ec15244ffe6d0c184d83a70859dea14',
          byteLength: 3993063,
          bundleManifestSha256: '1b210e17ba8de7fab73fd1f5ad4e35ac961935ebc7fce6ccf7ac710397f6f316',
          bundleFingerprint: '3168cf06126e4922c346c2e371ba7006111b6d369c4d1c2a35a8388a90814c10',
          tiers: ['shell', 'view'],
          rosterSha256: 'ce17772d442d480a63c34235ad3c2095cfaa65d6992065299c7e78df8b2098f5',
          memberCount: 44,
          uncompressedByteLength: 21107097,
        },
        fullTierShards: expectedFullTierShards({
          contract: 'dnaforge-portable-prepared-reference-full-tier-shards.v1',
          bundleManifestSha256: '1b210e17ba8de7fab73fd1f5ad4e35ac961935ebc7fce6ccf7ac710397f6f316',
          bundleFingerprint: '3168cf06126e4922c346c2e371ba7006111b6d369c4d1c2a35a8388a90814c10',
          tiers: ['detail', 'search'],
          rosterSha256: 'a1c3d28fa220bcd52d5a8d2e16992d2751142b1b175111fc0cb8953edc1b92d2',
          memberCount: 63,
          individualObjectIds: [
            'scene-payload-light-b591faae81ed9c599b94',
            'annotation-search-payload',
            'protein-search-payload',
          ],
          shards: pinnedShardMetadata(
            'tair10',
            '445bf7de3eaf3200ba72ed337dc51250a23154a27b22917fca7a92f43faadda7'
          ),
        }),
      },
    });
    expect(tair10?.preparedBundle?.fullTierShards?.shards).toHaveLength(7);
  });

  it('pins mm39 to the exact verified individual-object prepared publication', () => {
    const mm39 = HOSTED_REFERENCE_CATALOG_V1.find(({ id }) => id === 'mm39');

    expect(mm39).toMatchObject({
      id: 'mm39',
      provenance: { datasetId: 'GCF_000001635.27' },
      preparedBundle: {
        manifest: {
          relativePath:
            'objects/sha256/fa/fa7814ad8158d3e6ff3bf64c5607fafd83ccd3794d58f4303187c079fbc9cc35',
          sha256: 'fa7814ad8158d3e6ff3bf64c5607fafd83ccd3794d58f4303187c079fbc9cc35',
          byteLength: 217600,
        },
        fullTierShards: expectedFullTierShards({
          contract: 'dnaforge-portable-prepared-reference-full-tier-shards.v1',
          bundleManifestSha256: 'fa7814ad8158d3e6ff3bf64c5607fafd83ccd3794d58f4303187c079fbc9cc35',
          bundleFingerprint: 'dfa1293c4d9b1a76143ff7985304ad8d523f8b8dcf75ae4e549b7b628115b3c0',
          tiers: ['detail', 'search'],
          rosterSha256: 'e4acb3448d1ebbe240e3ce5fb522dbfb4d1da66ee7b8a93afecfa0322f4e5a4c',
          memberCount: 239,
          individualObjectIds: [
            'chr1-fasta',
            'chr10-fasta',
            'chr11-fasta',
            'chr12-fasta',
            'chr13-fasta',
            'chr14-fasta',
            'chr2-fasta',
            'chr3-fasta',
            'chr4-fasta',
            'chr5-fasta',
            'chr6-fasta',
            'chr7-fasta',
            'chr8-fasta',
            'chr9-fasta',
            'chrX-fasta',
            'scene-payload-light-b39cab2b13622c72013e',
            'annotation-search-payload',
            'protein-search-payload',
          ],
          shards: pinnedShardMetadata(
            'mm39',
            '521913ad0ce3d4d5740f01e23aaff4eab705d76bccc5778198b2158b48c66826'
          ),
        }),
      },
    });
    expect(mm39?.preparedBundle).not.toHaveProperty('firstViewPack');
    expect(mm39?.preparedBundle).not.toHaveProperty('legacyLayerIdentityContract');
    expect(mm39?.preparedBundle?.fullTierShards?.shards).toHaveLength(31);
  });

  it('pins grcz12tu to the exact verified prepared publication', () => {
    const grcz12tu = HOSTED_REFERENCE_CATALOG_V1.find(({ id }) => id === 'grcz12tu');

    expect(grcz12tu).toMatchObject({
      id: 'grcz12tu',
      provenance: { datasetId: 'GCF_049306965.2' },
      preparedBundle: {
        manifest: {
          relativePath:
            'objects/sha256/fb/fb7d1050788f853c7b68399898ca27cd5c61abbfc417cc23fc5cec5ffb14d5e7',
          sha256: 'fb7d1050788f853c7b68399898ca27cd5c61abbfc417cc23fc5cec5ffb14d5e7',
          byteLength: 120193,
        },
        firstViewPack: {
          format: 'dnaforge-portable-prepared-reference-first-view-pack.br.v1',
          relativePath:
            'objects/sha256/bc/bcdfda150189852b3754232d7ba4deb4e01e3181dae11e372dbe2b1eb24ed0a6',
          sha256: 'bcdfda150189852b3754232d7ba4deb4e01e3181dae11e372dbe2b1eb24ed0a6',
          byteLength: 11579517,
          bundleManifestSha256: 'fb7d1050788f853c7b68399898ca27cd5c61abbfc417cc23fc5cec5ffb14d5e7',
          bundleFingerprint: 'a3f01efaca7d340c56448283cc56d8ece3bdfc046895b9a88f3c42e6b5fa75ca',
          tiers: ['shell', 'view'],
          rosterSha256: '909a5a4902ff74bbfc4273058d65692369d91aaad77469065e4c20afcca3c0a0',
          memberCount: 56,
          uncompressedByteLength: 71503704,
        },
        fullTierShards: expectedFullTierShards({
          contract: 'dnaforge-portable-prepared-reference-full-tier-shards.v1',
          bundleManifestSha256: 'fb7d1050788f853c7b68399898ca27cd5c61abbfc417cc23fc5cec5ffb14d5e7',
          bundleFingerprint: 'a3f01efaca7d340c56448283cc56d8ece3bdfc046895b9a88f3c42e6b5fa75ca',
          tiers: ['detail', 'search'],
          rosterSha256: '3e86aea93bcfab9e6d8c26ee12531e7a34255eb73cc30649bc3cef77c85c62ce',
          memberCount: 191,
          individualObjectIds: [
            'scene-payload-light-49c0d029fc1558e0b6a2',
            'scene-payload-light-d1fd0a35699b12286b3c',
            'annotation-search-payload',
            'protein-search-payload',
          ],
          shards: pinnedShardMetadata(
            'grcz12tu',
            '2f2f0040d7a8d22c9dbe0b186387aea8a7ddd9c8741bf0356461bce0060393fd'
          ),
        }),
      },
    });
    expect(grcz12tu?.preparedBundle).not.toHaveProperty('legacyLayerIdentityContract');
    expect(grcz12tu?.preparedBundle?.fullTierShards?.shards).toHaveLength(32);
  });

  it('pins dm6 to the exact verified prepared publication', () => {
    const dm6 = HOSTED_REFERENCE_CATALOG_V1.find(({ id }) => id === 'dm6');

    expect(dm6).toMatchObject({
      id: 'dm6',
      provenance: { datasetId: 'GCF_000001215.4' },
      preparedBundle: {
        manifest: {
          relativePath:
            'objects/sha256/e6/e6d177aa0568b0a827ee8de2bcde6ae198e5c107346e3c010557838eb6827cfe',
          sha256: 'e6d177aa0568b0a827ee8de2bcde6ae198e5c107346e3c010557838eb6827cfe',
          byteLength: 479400,
        },
        firstViewPack: {
          format: 'dnaforge-portable-prepared-reference-first-view-pack.br.v1',
          relativePath:
            'objects/sha256/8a/8abdbd3ab929b2b5439ab13ca3fc4a7f650b96cd2defcf6da3398a7cad66854a',
          sha256: '8abdbd3ab929b2b5439ab13ca3fc4a7f650b96cd2defcf6da3398a7cad66854a',
          byteLength: 3107146,
          bundleManifestSha256: 'e6d177aa0568b0a827ee8de2bcde6ae198e5c107346e3c010557838eb6827cfe',
          bundleFingerprint: '46108d88fb2549650445d709a5849e96c66f7e4fb348ae95615ea22a43cf301e',
          tiers: ['shell', 'view'],
          rosterSha256: 'bf7dfcd7c09e4aa0e0091bff091549ba64f77034e2a51b78951ecbe46e41ad11',
          memberCount: 434,
          uncompressedByteLength: 20835075,
        },
        fullTierShards: expectedFullTierShards({
          contract: 'dnaforge-portable-prepared-reference-full-tier-shards.v1',
          bundleManifestSha256: 'e6d177aa0568b0a827ee8de2bcde6ae198e5c107346e3c010557838eb6827cfe',
          bundleFingerprint: '46108d88fb2549650445d709a5849e96c66f7e4fb348ae95615ea22a43cf301e',
          tiers: ['detail', 'search'],
          rosterSha256: '095f60dc39c40858dc62ad5c4a0d63215aad8d31c91f0f7682df8a9269327c92',
          memberCount: 341,
          individualObjectIds: [
            'scene-payload-light-4c6e26320de9f95f6339',
            'annotation-search-payload',
          ],
          shards: pinnedShardMetadata(
            'dm6',
            '807944caa43c840740fb8a5aef646b96502f2d4ff135cba9ed6c32c1696d63dc'
          ),
        }),
      },
    });
    expect(dm6?.preparedBundle).not.toHaveProperty('legacyLayerIdentityContract');
    expect(dm6?.preparedBundle?.fullTierShards?.shards).toHaveLength(5);
  });

  it('pins xenTro10 to the exact verified prepared publication', () => {
    const xenTro10 = HOSTED_REFERENCE_CATALOG_V1.find(({ id }) => id === 'xenTro10');

    expect(xenTro10).toMatchObject({
      id: 'xenTro10',
      provenance: { datasetId: 'GCF_000004195.4' },
      preparedBundle: {
        manifest: {
          relativePath:
            'objects/sha256/9c/9c106e46fa691ac9ff38b1097b7a17580eed048d079abda940f0c031f1824891',
          sha256: '9c106e46fa691ac9ff38b1097b7a17580eed048d079abda940f0c031f1824891',
          byteLength: 87253,
        },
        firstViewPack: {
          format: 'dnaforge-portable-prepared-reference-first-view-pack.br.v1',
          relativePath:
            'objects/sha256/f2/f2966f716381255b9c967f0a3889f108fe80542731cbceb9b216e00de3665035',
          sha256: 'f2966f716381255b9c967f0a3889f108fe80542731cbceb9b216e00de3665035',
          byteLength: 5635310,
          bundleManifestSha256: '9c106e46fa691ac9ff38b1097b7a17580eed048d079abda940f0c031f1824891',
          bundleFingerprint: 'de7582ee2aa4d793fdf245305bae8723f9158cbf5b1fdfaec2b8a8e60a06f8c2',
          tiers: ['shell', 'view'],
          rosterSha256: '99f61e79171195de3ebffafad4b1d34820ea949f038a2dd1a53ec500a6ba96dc',
          memberCount: 56,
          uncompressedByteLength: 35385724,
        },
        fullTierShards: expectedFullTierShards({
          contract: 'dnaforge-portable-prepared-reference-full-tier-shards.v1',
          bundleManifestSha256: '9c106e46fa691ac9ff38b1097b7a17580eed048d079abda940f0c031f1824891',
          bundleFingerprint: 'de7582ee2aa4d793fdf245305bae8723f9158cbf5b1fdfaec2b8a8e60a06f8c2',
          tiers: ['detail', 'search'],
          rosterSha256: '9352601b6ea166065dbe0b1b9b50185fd357a108114c30206d9bb3daef120252',
          memberCount: 107,
          individualObjectIds: [
            'chr1-fasta',
            'chr2-fasta',
            'chr3-fasta',
            'chr4-fasta',
            'chr5-fasta',
            'chr6-fasta',
            'chr7-fasta',
            'chr8-fasta',
            'scene-payload-light-7048677bea0daf275d4c',
            'annotation-search-payload',
            'protein-search-payload',
          ],
          shards: pinnedShardMetadata(
            'xenTro10',
            '47942b533b7f1a3558dc6524cbde9a33cf734ea90360743dcfb2f6f47c4ce9aa'
          ),
        }),
      },
    });
    expect(xenTro10?.preparedBundle).not.toHaveProperty('legacyLayerIdentityContract');
    expect(xenTro10?.preparedBundle?.fullTierShards?.shards).toHaveLength(14);
  });

  it('pins agis1 to the exact verified prepared publication', () => {
    const agis1 = HOSTED_REFERENCE_CATALOG_V1.find(({ id }) => id === 'agis1');

    expect(agis1).toMatchObject({
      id: 'agis1',
      provenance: { datasetId: 'GCF_034140825.1' },
      preparedBundle: {
        manifest: {
          relativePath:
            'objects/sha256/fa/fa8ffcc8ea13ace7bda2f0ad10f3b80345c0df5931af77f81502cb0fd99e709b',
          sha256: 'fa8ffcc8ea13ace7bda2f0ad10f3b80345c0df5931af77f81502cb0fd99e709b',
          byteLength: 67186,
        },
        firstViewPack: {
          format: 'dnaforge-portable-prepared-reference-first-view-pack.br.v1',
          relativePath:
            'objects/sha256/42/42149e89e23d6682575963d8e14511e82762d97a1b5e86742b515e67ef211952',
          sha256: '42149e89e23d6682575963d8e14511e82762d97a1b5e86742b515e67ef211952',
          byteLength: 3928064,
          bundleManifestSha256: 'fa8ffcc8ea13ace7bda2f0ad10f3b80345c0df5931af77f81502cb0fd99e709b',
          bundleFingerprint: '1f823c0c190bd38158c11802e1396860721e9891086c48c9da93846c13bdc375',
          tiers: ['shell', 'view'],
          rosterSha256: '7ec0c2fbf13f12340f026630e7477fb6a4cb98f9afd3a076f2ce4ecb9136bd04',
          memberCount: 35,
          uncompressedByteLength: 22297401,
        },
        fullTierShards: expectedFullTierShards({
          contract: 'dnaforge-portable-prepared-reference-full-tier-shards.v1',
          bundleManifestSha256: 'fa8ffcc8ea13ace7bda2f0ad10f3b80345c0df5931af77f81502cb0fd99e709b',
          bundleFingerprint: '1f823c0c190bd38158c11802e1396860721e9891086c48c9da93846c13bdc375',
          tiers: ['detail', 'search'],
          rosterSha256: '621b3af797276b1df666dbad6ace11d7157a8c335c41dbd7ef010b982f4811cc',
          memberCount: 99,
          individualObjectIds: [
            'scene-payload-light-373fae88f27f0aa9a4a2',
            'annotation-search-payload',
            'protein-search-payload',
          ],
          shards: pinnedShardMetadata(
            'agis1',
            '04d8047bc3320ff5d722f03c55bff25d52d1cccc4581b64559bfb6c87432dcb6'
          ),
        }),
      },
    });
    expect(agis1?.preparedBundle).not.toHaveProperty('legacyLayerIdentityContract');
    expect(agis1?.preparedBundle?.fullTierShards?.shards).toHaveLength(9);
  });

  it('pins zmB73v5 to the exact verified prepared publication', () => {
    const zmB73v5 = HOSTED_REFERENCE_CATALOG_V1.find(({ id }) => id === 'zmB73v5');

    expect(zmB73v5).toMatchObject({
      id: 'zmB73v5',
      provenance: { datasetId: 'GCF_902167145.1' },
      preparedBundle: {
        manifest: {
          relativePath:
            'objects/sha256/e3/e300a9aa861fe70298867364640f73507f60cfb2e53ddd3f9169b9a898c7b1a2',
          sha256: 'e300a9aa861fe70298867364640f73507f60cfb2e53ddd3f9169b9a898c7b1a2',
          byteLength: 72165,
        },
        firstViewPack: {
          format: 'dnaforge-portable-prepared-reference-first-view-pack.br.v1',
          relativePath:
            'objects/sha256/90/906ef45b2ea55b80aed3d715f4cce8f4ded1e515dbc709d98f73ac51db0421df',
          sha256: '906ef45b2ea55b80aed3d715f4cce8f4ded1e515dbc709d98f73ac51db0421df',
          byteLength: 6021221,
          bundleManifestSha256: 'e300a9aa861fe70298867364640f73507f60cfb2e53ddd3f9169b9a898c7b1a2',
          bundleFingerprint: '8819e93e4c36764e9a75c9c4d475ade118b67244c7f23d47216feab50dd00aa4',
          tiers: ['shell', 'view'],
          rosterSha256: '8c258b0d773d151b5ba1a856b6709440a8910a320ff922b2eb81a78856b417bf',
          memberCount: 44,
          uncompressedByteLength: 37992556,
        },
        fullTierShards: expectedFullTierShards({
          contract: 'dnaforge-portable-prepared-reference-full-tier-shards.v1',
          bundleManifestSha256: 'e300a9aa861fe70298867364640f73507f60cfb2e53ddd3f9169b9a898c7b1a2',
          bundleFingerprint: '8819e93e4c36764e9a75c9c4d475ade118b67244c7f23d47216feab50dd00aa4',
          tiers: ['detail', 'search'],
          rosterSha256: '0491fe65854a2c8694aa90f3a12fe96ecc615157d965693686256b30bd0b6a6a',
          memberCount: 93,
          individualObjectIds: [
            'chr1-fasta',
            'chr10-fasta',
            'chr2-fasta',
            'chr3-fasta',
            'chr4-fasta',
            'chr5-fasta',
            'chr6-fasta',
            'chr7-fasta',
            'chr8-fasta',
            'chr9-fasta',
            'scene-payload-light-e5510f880e1aabf6a63d',
            'annotation-search-payload',
            'protein-search-payload',
          ],
          shards: pinnedShardMetadata(
            'zmB73v5',
            '8cb169660962f765bd1526e7192f0b153293be874567519cd2a1f0c8445fc4b9'
          ),
        }),
      },
    });
    expect(zmB73v5?.preparedBundle).not.toHaveProperty('legacyLayerIdentityContract');
    expect(zmB73v5?.preparedBundle?.fullTierShards?.shards).toHaveLength(13);
  });

  it('stages unprepared immutable primary-chromosome sources without exposing them at runtime', () => {
    const expectedStagedReferences = [
      {
        id: 'mm39',
        name: 'GRCm39 (mouse)',
        organism: 'Mus musculus',
        taxId: 10_090,
        assembly: 'GRCm39',
        description:
          'Mouse GRCm39 reference — primary chromosomes with searchable NCBI RefSeq annotations.',
        sources: {
          fasta: {
            relativePath:
              'mm39/GCF_000001635.27/3185b185d83de72a/GCF_000001635.27_GRCm39_primary.fna.gz',
            sha256: '3185b185d83de72aacab15b247ed5734982b657fc0be8b26fc3c14fed578f1fa',
            byteLength: 831_488_844,
          },
          annotations: {
            relativePath:
              'mm39/GCF_000001635.27/0f0a0e4aa69a22dc/GCF_000001635.27_GRCm39_primary.gff3.gz',
            sha256: '0f0a0e4aa69a22dc4bae0d4d1b5d224c0a439c3fcc705869fae76ad681230a35',
            byteLength: 43_644_682,
          },
        },
        provenance: {
          provider: 'NCBI RefSeq',
          datasetId: 'GCF_000001635.27',
          datasetVersion: 'GCF_000001635.27-RS_2024_02',
        },
      },
      {
        id: 'grcz12tu',
        name: 'GRCz12tu (zebrafish)',
        organism: 'Danio rerio',
        taxId: 7_955,
        assembly: 'GRCz12tu',
        description:
          'Zebrafish GRCz12tu reference — primary chromosomes with searchable NCBI RefSeq annotations.',
        sources: {
          fasta: {
            relativePath:
              'grcz12tu/GCF_049306965.2/c684d7b71548a141/GCF_049306965.2_GRCz12tu_primary.fna.gz',
            sha256: 'c684d7b71548a141551710c3f2edfa77f7591028a6ad2297d9e3a43b708c8982',
            byteLength: 434_953_682,
          },
          annotations: {
            relativePath:
              'grcz12tu/GCF_049306965.2/3515f63aab87a5ad/GCF_049306965.2_GRCz12tu_primary.gff3.gz',
            sha256: '3515f63aab87a5ad5b8ff6b138d2d9357d4431551501e1a5dbf29252a52e48a3',
            byteLength: 38_881_633,
          },
        },
        provenance: {
          provider: 'NCBI RefSeq',
          datasetId: 'GCF_049306965.2',
          datasetVersion: 'GCF_049306965.1-RS_2025_04',
        },
      },
      {
        id: 'dm6',
        name: 'D. melanogaster (dm6)',
        organism: 'Drosophila melanogaster',
        taxId: 7_227,
        assembly: 'dm6',
        description:
          'Fruit fly dm6 reference — primary chromosomes with searchable FlyBase annotations.',
        sources: {
          fasta: {
            relativePath: 'dm6/GCF_000001215.4/e02cee38083b5fec/GCF_000001215.4_dm6_primary.fna.gz',
            sha256: 'e02cee38083b5fecf0819185f1ed236d94f6f08896db5968bddc4d7a6351e990',
            byteLength: 42_673_573,
          },
          annotations: {
            relativePath:
              'dm6/GCF_000001215.4/ae77e6aefd60c0e5/GCF_000001215.4_dm6_primary.gff3.gz',
            sha256: 'ae77e6aefd60c0e513ed77a882b587d57dc17b43d98b78a1b21a3da3f4d636dd',
            byteLength: 8_600_288,
          },
        },
        provenance: {
          provider: 'FlyBase',
          datasetId: 'GCF_000001215.4',
          datasetVersion: 'FlyBase Release 6.54',
        },
      },
      {
        id: 'xenTro10',
        name: 'X. tropicalis (xenTro10)',
        organism: 'Xenopus tropicalis',
        taxId: 8_369,
        assembly: 'UCB_Xtro_10.0',
        description:
          'Western clawed frog UCB_Xtro_10.0 reference — primary chromosomes with searchable NCBI RefSeq annotations.',
        sources: {
          fasta: {
            relativePath:
              'xenTro10/GCF_000004195.4/caeeff933dd13808/GCF_000004195.4_UCB_Xtro_10.0_primary.fna.gz',
            sha256: 'caeeff933dd138086456e9b5d774729ad9e26794b49a3527ac522fbde5f2f7cf',
            byteLength: 431_042_563,
          },
          annotations: {
            relativePath:
              'xenTro10/GCF_000004195.4/eedbc5ab1f7a4bc9/GCF_000004195.4_UCB_Xtro_10.0_primary.gff3.gz',
            sha256: 'eedbc5ab1f7a4bc980d86c0e2523a5ed29fb92005b453e1138c5eb589f8b61d0',
            byteLength: 17_445_280,
          },
        },
        provenance: {
          provider: 'NCBI RefSeq',
          datasetId: 'GCF_000004195.4',
          datasetVersion: 'NCBI Annotation Release 104',
        },
      },
      {
        id: 'agis1',
        name: 'O. sativa (AGIS1.0)',
        organism: 'Oryza sativa',
        taxId: 4_530,
        assembly: 'AGIS1.0',
        description:
          'Asian rice AGIS1.0 reference — primary nuclear chromosomes with searchable NCBI RefSeq annotations.',
        sources: {
          fasta: {
            relativePath:
              'agis1/GCF_034140825.1/3c2bb9240ef89731/GCF_034140825.1_AGIS1.0_primary.fna.gz',
            sha256: '3c2bb9240ef8973144e945872b31af591dfa55c4587b128b41bea1bb3795465b',
            byteLength: 119_872_257,
          },
          annotations: {
            relativePath:
              'agis1/GCF_034140825.1/b1837ac52c65292f/GCF_034140825.1_AGIS1.0_primary.gff3.gz',
            sha256: 'b1837ac52c65292fa1c28c64ace8c05a81c54e535cf54c7fa4186a1f4695992b',
            byteLength: 11_336_814,
          },
        },
        provenance: {
          provider: 'NCBI RefSeq',
          datasetId: 'GCF_034140825.1',
          datasetVersion: 'GCF_034140825.1-RS_2024_06',
        },
      },
      {
        id: 'zmB73v5',
        name: 'Z. mays B73 (NAM-5.0)',
        organism: 'Zea mays',
        taxId: 4_577,
        assembly: 'NAM-5.0',
        description:
          'Maize B73 NAM-5.0 reference — primary nuclear chromosomes with searchable NCBI RefSeq annotations.',
        sources: {
          fasta: {
            relativePath:
              'zmB73v5/GCF_902167145.1/4627fdd2b5afb5f5/GCF_902167145.1_NAM_5.0_primary.fna.gz',
            sha256: '4627fdd2b5afb5f5ee5659c2f43e983ce309e65457a9fb6ae2265e902b05dc0f',
            byteLength: 639_752_083,
          },
          annotations: {
            relativePath:
              'zmB73v5/GCF_902167145.1/40052a527b5b8bbf/GCF_902167145.1_NAM_5.0_primary.gff3.gz',
            sha256: '40052a527b5b8bbf7460a7c937521a6bdd7450b7174605b3a76731bcf2dd6d45',
            byteLength: 15_816_410,
          },
        },
        provenance: {
          provider: 'NCBI RefSeq',
          datasetId: 'GCF_902167145.1',
          datasetVersion: 'GCF_902167145.1-RS_2025_02',
        },
      },
      {
        id: 't2tMmu8v2',
        name: 'T2T-MMU8v2.0 (rhesus macaque)',
        organism: 'Macaca mulatta',
        taxId: 9_544,
        assembly: 'T2T-MMU8v2.0',
        description:
          'Exact T2T-MMU8v2.0 Macaca mulatta reference — NCBI RefSeq assembled molecules with searchable annotations.',
        sources: {
          fasta: {
            relativePath: 't2tMmu8v2/GCF_049350105.2/cb667b37d58cd5b7/GCF_049350105.2_primary.fna',
            sha256: 'cb667b37d58cd5b7146c6ee081683c1c56bc9c39cdb712782a24a873f27fb7a3',
            byteLength: 3_154_061_906,
          },
          annotations: {
            relativePath: 't2tMmu8v2/GCF_049350105.2/ec5be862bba7e4d0/GCF_049350105.2_primary.gff3',
            sha256: 'ec5be862bba7e4d0749e2e57aa9d128551d8fbbc850587ce112ab565d78feb11',
            byteLength: 1_079_579_154,
          },
        },
        provenance: {
          provider: 'NCBI RefSeq',
          datasetId: 'GCF_049350105.2',
          datasetVersion: 'T2T-MMU8v2.0',
        },
      },
      {
        id: 'rheMac10',
        name: 'Mmul_10 (rhesus macaque)',
        organism: 'Macaca mulatta',
        taxId: 9_544,
        assembly: 'Mmul_10',
        description:
          'Exact Mmul_10 Macaca mulatta reference — NCBI RefSeq assembled molecules with searchable annotations.',
        sources: {
          fasta: {
            relativePath: 'rheMac10/GCF_003339765.1/ee3f2e50f2e5e97e/GCF_003339765.1_primary.fna',
            sha256: 'ee3f2e50f2e5e97e06bb5b5b4268c47756d2750ee825d3ac91c11de9af2f9036',
            byteLength: 2_889_670_017,
          },
          annotations: {
            relativePath: 'rheMac10/GCF_003339765.1/48a4f1723e005378/GCF_003339765.1_primary.gff3',
            sha256: '48a4f1723e0053780fe69ffc6cfa8cc2f9e53da5b2f2dba2c007792e83f18cd7',
            byteLength: 559_605_255,
          },
        },
        provenance: {
          provider: 'NCBI RefSeq',
          datasetId: 'GCF_003339765.1',
          datasetVersion: 'Mmul_10',
        },
      },
      {
        id: 'mPanTro3v21',
        name: 'NHGRI mPanTro3 v2.1 (chimpanzee)',
        organism: 'Pan troglodytes',
        taxId: 9_598,
        assembly: 'NHGRI_mPanTro3-v2.1_pri',
        description:
          'Exact NHGRI_mPanTro3-v2.1_pri Pan troglodytes reference — NCBI RefSeq assembled molecules with searchable annotations.',
        sources: {
          fasta: {
            relativePath:
              'mPanTro3v21/GCF_028858775.2/01376b85cfbe6c4f/GCF_028858775.2_primary.fna',
            sha256: '01376b85cfbe6c4f569078095a61a793ceacb928a4d6b797e4c53c7c117a0f6e',
            byteLength: 3_217_481_210,
          },
          annotations: {
            relativePath:
              'mPanTro3v21/GCF_028858775.2/aaba8ba29d2081a8/GCF_028858775.2_primary.gff3',
            sha256: 'aaba8ba29d2081a8ccdc170d1196e0c33023fd4072456e3c1a530c318d8d5c89',
            byteLength: 1_049_847_869,
          },
        },
        provenance: {
          provider: 'NCBI RefSeq',
          datasetId: 'GCF_028858775.2',
          datasetVersion: 'NHGRI_mPanTro3-v2.1_pri',
        },
      },
      {
        id: 'mGorGor1v21',
        name: 'NHGRI mGorGor1 v2.1 (gorilla)',
        organism: 'Gorilla gorilla gorilla',
        taxId: 9_595,
        assembly: 'NHGRI_mGorGor1-v2.1_pri',
        description:
          'Exact NHGRI_mGorGor1-v2.1_pri Gorilla gorilla gorilla reference — NCBI RefSeq assembled molecules with searchable annotations.',
        sources: {
          fasta: {
            relativePath:
              'mGorGor1v21/GCF_029281585.2/b828375c433f77c0/GCF_029281585.2_primary.fna',
            sha256: 'b828375c433f77c0292361c73f3dd31e98e5cd804663b3c162245a6325213508',
            byteLength: 3_590_176_889,
          },
          annotations: {
            relativePath:
              'mGorGor1v21/GCF_029281585.2/93332a5c08ea6635/GCF_029281585.2_primary.gff3',
            sha256: '93332a5c08ea6635a87e8f4617ea5c280fdef86192b9ea9fe3b938183f620eac',
            byteLength: 692_638_627,
          },
        },
        provenance: {
          provider: 'NCBI RefSeq',
          datasetId: 'GCF_029281585.2',
          datasetVersion: 'NHGRI_mGorGor1-v2.1_pri',
        },
      },
      {
        id: 'mOryCun11',
        name: 'mOryCun1.1 (rabbit)',
        organism: 'Oryctolagus cuniculus',
        taxId: 9_986,
        assembly: 'mOryCun1.1',
        description:
          'Exact mOryCun1.1 Oryctolagus cuniculus reference — NCBI RefSeq assembled molecules with searchable annotations.',
        sources: {
          fasta: {
            relativePath: 'mOryCun11/GCF_964237555.1/f24f1b8720007327/GCF_964237555.1_primary.fna',
            sha256: 'f24f1b87200073273531c26c0fd6d201697b8cf343419b6d4893f94f5762f0e2',
            byteLength: 2_777_603_833,
          },
          annotations: {
            relativePath: 'mOryCun11/GCF_964237555.1/dc8580a3222cfde3/GCF_964237555.1_primary.gff3',
            sha256: 'dc8580a3222cfde39e4fe4e73ad7e2f008c1567b9e6f28b41bcd178fc34c40e5',
            byteLength: 694_963_984,
          },
        },
        provenance: {
          provider: 'NCBI RefSeq',
          datasetId: 'GCF_964237555.1',
          datasetVersion: 'mOryCun1.1',
        },
      },
      {
        id: 'oarRambouilletV3',
        name: 'ARS-UI Rambouillet v3.0 (sheep)',
        organism: 'Ovis aries',
        taxId: 9_940,
        assembly: 'ARS-UI_Ramb_v3.0',
        description:
          'Exact ARS-UI_Ramb_v3.0 Ovis aries reference — NCBI RefSeq assembled molecules with searchable annotations.',
        sources: {
          fasta: {
            relativePath:
              'oarRambouilletV3/GCF_016772045.2/4676028b1a68b41e/GCF_016772045.2_primary.fna',
            sha256: '4676028b1a68b41e56dd6e525560805d3db320f54f783a94ee8898db30242f3e',
            byteLength: 2_674_606_512,
          },
          annotations: {
            relativePath:
              'oarRambouilletV3/GCF_016772045.2/456ff3f9116d3551/GCF_016772045.2_primary.gff3',
            sha256: '456ff3f9116d3551796cb68a1af4cf77d7061735b93f01fbef4d62e41b2edda4',
            byteLength: 732_658_886,
          },
        },
        provenance: {
          provider: 'NCBI RefSeq',
          datasetId: 'GCF_016772045.2',
          datasetVersion: 'ARS-UI_Ramb_v3.0',
        },
      },
      {
        id: 'equCabTbT2t',
        name: 'TB-T2T (horse)',
        organism: 'Equus caballus',
        taxId: 9_796,
        assembly: 'TB-T2T',
        description:
          'Exact TB-T2T Equus caballus reference — NCBI RefSeq assembled molecules with searchable annotations.',
        sources: {
          fasta: {
            relativePath:
              'equCabTbT2t/GCF_041296265.1/24482aea51b7584e/GCF_041296265.1_primary.fna',
            sha256: '24482aea51b7584e00c25511d459fd070cb66a43ce14428a0a69405a6526d941',
            byteLength: 2_717_135_912,
          },
          annotations: {
            relativePath:
              'equCabTbT2t/GCF_041296265.1/db3240f486c8379e/GCF_041296265.1_primary.gff3',
            sha256: 'db3240f486c8379e85dbdcb20c5871edccf51d84b4f5bb6bb68b3031a2ef0a92',
            byteLength: 963_797_859,
          },
        },
        provenance: {
          provider: 'NCBI RefSeq',
          datasetId: 'GCF_041296265.1',
          datasetVersion: 'TB-T2T',
        },
      },
    ] as const;
    const stagedReferences = HOSTED_REFERENCE_BUILD_CATALOG_V1.filter(
      ({ preparedBundle }) => preparedBundle === undefined
    );
    const expectedSourcePublishedIds: string[] = [];

    expect(stagedReferences.map(({ id }) => id)).toEqual(expectedSourcePublishedIds);
    for (const expectedReference of expectedStagedReferences) {
      const preparedReference = HOSTED_REFERENCE_CATALOG_V1.find(
        ({ id }) => id === expectedReference.id
      );
      expect(preparedReference).toMatchObject(expectedReference);
      expect(preparedReference?.preparedBundle).toBeDefined();
      expect(preparedReference?.provenance).toMatchObject({
        sourceUrl: `https://www.ncbi.nlm.nih.gov/datasets/genome/${expectedReference.provenance.datasetId}/`,
        license: 'NCBI public-domain data',
      });
    }
    expect(
      stagedReferences.every(
        ({ provenance, sources, contigs }) =>
          ((provenance.provider === 'NCBI RefSeq' &&
            provenance.sourceUrl ===
              `https://www.ncbi.nlm.nih.gov/datasets/genome/${provenance.datasetId}/` &&
            provenance.license === 'NCBI public-domain data') ||
            (provenance.provider === 'UCSC Genome Browser' &&
              provenance.sourceUrl ===
                `https://hgdownload.soe.ucsc.edu/goldenPath/${provenance.datasetId}/bigZips/` &&
              provenance.license ===
                'UCSC Genome Browser data are freely available for public use') ||
            (provenance.provider === 'NCBI GenBank + Figshare' &&
              provenance.datasetId === 'GCA_034376525.1; 10.6084/m9.figshare.25441192.v1' &&
              provenance.sourceUrl ===
                'https://figshare.com/articles/dataset/Nicotiana_benthamiana_KLAB_NbKLAB_Genome_assembly_and_annotation/25441192' &&
              provenance.license === 'NCBI public-domain data; CC BY 4.0')) &&
          /^[0-9a-f]{64}$/u.test(sources.fasta.sha256) &&
          /^[0-9a-f]{64}$/u.test(sources.annotations.sha256) &&
          contigs.length > 0
      )
    ).toBe(true);

    expect(HOSTED_REFERENCE_CATALOG_V1.map(({ id }) => id)).toEqual([
      'grch38',
      'sacCer3',
      'ce11',
      'mm39',
      'grcz12tu',
      'dm6',
      'xenTro10',
      'tair10',
      'agis1',
      'zmB73v5',
      't2tMmu8v2',
      'rheMac10',
      'mPanTro3v21',
      'mGorGor1v21',
      'mOryCun11',
      'oarRambouilletV3',
      'equCabTbT2t',
      'hs1',
      'rn8',
      'rn7',
      'danRer11',
      'pombeAsm294v3',
      'xenLae10',
      'grcg7b',
      'canFam4',
      'hg19',
      'mm10',
      'susScrHxylV2',
      'arsUcd2',
      'criGriPicrh1',
      'panTro6',
      'medakaHdRr31',
      'grcz12ab',
      'galGal6',
      'canFam6',
      'canFam3',
      'susScr11',
      'bosTau9',
      'pomBase',
      'tomatoSlmR21',
      'irgsp1',
      'soybeanV4',
      'ntK326',
      'kphaffiiGs115',
      'kphaffiiCbs7435',
      'candidaSC5314',
      'anidulansFgscA4',
      'pfalciparum3d7',
      'agambiaeF1',
      'sarsCov2WuhanHu1',
      't2tMfa8v11',
      'sbicolorNcbiv3',
      'wheatRefseqV21',
      'ecoliK12Mg1655',
      'ecoliBl21De3',
      'bacillus168',
      'pputidaKt2440',
      'cglutamicumAtcc13032',
      'scoelicolorA32',
      'mtbH37Rv',
      'paeruginosaPao1',
      'saureusNctc8325',
      'salmonellaLt2',
      'saureusUsa300Fpr3757',
      'nibenKlab',
    ]);
  });

  it('projects only renderer-safe catalog metadata', () => {
    const definitionWithPreparedBundle = {
      ...HOSTED_REFERENCE_CATALOG_V1[0],
      preparedBundle: {
        manifest: {
          relativePath:
            'prepared/grch38/objects/sha256/aa/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
          sha256: 'a'.repeat(64),
          byteLength: 12_345,
        },
      },
    };
    const projected = hostedReferenceCatalogEntryV1(definitionWithPreparedBundle);

    expect(projected).toEqual({
      id: 'grch38',
      name: 'GRCh38 (human)',
      organism: 'Homo sapiens',
      assembly: 'GRCh38.p14',
      description:
        'Human reference — full primary karyotype (chr1-22, X, Y) with searchable NCBI RefSeq annotations.',
      cacheStatus: 'not-cached',
      lengthBp: 3_088_269_832,
      contigCount: 24,
      downloadBytes: 1_035_705_333,
      provider: 'NCBI RefSeq',
      datasetVersion: 'GRCh38.p14',
      sourceUrl: 'https://www.ncbi.nlm.nih.gov/datasets/genome/GCF_000001405.40/',
    });
    expect(projected).not.toHaveProperty('sources');
    expect(projected).not.toHaveProperty('preparedBundle');
    expect(projected).not.toHaveProperty('provenance.sourceUrl');
  });
});
