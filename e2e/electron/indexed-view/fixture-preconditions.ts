import { existsSync, realpathSync, statSync } from 'fs';
import { join, resolve } from 'path';

// Root of the local whole-genome datasets (HG002, NA12718, GRCh38). They are public data but
// too large for CI, so specs that need them skip unless this variable names their root. The
// desktop build must resolve the same root through VITE_WP_ASSETS_PATH.
export const GENOME_ASSETS_ENV = 'DNAFORGE_E2E_GENOME_ASSETS';
const configuredRoot = process.env[GENOME_ASSETS_ENV]?.trim();
export const GENOME_ASSETS_ROOT: string | null = configuredRoot ? resolve(configuredRoot) : null;
export const GENOME_ASSETS_SKIP_REASON = `Set ${GENOME_ASSETS_ENV} to the local whole-genome dataset root`;

const assetPath = (relative: string): string => join(GENOME_ASSETS_ROOT ?? '', relative);

export const NA12718_CRAM = assetPath('bam-cache/NA12718.final.cram');
export const NA12718_CRAI = assetPath('bam-cache/NA12718.final.cram.crai');
export const GRCH38_REF = assetPath('reference/GRCh38_full_analysis_set_plus_decoy_hla.fa');
export const HG002_80X_BAM = assetPath('bam-cache/HG002_Element_80x_GRCh38.bam');
export const HG002_80X_BAI = assetPath('bam-cache/HG002_Element_80x_GRCh38.bam.bai');
export const HG002_GRCH38_VCF = assetPath(
  'variant-cache/HG002_GRCh38_1_22_v4.2.1_benchmark.vcf.gz'
);
export const HG002_GRCH38_VCF_TBI = `${HG002_GRCH38_VCF}.tbi`;

interface FixtureFile {
  path: string;
  minBytes: number;
  role: string;
}

const PRESET_FIXTURES: Record<string, FixtureFile[]> = {
  'assembly-grch38-local-na12718-cram': [
    { path: NA12718_CRAM, minBytes: 1_000_000_000, role: 'NA12718 30× CRAM payload' },
    { path: NA12718_CRAI, minBytes: 100_000, role: 'NA12718 CRAM index (.crai)' },
    { path: GRCH38_REF, minBytes: 1_000_000_000, role: 'GRCh38 reference FASTA (CRAM decode)' },
  ],
  'assembly-grch38-local-hg002-80x': [
    { path: HG002_80X_BAM, minBytes: 1_000_000_000, role: 'HG002 80× BAM payload' },
    { path: HG002_80X_BAI, minBytes: 1_000_000, role: 'HG002 BAM index (.bai)' },
  ],
};

const GRCH38_ANNOTATION_CHROMS = [
  'chr1',
  'chr2',
  'chr3',
  'chr4',
  'chr5',
  'chr6',
  'chr7',
  'chr8',
  'chr9',
  'chr10',
  'chr11',
  'chr12',
  'chr13',
  'chr14',
  'chr15',
  'chr16',
  'chr17',
  'chr18',
  'chr19',
  'chr20',
  'chr21',
  'chr22',
  'chrX',
  'chrY',
] as const;

const DURABLE_ANNOTATION_ROOT = assetPath('reference/ncbi-gff3');

const GRCH38_ANNOTATION_FIXTURES: FixtureFile[] = GRCH38_ANNOTATION_CHROMS.flatMap((chrom) => [
  {
    path: `${DURABLE_ANNOTATION_ROOT}/${chrom}.gff3.gz`,
    minBytes: 100_000,
    role: `GRCh38 ${chrom} lossless NCBI GFF3 source`,
  },
  {
    path: `${DURABLE_ANNOTATION_ROOT}/${chrom}.fa`,
    minBytes: 1_000_000,
    role: `GRCh38 ${chrom} FASTA companion for annotation indexing`,
  },
]);

export const FIXTURE_MISSING_PREFIX = 'INVALID RUN: fixture missing';

function requireGenomeAssetsRoot(subject: string): void {
  if (!GENOME_ASSETS_ROOT) {
    throw new Error(`${FIXTURE_MISSING_PREFIX} for ${subject}: ${GENOME_ASSETS_SKIP_REASON}.`);
  }
}

export function requireFixturesFor(preset: string): FixtureFile[] {
  const files = PRESET_FIXTURES[preset];
  if (!files)
    throw new Error(
      `${FIXTURE_MISSING_PREFIX} — unknown preset "${preset}"; no fixture manifest. ` +
        `Known: ${Object.keys(PRESET_FIXTURES).join(', ')}`
    );
  requireGenomeAssetsRoot(`preset "${preset}"`);
  const problems: string[] = [];
  for (const f of files) {
    if (!existsSync(f.path)) {
      problems.push(`${f.role}: ABSENT at ${f.path}`);
      continue;
    }
    let size = 0;
    try {
      size = statSync(f.path).size;
    } catch (e) {
      problems.push(`${f.role}: stat failed at ${f.path} (${String((e as Error)?.message ?? e)})`);
      continue;
    }
    if (size < f.minBytes)
      problems.push(
        `${f.role}: TRUNCATED at ${f.path} (${size}B < ${f.minBytes}B floor — partial download?)`
      );
  }
  if (problems.length)
    throw new Error(
      `${FIXTURE_MISSING_PREFIX} for preset "${preset}":\n  ${problems.join('\n  ')}\n` +
        `These datasets live under ${GENOME_ASSETS_ENV}; this gate is dev/perf-only ` +
        `(WAYPOINT_FULLGENOME_PILEUP_E2E=1). Re-download them, then re-run.`
    );
  return files;
}

export function requireHg002VariantFixtures(): FixtureFile[] {
  requireGenomeAssetsRoot('HG002 mutation navigation');
  const files: FixtureFile[] = [
    {
      path: HG002_GRCH38_VCF,
      minBytes: 100_000_000,
      role: 'HG002 GIAB v4.2.1 GRCh38 benchmark VCF',
    },
    {
      path: HG002_GRCH38_VCF_TBI,
      minBytes: 1_000_000,
      role: 'HG002 GIAB v4.2.1 VCF tabix index',
    },
  ];
  const problems: string[] = [];
  for (const file of files) {
    if (!existsSync(file.path)) {
      problems.push(`${file.role}: ABSENT at ${file.path}`);
      continue;
    }
    const size = statSync(file.path).size;
    if (size < file.minBytes) {
      problems.push(`${file.role}: TRUNCATED at ${file.path} (${size}B < ${file.minBytes}B floor)`);
    }
  }
  if (problems.length) {
    throw new Error(
      `${FIXTURE_MISSING_PREFIX} for HG002 mutation navigation:\n  ${problems.join('\n  ')}`
    );
  }
  return files;
}

export function requireGrch38AnnotationFixtures(): FixtureFile[] {
  requireGenomeAssetsRoot('GRCh38 annotation source family');
  const problems: string[] = [];
  const durableAnnotationRoot = existsSync(DURABLE_ANNOTATION_ROOT)
    ? realpathSync(DURABLE_ANNOTATION_ROOT)
    : resolve(DURABLE_ANNOTATION_ROOT);
  for (const f of GRCH38_ANNOTATION_FIXTURES) {
    if (!existsSync(f.path)) {
      problems.push(`${f.role}: ABSENT at ${f.path}`);
      continue;
    }
    let size = 0;
    try {
      size = statSync(f.path).size;
    } catch (e) {
      problems.push(`${f.role}: stat failed at ${f.path} (${String((e as Error)?.message ?? e)})`);
      continue;
    }
    if (size < f.minBytes)
      problems.push(
        `${f.role}: TRUNCATED at ${f.path} (${size}B < ${f.minBytes}B floor — partial fixture?)`
      );
    try {
      const resolved = realpathSync(f.path);
      if (resolved !== durableAnnotationRoot && !resolved.startsWith(`${durableAnnotationRoot}/`)) {
        problems.push(
          `${f.role}: resolves outside the durable annotation source family (${resolved})`
        );
      }
    } catch (e) {
      problems.push(
        `${f.role}: realpath failed at ${f.path} (${String((e as Error)?.message ?? e)})`
      );
    }
  }
  if (problems.length)
    throw new Error(
      `${FIXTURE_MISSING_PREFIX} for GRCh38 annotation source family:\n  ${problems.join('\n  ')}\n` +
        `T2 annotation gates require the lossless NCBI GFF3 + FASTA source family under ` +
        `${durableAnnotationRoot}; do not substitute lossy per-chrom re-export fixtures.`
    );
  return GRCH38_ANNOTATION_FIXTURES;
}

export function isFixtureMissing(e: unknown): boolean {
  return e instanceof Error && e.message.startsWith(FIXTURE_MISSING_PREFIX);
}
