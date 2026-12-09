import { open, readFile } from 'node:fs/promises';
import { parentPort } from 'node:worker_threads';
import {
  TabularByteIndexer,
  TabularStreamSearcher,
  type SparseCheckpointSnapshot,
  type StreamTabularDelimiter,
} from '../shared/tabular-stream-scanner';

export type TabularFileWorkerRequest =
  | {
      readonly kind: 'index-delimited';
      readonly path: string;
      readonly delimiter: StreamTabularDelimiter;
      readonly initialStride: number;
      readonly maxCheckpoints: number;
    }
  | {
      readonly kind: 'search-delimited';
      readonly path: string;
      readonly delimiter: StreamTabularDelimiter;
      readonly query: string;
      readonly skipFirstRow: boolean;
      readonly maxMatches: number;
    }
  | {
      readonly kind: 'parse-workbook';
      readonly path: string;
    };

export type TabularFileWorkerResponse =
  | {
      readonly kind: 'index-progress';
      readonly totalSourceRows: number;
      readonly totalColumns: number;
      readonly bytesIndexed: number;
      readonly checkpointSnapshot: SparseCheckpointSnapshot;
    }
  | {
      readonly kind: 'index-done';
      readonly totalSourceRows: number;
      readonly totalColumns: number;
      readonly bytesIndexed: number;
      readonly checkpointSnapshot: SparseCheckpointSnapshot;
    }
  | {
      readonly kind: 'index-error';
      readonly error: string;
      readonly bytesIndexed: number;
      readonly totalSourceRows: number;
      readonly totalColumns: number;
      readonly checkpointSnapshot?: SparseCheckpointSnapshot;
    }
  | {
      readonly kind: 'search-progress';
      readonly matches: readonly number[];
      readonly bytesScanned: number;
      readonly totalMatchesCapped: boolean;
    }
  | {
      readonly kind: 'search-done';
      readonly matches: readonly number[];
      readonly bytesScanned: number;
      readonly totalMatchesCapped: boolean;
    }
  | {
      readonly kind: 'search-error';
      readonly error: string;
      readonly matches: readonly number[];
      readonly bytesScanned: number;
      readonly totalMatchesCapped: boolean;
    }
  | {
      readonly kind: 'workbook-done';
      readonly csvBytes: Uint8Array;
    }
  | {
      readonly kind: 'workbook-error';
      readonly error: string;
      readonly passwordProtected?: true;
    };

const STREAM_CHUNK_BYTES = 1024 * 1024;
const PROGRESS_INTERVAL_MS = 150;
const SEARCH_MATCH_BATCH_SIZE = 4096;

const workerPort = parentPort;
if (!workerPort) throw new Error('Tabular file worker started without a parent port.');
const port: NonNullable<typeof parentPort> = workerPort;

port.once('message', (request: TabularFileWorkerRequest) => {
  void handleWorkerRequest(request).catch((err: unknown) => {
    const detail = err instanceof Error ? err.message : String(err);
    if (request.kind === 'index-delimited') {
      port.postMessage({
        kind: 'index-error',
        error: detail,
        bytesIndexed: 0,
        totalSourceRows: 0,
        totalColumns: 0,
      } satisfies TabularFileWorkerResponse);
      return;
    }
    if (request.kind === 'search-delimited') {
      port.postMessage({
        kind: 'search-error',
        error: detail,
        matches: [],
        bytesScanned: 0,
        totalMatchesCapped: false,
      } satisfies TabularFileWorkerResponse);
      return;
    }
    port.postMessage({
      kind: 'workbook-error',
      error: detail,
    } satisfies TabularFileWorkerResponse);
  });
});

async function handleWorkerRequest(request: TabularFileWorkerRequest): Promise<void> {
  if (request.kind === 'index-delimited') {
    await runIndexDelimited(request);
    return;
  }
  if (request.kind === 'search-delimited') {
    await runSearchDelimited(request);
    return;
  }
  await runParseWorkbook(request);
}

async function runIndexDelimited(
  request: Extract<TabularFileWorkerRequest, { kind: 'index-delimited' }>
): Promise<void> {
  const handle = await open(request.path, 'r');
  const indexer = new TabularByteIndexer(request.delimiter, {
    initialStride: request.initialStride,
    maxCheckpoints: request.maxCheckpoints,
  });
  let bytesIndexed = 0;
  let lastEmitAt = Date.now();
  const buffer = Buffer.allocUnsafe(STREAM_CHUNK_BYTES);

  try {
    for (;;) {
      const { bytesRead } = await handle.read(buffer, 0, buffer.byteLength, bytesIndexed);
      if (bytesRead === 0) break;
      const step = indexer.push(buffer.subarray(0, bytesRead));
      bytesIndexed += bytesRead;
      if (!step.ok) {
        const snapshot = indexer.index.snapshot();
        port.postMessage(
          {
            kind: 'index-error',
            error: step.error,
            bytesIndexed,
            totalSourceRows: indexer.rowsIndexed,
            totalColumns: indexer.columnsFound,
            checkpointSnapshot: snapshot,
          } satisfies TabularFileWorkerResponse,
          [snapshot.checkpoints.buffer]
        );
        return;
      }
      const now = Date.now();
      if (now - lastEmitAt >= PROGRESS_INTERVAL_MS) {
        lastEmitAt = now;
        const snapshot = indexer.index.snapshot();
        port.postMessage(
          {
            kind: 'index-progress',
            totalSourceRows: indexer.rowsIndexed,
            totalColumns: indexer.columnsFound,
            bytesIndexed,
            checkpointSnapshot: snapshot,
          } satisfies TabularFileWorkerResponse,
          [snapshot.checkpoints.buffer]
        );
      }
    }

    const finished = indexer.finish();
    const snapshot = indexer.index.snapshot();
    if (!finished.ok) {
      port.postMessage(
        {
          kind: 'index-error',
          error: finished.error,
          bytesIndexed,
          totalSourceRows: indexer.rowsIndexed,
          totalColumns: indexer.columnsFound,
          checkpointSnapshot: snapshot,
        } satisfies TabularFileWorkerResponse,
        [snapshot.checkpoints.buffer]
      );
      return;
    }

    port.postMessage(
      {
        kind: 'index-done',
        totalSourceRows: indexer.rowsIndexed,
        totalColumns: indexer.columnsFound,
        bytesIndexed,
        checkpointSnapshot: snapshot,
      } satisfies TabularFileWorkerResponse,
      [snapshot.checkpoints.buffer]
    );
  } finally {
    await handle.close().catch(() => undefined);
  }
}

async function runSearchDelimited(
  request: Extract<TabularFileWorkerRequest, { kind: 'search-delimited' }>
): Promise<void> {
  const handle = await open(request.path, 'r');
  let bytesScanned = 0;
  let totalMatches = 0;
  let totalMatchesCapped = false;
  let batch: number[] = [];
  let lastEmitAt = Date.now();

  const flushBatch = (): void => {
    lastEmitAt = Date.now();
    const payload = batch;
    batch = [];
    port.postMessage({
      kind: 'search-progress',
      matches: payload,
      bytesScanned,
      totalMatchesCapped,
    } satisfies TabularFileWorkerResponse);
  };

  const searcher = new TabularStreamSearcher({
    delimiter: request.delimiter,
    query: request.query,
    skipFirstRow: request.skipFirstRow,
    onMatch: (sourceRow) => {
      if (totalMatches >= request.maxMatches) {
        totalMatchesCapped = true;
        return false;
      }
      totalMatches += 1;
      batch.push(sourceRow);
      if (batch.length >= SEARCH_MATCH_BATCH_SIZE) {
        flushBatch();
      }
      return true;
    },
  });

  const buffer = Buffer.allocUnsafe(STREAM_CHUNK_BYTES);
  let stoppedEarly = false;

  try {
    for (;;) {
      const { bytesRead } = await handle.read(buffer, 0, buffer.byteLength, bytesScanned);
      if (bytesRead === 0) break;
      const step = searcher.push(buffer.subarray(0, bytesRead));
      bytesScanned += bytesRead;
      if (!step.ok) {
        port.postMessage({
          kind: 'search-error',
          error: step.error,
          matches: batch,
          bytesScanned,
          totalMatchesCapped,
        } satisfies TabularFileWorkerResponse);
        return;
      }
      if (step.continueScanning === false) {
        stoppedEarly = true;
        break;
      }
      if (Date.now() - lastEmitAt >= PROGRESS_INTERVAL_MS) {
        flushBatch();
      }
    }

    if (!stoppedEarly) {
      const finished = searcher.finish();
      if (!finished.ok) {
        port.postMessage({
          kind: 'search-error',
          error: finished.error,
          matches: batch,
          bytesScanned,
          totalMatchesCapped,
        } satisfies TabularFileWorkerResponse);
        return;
      }
    }

    port.postMessage({
      kind: 'search-done',
      matches: batch,
      bytesScanned,
      totalMatchesCapped,
    } satisfies TabularFileWorkerResponse);
  } finally {
    await handle.close().catch(() => undefined);
  }
}

async function runParseWorkbook(
  request: Extract<TabularFileWorkerRequest, { kind: 'parse-workbook' }>
): Promise<void> {
  try {
    const [bytes, XLSX] = await Promise.all([readFile(request.path), import('xlsx')]);
    const workbook = XLSX.read(bytes, { type: 'array' });
    const sheetName = workbook.SheetNames[0];
    if (!sheetName || !workbook.Sheets[sheetName]) {
      port.postMessage({
        kind: 'workbook-error',
        error: 'The spreadsheet has no sheets.',
      } satisfies TabularFileWorkerResponse);
      return;
    }
    const csv = XLSX.utils.sheet_to_csv(workbook.Sheets[sheetName]);
    const csvBytes = new TextEncoder().encode(csv);
    port.postMessage(
      {
        kind: 'workbook-done',
        csvBytes,
      } satisfies TabularFileWorkerResponse,
      [csvBytes.buffer]
    );
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    const passwordProtected =
      detail === 'File is password-protected' || detail.startsWith('File is password-protected:');
    port.postMessage({
      kind: 'workbook-error',
      error: `Could not read the spreadsheet: ${detail}`,
      ...(passwordProtected ? { passwordProtected: true as const } : {}),
    } satisfies TabularFileWorkerResponse);
  }
}
