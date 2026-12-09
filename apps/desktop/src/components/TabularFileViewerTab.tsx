import { tabularGrid, tabularGridRows, type TabularGrid } from '../shared/tabular-grid';
import { useFileEditorSession } from './use-file-editor-session';
import { INTERACTION_CLASS } from '@waypoint/ui-components';
import { useDocumentLifecycle } from '../hooks/use-document-lifecycle';
import { toUserMessage } from '@waypoint/user-messages';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { platform } from '../platform';
import { useCanvasStore } from '../features/canvas/store';
import { TableGrid } from '../features/page/embeds/table/components/TableGrid';
import { tableGridProps } from '../features/page/embeds/table/components/table-view-props';
import { useTableData } from '../features/page/embeds/table/hooks/useTableData';
import type { FileDocumentSnapshot } from '../shared/file-document';
import { getFilename } from '../utils/fileTypes';
import { resolveFilePathWithFallback } from '../hooks/resolveFilePath';
import { isMissingFileError } from '../features/canvas/oversize-scan';
import {
  parseTabularPreview,
  serializeDelimitedRows,
  type TabularPreview,
} from './tabularFileParser';
import {
  delimiterForPath,
  MAX_PREVIEW_ROWS,
  readDelimitedTablePreview,
  readWorkbookPreview,
} from '../features/document-opening/tabular-file-read';
import { useInitialLiteralOpenSnapshot } from '../features/document-opening/literal-open-snapshot';
import {
  beginReadableContentOwner,
  commitReadableContent,
  failReadableContent,
  type ReadableContentOwner,
} from '../lib/readable-content-telemetry';
import { fingerprintText, useUnsavedDraftRecovery } from '../lib/unsaved-draft-recovery';
import { FileDocumentDraft } from '../features/workspace/public/file-document-draft';
import {
  FileDocumentClient,
  getFileDocumentClient,
} from '../features/workspace/file-document-client';
import { isBrowserOnly } from '../utils/environment';

const EMPTY_GRID: TabularGrid = {
  tableData: { cells: [] },
  firstRowAsHeader: false,
  headerRowValues: [],
};
const TABULAR_TOOLBAR_BUTTON_CLASS = `${INTERACTION_CLASS} h-6 px-2 rounded-[5px] border border-border/60 bg-bg text-[11px] font-medium text-fg-muted leading-none`;

type LoadState = (
  | { status: 'loading' }
  | {
      status: 'ready';
      table: TabularPreview;
      sizeBytes: number;
      formatLabel: string;
      slicedPreview: boolean;
      previewBytesRead: number;
      snapshotOnly?: boolean;
    }
  | { status: 'fallback'; reason: string; sizeBytes: number | null; formatLabel: string }
  | { status: 'error'; message: string }
) & { readableOwner?: ReadableContentOwner | null };

interface TabularFileViewerTabProps {
  canvasTabId?: string;
  filePath: string;
  sourceFileName?: string;
  readOnly?: boolean;
}

export function TabularFileViewerTab({
  canvasTabId,
  filePath,
  sourceFileName,
  readOnly = false,
}: TabularFileViewerTabProps) {
  const readInitialSnapshot = useInitialLiteralOpenSnapshot(filePath, 'table');
  const [state, setState] = useState<LoadState>({ status: 'loading' });
  const snapshotOnly = state.status === 'ready' && state.snapshotOnly === true;
  const viewReadOnly = readOnly || snapshotOnly;
  const ignoreNativeUpdates = useRef(false);
  const [copied, setCopied] = useState(false);
  const [grid, setGrid] = useState(EMPTY_GRID);
  const { tableData, firstRowAsHeader, headerRowValues } = grid;
  const [baselineText, setBaselineText] = useState('');
  const [dirty, setDirty] = useState(false);
  const [saveState, setSaveState] = useState<'idle' | 'saving' | 'saved' | 'error'>('idle');
  const [saveError, setSaveError] = useState<string | null>(null);
  const document = useMemo(
    () =>
      isBrowserOnly() || (readOnly && Boolean(sourceFileName))
        ? new FileDocumentDraft(resolveFilePathWithFallback(filePath))
        : getFileDocumentClient(resolveFilePathWithFallback(filePath)),
    [filePath, readOnly, sourceFileName]
  );
  const session = useFileEditorSession(document, 'table');
  useEffect(() => {
    if (!(document instanceof FileDocumentClient)) return;
    return document.subscribe(() => {
      if (ignoreNativeUpdates.current) return;
      if (document.pendingChanges === 0 && document.snapshot?.tableData) {
        setGrid({
          tableData: document.snapshot.tableData,
          firstRowAsHeader: Boolean(document.snapshot.firstRowAsHeader),
          headerRowValues: document.snapshot.headerRowValues ?? [],
        });
      }
      setBaselineText(document.diskContent ?? '');
      setDirty(document.dirty);
      session.offerRecovery();
      if (document.error) {
        setSaveError(toUserMessage(document.error, 'document.openFailed'));
        setSaveState('error');
      }
    });
  }, [document, session]);
  const [historyEpoch, setHistoryEpoch] = useState(0);
  const filename = useMemo(
    () => getFilename(sourceFileName ?? filePath),
    [filePath, sourceFileName]
  );
  const openInFocusedPanel = useCanvasStore((s) => s.openInFocusedPanel);
  const updateTabByEntityId = useCanvasStore((s) => s.updateTabByEntityId);

  const delimiterInfo = useMemo(
    () => delimiterForPath(sourceFileName ?? filePath),
    [filePath, sourceFileName]
  );
  const handleTableDataUpdate = useCallback(
    (attrs: Record<string, unknown>) => {
      if (viewReadOnly) return;
      const next = { ...tableData, ...attrs };
      const labels =
        firstRowAsHeader && 'columnLabels' in attrs
          ? Array.isArray(attrs.columnLabels)
            ? (attrs.columnLabels as string[])
            : []
          : headerRowValues;
      setGrid({ tableData: next, firstRowAsHeader, headerRowValues: labels });
      if (document instanceof FileDocumentClient)
        document.changeTable(
          {
            ...next,
            columnLabels: firstRowAsHeader
              ? Array.isArray(attrs.columnLabels)
                ? labels
                : headerRowValues
              : undefined,
          },
          firstRowAsHeader
        );
      setDirty(true);
      setSaveState('idle');
      setSaveError(null);
    },
    [document, tableData, firstRowAsHeader, headerRowValues, viewReadOnly]
  );
  const tableModel = useTableData({
    data: { ...tableData, columnLabels: firstRowAsHeader ? headerRowValues : undefined },
    onUpdateAttrs: handleTableDataUpdate,
    historyEpoch,
    externalHistory:
      document instanceof FileDocumentClient && !snapshotOnly
        ? {
            canUndo: Boolean(document.snapshot?.canUndo),
            canRedo: Boolean(document.snapshot?.canRedo),
            undo: () => {
              void document.execute({ kind: 'undo' }).catch(() => {});
              return null;
            },
            redo: () => {
              void document.execute({ kind: 'redo' }).catch(() => {});
              return null;
            },
          }
        : undefined,
    onViewChange:
      document instanceof FileDocumentClient && !snapshotOnly
        ? ({ sort, filters }) => {
            setGrid((previous) => ({
              ...previous,
              tableData: { ...previous.tableData, sort: sort ?? undefined, filters },
            }));
            document.changeTableView(sort, filters);
          }
        : undefined,
  });

  useLayoutEffect(() => {
    if (
      state.status !== 'ready' ||
      !delimiterInfo.delimiter ||
      state.table.truncated ||
      snapshotOnly
    )
      return;
    const snapshot = document instanceof FileDocumentClient ? document.snapshot : null;
    if (
      !snapshot ||
      snapshot.type !== (delimiterInfo.delimiter === ',' ? 'csv' : 'tsv') ||
      snapshot.tableData?.cells !== tableModel.cells ||
      snapshot.firstRowAsHeader !== firstRowAsHeader ||
      (firstRowAsHeader && snapshot.headerRowValues !== headerRowValues) ||
      snapshot.content !== document.content ||
      snapshot.diskContent !== document.diskContent
    ) {
      document.change(
        serializeDelimitedRows(
          tabularGridRows(tableModel.cells, firstRowAsHeader ? headerRowValues : undefined),
          delimiterInfo.delimiter,
          document.diskContent ?? undefined
        )
      );
    }
    setDirty(document.dirty);
  }, [
    document,
    state.status,
    state.status === 'ready' && state.table.truncated,
    delimiterInfo.delimiter,
    firstRowAsHeader,
    headerRowValues,
    snapshotOnly,
    tableModel.cells,
    baselineText,
  ]);

  useEffect(() => {
    let cancelled = false;
    const readableOwner = beginReadableContentOwner({ tabId: canvasTabId, contentKey: filePath });
    ignoreNativeUpdates.current = false;
    setState({ status: 'loading' });
    setGrid(EMPTY_GRID);
    setBaselineText('');
    setDirty(false);
    setSaveState('idle');
    setSaveError(null);
    setHistoryEpoch((epoch) => epoch + 1);

    (async () => {
      const formatLabel = delimiterInfo.label;
      try {
        const opening = readInitialSnapshot();
        if (!delimiterInfo.isXlsx && !delimiterInfo.delimiter) {
          setState({
            status: 'fallback',
            readableOwner,
            reason: 'Unsupported table file extension.',
            sizeBytes: null,
            formatLabel,
          });
          return;
        }

        const resolved = resolveFilePathWithFallback(filePath);
        const admitted =
          opening?.format === 'delimited' && opening.delimiter === delimiterInfo.delimiter;
        const preview = delimiterInfo.isXlsx
          ? await (opening?.format === 'workbook'
              ? opening.preview
              : readWorkbookPreview(resolved, () => !cancelled))
          : await (admitted
              ? opening.preview
              : readDelimitedTablePreview(resolved, delimiterInfo.delimiter!, () => !cancelled));
        if (!preview || cancelled) return;
        const { parsed, size } = preview;
        if (!parsed.ok) {
          setGrid(EMPTY_GRID);
          setState({
            status: 'fallback',
            readableOwner,
            reason: delimiterInfo.isXlsx
              ? `${formatLabel} could not be read: ${parsed.error}`
              : `${formatLabel} could not be parsed as a ${formatLabel} table: ${parsed.error}`,
            sizeBytes: size,
            formatLabel,
          });
          return;
        }

        let native: FileDocumentSnapshot | null = null;
        let isolatedPreview = false;
        let baseline = '';
        if ('text' in preview) {
          if (document instanceof FileDocumentClient) {
            let loaded = false;
            try {
              await document.load();
              loaded = true;
            } catch (error) {
              if (!admitted) throw error;
            }
            if (cancelled || !session.isCurrent()) return;
            const snapshot = document.snapshot;
            isolatedPreview =
              admitted &&
              !document.dirty &&
              !snapshot?.dirty &&
              !snapshot?.recoveryId &&
              (!loaded || document.diskContent !== preview.text);
            ignoreNativeUpdates.current = isolatedPreview;
            if (!isolatedPreview) native = snapshot;
          } else {
            document.load(
              serializeDelimitedRows(parsed.sourceRows, delimiterInfo.delimiter!, preview.text),
              preview.text
            );
          }
          baseline = isolatedPreview ? preview.text : (document.diskContent ?? preview.text);
        }
        if ('text' in preview && (cancelled || !session.isCurrent())) return;
        let previewGrid: TabularGrid | undefined;
        const initial = () =>
          (previewGrid ??= tabularGrid(parsed.sourceRows, parsed.totalColumns, parsed.hasHeader, {
            name: filename,
          }));
        setGrid({
          tableData: native?.tableData ?? initial().tableData,
          firstRowAsHeader: native?.firstRowAsHeader ?? initial().firstRowAsHeader,
          headerRowValues: native?.headerRowValues ?? initial().headerRowValues,
        });
        setBaselineText(baseline);
        setDirty('text' in preview && !isolatedPreview && document.dirty);
        setState({
          status: 'ready',
          readableOwner,
          table: parsed,
          sizeBytes: size,
          formatLabel,
          slicedPreview: 'slicedPreview' in preview ? preview.slicedPreview : parsed.truncated,
          previewBytesRead: 'bytesRead' in preview ? preview.bytesRead : size,
          snapshotOnly: isolatedPreview,
        });
        commitReadableContent(filePath);
      } catch (err) {
        if (cancelled) return;
        readableOwner?.fail();
        failReadableContent(filePath);
        if (isMissingFileError(err)) {
          updateTabByEntityId(filePath, {
            loadStatus: 'missing',
            fileSizeBytes: undefined,
          });
          return;
        }
        console.error('[TabularFileViewerTab] Failed to load table file:', err);
        setState({
          status: 'error',
          readableOwner,
          message: toUserMessage(err, 'failure.failed-to-load-table-file'),
        });
      }
    })();

    return () => {
      cancelled = true;
      readableOwner?.release();
    };
  }, [
    canvasTabId,
    delimiterInfo,
    document,
    filePath,
    filename,
    readInitialSnapshot,
    session,
    updateTabByEntityId,
  ]);

  useEffect(() => {
    if (state.status === 'ready') state.readableOwner?.readable();
    else if (state.status === 'fallback' || state.status === 'error') state.readableOwner?.fail();
  }, [state]);

  const recoveryBaseline = useMemo(
    () => (state.status === 'ready' && baselineText ? fingerprintText(baselineText) : null),
    [baselineText, state.status]
  );
  const currentRecoveryPayload = useRef(grid);
  currentRecoveryPayload.current = grid;
  const { flushDraft } = useUnsavedDraftRecovery({
    key: readOnly || document instanceof FileDocumentClient ? null : `table:${filePath}`,
    name: filename,
    baseline: recoveryBaseline,
    dirty,
    payload: grid,
    onRestore: (recovered) => {
      setGrid(recovered);
      setDirty(true);
      setSaveState('idle');
    },
    discardTarget: { kind: 'file', filePath },
  });

  const openAsText = useCallback(() => {
    if (sourceFileName || readOnly) {
      openInFocusedPanel('text', filePath, filename, {
        ...(sourceFileName ? { sourceFileName } : {}),
        readOnly,
      });
      return;
    }
    openInFocusedPanel('text', filePath, filename);
  }, [filePath, filename, openInFocusedPanel, readOnly, sourceFileName]);

  const copyPath = useCallback(async () => {
    try {
      await navigator.clipboard.writeText(filePath);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch (err) {
      console.error('[TabularFileViewerTab] Failed to copy path:', err);
    }
  }, [filePath]);

  const revealInFinder = useCallback(() => {
    void platform().shell.revealItemInDir(filePath);
  }, [filePath]);

  const setFirstRowHeaderMode = useCallback(
    (enabled: boolean) => {
      if (enabled === firstRowAsHeader) return;

      const rows = tabularGridRows(
        tableModel.cells,
        firstRowAsHeader ? headerRowValues : undefined
      );
      if (enabled && rows.length < 2) return;
      const columns = Math.max(
        state.status === 'ready' ? state.table.totalColumns : 0,
        ...rows.map((row) => row.length)
      );
      const next = tabularGrid(rows, columns, enabled, { name: filename });
      setGrid(next);
      if (document instanceof FileDocumentClient)
        document.changeTable(
          enabled ? { ...next.tableData, columnLabels: next.headerRowValues } : next.tableData,
          enabled
        );
      setSaveError(null);
    },
    [document, filename, firstRowAsHeader, headerRowValues, state, tableModel.cells]
  );

  const saveChanges = useCallback(async (): Promise<boolean> => {
    if (viewReadOnly) return true;
    if (state.status !== 'ready' || !delimiterInfo.delimiter || state.table.truncated) return false;

    setSaveState('saving');
    setSaveError(null);

    try {
      await session.publish(async () => {
        setBaselineText(document.diskContent!);
        const savedSize = new TextEncoder().encode(document.diskContent!).byteLength;
        setState((current) =>
          current.status === 'ready'
            ? { ...current, sizeBytes: savedSize, previewBytesRead: savedSize }
            : current
        );
        setDirty(document.dirty);
        await flushDraft(
          document.dirty
            ? {
                baseline: fingerprintText(document.diskContent!),
                payload: currentRecoveryPayload.current,
              }
            : null
        );
      });
      if (!session.isCurrent()) return true;
      setSaveState(document.saving ? 'saving' : document.dirty ? 'idle' : 'saved');
      return true;
    } catch (err) {
      session.reportFailure(filePath, canvasTabId, err);
      if (!session.isCurrent()) return false;
      setSaveState('error');
      setSaveError(toUserMessage(err, 'failure.failed-to-save-table-file'));
      return false;
    }
  }, [canvasTabId, delimiterInfo, document, filePath, flushDraft, session, viewReadOnly, state]);

  useDocumentLifecycle(
    session.lifecycle(filePath, canvasTabId, viewReadOnly, saveChanges, snapshotOnly)
  );

  const revertChanges = useCallback(() => {
    if (state.status !== 'ready' || !delimiterInfo.delimiter) return;
    const reparsed = parseTabularPreview(baselineText, {
      delimiter: delimiterInfo.delimiter,
      maxRows: MAX_PREVIEW_ROWS,
    });
    if (!reparsed.ok) return;
    document.discard();
    setHistoryEpoch((epoch) => epoch + 1);

    setGrid(
      tabularGrid(reparsed.sourceRows, reparsed.totalColumns, firstRowAsHeader, { name: filename })
    );
    setState((prev) =>
      prev.status === 'ready'
        ? {
            ...prev,
            table: reparsed,
            sizeBytes: new TextEncoder().encode(baselineText).byteLength,
            slicedPreview: false,
            previewBytesRead: new TextEncoder().encode(baselineText).byteLength,
          }
        : prev
    );
    setDirty(false);
    setSaveState('idle');
    setSaveError(null);
  }, [baselineText, delimiterInfo, document, filename, firstRowAsHeader, state.status]);

  const updateColumnLabel = useCallback(
    (column: number, label: string) => {
      if (!firstRowAsHeader || state.status !== 'ready' || state.table.truncated) return;

      tableModel.setColumnLabel(column, label);
    },
    [firstRowAsHeader, state, tableModel]
  );

  if (state.status === 'loading') {
    return (
      <div className="h-full flex items-center justify-center bg-bg">
        <div className="text-center">
          <div className="animate-spin w-8 h-8 border-2 border-accent border-t-transparent rounded-full mx-auto mb-2" />
          <p className="text-sm text-fg-muted">Loading table...</p>
        </div>
      </div>
    );
  }

  if (state.status === 'error') {
    return (
      <div className="h-full flex items-center justify-center bg-bg p-4">
        <div className="text-center max-w-md">
          <div className="text-lg font-medium text-fg mb-2">Failed to open table</div>
          <div className="text-sm text-fg-muted">
            {toUserMessage(state.message, 'operation.failed')}
          </div>
          <ActionRow
            copied={copied}
            onCopyPath={copyPath}
            onOpenAsText={openAsText}
            onReveal={revealInFinder}
          />
        </div>
      </div>
    );
  }

  if (state.status === 'fallback') {
    return (
      <div
        data-testid="tabular-file-fallback"
        className="h-full flex items-center justify-center bg-bg p-4"
      >
        <div className="text-center max-w-lg">
          <div className="text-xs font-medium text-fg-muted uppercase mb-2">
            {state.formatLabel} fallback
          </div>
          <div className="text-lg font-medium text-fg mb-2">Open as raw text</div>
          <div className="text-sm text-fg-muted">
            {state.reason}
            {state.sizeBytes !== null ? ` File size: ${formatBytes(state.sizeBytes)}.` : ''}
          </div>
          <ActionRow
            copied={copied}
            onCopyPath={copyPath}
            onOpenAsText={openAsText}
            onReveal={revealInFinder}
          />
        </div>
      </div>
    );
  }

  const { table } = state;
  const visibleRowCount = table.truncated
    ? Math.max(0, table.totalSourceRows - (firstRowAsHeader ? 1 : 0))
    : tableModel.rows;
  const rowLabel = firstRowAsHeader
    ? `${visibleRowCount.toLocaleString()} ${visibleRowCount === 1 ? 'data row' : 'data rows'}`
    : `${visibleRowCount.toLocaleString()} ${visibleRowCount === 1 ? 'row' : 'rows'}`;
  const visibleColumnCount = Math.max(
    table.truncated ? table.totalColumns : 0,
    tableModel.cols,
    headerRowValues.length
  );
  const isEditable = Boolean(delimiterInfo.delimiter) && !table.truncated && !viewReadOnly;
  const canToggleHeaderMode = firstRowAsHeader || tableModel.rows >= 2;
  const columnLabels = firstRowAsHeader ? headerRowValues : undefined;
  const previewDetail = state.slicedPreview
    ? ` · showing first ${tableModel.rows.toLocaleString()} rows from ${formatBytes(
        state.previewBytesRead
      )} of file`
    : table.truncated
      ? ` · showing first ${table.rows.length.toLocaleString()} rows`
      : '';
  const summaryText = state.slicedPreview
    ? `${tableModel.rows.toLocaleString()} preview ${tableModel.rows === 1 ? 'row' : 'rows'} x ${visibleColumnCount.toLocaleString()} cols · ${formatBytes(
        state.sizeBytes
      )}${previewDetail}`
    : `${rowLabel} x ${visibleColumnCount.toLocaleString()} cols · ${formatBytes(
        state.sizeBytes
      )}${previewDetail}`;

  return (
    <div data-testid="tabular-file-viewer" className="h-full flex flex-col bg-bg">
      <div data-testid="tabular-file-toolbar" className="px-3 py-1.5 border-b border-border bg-bg">
        <div
          data-testid="tabular-file-toolbar-primary"
          className="flex min-h-6 items-center justify-between gap-3"
        >
          <div data-testid="tabular-file-title-row" className="flex min-w-0 items-center gap-2">
            <span className="font-medium text-sm text-fg truncate" title={filePath}>
              {filename}
            </span>
            <span className="text-xs text-fg-muted uppercase">{state.formatLabel}</span>
            {!isEditable && <span className="text-xs text-fg-muted">preview only</span>}
            {dirty && <span className="text-xs text-accent">unsaved</span>}
            {saveState === 'saved' && !dirty && (
              <span className="text-xs text-fg-muted">saved</span>
            )}
          </div>
          <div
            data-testid="tabular-file-actions"
            className="flex h-6 flex-shrink-0 items-center gap-1"
          >
            {isEditable && (
              <>
                <button
                  type="button"
                  onClick={saveChanges}
                  disabled={!dirty || saveState === 'saving'}
                  className={TABULAR_TOOLBAR_BUTTON_CLASS}
                  data-interaction-border="true"
                  title="Save cell values back to this CSV/TSV file"
                >
                  {saveState === 'saving' ? 'Saving' : 'Save'}
                </button>
                <button
                  type="button"
                  onClick={revertChanges}
                  disabled={!dirty || saveState === 'saving'}
                  className={TABULAR_TOOLBAR_BUTTON_CLASS}
                  data-interaction-border="true"
                >
                  Revert
                </button>
              </>
            )}
            <button
              type="button"
              onClick={openAsText}
              className={TABULAR_TOOLBAR_BUTTON_CLASS}
              data-interaction-border="true"
            >
              Open as text
            </button>
            <button
              type="button"
              onClick={copyPath}
              className={TABULAR_TOOLBAR_BUTTON_CLASS}
              data-interaction-border="true"
              title={filePath}
            >
              {copied ? 'Copied' : 'Copy Path'}
            </button>
          </div>
        </div>
        <div className="mt-0.5 flex items-center gap-3 text-xs text-fg-muted">
          <span>
            {summaryText}
            {saveState === 'error' && saveError
              ? toUserMessage(saveError, 'document.saveFailed')
              : ''}
          </span>
          <span className="flex items-center gap-1.5 flex-shrink-0">
            <span>First row labels</span>
            <button
              type="button"
              role="switch"
              aria-checked={firstRowAsHeader}
              aria-label="Show first row as column labels"
              data-testid="tabular-first-row-labels-toggle"
              disabled={!canToggleHeaderMode}
              onClick={() => setFirstRowHeaderMode(!firstRowAsHeader)}
              className={`${firstRowAsHeader ? '' : INTERACTION_CLASS} relative inline-flex h-5 w-9 items-center rounded-full border transition-colors disabled:opacity-40 ${
                firstRowAsHeader ? 'border-accent bg-accent' : 'border-border bg-bg-muted '
              }`}
              title={
                canToggleHeaderMode
                  ? 'Show or hide the first file row as column labels'
                  : 'At least two rows are needed to show the first row as labels'
              }
            >
              <span
                className={`inline-block h-3.5 w-3.5 rounded-full bg-white shadow transition-transform ${
                  firstRowAsHeader ? 'translate-x-[18px]' : 'translate-x-[2px]'
                }`}
              />
            </button>
          </span>
        </div>
      </div>

      <div data-testid="tabular-file-grid" className="flex-1 min-h-0 overflow-auto bg-bg">
        <TableGrid
          {...tableGridProps(tableModel, isEditable)}
          onPaste={tableModel.importCSV}
          columnLabels={columnLabels}
          showColumnLabels={firstRowAsHeader}
          onColumnLabelChange={isEditable ? updateColumnLabel : undefined}
          showFormulaBar={false}
          showGhostRows={isEditable}
          showGhostCols={isEditable}
        />
      </div>
    </div>
  );
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  const kib = bytes / 1024;
  if (kib < 1024) return `${kib.toFixed(1)} KB`;
  return `${(kib / 1024).toFixed(1)} MB`;
}

function ActionRow({
  copied,
  onCopyPath,
  onOpenAsText,
  onReveal,
}: {
  copied: boolean;
  onCopyPath: () => void;
  onOpenAsText: () => void;
  onReveal: () => void;
}) {
  return (
    <div className="mt-4 flex items-center justify-center gap-2">
      <button
        type="button"
        onClick={onOpenAsText}
        className="px-3 py-1.5 text-sm bg-accent text-white hover:bg-accent/90 rounded transition-colors"
      >
        Open as text
      </button>
      <button
        type="button"
        onClick={onCopyPath}
        className={`${INTERACTION_CLASS} px-3 py-1.5 text-sm bg-bg-muted rounded transition-colors`}
      >
        {copied ? 'Copied' : 'Copy Path'}
      </button>
      <button
        type="button"
        onClick={onReveal}
        className={`${INTERACTION_CLASS} px-3 py-1.5 text-sm bg-bg-muted rounded transition-colors`}
      >
        Reveal
      </button>
    </div>
  );
}
