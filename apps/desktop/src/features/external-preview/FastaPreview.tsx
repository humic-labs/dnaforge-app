import type { SourceDocumentPresentationData } from '../../shared/source-document-package';
import { useEffect, useMemo, useRef, useState } from 'react';
import { parseFasta, type ParsedFastaSequence } from '@waypoint/plasmid-viewer/parsers';
import { classifyMoleculeType, PARSER_DISPATCH_LIMITS } from '@waypoint/sequence-utils';
import { toUserMessage } from '@waypoint/user-messages';
import { Button, Select, UI_FIELD_CLASS } from '../../components/ui';
import { handlerFamily } from '../../shared/file-associations';
import { alignFasta } from './align-fasta';
import { FastaAlignment } from './FastaAlignment';
import { DocumentInfoRow } from './DocumentInfoRow';
import { usePreviewSource, useDisplayedSnapshot, type PreviewProps } from './use-preview-source';

const FASTA_FILES = handlerFamily('fasta')
  .extensions.map((ext) => '.' + ext)
  .join(',');
type Alignment =
  | { status: 'running' }
  | { status: 'failed'; reason: string }
  | { status: 'ready'; rows: Awaited<ReturnType<typeof alignFasta>> };

const SYMBOLS_PER_PAGE = 4000;
const RECORDS_PER_PAGE = 250;
const alphabetLabel = {
  dna: 'DNA-like',
  rna: 'RNA-like',
  protein: 'Protein-like',
  ambiguous: 'Ambiguous alphabet',
} as const;

function FastaRecords({
  records,
  controls,
  recordIndex,
  onRecordChange,
}: {
  records: ParsedFastaSequence[];
  controls?: PreviewProps['controls'];
  recordIndex?: number;
  onRecordChange?: (index: number) => void;
}) {
  const [localOrdinal, setOrdinal] = useState(0);
  const ordinal = Math.min(records.length - 1, Math.max(0, recordIndex ?? localOrdinal));
  const [page, setPage] = useState(0);
  const [alignment, setAlignment] = useState<Alignment | null>(null);
  const picker = useRef<HTMLInputElement>(null);
  const request = useRef<AbortController | null>(null);
  useEffect(() => () => request.current?.abort(), []);
  async function align(files: File[]) {
    const controller = new AbortController();
    request.current = controller;
    setAlignment({ status: 'running' });
    try {
      const rows = await alignFasta(records, files, controller.signal);
      if (!controller.signal.aborted) setAlignment({ status: 'ready', rows });
    } catch (error) {
      if (!controller.signal.aborted)
        setAlignment({
          status: 'failed',
          reason: toUserMessage(error, 'alignment.fastaInvalid'),
        });
    }
  }

  const record = records[ordinal];
  const recordGroup = Math.floor(ordinal / RECORDS_PER_PAGE) * RECORDS_PER_PAGE;
  const options = useMemo(
    () =>
      records.slice(recordGroup, recordGroup + RECORDS_PER_PAGE).map((entry, index) => ({
        value: String(recordGroup + index),
        label: `${recordGroup + index + 1}. ${entry.name}`,
      })),
    [recordGroup, records]
  );
  const alphabet = useMemo(
    () => alphabetLabel[classifyMoleculeType(record.sequence).kind],
    [record]
  );
  const selectRecord = (index: number) => {
    setOrdinal(index);
    onRecordChange?.(index);
    setPage(0);
  };
  if (alignment?.status === 'ready')
    return (
      <FastaAlignment
        rows={alignment.rows}
        preview={!!controls}
        onBack={() => setAlignment(null)}
      />
    );
  const start = page * SYMBOLS_PER_PAGE;
  const end = Math.min(start + SYMBOLS_PER_PAGE, record.length);
  return (
    <section aria-label="FASTA sequences" className="flex h-full min-h-0 flex-col text-sm text-fg">
      <DocumentInfoRow controls={controls}>
        <span className="text-fg-muted">
          {records.length.toLocaleString()} {records.length === 1 ? 'record' : 'records'}
        </span>
        {records.length > RECORDS_PER_PAGE && (
          <Button
            disabled={recordGroup === 0}
            onClick={() => selectRecord(recordGroup - RECORDS_PER_PAGE)}
          >
            Previous records
          </Button>
        )}
        {records.length > 1 && (
          <Select
            containerClassName="min-w-0 max-w-full sm:max-w-56"
            ariaLabel="FASTA record"
            value={String(ordinal)}
            options={options}
            onValueChange={(value) => selectRecord(Number(value))}
          />
        )}
        {records.length > RECORDS_PER_PAGE && (
          <Button
            disabled={recordGroup + RECORDS_PER_PAGE >= records.length}
            onClick={() => selectRecord(recordGroup + RECORDS_PER_PAGE)}
          >
            Next records
          </Button>
        )}
        <input
          ref={picker}
          type="file"
          className={UI_FIELD_CLASS}
          multiple
          hidden
          accept={FASTA_FILES}
          onChange={(event) => {
            const files = Array.from(event.currentTarget.files ?? []);
            event.currentTarget.value = '';
            if (files.length) void align(files);
          }}
        />
        {alignment?.status === 'running' ? (
          <>
            <span role="status">Aligning…</span>
            <Button
              variant="appbar"
              onClick={() => {
                request.current?.abort();
                setAlignment(null);
              }}
            >
              Cancel
            </Button>
          </>
        ) : (
          <Button
            variant="appbar"
            onClick={() => (records.length > 1 ? void align([]) : picker.current?.click())}
          >
            {records.length > 1 ? 'Align all' : 'Align with files…'}
          </Button>
        )}
      </DocumentInfoRow>
      {alignment?.status === 'failed' && (
        <p role="alert" className="px-5 pt-4 text-sm text-warning">
          {alignment.reason}
        </p>
      )}
      <div className="min-h-0 flex-1 overflow-auto px-5 py-4">
        <h2 className="break-words font-semibold">{record.name}</h2>
        {record.description && (
          <p className="mt-1 whitespace-pre-wrap break-words text-fg">{record.description}</p>
        )}
        <p className="my-3 text-fg-muted">
          {alphabet} · {record.length.toLocaleString()} symbols
        </p>
        <pre
          aria-label="Sequence"
          className="whitespace-pre-wrap break-all rounded border border-border bg-bg-subtle p-3 font-mono leading-6"
        >
          {record.sequence.slice(start, end)}
        </pre>
        {record.length > SYMBOLS_PER_PAGE && (
          <div className="mt-3 flex items-center gap-2">
            <Button disabled={page === 0} onClick={() => setPage(page - 1)}>
              Previous positions
            </Button>
            <span>
              {(start + 1).toLocaleString()}–{end.toLocaleString()} of{' '}
              {record.length.toLocaleString()}
            </span>
            <Button disabled={end === record.length} onClick={() => setPage(page + 1)}>
              Next positions
            </Button>
          </div>
        )}
      </div>
    </section>
  );
}

function decodeFasta(bytes: Uint8Array) {
  return parseFasta(new TextDecoder('utf-8', { fatal: true }).decode(bytes), { complete: true });
}

function packageFasta(data: SourceDocumentPresentationData) {
  if (data.familyId !== 'fasta' || data.records.length === 0)
    throw new Error('The saved collection has no FASTA records.');
  return [...data.records];
}

export function FastaPreview({
  path,
  onSnapshot,
  controls,
  readPackage,
  recordIndex,
  onRecordChange,
}: PreviewProps) {
  const state = usePreviewSource(
    path,
    PARSER_DISPATCH_LIMITS.fastaIndexedBytes,
    decodeFasta,
    packageFasta,
    readPackage
  );
  useDisplayedSnapshot(onSnapshot, state?.status === 'loaded' ? state.sha256 : null);
  if (state?.status !== 'loaded')
    return (
      <DocumentInfoRow controls={controls}>
        <span role={state ? 'alert' : 'status'}>{state ? state.message : 'Reading FASTA…'}</span>
      </DocumentInfoRow>
    );
  return (
    <FastaRecords
      key={`${path}:${state.sha256}`}
      records={state.document}
      controls={controls}
      recordIndex={recordIndex}
      onRecordChange={onRecordChange}
    />
  );
}
