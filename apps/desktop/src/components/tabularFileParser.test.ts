// @vitest-environment node

import { describe, it, expect } from 'vitest';
import { delimitedTables, expectedHeaderPreview, tableRows } from '../test/fixtures/delimited-text';
import { parseTabularPreview, serializeDelimitedRows } from '../shared/tabular-file';

describe.each(delimitedTables)('$format text', ({ delimiter, text }) => {
  it.each([0, 2, 100])('previews up to %i rows and counts the complete file', (maxRows) => {
    expect(parseTabularPreview(text + '\n', { delimiter, maxRows })).toEqual(
      expectedHeaderPreview(tableRows, maxRows)
    );
  });

  it('quotes exactly the fields required by its delimiter', () => {
    expect(serializeDelimitedRows(tableRows, delimiter)).toBe(text);
  });
});

it('reports unclosed quotes instead of rendering a misleading table', () => {
  expect(
    parseTabularPreview('sample,notes\nA1,"unterminated\n', { delimiter: ',', maxRows: 100 })
  ).toEqual({ ok: false, error: expect.stringMatching(/unterminated quoted field/i) });
});

it('drops an incomplete trailing row from sliced oversized input', () => {
  const parsed = parseTabularPreview('id\tvalue\n1\talpha\n2\tbeta\n3\tpart', {
    delimiter: '\t',
    maxRows: 100,
    inputTruncated: true,
  });
  expect(parsed).toEqual({
    ...expectedHeaderPreview(
      [
        ['id', 'value'],
        ['1', 'alpha'],
        ['2', 'beta'],
      ],
      100
    ),
    truncated: true,
  });
});
