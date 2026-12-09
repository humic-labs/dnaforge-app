import { randomUUID } from 'node:crypto';
import { open, readFile, stat, type FileHandle } from 'node:fs/promises';
import { isAbsolute } from 'node:path';
import type { Worker } from 'node:worker_threads';
import type {
  TabularFileCancelSearchRequest,
  TabularFileFormat,
  TabularFileOpenRequest,
  TabularFileOpenResponse,
  TabularFileReadRowsRequest,
  TabularFileReadRowsResponse,
  TabularFileRowSlice,
  TabularFileSearchRequest,
  TabularFileSearchResponse,
  TabularFileSessionUpdateEvent,
} from '../shared/ipc/tabular-files.contract';
import { HARD_CAP_BYTES, formatFileSize } from '../shared/oversized-guard';
import {
  DEFAULT_MAX_CHECKPOINTS,
  INITIAL_CHECKPOINT_STRIDE,
  SparseRowCheckpointIndex,
  TabularByteIndexer,
  TabularRowDecoder,
  TabularStreamSearcher,
  inferStreamHeaderRow,
  padRowCells,
  type SparseCheckpointSnapshot,
  type StreamTabularDelimiter,
} from '../shared/tabular-stream-scanner';
import { assertSafePath } from './ipc/path-allowlist';
import type {
  TabularFileWorkerRequest,
  TabularFileWorkerResponse,
} from './tabular-file-worker-entry';

const INITIAL_PROBE_BYTES = 256 * 1024;
const MAX_PROBE_BYTES = 4 * 1024 * 1024;
const STREAM_CHUNK_BYTES = 1024 * 1024;
const READ_CHUNK_BYTES = 64 * 1024;
const PROGRESS_INTERVAL_MS = 150;
const WORKER_QUICK_SEARCH_WAIT_MS = 50;
const DEFAULT_INITIAL_PAGE_SIZE = 256;
const MAX_INITIAL_PAGE_SIZE = 500;
const MAX_READ_ROWS_COUNT = 1000;
const MAX_SEARCH_MATCHES = 2_000_000;
const DEFAULT_MAX_SESSIONS_PER_OWNER = 64;
const MAX_BATCH_ROW_SPAN = 1024;

export type TabularFileUpdateListener = (event: TabularFileSessionUpdateEvent) => void;

export interface TabularFileSessionRegistryOptions {
  readonly resolveSafePath?: (filePath: string) => Promise<string>;
  readonly maxSessionsPerOwner?: number;
  readonly createSessionId?: () => string;
}

interface ActiveSearchState {
  readonly searchId: string;
  readonly query: string;
  readonly skipFirstRow: boolean;
  readonly matches: number[];
  totalMatchesCapped: boolean;
  bytesScanned: number;
  complete: boolean;
  cancelled: boolean;
  worker: Worker | null;
  onCancel: (() => void) | null;
}

interface TabularFileSessionEntry {
  readonly sessionId: string;
  readonly ownerId: number;
  readonly path: string;
  readonly format: TabularFileFormat;
  readonly delimiter: StreamTabularDelimiter;
  readonly sizeBytes: number;
  readonly index: SparseRowCheckpointIndex;
  readonly handle: FileHandle | null;
  readonly csvBytes: Uint8Array | null;
  totalSourceRows: number;
  totalColumns: number;
  bytesIndexed: number;
  indexingComplete: boolean;
  indexError: string | undefined;
  indexWorker: Worker | null;
  activeSearch: ActiveSearchState | null;
  activeReads: number;
  drainResolvers: Array<() => void>;
  closed: boolean;
}

type WorkbookParseResult =
  | { readonly ok: true; readonly csvBytes: Uint8Array }
  | { readonly ok: false; readonly error: string; readonly passwordProtected?: true };

function isElectronMainProcess(): boolean {
  return process.type === 'browser';
}

function clampInteger(
  value: number | undefined,
  min: number,
  max: number,
  fallback: number
): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback;
  return Math.max(min, Math.min(max, Math.floor(value)));
}

function isSupportedFormat(value: unknown): value is TabularFileFormat {
  return value === 'csv' || value === 'tsv' || value === 'workbook';
}

function yieldImmediate(): Promise<void> {
  return new Promise((resolve) => setImmediate(resolve));
}

function errorMessageOf(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

async function createTabularFileWorker(): Promise<Worker> {
  const module = await import('./tabular-file-worker-entry?nodeWorker');
  return module.default({});
}

async function parseWorkbookOnCurrentThread(filePath: string): Promise<WorkbookParseResult> {
  try {
    const [bytes, XLSX] = await Promise.all([readFile(filePath), import('xlsx')]);
    const workbook = XLSX.read(bytes, { type: 'array' });
    const sheetName = workbook.SheetNames[0];
    if (!sheetName || !workbook.Sheets[sheetName]) {
      return { ok: false, error: 'The spreadsheet has no sheets.' };
    }
    const csv = XLSX.utils.sheet_to_csv(workbook.Sheets[sheetName]);
    return { ok: true, csvBytes: new TextEncoder().encode(csv) };
  } catch (err) {
    const detail = errorMessageOf(err);
    const passwordProtected =
      detail === 'File is password-protected' || detail.startsWith('File is password-protected:');
    return {
      ok: false,
      error: `Could not read the spreadsheet: ${detail}`,
      ...(passwordProtected ? { passwordProtected: true as const } : {}),
    };
  }
}

async function parseWorkbookInWorker(filePath: string): Promise<WorkbookParseResult> {
  const worker = await createTabularFileWorker();
  return new Promise<WorkbookParseResult>((resolve) => {
    let settled = false;
    const finish = (result: WorkbookParseResult): void => {
      if (settled) return;
      settled = true;
      worker.removeListener('message', onMessage);
      worker.removeListener('error', onError);
      worker.removeListener('exit', onExit);
      void worker.terminate().catch(() => undefined);
      resolve(result);
    };
    const onMessage = (msg: TabularFileWorkerResponse): void => {
      if (msg.kind === 'workbook-done') {
        finish({ ok: true, csvBytes: msg.csvBytes });
        return;
      }
      if (msg.kind === 'workbook-error') {
        finish({
          ok: false,
          error: msg.error,
          ...(msg.passwordProtected ? { passwordProtected: true as const } : {}),
        });
      }
    };
    const onError = (err: Error): void => {
      finish({ ok: false, error: `Could not read the spreadsheet: ${err.message}` });
    };
    const onExit = (code: number): void => {
      finish({
        ok: false,
        error: `Spreadsheet worker exited unexpectedly (code ${code}).`,
      });
    };
    worker.on('message', onMessage);
    worker.on('error', onError);
    worker.on('exit', onExit);
    worker.postMessage({
      kind: 'parse-workbook',
      path: filePath,
    } satisfies TabularFileWorkerRequest);
  });
}

function appendMatchesBounded(state: ActiveSearchState, incoming: readonly number[]): void {
  for (let i = 0; i < incoming.length; i++) {
    if (state.matches.length >= MAX_SEARCH_MATCHES) {
      state.totalMatchesCapped = true;
      break;
    }
    state.matches.push(incoming[i]);
  }
}

export class TabularFileSessionRegistry {
  private readonly sessions = new Map<string, TabularFileSessionEntry>();
  private readonly resolveSafePath: (filePath: string) => Promise<string>;
  private readonly maxSessionsPerOwner: number;
  private readonly createSessionId: () => string;

  constructor(options: TabularFileSessionRegistryOptions = {}) {
    this.resolveSafePath =
      options.resolveSafePath ??
      ((filePath) =>
        assertSafePath(filePath, {
          requireAbsolute: true,
          errorPrefix: 'tabular-files',
        }));
    this.maxSessionsPerOwner = Math.max(
      1,
      options.maxSessionsPerOwner ?? DEFAULT_MAX_SESSIONS_PER_OWNER
    );
    this.createSessionId = options.createSessionId ?? (() => randomUUID());
  }

  get sessionCount(): number {
    return this.sessions.size;
  }

  async open(
    ownerId: number,
    request: TabularFileOpenRequest,
    onUpdate: TabularFileUpdateListener
  ): Promise<TabularFileOpenResponse> {
    if (
      !request ||
      typeof request.path !== 'string' ||
      request.path.length === 0 ||
      request.path.includes('\0') ||
      !isAbsolute(request.path)
    ) {
      return {
        ok: false,
        error: 'A valid absolute file path is required.',
        sizeBytes: null,
      };
    }
    if (!isSupportedFormat(request.format)) {
      return {
        ok: false,
        error: 'Unsupported tabular file format.',
        sizeBytes: null,
      };
    }

    let canonicalPath: string;
    try {
      canonicalPath = await this.resolveSafePath(request.path);
    } catch (err) {
      return { ok: false, error: errorMessageOf(err), sizeBytes: null };
    }

    let sizeBytes: number;
    try {
      const fileStat = await stat(canonicalPath);
      if (!fileStat.isFile()) {
        return {
          ok: false,
          error: 'Only regular files can be opened as a table.',
          sizeBytes: fileStat.size,
        };
      }
      sizeBytes = fileStat.size;
    } catch (err) {
      return { ok: false, error: errorMessageOf(err), sizeBytes: null };
    }

    const initialPageSize = clampInteger(
      request.initialPageSize,
      1,
      MAX_INITIAL_PAGE_SIZE,
      DEFAULT_INITIAL_PAGE_SIZE
    );

    if (request.format === 'workbook') {
      return this.openWorkbook(ownerId, canonicalPath, sizeBytes, initialPageSize);
    }

    return this.openDelimited(
      ownerId,
      canonicalPath,
      request.format,
      sizeBytes,
      initialPageSize,
      onUpdate
    );
  }

  async readRows(
    ownerId: number,
    request: TabularFileReadRowsRequest
  ): Promise<TabularFileReadRowsResponse> {
    const entry = this.requireOwnedSession(ownerId, request.sessionId);
    const count = clampInteger(request.count, 1, MAX_READ_ROWS_COUNT, 1);
    const startRow = clampInteger(request.startRow, 0, Number.MAX_SAFE_INTEGER, 0);
    const sourceOffset = request.firstRowAsHeader ? 1 : 0;

    if (typeof request.searchId === 'string' && request.searchId.length > 0) {
      return this.readSearchRows(entry, request.searchId, startRow, count, sourceOffset);
    }

    const availableSourceRows = entry.totalSourceRows;
    const totalRows = Math.max(0, availableSourceRows - sourceOffset);
    const targetSourceRow = startRow + sourceOffset;
    if (targetSourceRow >= availableSourceRows) {
      return {
        rows: [],
        totalRows,
        totalSourceRows: availableSourceRows,
        totalColumns: entry.totalColumns,
        indexingComplete: entry.indexingComplete,
      };
    }

    const maxToRead = Math.min(count, availableSourceRows - targetSourceRow);
    const { byteOffset, skipRows } = entry.index.seek(targetSourceRow);
    const decoded = await this.decodeRowsFromEntry(entry, byteOffset, skipRows, maxToRead);
    for (const cells of decoded) {
      if (cells.length > entry.totalColumns) entry.totalColumns = cells.length;
    }

    const rows: TabularFileRowSlice[] = decoded.map((cells, offset) => ({
      sourceRow: targetSourceRow + offset,
      dataRow: startRow + offset,
      cells: padRowCells(cells, entry.totalColumns),
    }));

    return {
      rows,
      totalRows: Math.max(0, entry.totalSourceRows - sourceOffset),
      totalSourceRows: entry.totalSourceRows,
      totalColumns: entry.totalColumns,
      indexingComplete: entry.indexingComplete,
    };
  }

  async search(
    ownerId: number,
    request: TabularFileSearchRequest,
    onUpdate: TabularFileUpdateListener
  ): Promise<TabularFileSearchResponse> {
    const entry = this.requireOwnedSession(ownerId, request.sessionId);
    this.cancelActiveSearch(entry);

    const searchId = request.searchId;
    const query = typeof request.query === 'string' ? request.query.trim() : '';
    if (query.length === 0) {
      return {
        searchId,
        matchCount: 0,
        totalMatchesCapped: false,
        complete: true,
      };
    }

    const state: ActiveSearchState = {
      searchId,
      query,
      skipFirstRow: Boolean(request.firstRowAsHeader),
      matches: [],
      totalMatchesCapped: false,
      bytesScanned: 0,
      complete: false,
      cancelled: false,
      worker: null,
      onCancel: null,
    };
    entry.activeSearch = state;

    if (entry.csvBytes !== null) {
      return this.startBufferSearch(entry, state, entry.csvBytes, onUpdate);
    }

    if (isElectronMainProcess()) {
      return this.startWorkerDelimitedSearch(entry, state, onUpdate);
    }

    return this.startInProcessDelimitedSearch(entry, state, onUpdate);
  }

  cancelSearch(ownerId: number, request: TabularFileCancelSearchRequest): void {
    const entry = this.sessions.get(request.sessionId);
    if (!entry || entry.ownerId !== ownerId) return;
    if (!entry.activeSearch) return;
    if (request.searchId !== undefined && entry.activeSearch.searchId !== request.searchId) return;
    this.cancelActiveSearch(entry);
  }

  async close(ownerId: number, sessionId: string): Promise<void> {
    const entry = this.sessions.get(sessionId);
    if (!entry || entry.ownerId !== ownerId) return;
    await this.closeSessionEntry(entry);
  }

  async releaseOwner(ownerId: number): Promise<void> {
    const owned: TabularFileSessionEntry[] = [];
    for (const entry of this.sessions.values()) {
      if (entry.ownerId === ownerId) owned.push(entry);
    }
    await Promise.all(owned.map((entry) => this.closeSessionEntry(entry)));
  }

  async closeAll(): Promise<void> {
    const all = [...this.sessions.values()];
    await Promise.all(all.map((entry) => this.closeSessionEntry(entry)));
  }

  private requireOwnedSession(ownerId: number, sessionId: string): TabularFileSessionEntry {
    const entry = this.sessions.get(sessionId);
    if (!entry || entry.ownerId !== ownerId || entry.closed) {
      throw new Error('Tabular file session not found.');
    }
    return entry;
  }

  private async evictOldestIfNeeded(ownerId: number): Promise<void> {
    const owned: TabularFileSessionEntry[] = [];
    for (const entry of this.sessions.values()) {
      if (entry.ownerId === ownerId) owned.push(entry);
    }
    while (owned.length >= this.maxSessionsPerOwner) {
      const oldest = owned.shift();
      if (oldest) await this.closeSessionEntry(oldest);
    }
  }

  private cancelActiveSearch(entry: TabularFileSessionEntry): void {
    const active = entry.activeSearch;
    if (!active) return;
    entry.activeSearch = null;
    active.cancelled = true;
    active.onCancel?.();
    active.onCancel = null;
    if (active.worker) {
      const worker = active.worker;
      active.worker = null;
      worker.removeAllListeners('message');
      worker.removeAllListeners('error');
      worker.removeAllListeners('exit');
      void worker.terminate().catch(() => undefined);
    }
  }

  private async closeSessionEntry(entry: TabularFileSessionEntry): Promise<void> {
    if (entry.closed) return;
    entry.closed = true;
    this.sessions.delete(entry.sessionId);
    this.cancelActiveSearch(entry);

    if (entry.indexWorker) {
      const worker = entry.indexWorker;
      entry.indexWorker = null;
      worker.removeAllListeners('message');
      worker.removeAllListeners('error');
      worker.removeAllListeners('exit');
      void worker.terminate().catch(() => undefined);
    }

    if (entry.handle) {
      if (entry.activeReads > 0) {
        await new Promise<void>((resolve) => {
          entry.drainResolvers.push(resolve);
        });
      }
      await entry.handle.close().catch(() => undefined);
    }
  }

  private async openDelimited(
    ownerId: number,
    canonicalPath: string,
    format: 'csv' | 'tsv',
    sizeBytes: number,
    initialPageSize: number,
    onUpdate: TabularFileUpdateListener
  ): Promise<TabularFileOpenResponse> {
    const delimiter: StreamTabularDelimiter = format === 'tsv' ? '\t' : ',';
    let handle: FileHandle;
    try {
      handle = await open(canonicalPath, 'r');
    } catch (err) {
      return { ok: false, error: errorMessageOf(err), sizeBytes };
    }

    let keepHandle = false;
    try {
      const indexer = new TabularByteIndexer(delimiter, {
        initialStride: INITIAL_CHECKPOINT_STRIDE,
        maxCheckpoints: DEFAULT_MAX_CHECKPOINTS,
      });
      const decoder = new TabularRowDecoder({
        delimiter,
        skipRows: 0,
        maxRows: Math.max(initialPageSize, 2),
        stripLeadingBom: true,
      });

      let bytesReadTotal = 0;
      let nextChunkSize = INITIAL_PROBE_BYTES;
      let decodedRows: string[][] = [];

      while (bytesReadTotal < sizeBytes && bytesReadTotal < MAX_PROBE_BYTES) {
        const toRead = Math.min(
          nextChunkSize,
          sizeBytes - bytesReadTotal,
          MAX_PROBE_BYTES - bytesReadTotal
        );
        const buf = Buffer.allocUnsafe(toRead);
        const { bytesRead } = await handle.read(buf, 0, toRead, bytesReadTotal);
        if (bytesRead === 0) break;
        const slice = buf.subarray(0, bytesRead);
        if (slice.includes(0)) {
          return {
            ok: false,
            error: 'Binary files cannot be opened as a table.',
            sizeBytes,
          };
        }
        const indexStep = indexer.push(slice);
        if (!indexStep.ok) {
          return { ok: false, error: indexStep.error, sizeBytes };
        }
        const decodeStep = decoder.push(slice);
        if (!decodeStep.ok) {
          return { ok: false, error: decodeStep.error, sizeBytes };
        }
        decodedRows = decodeStep.rows;
        bytesReadTotal += bytesRead;
        if (decodedRows.length >= 2) break;
        nextChunkSize = Math.min(nextChunkSize * 2, MAX_PROBE_BYTES - bytesReadTotal);
      }

      const reachedEof = bytesReadTotal >= sizeBytes;
      if (reachedEof) {
        const idxDone = indexer.finish();
        if (!idxDone.ok) {
          return { ok: false, error: idxDone.error, sizeBytes };
        }
        const decDone = decoder.finish(false);
        if (!decDone.ok) {
          return { ok: false, error: decDone.error, sizeBytes };
        }
        decodedRows = decDone.rows;
      } else {
        const decDone = decoder.finish(true);
        if (!decDone.ok) {
          return { ok: false, error: decDone.error, sizeBytes };
        }
        decodedRows = decDone.rows;
      }

      if (decodedRows.length === 0) {
        return { ok: false, error: 'No table rows were found.', sizeBytes };
      }

      let totalColumns = indexer.columnsFound;
      for (const row of decodedRows) {
        if (row.length > totalColumns) totalColumns = row.length;
      }
      if (totalColumns < 2) {
        return { ok: false, error: 'Expected at least two columns.', sizeBytes };
      }

      const hasHeader = inferStreamHeaderRow(decodedRows);
      const firstRow = padRowCells(decodedRows[0], totalColumns);
      const initialRows = decodedRows
        .slice(0, initialPageSize)
        .map((row) => padRowCells(row, totalColumns));
      const totalSourceRows = reachedEof
        ? indexer.rowsIndexed
        : Math.max(indexer.rowsIndexed, decodedRows.length);

      await this.evictOldestIfNeeded(ownerId);
      const sessionId = this.createSessionId();
      const entry: TabularFileSessionEntry = {
        sessionId,
        ownerId,
        path: canonicalPath,
        format,
        delimiter,
        sizeBytes,
        index: indexer.index,
        handle,
        csvBytes: null,
        totalSourceRows,
        totalColumns,
        bytesIndexed: bytesReadTotal,
        indexingComplete: reachedEof,
        indexError: undefined,
        indexWorker: null,
        activeSearch: null,
        activeReads: 0,
        drainResolvers: [],
        closed: false,
      };
      this.sessions.set(sessionId, entry);
      keepHandle = true;

      if (!reachedEof) {
        this.startBackgroundIndexing(entry, onUpdate);
      }

      return {
        ok: true,
        sessionId,
        format,
        sizeBytes,
        hasHeader,
        firstRow,
        totalSourceRows,
        totalColumns,
        bytesIndexed: bytesReadTotal,
        indexingComplete: reachedEof,
        initialRows,
      };
    } catch (err) {
      return { ok: false, error: errorMessageOf(err), sizeBytes };
    } finally {
      if (!keepHandle) {
        await handle.close().catch(() => undefined);
      }
    }
  }

  private async openWorkbook(
    ownerId: number,
    canonicalPath: string,
    sizeBytes: number,
    initialPageSize: number
  ): Promise<TabularFileOpenResponse> {
    if (sizeBytes > HARD_CAP_BYTES) {
      return {
        ok: false,
        error: `Spreadsheet exceeds the ${formatFileSize(HARD_CAP_BYTES)} size limit.`,
        sizeBytes,
      };
    }

    const parsed = isElectronMainProcess()
      ? await parseWorkbookInWorker(canonicalPath)
      : await parseWorkbookOnCurrentThread(canonicalPath);
    if (!parsed.ok) {
      return {
        ok: false,
        error: parsed.error,
        sizeBytes,
        ...(parsed.passwordProtected ? { passwordProtected: true as const } : {}),
      };
    }

    const csvBytes = parsed.csvBytes;
    const indexer = new TabularByteIndexer(',', {
      initialStride: INITIAL_CHECKPOINT_STRIDE,
      maxCheckpoints: DEFAULT_MAX_CHECKPOINTS,
    });
    for (let offset = 0; offset < csvBytes.byteLength; offset += STREAM_CHUNK_BYTES) {
      const end = Math.min(csvBytes.byteLength, offset + STREAM_CHUNK_BYTES);
      const step = indexer.push(csvBytes.subarray(offset, end));
      if (!step.ok) {
        return { ok: false, error: step.error, sizeBytes };
      }
    }
    const idxDone = indexer.finish();
    if (!idxDone.ok) {
      return { ok: false, error: idxDone.error, sizeBytes };
    }

    const decoder = new TabularRowDecoder({
      delimiter: ',',
      skipRows: 0,
      maxRows: Math.max(initialPageSize, 2),
      stripLeadingBom: true,
    });
    const decPush = decoder.push(csvBytes);
    if (!decPush.ok) {
      return { ok: false, error: decPush.error, sizeBytes };
    }
    const decDone = decPush.done ? decPush : decoder.finish(false);
    if (!decDone.ok) {
      return { ok: false, error: decDone.error, sizeBytes };
    }

    const decodedRows = decDone.rows;
    if (decodedRows.length === 0) {
      return { ok: false, error: 'No table rows were found.', sizeBytes };
    }

    let totalColumns = indexer.columnsFound;
    for (const row of decodedRows) {
      if (row.length > totalColumns) totalColumns = row.length;
    }
    if (totalColumns < 2) {
      return { ok: false, error: 'Expected at least two columns.', sizeBytes };
    }

    const hasHeader = inferStreamHeaderRow(decodedRows);
    const firstRow = padRowCells(decodedRows[0], totalColumns);
    const initialRows = decodedRows
      .slice(0, initialPageSize)
      .map((row) => padRowCells(row, totalColumns));
    const totalSourceRows = indexer.rowsIndexed;

    await this.evictOldestIfNeeded(ownerId);
    const sessionId = this.createSessionId();
    const entry: TabularFileSessionEntry = {
      sessionId,
      ownerId,
      path: canonicalPath,
      format: 'workbook',
      delimiter: ',',
      sizeBytes,
      index: indexer.index,
      handle: null,
      csvBytes,
      totalSourceRows,
      totalColumns,
      bytesIndexed: sizeBytes,
      indexingComplete: true,
      indexError: undefined,
      indexWorker: null,
      activeSearch: null,
      activeReads: 0,
      drainResolvers: [],
      closed: false,
    };
    this.sessions.set(sessionId, entry);

    return {
      ok: true,
      sessionId,
      format: 'workbook',
      sizeBytes,
      hasHeader,
      firstRow,
      totalSourceRows,
      totalColumns,
      bytesIndexed: sizeBytes,
      indexingComplete: true,
      initialRows,
    };
  }

  private applyIndexSnapshot(
    entry: TabularFileSessionEntry,
    totalSourceRows: number,
    totalColumns: number,
    bytesIndexed: number,
    snapshot: SparseCheckpointSnapshot | undefined,
    isFinal: boolean
  ): void {
    if (totalColumns > entry.totalColumns) {
      entry.totalColumns = totalColumns;
    }
    if (isFinal || bytesIndexed >= entry.bytesIndexed) {
      if (snapshot) {
        entry.index.replaceFromSnapshot(snapshot);
      }
      entry.totalSourceRows = isFinal
        ? totalSourceRows
        : Math.max(entry.totalSourceRows, totalSourceRows);
      entry.bytesIndexed = Math.max(entry.bytesIndexed, bytesIndexed);
    }
  }

  private emitIndexUpdate(
    entry: TabularFileSessionEntry,
    onUpdate: TabularFileUpdateListener
  ): void {
    if (entry.closed) return;
    onUpdate({
      kind: 'index',
      sessionId: entry.sessionId,
      totalSourceRows: entry.totalSourceRows,
      totalColumns: entry.totalColumns,
      bytesIndexed: entry.bytesIndexed,
      indexingComplete: entry.indexingComplete,
      ...(entry.indexError !== undefined ? { indexError: entry.indexError } : {}),
    });
  }

  private startBackgroundIndexing(
    entry: TabularFileSessionEntry,
    onUpdate: TabularFileUpdateListener
  ): void {
    if (isElectronMainProcess()) {
      void this.runBackgroundIndexInWorker(entry, onUpdate);
      return;
    }
    void this.runBackgroundIndexInProcess(entry, onUpdate);
  }

  private async runBackgroundIndexInWorker(
    entry: TabularFileSessionEntry,
    onUpdate: TabularFileUpdateListener
  ): Promise<void> {
    let worker: Worker;
    try {
      worker = await createTabularFileWorker();
    } catch (err) {
      if (entry.closed) return;
      entry.indexError = errorMessageOf(err);
      entry.indexingComplete = true;
      this.emitIndexUpdate(entry, onUpdate);
      return;
    }

    if (entry.closed) {
      void worker.terminate().catch(() => undefined);
      return;
    }

    entry.indexWorker = worker;
    let settled = false;

    const cleanup = (): void => {
      if (entry.indexWorker === worker) entry.indexWorker = null;
      worker.removeListener('message', onMessage);
      worker.removeListener('error', onError);
      worker.removeListener('exit', onExit);
      void worker.terminate().catch(() => undefined);
    };

    const onMessage = (msg: TabularFileWorkerResponse): void => {
      if (entry.closed) {
        settled = true;
        cleanup();
        return;
      }
      if (msg.kind === 'index-progress') {
        this.applyIndexSnapshot(
          entry,
          msg.totalSourceRows,
          msg.totalColumns,
          msg.bytesIndexed,
          msg.checkpointSnapshot,
          false
        );
        this.emitIndexUpdate(entry, onUpdate);
        return;
      }
      if (msg.kind === 'index-done') {
        settled = true;
        cleanup();
        this.applyIndexSnapshot(
          entry,
          msg.totalSourceRows,
          msg.totalColumns,
          msg.bytesIndexed,
          msg.checkpointSnapshot,
          true
        );
        entry.indexingComplete = true;
        this.emitIndexUpdate(entry, onUpdate);
        return;
      }
      if (msg.kind === 'index-error') {
        settled = true;
        cleanup();
        this.applyIndexSnapshot(
          entry,
          msg.totalSourceRows,
          msg.totalColumns,
          msg.bytesIndexed,
          msg.checkpointSnapshot,
          false
        );
        entry.indexError = msg.error;
        entry.indexingComplete = true;
        this.emitIndexUpdate(entry, onUpdate);
      }
    };

    const onError = (err: Error): void => {
      if (settled) return;
      settled = true;
      cleanup();
      if (entry.closed) return;
      entry.indexError = err.message;
      entry.indexingComplete = true;
      this.emitIndexUpdate(entry, onUpdate);
    };

    const onExit = (code: number): void => {
      if (settled) return;
      settled = true;
      cleanup();
      if (entry.closed) return;
      entry.indexError = `Tabular indexer worker exited unexpectedly (code ${code}).`;
      entry.indexingComplete = true;
      this.emitIndexUpdate(entry, onUpdate);
    };

    worker.on('message', onMessage);
    worker.on('error', onError);
    worker.on('exit', onExit);
    worker.postMessage({
      kind: 'index-delimited',
      path: entry.path,
      delimiter: entry.delimiter,
      initialStride: INITIAL_CHECKPOINT_STRIDE,
      maxCheckpoints: DEFAULT_MAX_CHECKPOINTS,
    } satisfies TabularFileWorkerRequest);
  }

  private async runBackgroundIndexInProcess(
    entry: TabularFileSessionEntry,
    onUpdate: TabularFileUpdateListener
  ): Promise<void> {
    await yieldImmediate();
    if (entry.closed) return;

    let indexHandle: FileHandle | null = null;
    try {
      indexHandle = await open(entry.path, 'r');
      const indexer = new TabularByteIndexer(entry.delimiter, {
        initialStride: INITIAL_CHECKPOINT_STRIDE,
        maxCheckpoints: DEFAULT_MAX_CHECKPOINTS,
      });
      const buffer = Buffer.allocUnsafe(STREAM_CHUNK_BYTES);
      let bytesIndexed = 0;
      let lastEmitAt = Date.now();

      for (;;) {
        if (entry.closed) return;
        const { bytesRead } = await indexHandle.read(buffer, 0, buffer.byteLength, bytesIndexed);
        if (entry.closed) return;
        if (bytesRead === 0) break;

        const step = indexer.push(buffer.subarray(0, bytesRead));
        bytesIndexed += bytesRead;
        if (!step.ok) {
          this.applyIndexSnapshot(
            entry,
            indexer.rowsIndexed,
            indexer.columnsFound,
            bytesIndexed,
            indexer.index.snapshot(),
            false
          );
          entry.indexError = step.error;
          entry.indexingComplete = true;
          this.emitIndexUpdate(entry, onUpdate);
          return;
        }

        const now = Date.now();
        if (now - lastEmitAt >= PROGRESS_INTERVAL_MS) {
          lastEmitAt = now;
          this.applyIndexSnapshot(
            entry,
            indexer.rowsIndexed,
            indexer.columnsFound,
            bytesIndexed,
            indexer.index.snapshot(),
            false
          );
          this.emitIndexUpdate(entry, onUpdate);
        }

        await yieldImmediate();
      }

      if (entry.closed) return;
      const finished = indexer.finish();
      const snapshot = indexer.index.snapshot();
      if (!finished.ok) {
        this.applyIndexSnapshot(
          entry,
          indexer.rowsIndexed,
          indexer.columnsFound,
          bytesIndexed,
          snapshot,
          false
        );
        entry.indexError = finished.error;
        entry.indexingComplete = true;
        this.emitIndexUpdate(entry, onUpdate);
        return;
      }

      this.applyIndexSnapshot(
        entry,
        indexer.rowsIndexed,
        indexer.columnsFound,
        bytesIndexed,
        snapshot,
        true
      );
      entry.indexingComplete = true;
      this.emitIndexUpdate(entry, onUpdate);
    } catch (err) {
      if (entry.closed) return;
      entry.indexError = errorMessageOf(err);
      entry.indexingComplete = true;
      this.emitIndexUpdate(entry, onUpdate);
    } finally {
      if (indexHandle) {
        await indexHandle.close().catch(() => undefined);
      }
    }
  }

  private async decodeRowsFromEntry(
    entry: TabularFileSessionEntry,
    byteOffset: number,
    skipRows: number,
    maxRows: number
  ): Promise<string[][]> {
    if (maxRows <= 0) return [];
    const decoder = new TabularRowDecoder({
      delimiter: entry.delimiter,
      skipRows,
      maxRows,
      stripLeadingBom: byteOffset === 0,
    });

    if (entry.csvBytes !== null) {
      const slice = entry.csvBytes.subarray(byteOffset);
      const pushRes = decoder.push(slice);
      if (!pushRes.ok) throw new Error(pushRes.error);
      if (pushRes.done) return pushRes.rows;
      const doneRes = decoder.finish(false);
      if (!doneRes.ok) throw new Error(doneRes.error);
      return doneRes.rows;
    }

    const handle = entry.handle;
    if (!handle || entry.closed) return [];

    entry.activeReads += 1;
    try {
      const buffer = Buffer.allocUnsafe(READ_CHUNK_BYTES);
      let position = byteOffset;
      while (!decoder.isDone && !entry.closed) {
        const { bytesRead } = await handle.read(buffer, 0, buffer.byteLength, position);
        if (bytesRead === 0) break;
        position += bytesRead;
        const step = decoder.push(buffer.subarray(0, bytesRead));
        if (!step.ok) throw new Error(step.error);
        if (step.done) return step.rows;
      }
      if (entry.closed) return [];
      const doneRes = decoder.finish(false);
      if (!doneRes.ok) throw new Error(doneRes.error);
      return doneRes.rows;
    } finally {
      entry.activeReads -= 1;
      if (entry.activeReads === 0 && entry.drainResolvers.length > 0) {
        const resolvers = entry.drainResolvers.splice(0);
        for (const resolve of resolvers) resolve();
      }
    }
  }

  private async readSearchRows(
    entry: TabularFileSessionEntry,
    searchId: string,
    startRow: number,
    count: number,
    sourceOffset: number
  ): Promise<TabularFileReadRowsResponse> {
    const searchState = entry.activeSearch;
    if (!searchState || searchState.searchId !== searchId) {
      return {
        rows: [],
        totalRows: 0,
        totalSourceRows: entry.totalSourceRows,
        totalColumns: entry.totalColumns,
        indexingComplete: entry.indexingComplete,
      };
    }

    const totalRows = searchState.matches.length;
    const targetSourceRows = searchState.matches.slice(
      startRow,
      Math.min(totalRows, startRow + count)
    );
    if (targetSourceRows.length === 0) {
      return {
        rows: [],
        totalRows,
        totalSourceRows: entry.totalSourceRows,
        totalColumns: entry.totalColumns,
        indexingComplete: entry.indexingComplete,
      };
    }

    interface RowBatch {
      readonly byteOffset: number;
      readonly checkpointRow: number;
      readonly firstTarget: number;
      readonly targets: number[];
    }

    const batches: RowBatch[] = [];
    for (const sourceRow of targetSourceRows) {
      const seek = entry.index.seek(sourceRow);
      const current = batches[batches.length - 1];
      if (
        current &&
        current.checkpointRow === seek.startRow &&
        sourceRow - current.firstTarget < MAX_BATCH_ROW_SPAN
      ) {
        current.targets.push(sourceRow);
      } else {
        batches.push({
          byteOffset: seek.byteOffset,
          checkpointRow: seek.startRow,
          firstTarget: sourceRow,
          targets: [sourceRow],
        });
      }
    }

    const rawMatches: Array<{ readonly sourceRow: number; readonly cells: string[] }> = [];
    for (const batch of batches) {
      const lastTarget = batch.targets[batch.targets.length - 1];
      const skipRows = batch.firstTarget - batch.checkpointRow;
      const span = lastTarget - batch.firstTarget + 1;
      const decoded = await this.decodeRowsFromEntry(entry, batch.byteOffset, skipRows, span);
      for (const target of batch.targets) {
        const cells = decoded[target - batch.firstTarget];
        if (!cells) continue;
        if (cells.length > entry.totalColumns) entry.totalColumns = cells.length;
        rawMatches.push({ sourceRow: target, cells });
      }
    }

    const rows: TabularFileRowSlice[] = rawMatches.map((match) => ({
      sourceRow: match.sourceRow,
      dataRow: match.sourceRow - sourceOffset,
      cells: padRowCells(match.cells, entry.totalColumns),
    }));

    return {
      rows,
      totalRows: searchState.matches.length,
      totalSourceRows: entry.totalSourceRows,
      totalColumns: entry.totalColumns,
      indexingComplete: entry.indexingComplete,
    };
  }

  private emitSearchUpdate(
    entry: TabularFileSessionEntry,
    state: ActiveSearchState,
    onUpdate: TabularFileUpdateListener
  ): void {
    if (state.cancelled || entry.closed || entry.activeSearch !== state) return;
    onUpdate({
      kind: 'search',
      sessionId: entry.sessionId,
      searchId: state.searchId,
      matchCount: state.matches.length,
      totalMatchesCapped: state.totalMatchesCapped,
      bytesScanned: state.bytesScanned,
      complete: state.complete,
    });
  }

  private startBufferSearch(
    entry: TabularFileSessionEntry,
    state: ActiveSearchState,
    csvBytes: Uint8Array,
    onUpdate: TabularFileUpdateListener
  ): TabularFileSearchResponse {
    const searcher = new TabularStreamSearcher({
      delimiter: ',',
      query: state.query,
      skipFirstRow: state.skipFirstRow,
      onMatch: (sourceRow) => {
        if (state.matches.length >= MAX_SEARCH_MATCHES) {
          state.totalMatchesCapped = true;
          return false;
        }
        state.matches.push(sourceRow);
        return true;
      },
    });

    const firstEnd = Math.min(csvBytes.byteLength, STREAM_CHUNK_BYTES);
    const firstStep = searcher.push(csvBytes.subarray(0, firstEnd));
    state.bytesScanned = firstEnd;

    if (!firstStep.ok || firstStep.continueScanning === false || firstEnd >= csvBytes.byteLength) {
      if (firstStep.ok && firstStep.continueScanning !== false) {
        searcher.finish();
      }
      state.complete = true;
      this.emitSearchUpdate(entry, state, onUpdate);
      return {
        searchId: state.searchId,
        matchCount: state.matches.length,
        totalMatchesCapped: state.totalMatchesCapped,
        complete: true,
      };
    }

    void this.continueBufferSearch(entry, state, csvBytes, firstEnd, searcher, onUpdate);
    return {
      searchId: state.searchId,
      matchCount: state.matches.length,
      totalMatchesCapped: state.totalMatchesCapped,
      complete: false,
    };
  }

  private async continueBufferSearch(
    entry: TabularFileSessionEntry,
    state: ActiveSearchState,
    csvBytes: Uint8Array,
    startOffset: number,
    searcher: TabularStreamSearcher,
    onUpdate: TabularFileUpdateListener
  ): Promise<void> {
    let offset = startOffset;
    let lastEmitAt = Date.now();
    let stoppedEarly = false;

    while (offset < csvBytes.byteLength) {
      await yieldImmediate();
      if (state.cancelled || entry.closed || entry.activeSearch !== state) return;

      const end = Math.min(csvBytes.byteLength, offset + STREAM_CHUNK_BYTES);
      const step = searcher.push(csvBytes.subarray(offset, end));
      offset = end;
      state.bytesScanned = offset;

      if (!step.ok || step.continueScanning === false) {
        stoppedEarly = true;
        break;
      }

      const now = Date.now();
      if (now - lastEmitAt >= PROGRESS_INTERVAL_MS) {
        lastEmitAt = now;
        this.emitSearchUpdate(entry, state, onUpdate);
      }
    }

    if (state.cancelled || entry.closed || entry.activeSearch !== state) return;
    if (!stoppedEarly) {
      searcher.finish();
    }
    state.complete = true;
    this.emitSearchUpdate(entry, state, onUpdate);
  }

  private async startInProcessDelimitedSearch(
    entry: TabularFileSessionEntry,
    state: ActiveSearchState,
    onUpdate: TabularFileUpdateListener
  ): Promise<TabularFileSearchResponse> {
    const searchHandle = await open(entry.path, 'r');
    let keepHandle = false;
    try {
      if (state.cancelled || entry.closed || entry.activeSearch !== state) {
        return {
          searchId: state.searchId,
          matchCount: 0,
          totalMatchesCapped: false,
          complete: false,
        };
      }

      const searcher = new TabularStreamSearcher({
        delimiter: entry.delimiter,
        query: state.query,
        skipFirstRow: state.skipFirstRow,
        onMatch: (sourceRow) => {
          if (state.matches.length >= MAX_SEARCH_MATCHES) {
            state.totalMatchesCapped = true;
            return false;
          }
          state.matches.push(sourceRow);
          return true;
        },
      });

      const buffer = Buffer.allocUnsafe(STREAM_CHUNK_BYTES);
      const { bytesRead } = await searchHandle.read(buffer, 0, buffer.byteLength, 0);
      if (state.cancelled || entry.closed || entry.activeSearch !== state) {
        return {
          searchId: state.searchId,
          matchCount: state.matches.length,
          totalMatchesCapped: state.totalMatchesCapped,
          complete: false,
        };
      }

      state.bytesScanned = bytesRead;
      const firstStep: { ok: boolean; continueScanning?: boolean } =
        bytesRead > 0
          ? searcher.push(buffer.subarray(0, bytesRead))
          : { ok: true, continueScanning: true };
      const reachedEnd =
        bytesRead === 0 || bytesRead < buffer.byteLength || state.bytesScanned >= entry.sizeBytes;

      if (!firstStep.ok || firstStep.continueScanning === false || reachedEnd) {
        if (firstStep.ok && firstStep.continueScanning !== false) {
          searcher.finish();
        }
        state.complete = true;
        this.emitSearchUpdate(entry, state, onUpdate);
        return {
          searchId: state.searchId,
          matchCount: state.matches.length,
          totalMatchesCapped: state.totalMatchesCapped,
          complete: true,
        };
      }

      keepHandle = true;
      void this.continueInProcessDelimitedSearch(
        entry,
        state,
        searchHandle,
        searcher,
        buffer,
        onUpdate
      );
      return {
        searchId: state.searchId,
        matchCount: state.matches.length,
        totalMatchesCapped: state.totalMatchesCapped,
        complete: false,
      };
    } finally {
      if (!keepHandle) {
        await searchHandle.close().catch(() => undefined);
      }
    }
  }

  private async continueInProcessDelimitedSearch(
    entry: TabularFileSessionEntry,
    state: ActiveSearchState,
    searchHandle: FileHandle,
    searcher: TabularStreamSearcher,
    buffer: Buffer,
    onUpdate: TabularFileUpdateListener
  ): Promise<void> {
    let lastEmitAt = Date.now();
    let stoppedEarly = false;

    try {
      for (;;) {
        await yieldImmediate();
        if (state.cancelled || entry.closed || entry.activeSearch !== state) return;

        const { bytesRead } = await searchHandle.read(
          buffer,
          0,
          buffer.byteLength,
          state.bytesScanned
        );
        if (state.cancelled || entry.closed || entry.activeSearch !== state) return;
        if (bytesRead === 0) break;

        const step = searcher.push(buffer.subarray(0, bytesRead));
        state.bytesScanned += bytesRead;

        if (!step.ok || step.continueScanning === false) {
          stoppedEarly = true;
          break;
        }

        const now = Date.now();
        if (now - lastEmitAt >= PROGRESS_INTERVAL_MS) {
          lastEmitAt = now;
          this.emitSearchUpdate(entry, state, onUpdate);
        }
      }

      if (state.cancelled || entry.closed || entry.activeSearch !== state) return;
      if (!stoppedEarly) {
        searcher.finish();
      }
      state.complete = true;
      this.emitSearchUpdate(entry, state, onUpdate);
    } catch {
      if (state.cancelled || entry.closed || entry.activeSearch !== state) return;
      state.complete = true;
      this.emitSearchUpdate(entry, state, onUpdate);
    } finally {
      await searchHandle.close().catch(() => undefined);
    }
  }

  private async startWorkerDelimitedSearch(
    entry: TabularFileSessionEntry,
    state: ActiveSearchState,
    onUpdate: TabularFileUpdateListener
  ): Promise<TabularFileSearchResponse> {
    const worker = await createTabularFileWorker();
    if (state.cancelled || entry.closed || entry.activeSearch !== state) {
      void worker.terminate().catch(() => undefined);
      return {
        searchId: state.searchId,
        matchCount: 0,
        totalMatchesCapped: false,
        complete: false,
      };
    }

    state.worker = worker;
    let settled = false;
    let lastEmitAt = 0;
    let resolveSettled: (() => void) | null = null;
    const settledPromise = new Promise<void>((resolve) => {
      resolveSettled = resolve;
    });
    state.onCancel = () => {
      settled = true;
      resolveSettled?.();
    };

    const cleanup = (): void => {
      if (state.worker === worker) state.worker = null;
      state.onCancel = null;
      worker.removeListener('message', onMessage);
      worker.removeListener('error', onError);
      worker.removeListener('exit', onExit);
      void worker.terminate().catch(() => undefined);
      resolveSettled?.();
    };

    const onMessage = (msg: TabularFileWorkerResponse): void => {
      if (state.cancelled || entry.closed || entry.activeSearch !== state) {
        settled = true;
        cleanup();
        return;
      }
      if (msg.kind === 'search-progress') {
        appendMatchesBounded(state, msg.matches);
        state.bytesScanned = msg.bytesScanned;
        if (msg.totalMatchesCapped) state.totalMatchesCapped = true;
        const now = Date.now();
        if (now - lastEmitAt >= PROGRESS_INTERVAL_MS) {
          lastEmitAt = now;
          this.emitSearchUpdate(entry, state, onUpdate);
        }
        return;
      }
      if (msg.kind === 'search-done' || msg.kind === 'search-error') {
        settled = true;
        appendMatchesBounded(state, msg.matches);
        state.bytesScanned = msg.bytesScanned;
        if (msg.totalMatchesCapped) state.totalMatchesCapped = true;
        state.complete = true;
        cleanup();
        this.emitSearchUpdate(entry, state, onUpdate);
      }
    };

    const onError = (): void => {
      if (settled) return;
      settled = true;
      state.complete = true;
      cleanup();
      this.emitSearchUpdate(entry, state, onUpdate);
    };

    const onExit = (): void => {
      if (settled) return;
      settled = true;
      state.complete = true;
      cleanup();
      this.emitSearchUpdate(entry, state, onUpdate);
    };

    worker.on('message', onMessage);
    worker.on('error', onError);
    worker.on('exit', onExit);
    worker.postMessage({
      kind: 'search-delimited',
      path: entry.path,
      delimiter: entry.delimiter,
      query: state.query,
      skipFirstRow: state.skipFirstRow,
      maxMatches: MAX_SEARCH_MATCHES,
    } satisfies TabularFileWorkerRequest);

    if (entry.sizeBytes <= STREAM_CHUNK_BYTES) {
      let timer: NodeJS.Timeout | undefined;
      await Promise.race([
        settledPromise,
        new Promise<void>((resolve) => {
          timer = setTimeout(resolve, WORKER_QUICK_SEARCH_WAIT_MS);
        }),
      ]);
      if (timer) clearTimeout(timer);
    }

    return {
      searchId: state.searchId,
      matchCount: state.matches.length,
      totalMatchesCapped: state.totalMatchesCapped,
      complete: state.complete,
    };
  }
}
