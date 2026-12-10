import { columnIndexToLetter } from './spreadsheet-column';
import { readDelimitedRecords } from './delimited-rows';
import { inferStreamHeaderRow } from './tabular-stream-scanner';
export { parseDelimitedRows } from './delimited-rows';

export type TabularDelimiter = ',' | '\t';

export interface TabularPreview {
  ok: true;
  headers: string[];
  rows: string[][];
  sourceRows: string[][];
  totalRows: number;
  totalSourceRows: number;
  totalColumns: number;
  truncated: boolean;
  hasHeader: boolean;
}

export interface TabularParseFailure {
  ok: false;
  error: string;
}

export type TabularParseResult = TabularPreview | TabularParseFailure;

interface ParseOptions {
  delimiter: TabularDelimiter;
  maxRows: number;
  inputTruncated?: boolean;
}

export function parseTabularPreview(text: string, options: ParseOptions): TabularParseResult {
  return buildTabularPreview(options, (accept) =>
    readDelimitedRecords(text.replace(/^\uFEFF/, ''), options.delimiter, (row, _, terminated) => {
      if ((terminated || !options.inputTruncated) && row.some((cell) => cell.trim() !== '')) {
        accept(row);
      }
    })
  );
}

type PreviewOptions = Pick<ParseOptions, 'maxRows' | 'inputTruncated'>;

export function tabularPreviewFromRows(rows: string[][], options: PreviewOptions): TabularParseResult {
  return buildTabularPreview(options, (accept) => rows.forEach(accept));
}

function buildTabularPreview(
  options: PreviewOptions,
  read: (accept: (row: string[]) => void) => string | null | void
): TabularParseResult {
  const maxRows = Math.max(0, Math.trunc(options.maxRows) || 0);
  const sample: string[][] = [];
  let totalSourceRows = 0;
  let totalColumns = 0;
  const error = read((row) => {
    totalSourceRows++;
    totalColumns = Math.max(totalColumns, row.length);
    if (sample.length <= maxRows) sample.push(row);
  });
  if (error) return { ok: false, error };
  if (!totalSourceRows) return { ok: false, error: 'No table rows were found.' };
  if (totalColumns < 2) return { ok: false, error: 'Expected at least two columns.' };

  const first = sample[0];
  const hasHeader = first.length === totalColumns && inferStreamHeaderRow(sample, totalSourceRows);
  const headers = hasHeader
    ? first.map((cell) => cell.trim())
    : Array.from({ length: totalColumns }, (_, index) => columnIndexToLetter(index));
  const headerRows = hasHeader ? 1 : 0;
  const sourceRows = sample.slice(0, maxRows + headerRows).map((row) => padRow(row, totalColumns));
  const rows = sourceRows.slice(headerRows);
  const totalRows = totalSourceRows - headerRows;
  return {
    ok: true,
    headers,
    rows,
    sourceRows,
    totalRows,
    totalSourceRows,
    totalColumns,
    truncated: options.inputTruncated === true || totalRows > rows.length,
    hasHeader,
  };
}

export function serializeDelimitedRows(
  rows: string[][],
  delimiter: TabularDelimiter,
  sourceText?: string
): string {
  const lineEnding = sourceText?.includes('\r\n') ? '\r\n' : '\n';
  const body = rows
    .map((row) => row.map((cell) => serializeField(cell, delimiter)).join(delimiter))
    .join(lineEnding);
  return (
    (sourceText?.startsWith('\uFEFF') ? '\uFEFF' : '') +
    body +
    (sourceText && /[\r\n]$/.test(sourceText) ? lineEnding : '')
  );
}

export function padRow(row: string[], totalColumns: number): string[] {
  if (row.length >= totalColumns) return row;
  return [...row, ...Array.from({ length: totalColumns - row.length }, () => '')];
}

function serializeField(value: string, delimiter: TabularDelimiter): string {
  const needsQuotes =
    value.includes(delimiter) ||
    value.includes('\n') ||
    value.includes('\r') ||
    value.includes('"');
  if (!needsQuotes) return value;
  return `"${value.replace(/"/g, '""')}"`;
}
