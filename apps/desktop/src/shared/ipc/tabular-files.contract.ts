import { defineGroup, event, invoke, type ClientOf } from './contract';

export type TabularFileFormat = 'csv' | 'tsv' | 'workbook';

export interface TabularFileOpenRequest {
  readonly path: string;
  readonly format: TabularFileFormat;
  readonly initialPageSize?: number;
}

export interface TabularFileSessionSnapshot {
  readonly sessionId: string;
  readonly format: TabularFileFormat;
  readonly sizeBytes: number;
  readonly hasHeader: boolean;
  readonly firstRow: readonly string[];
  readonly totalSourceRows: number;
  readonly totalColumns: number;
  readonly bytesIndexed: number;
  readonly indexingComplete: boolean;
  readonly indexError?: string;
}

export type TabularFileOpenResponse =
  | ({
      readonly ok: true;
      readonly initialRows: ReadonlyArray<readonly string[]>;
    } & TabularFileSessionSnapshot)
  | {
      readonly ok: false;
      readonly error: string;
      readonly sizeBytes: number | null;
      readonly passwordProtected?: true;
    };

export interface TabularFileReadRowsRequest {
  readonly sessionId: string;
  readonly startRow: number;
  readonly count: number;
  readonly firstRowAsHeader: boolean;
  readonly searchId?: string;
}

export interface TabularFileRowSlice {
  readonly sourceRow: number;
  readonly dataRow: number;
  readonly cells: readonly string[];
}

export interface TabularFileReadRowsResponse {
  readonly rows: readonly TabularFileRowSlice[];
  readonly totalRows: number;
  readonly totalSourceRows: number;
  readonly totalColumns: number;
  readonly indexingComplete: boolean;
}

export interface TabularFileSearchRequest {
  readonly sessionId: string;
  readonly searchId: string;
  readonly query: string;
  readonly firstRowAsHeader: boolean;
}

export interface TabularFileSearchResponse {
  readonly searchId: string;
  readonly matchCount: number;
  readonly totalMatchesCapped: boolean;
  readonly complete: boolean;
}

export interface TabularFileCancelSearchRequest {
  readonly sessionId: string;
  readonly searchId?: string;
}

export type TabularFileSessionUpdateEvent =
  | {
      readonly kind: 'index';
      readonly sessionId: string;
      readonly totalSourceRows: number;
      readonly totalColumns: number;
      readonly bytesIndexed: number;
      readonly indexingComplete: boolean;
      readonly indexError?: string;
    }
  | {
      readonly kind: 'search';
      readonly sessionId: string;
      readonly searchId: string;
      readonly matchCount: number;
      readonly totalMatchesCapped: boolean;
      readonly bytesScanned: number;
      readonly complete: boolean;
    };

export const tabularFilesContract = defineGroup('tabularFiles', {
  open: invoke<[request: TabularFileOpenRequest], TabularFileOpenResponse>(),
  readRows: invoke<[request: TabularFileReadRowsRequest], TabularFileReadRowsResponse>(),
  search: invoke<[request: TabularFileSearchRequest], TabularFileSearchResponse>(),
  cancelSearch: invoke<[request: TabularFileCancelSearchRequest], void>(),
  close: invoke<[sessionId: string], void>(),
  onSessionUpdated: event<[event: TabularFileSessionUpdateEvent]>().channel(
    'tabularFiles:sessionUpdated'
  ),
});

export type TabularFilesPort = ClientOf<typeof tabularFilesContract>;
