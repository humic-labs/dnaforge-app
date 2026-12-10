import { parseTabularPreview, type TabularPreview, type TabularParseFailure } from './tabular-file';

type WorkbookBytes = ArrayBuffer | Uint8Array;

export async function readWorkbookCsv(
  data: WorkbookBytes | Promise<WorkbookBytes>,
  missingSheetData: 'empty' | 'error'
): Promise<{ csv: string } | { error: string; passwordProtected?: true }> {
  try {
    const [bytes, XLSX] = await Promise.all([data, import('xlsx')]);
    const workbook = XLSX.read(bytes, { type: 'array' });
    const name = workbook.SheetNames[0];
    if (!name || (missingSheetData === 'error' && !workbook.Sheets[name])) {
      return { error: 'The spreadsheet has no sheets.' };
    }
    return { csv: XLSX.utils.sheet_to_csv(workbook.Sheets[name]) };
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    const passwordProtected =
      detail === 'File is password-protected' || detail.startsWith('File is password-protected:');
    return {
      error: `Could not read the spreadsheet: ${detail}`,
      ...(passwordProtected ? { passwordProtected: true } : {}),
    };
  }
}

export async function parseXlsxPreview(
  data: WorkbookBytes,
  options: { maxRows: number }
): Promise<TabularPreview | (TabularParseFailure & { passwordProtected?: true })> {
  const sheet = await readWorkbookCsv(data, 'empty');
  return 'csv' in sheet
    ? parseTabularPreview(sheet.csv, { delimiter: ',', maxRows: options.maxRows })
    : { ok: false as const, ...sheet };
}
