export const delimitedFields = [
  { value: 'plain', csv: 'plain', tsv: 'plain' },
  { value: 'alpha, beta', csv: '"alpha, beta"', tsv: 'alpha, beta' },
  { value: 'tab\tinside', csv: 'tab\tinside', tsv: '"tab\tinside"' },
  { value: 'say "hello"', csv: '"say ""hello"""', tsv: '"say ""hello"""' },
  { value: 'line1\nline2', csv: '"line1\nline2"', tsv: '"line1\nline2"' },
];

export const headers = ['id', 'note', 'owner'];
export const tableRows = [
  headers,
  ...delimitedFields.map(({ value }, i) => [String(i + 1), value, 'Ada']),
];

export const delimitedTables = (
  [
    ['csv', ','],
    ['tsv', '\t'],
  ] as const
).map(([format, delimiter]) => ({
  format,
  delimiter,
  text: [
    headers.join(delimiter),
    ...delimitedFields.map((field, i) => [i + 1, field[format], 'Ada'].join(delimiter)),
  ].join('\n'),
}));

export function expectedHeaderPreview(rows: string[][], maxRows: number) {
  const [head, ...data] = rows;
  const visible = data.slice(0, maxRows);
  return {
    ok: true,
    headers: head,
    rows: visible,
    sourceRows: [head, ...visible],
    totalRows: data.length,
    totalSourceRows: rows.length,
    totalColumns: head.length,
    truncated: data.length > maxRows,
    hasHeader: true,
  };
}
