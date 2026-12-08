import { MOLECULAR_DOCUMENT_FILE_SUFFIX } from '@waypoint/scientific-artifacts/shared/registry-file-types';
import { getExtension, getFilename } from './file-path-parts';
import { isForgePackageMetaPath } from './forge-package-path';
import { getStructureFileFormat, isSupportedSequencePath } from './scientific-file-types';
import { scientificPackageKindForMetaPath } from './scientific-package';
import { TABULAR_DATA_EXTENSIONS } from './tabular-file-types';

export const IMAGE_EXTENSIONS: ReadonlySet<string> = new Set([
  'png',
  'jpg',
  'jpeg',
  'gif',
  'svg',
  'webp',
  'bmp',
  'ico',
  'tiff',
  'tif',
]);

export const HTML_EXTENSIONS: ReadonlySet<string> = new Set(['html', 'htm']);

export const PDF_EXTENSIONS: ReadonlySet<string> = new Set(['pdf']);

export const DESIGN_FILE_SUFFIX = '.wpdesign.json';

export function getTabTypeForFile(path: string) {
  if (isForgePackageMetaPath(path, 'table.json')) return 'table';
  const ext = getExtension(path);
  const lowerFilename = getFilename(path).toLowerCase();

  if (lowerFilename.endsWith(MOLECULAR_DOCUMENT_FILE_SUFFIX)) return 'structure';

  if (lowerFilename.endsWith('.wpnote.json')) {
    return 'page';
  }

  if (lowerFilename.endsWith(DESIGN_FILE_SUFFIX)) {
    return 'design';
  }

  if (lowerFilename.endsWith('.primer.json')) {
    return 'primer';
  }

  if (
    lowerFilename.endsWith('.dnaforge-protocol.json') ||
    lowerFilename.endsWith('.dnaforge-protocol-run.json')
  ) {
    return 'scientific-document';
  }

  if (scientificPackageKindForMetaPath(path)) return 'scientific-document';

  if (lowerFilename.endsWith('.faa')) return 'protein';

  if (lowerFilename === 'notebook.json' && path.replace(/\\/g, '/').includes('/.forge/')) {
    return 'page';
  }

  if (getStructureFileFormat(path) !== null) {
    return 'structure';
  }

  if (isSupportedSequencePath(path)) {
    return 'sequence';
  }

  if (ext && IMAGE_EXTENSIONS.has(ext)) {
    return 'image';
  }

  if (ext && PDF_EXTENSIONS.has(ext)) {
    return 'pdf';
  }

  if (ext && HTML_EXTENSIONS.has(ext)) {
    return 'html';
  }

  if (ext && TABULAR_DATA_EXTENSIONS.has(ext)) {
    return 'table';
  }

  return 'text';
}
