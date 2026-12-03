import { sequenceParserRouteForPath } from './scientific-file-types';
import { isLargeFastqForTextPreview } from './text-file-limits';

export const MAX_SEQUENCE_TEXT_RANGE_BYTES = 128 * 1024;

export interface SequenceTextRangeRequest {
  path: string;
  workspaceRoot: string;
  expectedSize: number;
  offset: number;
  length: number;
  revision?: string;
}

export interface SequenceTextRangeResult {
  bytes: Uint8Array;
  revision: string;
}

export type IndexedFastaSourcePositionRequest = Omit<
  SequenceTextRangeRequest,
  'length' | 'revision'
> & { revision: string };

export function isSequenceTextRangeSource(path: string, size: number): boolean {
  return (
    isLargeFastqForTextPreview(path, size) ||
    (/\.(?:fa|fasta|fna|gb|gbk|gbff|genbank|gff3?)$/iu.test(path) &&
      sequenceParserRouteForPath(path, size) === 'indexed')
  );
}
