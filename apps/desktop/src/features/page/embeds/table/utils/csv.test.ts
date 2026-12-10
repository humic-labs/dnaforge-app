// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach } from 'vitest';
import {
  parseCSV,
  cellsToCSV,
  csvToCells,
  isCSVLike,
  downloadCSV,
  clipboardTextToCells,
} from './csv';
import {
  delimitedFields,
  delimitedTables,
  tableRows,
} from '../../../../../test/fixtures/delimited-text';
import type { Cell } from '../types';

function textCells(rows: string[][]): Cell[][] {
  return rows.map((row) => row.map((value) => ({ type: 'text', value })));
}

describe('parseCSV', () => {
  it.each(delimitedFields.filter(({ csv }) => csv.startsWith('"')))(
    'decodes $csv without an explicit delimiter',
    ({ csv, value }) => {
      expect(parseCSV(csv)).toEqual([[value]]);
    }
  );

  it.each(delimitedTables)('decodes the complete $format field examples', ({ text, delimiter }) => {
    expect(parseCSV(text, { delimiter })).toEqual(tableRows);
  });

  it.each([
    [
      'a,b,c\n1,2,3',
      [
        ['a', 'b', 'c'],
        ['1', '2', '3'],
      ],
    ],
    [
      'a\tb\tc\n1\t2\t3',
      [
        ['a', 'b', 'c'],
        ['1', '2', '3'],
      ],
    ],
    [
      'a,b\r\n1,2',
      [
        ['a', 'b'],
        ['1', '2'],
      ],
    ],
    [
      'a,b\n\n1,2\n  \n3,4',
      [
        ['a', 'b'],
        ['1', '2'],
        ['3', '4'],
      ],
    ],
    ['a,b\rc,d', [['a', 'bc', 'd']]],
    ['', []],
    ['hello', [['hello']]],
  ] as const)('recognizes delimiters and line endings in %j', (text, expected) => {
    expect(parseCSV(text)).toEqual(expected);
  });
});

describe('cellsToCSV', () => {
  it.each(delimitedFields)('writes the exact field spelling for $value', ({ value, csv }) => {
    expect(cellsToCSV(textCells([[value]]))).toBe(csv);
  });

  it('writes multiple rows and columns', () => {
    expect(cellsToCSV(textCells(tableRows))).toBe(delimitedTables[0].text);
  });

  it.each([
    [{ value: '=SUM(A1:A2)', type: 'formula', computed: 42 }, '42'],
    [{ value: '=SUM(A1:A2)', type: 'formula' }, '=SUM(A1:A2)'],
  ] as const)('writes the displayed value of %j', (cell, expected) => {
    expect(cellsToCSV([[cell]])).toBe(expected);
  });
});

describe('csvToCells', () => {
  it('creates text cells without changing values', () => {
    expect(csvToCells(tableRows)).toEqual(textCells(tableRows));
  });

  it('pads short rows without adding a row to empty input', () => {
    expect(csvToCells([['a', 'b', 'c'], ['1']])).toEqual(
      textCells([
        ['a', 'b', 'c'],
        ['1', '', ''],
      ])
    );
    expect(csvToCells([])).toEqual([]);
  });
});

it('recognizes and converts a tall clipboard table', () => {
  const text = '1,2\n'.repeat(180_000);
  expect(isCSVLike(text)).toBe(true);
  expect(clipboardTextToCells(text)).toHaveLength(180_000);
});

describe('isCSVLike', () => {
  it.each([
    ['a,b,c\n1,2,3', true],
    ['a\tb\tc\n1\t2\t3', true],
    ['hello world\nfoo bar', false],
    ['', false],
    ['hello world', false],
    ['a,b,c\n1,2,3\n4,5,6\n7,8,9\n10,11', true],
    ['a,b,c\n1,2\n4\n7\n10,11,12,13', true],
    ['a,b,c\r\n1,2,3', true],
  ] as const)('classifies %j as %s', (input, expected) => {
    expect(isCSVLike(input)).toBe(expected);
  });
});

describe('downloadCSV', () => {
  let originalCreateObjectURL: typeof URL.createObjectURL;
  let originalRevokeObjectURL: typeof URL.revokeObjectURL;

  beforeEach(() => {
    originalCreateObjectURL = URL.createObjectURL;
    originalRevokeObjectURL = URL.revokeObjectURL;
    URL.createObjectURL = vi.fn().mockReturnValue('blob:test-url');
    URL.revokeObjectURL = vi.fn();
  });

  const cleanup = () => {
    URL.createObjectURL = originalCreateObjectURL;
    URL.revokeObjectURL = originalRevokeObjectURL;
    vi.restoreAllMocks();
  };

  it('creates and clicks download link', () => {
    const appendChildSpy = vi
      .spyOn(document.body, 'appendChild')
      .mockImplementation((node) => node);
    const removeChildSpy = vi
      .spyOn(document.body, 'removeChild')
      .mockImplementation((node) => node);

    const cells: Cell[][] = [
      [
        { value: 'a', type: 'text' },
        { value: 'b', type: 'text' },
      ],
    ];

    downloadCSV(cells, 'test.csv');

    expect(URL.createObjectURL).toHaveBeenCalled();
    expect(appendChildSpy).toHaveBeenCalled();
    expect(removeChildSpy).toHaveBeenCalled();
    expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:test-url');
    cleanup();
  });

  it('uses default filename', () => {
    let capturedLink: HTMLAnchorElement | null = null;
    vi.spyOn(document.body, 'appendChild').mockImplementation((node) => {
      capturedLink = node as HTMLAnchorElement;
      return node;
    });
    vi.spyOn(document.body, 'removeChild').mockImplementation((node) => node);

    const cells: Cell[][] = [[{ value: 'a', type: 'text' }]];
    downloadCSV(cells);

    expect(capturedLink!.download).toBe('table.csv');
    cleanup();
  });
});

describe('clipboard block parsing options', () => {
  it('keeps literal commas and interior empty rows in an explicitly tab-delimited block', () => {
    expect(parseCSV('a,b\tc\n\t\nz\tw\n', { delimiter: '\t', preserveEmptyRows: true })).toEqual([
      ['a,b', 'c'],
      ['', ''],
      ['z', 'w'],
    ]);
  });
  it('retains quoted field semantics when the delimiter is explicit', () => {
    expect(parseCSV('"a\tb",c\n"d,e",f', { delimiter: ',', preserveEmptyRows: true })).toEqual([
      ['a\tb', 'c'],
      ['d,e', 'f'],
    ]);
  });
});

it('preserves quotes inside an unquoted TSV formula and still decodes quoted CSV fields', () => {
  expect(parseCSV('=CONCAT("B1",B1)\t=SUM(B1:B2)', { delimiter: '\t' })).toEqual([
    ['=CONCAT("B1",B1)', '=SUM(B1:B2)'],
  ]);
  expect(parseCSV('"=CONCAT(""B1"",B1)","a,b"', { delimiter: ',' })).toEqual([
    ['=CONCAT("B1",B1)', 'a,b'],
  ]);
  expect(parseCSV('literal"quote\t"line1\nline2"', { delimiter: '\t' })).toEqual([
    ['literal"quote', 'line1\nline2'],
  ]);
});

it('detects real TSV after an interior literal quote without misclassifying quoted CSV tabs', () => {
  expect(
    clipboardTextToCells('literal"quote\t2').map((row) => row.map((cell) => cell.value))
  ).toEqual([['literal"quote', '2']]);
  expect(
    clipboardTextToCells('=CONCAT("B1",B1)\t=SUM(B1:B2)').map((row) =>
      row.map((cell) => cell.value)
    )
  ).toEqual([['=CONCAT("B1",B1)', '=SUM(B1:B2)']]);
  expect(
    clipboardTextToCells('"a\tb",c\n"d,e",f').map((row) => row.map((cell) => cell.value))
  ).toEqual([
    ['a\tb', 'c'],
    ['d,e', 'f'],
  ]);
});
