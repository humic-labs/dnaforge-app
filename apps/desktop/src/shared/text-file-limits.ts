import { inferCatalogFileKind } from './catalog-file-kind';

export const MAX_FULL_TEXT_FILE_SIZE = 2 * 1024 * 1024;
export const MAX_LARGE_PREVIEW_SOURCE_BYTES = 16 * 1024 * 1024;

export function isLargeFastqForTextPreview(path: string, size: number | bigint): boolean {
  return size > MAX_FULL_TEXT_FILE_SIZE && inferCatalogFileKind(path) === 'fastq';
}
