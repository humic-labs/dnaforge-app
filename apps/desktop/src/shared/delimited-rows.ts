export function parseDelimitedRows(
  text: string,
  delimiter: ',' | '\t',
  options: { skipEmptyLines?: boolean } = {}
): { ok: true; rows: string[][] } | { ok: false; error: string } {
  const rows: string[][] = [];
  const error = readDelimitedRecords(text, delimiter, (row, hasInput) => {
    if (hasInput || !options.skipEmptyLines) rows.push(row);
  });
  return error ? { ok: false, error } : { ok: true, rows };
}

export function readDelimitedRecords(
  text: string,
  delimiter: string,
  accept: (row: string[], hasInput: boolean, terminated: boolean) => void,
  maxColumns = Infinity
): string | null {
  let row: string[] = [];
  let field = '';
  let state: 'plain' | 'quoted' | 'closed' = 'plain';
  let hasInput = false;

  for (let i = 0; i <= text.length; i++) {
    const char = text[i];
    if (state === 'quoted') {
      if (char === undefined) return 'Unterminated quoted field.';
      if (char !== '"') field += char;
      else if (text[i + 1] === '"') {
        field += '"';
        i++;
      } else state = 'closed';
      continue;
    }

    if (char === delimiter || char === '\r' || char === '\n' || char === undefined) {
      if (row.length >= maxColumns) return 'Too many columns.';
      row.push(field);
      field = '';
      state = 'plain';
      if (char !== undefined && char === delimiter) {
        hasInput ||= char !== '\n' && char !== '\r';
        continue;
      }
      if (char !== undefined) accept(row, hasInput, true);
      else if (hasInput || row.length > 1) accept(row, true, false);
      if (char === '\r' && text[i + 1] === '\n') i++;
      row = [];
      hasInput = false;
      continue;
    }

    hasInput = true;
    if (state === 'closed') return 'Unexpected text after closing quote.';
    if (char !== '"') field += char;
    else if (field.length) return 'Unexpected quote in an unquoted field.';
    else state = 'quoted';
  }

  return null;
}
