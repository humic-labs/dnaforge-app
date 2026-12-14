import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { join, relative } from 'node:path';

import { strToU8, zipSync } from 'fflate';

import { resolveDevPython } from '../../../apps/desktop/src/main/sidecar-binary';
import { API_DIR } from '../helpers/electron-application-paths';

export interface ReferenceContigFixture {
  readonly sourceSeqId: string;
  readonly lengthBp: number;
}

export interface NcbiDatasetsReferenceFixture {
  readonly directory: string;
  readonly zipPath: string;
  readonly accession: string;
  readonly contigs: readonly [ReferenceContigFixture, ReferenceContigFixture];
  readonly totalLengthBp: number;
  readonly searchableAnnotation: string;
  readonly searchableAnnotationTrackId: string;
  readonly searchableAnnotationContig: string;
  readonly annotationLandmarks: {
    readonly lodFocal: ReferenceAnnotationLandmark;
    readonly finalFineTile: ReferenceAnnotationLandmark;
    readonly codonRecovery: ReferenceAnnotationLandmark;
  };
  readonly initialDirectorySnapshot: Readonly<Record<string, string>>;
}

export interface ReferenceAnnotationLandmark {
  readonly sourceSeqId: string;
  readonly trackType: 'CDS';
  readonly globalStartBp: number;
  readonly globalEndBp: number;
}

export interface SequenceOnlyNcbiDatasetsReferenceFixture {
  readonly directory: string;
  readonly zipPath: string;
  readonly accession: string;
  readonly contigs: readonly [ReferenceContigFixture, ReferenceContigFixture];
  readonly totalLengthBp: number;
  readonly searchableDna: string;
  readonly initialDirectorySnapshot: Readonly<Record<string, string>>;
}

export interface BamFixture {
  readonly directory: string;
  readonly bamPath: string;
  readonly readCount: number;
  readonly readLengthBp: number;
  readonly readContig: string;
  readonly readStartBp: number;
  readonly initialDirectorySnapshot: Readonly<Record<string, string>>;
}

export interface FileTreeSnapshotEntry {
  readonly sha256: string;
  readonly size: number;
  readonly modifiedMs: number;
}

const NCBI_ACCESSION = 'GCF_900000042.1';
const NCBI_CONTIGS = [
  { sourceSeqId: 'NC_900001.1', lengthBp: 320_000 },
  { sourceSeqId: 'NC_900002.1', lengthBp: 280_000 },
] as const satisfies readonly [ReferenceContigFixture, ReferenceContigFixture];
const SEARCHABLE_ANNOTATION = 'YFG_MULTI_B';
const SEARCHABLE_ANNOTATION_TRACK_ID = 'lnc_RNA';
const LOD_FOCAL_CDS = { start1: 292_001, end1: 300_000 } as const;
const FINAL_FINE_TILE_CDS = { start1: 230_001, end1: 238_000 } as const;
const CODON_RECOVERY_PROBE = { start1: 293_001, end1: 293_300 } as const;
const NCBI_FASTA_PATH =
  `ncbi_dataset/data/${NCBI_ACCESSION}/${NCBI_ACCESSION}_fixture_genomic.fna` as const;
const NCBI_GFF_PATH = `ncbi_dataset/data/${NCBI_ACCESSION}/genomic.gff` as const;
const NCBI_REPORT_PATH = 'ncbi_dataset/data/assembly_data_report.jsonl';
const NCBI_CATALOG_PATH = 'ncbi_dataset/data/dataset_catalog.json';
const PYSAM_BAM_FIXTURE_WRITER = join(__dirname, 'pysam-bam-fixture.py');

export function createNcbiDatasetsReferenceFixture(
  workspaceRoot: string
): NcbiDatasetsReferenceFixture {
  const fixture = createNcbiDatasetsPackage(workspaceRoot, {
    directoryName: 'ncbi-datasets-source',
    includeAnnotations: true,
  });
  return {
    ...fixture,
    searchableAnnotation: SEARCHABLE_ANNOTATION,
    searchableAnnotationTrackId: SEARCHABLE_ANNOTATION_TRACK_ID,
    searchableAnnotationContig: NCBI_CONTIGS[1].sourceSeqId,
    annotationLandmarks: {
      lodFocal: {
        sourceSeqId: NCBI_CONTIGS[0].sourceSeqId,
        trackType: 'CDS',
        globalStartBp: LOD_FOCAL_CDS.start1 - 1,
        globalEndBp: LOD_FOCAL_CDS.end1,
      },
      finalFineTile: {
        sourceSeqId: NCBI_CONTIGS[1].sourceSeqId,
        trackType: 'CDS',
        globalStartBp: NCBI_CONTIGS[0].lengthBp + FINAL_FINE_TILE_CDS.start1 - 1,
        globalEndBp: NCBI_CONTIGS[0].lengthBp + FINAL_FINE_TILE_CDS.end1,
      },
      codonRecovery: {
        sourceSeqId: NCBI_CONTIGS[0].sourceSeqId,
        trackType: 'CDS',
        globalStartBp: CODON_RECOVERY_PROBE.start1 - 1,
        globalEndBp: CODON_RECOVERY_PROBE.end1,
      },
    },
  };
}

export function createSequenceOnlyNcbiDatasetsReferenceFixture(
  workspaceRoot: string
): SequenceOnlyNcbiDatasetsReferenceFixture {
  const fixture = createNcbiDatasetsPackage(workspaceRoot, {
    directoryName: 'ncbi-datasets-sequence-only-source',
    includeAnnotations: false,
  });
  return {
    ...fixture,
    searchableDna: deterministicSequence(
      NCBI_CONTIGS[0].sourceSeqId,
      NCBI_CONTIGS[0].lengthBp
    ).slice(1_000, 1_030),
  };
}

function createNcbiDatasetsPackage(
  workspaceRoot: string,
  options: Readonly<{
    directoryName: string;
    includeAnnotations: boolean;
  }>
): Omit<
  NcbiDatasetsReferenceFixture,
  | 'searchableAnnotation'
  | 'searchableAnnotationTrackId'
  | 'searchableAnnotationContig'
  | 'annotationLandmarks'
> {
  const directory = join(workspaceRoot, options.directoryName);
  mkdirSync(directory, { recursive: false });
  const zipPath = join(directory, `${NCBI_ACCESSION}.zip`);
  const fasta = [
    ...NCBI_CONTIGS.flatMap((contig) => [
      `>${contig.sourceSeqId} synthetic chromosome, complete sequence`,
      wrapFasta(deterministicSequence(contig.sourceSeqId, contig.lengthBp)),
    ]),
    '',
  ].join('\n');
  const gff = [
    '##gff-version 3',
    ...NCBI_CONTIGS.map((contig) => `##sequence-region ${contig.sourceSeqId} 1 ${contig.lengthBp}`),
    `${NCBI_CONTIGS[0].sourceSeqId}\tRefSeq\tregion\t1\t${NCBI_CONTIGS[0].lengthBp}\t.\t+\t.\tID=${NCBI_CONTIGS[0].sourceSeqId}:1..${NCBI_CONTIGS[0].lengthBp};Dbxref=taxon:559292;Name=Chromosome Alpha;chromosome=Alpha;genome=chromosome`,
    `${NCBI_CONTIGS[0].sourceSeqId}\tRefSeq\tgene\t${LOD_FOCAL_CDS.start1}\t${LOD_FOCAL_CDS.end1}\t.\t+\t.\tID=gene-YFG_MULTI_A;Name=YFG_MULTI_A;gene=YFG_MULTI_A;gene_biotype=protein_coding`,
    `${NCBI_CONTIGS[0].sourceSeqId}\tRefSeq\tCDS\t292101\t295000\t.\t+\t0\tID=cds-YFG_MULTI_A;Parent=gene-YFG_MULTI_A;Name=YFG_MULTI_A protein;protein_id=XP_900001.1`,
    `${NCBI_CONTIGS[0].sourceSeqId}\tRefSeq\tCDS\t297001\t299800\t.\t+\t1\tID=cds-YFG_MULTI_A;Parent=gene-YFG_MULTI_A;Name=YFG_MULTI_A protein;protein_id=XP_900001.1`,
    `${NCBI_CONTIGS[1].sourceSeqId}\tRefSeq\tregion\t1\t${NCBI_CONTIGS[1].lengthBp}\t.\t+\t.\tID=${NCBI_CONTIGS[1].sourceSeqId}:1..${NCBI_CONTIGS[1].lengthBp};Dbxref=taxon:559292;Name=Chromosome Beta;chromosome=Beta;genome=chromosome`,
    `${NCBI_CONTIGS[1].sourceSeqId}\tRefSeq\tgene\t${FINAL_FINE_TILE_CDS.start1}\t${FINAL_FINE_TILE_CDS.end1}\t.\t+\t.\tID=gene-YFG_FINAL_TILE;Name=YFG_FINAL_TILE;gene=YFG_FINAL_TILE;gene_biotype=protein_coding`,
    `${NCBI_CONTIGS[1].sourceSeqId}\tRefSeq\tCDS\t230101\t233000\t.\t+\t0\tID=cds-YFG_FINAL_TILE;Parent=gene-YFG_FINAL_TILE;Name=YFG_FINAL_TILE protein;protein_id=XP_900002.1`,
    `${NCBI_CONTIGS[1].sourceSeqId}\tRefSeq\tCDS\t235001\t237800\t.\t+\t1\tID=cds-YFG_FINAL_TILE;Parent=gene-YFG_FINAL_TILE;Name=YFG_FINAL_TILE protein;protein_id=XP_900002.1`,
    `${NCBI_CONTIGS[1].sourceSeqId}\tRefSeq\tgene\t260001\t260600\t.\t-\t.\tID=gene-YFG_LOCUS_B;Name=YFG_LOCUS_B;gene=YFG_LOCUS_B;gene_biotype=lncRNA`,
    `${NCBI_CONTIGS[1].sourceSeqId}\tRefSeq\t${SEARCHABLE_ANNOTATION_TRACK_ID}\t260001\t260600\t.\t-\t.\tID=rna-NR_900002.1;Parent=gene-YFG_LOCUS_B;Name=${SEARCHABLE_ANNOTATION};transcript_id=NR_900002.1`,
    `${NCBI_CONTIGS[1].sourceSeqId}\tRefSeq\texon\t260001\t260200\t.\t-\t.\tID=exon-NR_900002.1-1;Parent=rna-NR_900002.1`,
    `${NCBI_CONTIGS[1].sourceSeqId}\tRefSeq\texon\t260401\t260600\t.\t-\t.\tID=exon-NR_900002.1-2;Parent=rna-NR_900002.1`,
    '',
  ].join('\n');
  const report = `${JSON.stringify({
    accession: NCBI_ACCESSION,
    organism: { organismName: 'Saccharomyces cerevisiae fixture' },
    assemblyInfo: { assemblyName: 'multi-contig-e2e' },
  })}\n`;
  const catalog = `${JSON.stringify({
    assemblies: [
      {
        accession: NCBI_ACCESSION,
        files: [
          { fileType: 'GENOMIC_NUCLEOTIDE_FASTA', filePath: NCBI_FASTA_PATH },
          ...(options.includeAnnotations ? [{ fileType: 'GFF3', filePath: NCBI_GFF_PATH }] : []),
        ],
      },
    ],
  })}\n`;
  const checksums = [
    `${md5(fasta)}  ./${NCBI_FASTA_PATH}`,
    ...(options.includeAnnotations ? [`${md5(gff)}  ./${NCBI_GFF_PATH}`] : []),
  ].join('\n');
  writeFileSync(
    zipPath,
    zipSync(
      {
        [NCBI_REPORT_PATH]: strToU8(report),
        [NCBI_CATALOG_PATH]: strToU8(catalog),
        [NCBI_FASTA_PATH]: strToU8(fasta),
        ...(options.includeAnnotations ? { [NCBI_GFF_PATH]: strToU8(gff) } : {}),
        'md5sum.txt': strToU8(`${checksums}\n`),
        'README.md': strToU8('Generated NCBI Datasets E2E assembly fixture.\n'),
      },
      { level: 6 }
    )
  );
  const initialDirectorySnapshot = snapshotDirectory(directory);
  return {
    directory,
    zipPath,
    accession: NCBI_ACCESSION,
    contigs: NCBI_CONTIGS,
    totalLengthBp: NCBI_CONTIGS.reduce((sum, contig) => sum + contig.lengthBp, 0),
    initialDirectorySnapshot,
  };
}

export function createUnindexedBamFixture(input: {
  readonly workspaceRoot: string;
  readonly directoryName: string;
  readonly fileStem: string;
  readonly contigs: readonly ReferenceContigFixture[];
  readonly readContig: string;
  readonly readStartBp: number;
  readonly readCount: number;
  readonly readLengthBp: number;
  readonly readStartStepBp?: number;
  readonly readCigar?: string;
}): BamFixture {
  const directory = join(input.workspaceRoot, input.directoryName);
  mkdirSync(directory, { recursive: false });
  const samPath = join(directory, `${input.fileStem}.sam`);
  const bamPath = join(directory, `${input.fileStem}.bam`);
  const sequence = deterministicSequence(`${input.fileStem}-reads`, input.readLengthBp);
  const qualities = 'I'.repeat(input.readLengthBp);
  const records = Array.from({ length: input.readCount }, (_, index) => {
    const start = input.readStartBp + index * (input.readStartStepBp ?? 3);
    return [
      `${input.fileStem}-${String(index + 1).padStart(3, '0')}`,
      index % 2 === 0 ? '0' : '16',
      input.readContig,
      String(start),
      '60',
      input.readCigar ?? `${input.readLengthBp}M`,
      '*',
      '0',
      '0',
      sequence,
      qualities,
    ].join('\t');
  });
  writeFileSync(
    samPath,
    [
      '@HD\tVN:1.6\tSO:coordinate',
      ...input.contigs.map((contig) => `@SQ\tSN:${contig.sourceSeqId}\tLN:${contig.lengthBp}`),
      ...records,
      '',
    ].join('\n')
  );
  execFileSync(resolveDevPython(API_DIR), [PYSAM_BAM_FIXTURE_WRITER, samPath, bamPath], {
    stdio: 'pipe',
  });
  unlinkSync(samPath);
  for (const candidate of [
    `${bamPath}.bai`,
    bamPath.replace(/\.bam$/i, '.bai'),
    `${bamPath}.csi`,
  ]) {
    if (existsSync(candidate)) {
      throw new Error(`BAM fixture unexpectedly began indexed: ${candidate}`);
    }
  }
  return {
    directory,
    bamPath,
    readCount: input.readCount,
    readLengthBp: input.readLengthBp,
    readContig: input.readContig,
    readStartBp: input.readStartBp,
    initialDirectorySnapshot: snapshotDirectory(directory),
  };
}

export function snapshotDirectory(directory: string): Readonly<Record<string, string>> {
  return Object.fromEntries(
    readdirSync(directory)
      .sort()
      .map((name) => [
        name,
        createHash('sha256')
          .update(readFileSync(join(directory, name)))
          .digest('hex'),
      ])
  );
}

export function cacheHasPreparedFastaIndex(files: readonly string[]): boolean {
  return files.some((path) => path.endsWith('.fa.gz.fai') || path.endsWith('.fa.fai'));
}

export function cacheHasPreparedBgzfGzipIndex(files: readonly string[]): boolean {
  return files.some((path) => path.endsWith('.fa.gz.gzi'));
}

export function recursiveFileNames(root: string): string[] {
  if (!existsSync(root)) return [];
  const files: string[] = [];
  const visit = (directory: string): void => {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      const path = join(directory, entry.name);
      if (entry.isDirectory()) visit(path);
      else if (entry.isFile()) files.push(relative(root, path));
    }
  };
  visit(root);
  return files.sort();
}

export function snapshotFileTree(
  root: string,
  options?: {
    readonly ignoreAtomicTemporaryFiles?: boolean;
    readonly ignoreReferenceGenerationLeases?: boolean;
  }
): Readonly<Record<string, FileTreeSnapshotEntry>> {
  return Object.fromEntries(
    recursiveFileNames(root)
      .filter(
        (relativePath) => !options?.ignoreAtomicTemporaryFiles || !relativePath.endsWith('.tmp')
      )
      .filter(
        (relativePath) =>
          !options?.ignoreReferenceGenerationLeases ||
          !relativePath.startsWith('.reference-generation-leases/')
      )
      .map((relativePath) => {
        const path = join(root, relativePath);
        const metadata = statSync(path);
        return [
          relativePath,
          {
            sha256: createHash('sha256').update(readFileSync(path)).digest('hex'),
            size: metadata.size,
            modifiedMs: metadata.mtimeMs,
          },
        ];
      })
  );
}

function deterministicSequence(seed: string, lengthBp: number): string {
  const bases = ['A', 'C', 'G', 'T'] as const;
  let sequence = '';
  let block = 0;
  while (sequence.length < lengthBp) {
    const bytes = createHash('sha256').update(`${seed}:${block}`).digest();
    for (const byte of bytes) {
      sequence += bases[byte & 3];
      if (sequence.length === lengthBp) break;
    }
    block += 1;
  }
  return sequence;
}

function wrapFasta(sequence: string): string {
  const lines: string[] = [];
  for (let offset = 0; offset < sequence.length; offset += 80) {
    lines.push(sequence.slice(offset, offset + 80));
  }
  return lines.join('\n');
}

function md5(value: string): string {
  return createHash('md5').update(value).digest('hex');
}
