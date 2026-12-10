// @vitest-environment node

import { describe, it, expect } from 'vitest';
import * as XLSX from 'xlsx';
import { delimitedFields, expectedHeaderPreview, headers } from '../test/fixtures/delimited-text';
import { parseXlsxPreview } from '../shared/workbook-csv';

function xlsxBuffer(rows: (string | number)[][]): Uint8Array {
  const sheet = XLSX.utils.aoa_to_sheet(rows);
  const book = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(book, sheet, 'Sheet1');
  XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet([['Other sheet']]), 'Sheet2');
  return XLSX.write(book, { type: 'array', bookType: 'xlsx' }) as Uint8Array;
}

describe('parseXlsxPreview', () => {
  it.each([0, 10, 100])('previews up to %i rows from the first sheet', async (maxRows) => {
    const rows = [
      headers,
      ...Array.from({ length: 50 }, (_, i) => [
        i + 1,
        delimitedFields[i % delimitedFields.length].value,
        'Ada',
      ]),
    ];
    expect(await parseXlsxPreview(xlsxBuffer(rows), { maxRows })).toEqual(
      expectedHeaderPreview(
        rows.map((row) => row.map(String)),
        maxRows
      )
    );
  });

  it('fails gracefully on non-workbook bytes (does not throw)', async () => {
    const r = await parseXlsxPreview(new Uint8Array([1, 2, 3, 4]), { maxRows: 100 });
    expect(r.ok).toBe(false);
  });
});
