import type { SequenceFormat } from './parsers/types';

export const SEQUENCE_FILE_TYPES = [
  {
    format: 'genbank',
    extensions: ['gb', 'gbk', 'gbff', 'genbank'],
    encoding: 'text',
    managedImport: 'genbank',
  },
  {
    format: 'fasta',
    extensions: ['fasta', 'fa', 'fas', 'fna', 'ffn', 'dnas'],
    encoding: 'text',
    managedImport: 'nucleotide-fasta',
  },
  { format: 'fasta', extensions: ['faa'], encoding: 'text', managedImport: 'source' },
  { format: 'snapgene', extensions: ['dna'], encoding: 'binary', managedImport: 'snapgene' },
  { format: 'seq', extensions: ['seq'], encoding: 'text', managedImport: 'source' },
  { format: 'ab1', extensions: ['ab1', 'abi'], encoding: 'binary', managedImport: 'source' },
  { format: 'fastq', extensions: ['fastq', 'fq'], encoding: 'text', managedImport: 'source' },
] as const satisfies readonly {
  format: SequenceFormat;
  extensions: readonly string[];
  encoding: 'text' | 'binary';
  managedImport: 'genbank' | 'nucleotide-fasta' | 'snapgene' | 'source';
}[];

export type SequenceFileType = (typeof SEQUENCE_FILE_TYPES)[number];
export const SEQUENCE_FILE_EXTENSIONS: readonly string[] = SEQUENCE_FILE_TYPES.flatMap((type) => [
  ...type.extensions,
]);
export const MANAGED_DNA_FILE_EXTENSIONS: readonly string[] = SEQUENCE_FILE_TYPES.filter(
  (type) => type.managedImport !== 'source'
).flatMap((type) => [...type.extensions]);

export function sequenceFileTypeForPath(path: string): SequenceFileType | null {
  const name = path.replace(/\\/g, '/').split('/').pop() ?? '';
  const dot = name.lastIndexOf('.');
  if (dot <= 0 || dot === name.length - 1) return null;
  const extension = name.slice(dot + 1).toLowerCase();
  return (
    SEQUENCE_FILE_TYPES.find((type) =>
      (type.extensions as readonly string[]).includes(extension)
    ) ?? null
  );
}

export function isBinarySequenceFilePath(path: string): boolean {
  return sequenceFileTypeForPath(path)?.encoding === 'binary';
}

export const SUPPORTED_SEQUENCE_EXTENSIONS = [...SEQUENCE_FILE_EXTENSIONS, 'gff', 'gff3'] as const;

declare const sequenceDisplayNameBrand: unique symbol;

export type SequenceDisplayName = string & {
  readonly [sequenceDisplayNameBrand]: true;
};

export interface SequencePresentation {
  readonly name: SequenceDisplayName;
}

const SEQUENCE_FILE_SUFFIX = new RegExp(
  `(?:\\.(?:${SUPPORTED_SEQUENCE_EXTENSIONS.join('|')})(?:\\.(?:gz|bgz|bgzf))?)+$`,
  'iu'
);

export function sequenceDisplayName(value: unknown): SequenceDisplayName {
  const candidate = typeof value === 'string' ? value.trim() : '';
  const name = /^(?:\/|[A-Za-z]:[\\/]|\\\\)/u.test(candidate)
    ? (candidate.split(/[\\/]/u).filter(Boolean).pop() ?? '')
    : candidate;
  return (name.replace(SEQUENCE_FILE_SUFFIX, '').trim() || 'Sequence') as SequenceDisplayName;
}

export function sequencePresentation(name: unknown): SequencePresentation {
  return Object.freeze({ name: sequenceDisplayName(name) });
}
