import { platform } from '../../platform';
import { columnIndexToLetter } from '../../shared/spreadsheet-column';
import {
  inferStreamHeaderRow,
  padRowCells,
  TabularRowDecoder,
} from '../../shared/tabular-stream-scanner';
import { getExtension } from '../../utils/fileTypes';
import { waitForFileDocumentSaves } from '../workspace/public/file-document-draft';
import {
  parseTabularPreview,
  parseXlsxPreview,
  type TabularDelimiter,
  type TabularParseResult,
} from '../../components/tabularFileParser';

const MAX_TABULAR_FILE_BYTES = 20 * 1024 * 1024;
const MAX_TABULAR_PREVIEW_BYTES = 5 * 1024 * 1024;
export const SMALL_INLINE_TABLE_BYTES = 1 * 1024 * 1024;
export const PROBE_SLICE_BYTES = 256 * 1024;
export const MAX_PREVIEW_ROWS = 1000;

export function delimiterForPath(path: string): {
  delimiter: TabularDelimiter | null;
  label: string;
  isXlsx?: boolean;
} {
  const ext = getExtension(path);
  if (ext === 'csv') return { delimiter: ',', label: 'CSV' };
  if (ext === 'tsv') return { delimiter: '\t', label: 'TSV' };
  if (ext === 'xlsx' || ext === 'xls') return { delimiter: null, label: 'Excel', isXlsx: true };
  return { delimiter: null, label: (ext ?? 'table').toUpperCase() };
}

export async function readWorkbookPreview(path: string, isCurrent = () => true) {
  const { size } = await platform().fs.stat(path);
  if (!isCurrent()) return null;
  const bytes = await platform().fs.readFile(path);
  if (!isCurrent()) return null;
  const parsed = parseXlsxPreview(bytes, { maxRows: MAX_PREVIEW_ROWS });
  return { parsed, size };
}

function parseSlicedProbeWithDecoder(
  text: string,
  delimiter: TabularDelimiter
): TabularParseResult {
  const decoder = new TabularRowDecoder({
    delimiter,
    skipRows: 0,
    maxRows: MAX_PREVIEW_ROWS + 1,
    stripLeadingBom: true,
  });
  const bytes = new TextEncoder().encode(text);
  const pushed = decoder.push(bytes);
  if (!pushed.ok) return pushed;
  const finished = decoder.finish(true);
  if (!finished.ok) return finished;
  if (finished.rows.length === 0) {
    return { ok: false, error: 'Unterminated quoted field.' };
  }
  const totalColumns = Math.max(...finished.rows.map((row) => row.length));
  if (totalColumns < 2) {
    return { ok: false, error: 'Expected at least two columns.' };
  }
  const paddedRows = finished.rows.map((row) => padRowCells(row, totalColumns));
  const hasHeader = inferStreamHeaderRow(paddedRows);
  const headers = hasHeader
    ? paddedRows[0].map((cell, index) => cell.trim() || columnIndexToLetter(index))
    : Array.from({ length: totalColumns }, (_, index) => columnIndexToLetter(index));
  const dataRows = hasHeader ? paddedRows.slice(1) : paddedRows;
  const previewRows = dataRows.slice(0, MAX_PREVIEW_ROWS);
  const sourcePreviewRows = paddedRows.slice(
    0,
    hasHeader ? previewRows.length + 1 : previewRows.length
  );
  return {
    ok: true,
    headers,
    rows: previewRows,
    sourceRows: sourcePreviewRows,
    totalRows: dataRows.length,
    totalSourceRows: paddedRows.length,
    totalColumns,
    truncated: true,
    hasHeader,
  };
}

export async function readDelimitedTablePreview(
  path: string,
  delimiter: TabularDelimiter,
  isCurrent = () => true
) {
  await waitForFileDocumentSaves(path);
  if (!isCurrent()) return null;
  const { size } = await platform().fs.stat(path);
  if (!isCurrent()) return null;
  const hasStreamingPort = Boolean(platform().tabularFiles);
  const slicedPreview = hasStreamingPort
    ? size > SMALL_INLINE_TABLE_BYTES
    : size > MAX_TABULAR_FILE_BYTES;
  const sliceLimit = hasStreamingPort ? PROBE_SLICE_BYTES : MAX_TABULAR_PREVIEW_BYTES;
  const read = slicedPreview
    ? await platform().fs.readTextFileSlice(path, sliceLimit)
    : { text: await platform().fs.readTextFile(path), bytesRead: size };
  if (!isCurrent()) return null;
  let parsed = parseTabularPreview(read.text, {
    delimiter,
    maxRows: MAX_PREVIEW_ROWS,
    inputTruncated: slicedPreview,
  });
  if (
    hasStreamingPort &&
    slicedPreview &&
    !parsed.ok &&
    parsed.error === 'Unterminated quoted field.'
  ) {
    parsed = parseSlicedProbeWithDecoder(read.text, delimiter);
  }
  return { ...read, parsed, size, slicedPreview };
}
