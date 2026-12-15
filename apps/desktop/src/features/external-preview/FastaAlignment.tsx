import { useState } from 'react';
import { Button } from '../../components/ui';
import { DocumentInfoRow } from './DocumentInfoRow';
import type { alignFasta } from './align-fasta';

type Rows = Awaited<ReturnType<typeof alignFasta>>;
const WIDTH = 60;

export function FastaAlignment({
  rows,
  preview,
  onBack,
}: {
  rows: Rows;
  preview: boolean;
  onBack(): void;
}) {
  const [copy, setCopy] = useState('Copy aligned FASTA');
  const [start, setStart] = useState(0);
  const length = rows[0].sequence.length;
  const pageSize = WIDTH * Math.max(1, Math.floor(100 / rows.length));
  const end = Math.min(start + pageSize, length);
  const offsets = Array.from(
    { length: Math.ceil((end - start) / WIDTH) },
    (_, i) => start + WIDTH * i
  );

  async function copyAlignment() {
    const text = rows
      .map(
        ({ name, description, sequence }) =>
          `>${name}${description ? ' ' + description : ''}\n${sequence}\n`
      )
      .join('');
    try {
      await navigator.clipboard.writeText(text);
      setCopy('Copied');
    } catch {
      setCopy('Copy failed. Try again');
    }
  }

  return (
    <section
      aria-label="Multiple sequence alignment"
      className="flex h-full min-h-0 flex-col text-sm text-fg"
    >
      <DocumentInfoRow controls={preview ? { action: null, destination: null } : undefined}>
        <Button variant="appbar" onClick={onBack}>
          Back to records
        </Button>
        <h2 className="font-semibold">Alignment</h2>
        <span className="text-xs text-fg-muted">
          {rows.length} sequences · {length.toLocaleString()} columns
        </span>
        <Button variant="appbar" onClick={copyAlignment}>
          {copy}
        </Button>
        {length > pageSize && (
          <>
            <Button disabled={!start} onClick={() => setStart(start - pageSize)}>
              Previous columns
            </Button>
            <Button disabled={end === length} onClick={() => setStart(end)}>
              Next columns
            </Button>
          </>
        )}
      </DocumentInfoRow>
      <div key={start} className="min-h-0 flex-1 overflow-auto px-5 py-4">
        {offsets.map((offset) => (
          <table
            key={offset}
            className="mb-4 font-mono text-xs leading-5"
            aria-label={`Columns ${offset + 1}–${Math.min(offset + WIDTH, length)}`}
          >
            <thead>
              <tr className="text-fg-muted">
                <th scope="col" className="text-left font-normal">
                  Record
                </th>
                <th scope="col" className="whitespace-pre text-left font-normal">
                  {Array.from(
                    { length: Math.ceil(Math.min(WIDTH, length - offset) / 10) },
                    (_, i) => String(offset + 10 * i + 1).padEnd(10)
                  ).join('')}
                </th>
              </tr>
            </thead>
            <tbody>
              {rows.map((row, i) => (
                <tr key={i} className="even:bg-bg-subtle">
                  <th
                    scope="row"
                    className="sticky left-0 max-w-44 truncate bg-bg pr-4 text-left font-medium"
                    title={[row.name, row.description].filter(Boolean).join(' ')}
                  >
                    <span className="text-fg-muted">{i + 1}. </span>
                    {row.name}
                  </th>
                  <td className="whitespace-pre">{row.sequence.slice(offset, offset + WIDTH)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        ))}
      </div>
    </section>
  );
}
