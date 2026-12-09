import { documentLifecycle } from '../shared/document-lifecycle';
/** @vitest-environment jsdom */

import { webcrypto } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { writeTextFileAtomicInMain } from '../main/text-file-atomic';
import { waitForFileDocumentSaves } from '../features/workspace/public/file-document-draft';
import { describe, it, expect, vi, beforeEach, beforeAll, onTestFinished } from 'vitest';
import { act, render, screen, waitFor, fireEvent, within } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';
import { TabularFileViewerTab } from './TabularFileViewerTab';
import type {
  TabularFileSessionUpdateEvent,
  TabularFilesPort,
} from '../shared/ipc/tabular-files.contract';

const mocks = vi.hoisted(() => ({
  stat: vi.fn(),
  readTextFile: vi.fn(),
  readTextFileSlice: vi.fn(),
  writeTextFileAtomic: vi.fn(),
  revealItemInDir: vi.fn(),
  openInFocusedPanel: vi.fn(),
  updateTabByEntityId: vi.fn(),
  tabularFiles: undefined as TabularFilesPort | undefined,
}));

vi.mock('../platform', () => ({
  platform: () => ({
    fs: {
      stat: mocks.stat,
      readTextFile: mocks.readTextFile,
      readTextFileSlice: mocks.readTextFileSlice,
      writeTextFileAtomic: mocks.writeTextFileAtomic,
    },
    shell: {
      revealItemInDir: mocks.revealItemInDir,
    },
    ...(mocks.tabularFiles ? { tabularFiles: mocks.tabularFiles } : {}),
  }),
}));

vi.mock('../hooks/resolveFilePath', () => ({
  resolveFilePathWithFallback: (path: string) => path,
}));

vi.mock('../features/canvas/store', () => ({
  useCanvasStore: Object.assign(
    (selector: (state: unknown) => unknown) =>
      selector({
        openInFocusedPanel: mocks.openInFocusedPanel,
        updateTabByEntityId: mocks.updateTabByEntityId,
      }),
    { getState: () => ({ panels: {} }) }
  ),
}));

vi.mock('../features/canvas/oversize-scan', () => ({
  isMissingFileError: (error: unknown) =>
    (error as NodeJS.ErrnoException)?.code === 'ENOENT' ||
    ((error as Error)?.message ?? '').includes('ENOENT'),
}));

function mockFile(content: string, sizeBytes = new TextEncoder().encode(content).byteLength) {
  mocks.stat.mockResolvedValue({
    size: sizeBytes,
    isFile: true,
    isDirectory: false,
    mtime: 0,
  });
  mocks.readTextFile.mockResolvedValue(content);
  mocks.readTextFileSlice.mockResolvedValue({
    text: content,
    bytesRead: new TextEncoder().encode(content).byteLength,
  });
  mocks.writeTextFileAtomic.mockResolvedValue(undefined);
}

async function editCell(from: string, to: string, root = document.body) {
  const view = within(root);
  fireEvent.doubleClick(view.getByText(from));
  const input = await view.findByRole('textbox');
  fireEvent.change(input, { target: { value: to } });
  fireEvent.keyDown(input, { key: 'Enter' });
}

describe('TabularFileViewerTab', () => {
  beforeAll(() => {
    Element.prototype.scrollIntoView = vi.fn();
  });

  beforeEach(() => {
    vi.clearAllMocks();
    mocks.tabularFiles = undefined;
    vi.stubGlobal('crypto', webcrypto);
  });

  it('renders a quoted CSV in the shared editable table grid', async () => {
    mockFile('sample,condition,notes\nA1,control,"alpha, beta"\nA2,treated,"line two"\n');

    render(<TabularFileViewerTab filePath="/ws/quoted-samples.csv" />);

    expect(await screen.findByTestId('tabular-file-viewer')).toBeInTheDocument();
    expect(screen.getByTestId('tabular-file-toolbar')).toHaveClass('bg-bg');
    expect(screen.getByTestId('tabular-file-toolbar')).not.toHaveClass('bg-bg-subtle');
    expect(screen.getByTestId('tabular-file-toolbar-primary')).toHaveClass('items-center');
    expect(screen.getByTestId('tabular-file-actions')).toHaveClass('h-6', 'gap-1');
    expect(screen.getByRole('button', { name: /^save$/i })).toHaveClass('h-6', 'rounded-[5px]');
    expect(screen.getByRole('button', { name: /open as text/i })).toHaveClass(
      'h-6',
      'rounded-[5px]'
    );
    expect(screen.getByTestId('table-grid')).toBeInTheDocument();
    const grid = screen.getByTestId('table-grid');
    const lettersRow = screen.getByTestId('table-column-letters-row');
    const labelsRow = screen.getByTestId('table-column-labels-row');
    const body = grid.querySelector('tbody');
    expect(body).not.toBeNull();
    expect(within(lettersRow).getByText('A')).toBeInTheDocument();
    expect(within(lettersRow).getByText('B')).toBeInTheDocument();
    expect(within(labelsRow).getByText('sample')).toBeInTheDocument();
    expect(within(labelsRow).getByText('condition')).toBeInTheDocument();
    expect(within(lettersRow).queryByText('sample')).not.toBeInTheDocument();
    expect(within(body as HTMLElement).queryByText('sample')).not.toBeInTheDocument();
    expect(screen.getByText('alpha, beta')).toBeInTheDocument();
    expect(screen.getByText(/2 data rows/)).toBeInTheDocument();
    expect(screen.queryByText('editable values')).not.toBeInTheDocument();
    expect(screen.getByRole('switch', { name: /first row/i })).toHaveAttribute(
      'aria-checked',
      'true'
    );
    expect(screen.queryByRole('textbox')).not.toBeInTheDocument();
  });

  it('searches the shared table grid without mutating file contents', async () => {
    mockFile('sample,condition,notes\nA1,control,"alpha, beta"\nA2,treated,"line two"\n');

    render(<TabularFileViewerTab filePath="/ws/quoted-samples.csv" />);

    expect(await screen.findByTestId('tabular-file-viewer')).toBeInTheDocument();
    expect(screen.queryByTestId('table-search-input')).not.toBeInTheDocument();
    fireEvent.keyDown(screen.getByTestId('table-grid'), { key: 'f', ctrlKey: true });
    const search = screen.getByTestId('table-search-input');
    fireEvent.change(search, { target: { value: 'treated' } });

    expect(screen.getByText('treated')).toBeInTheDocument();
    expect(screen.queryByText('control')).not.toBeInTheDocument();
    expect(screen.getByTestId('table-search-count')).toHaveTextContent('1/2');
    expect(screen.queryByText('unsaved')).not.toBeInTheDocument();
  });

  it('renders a sliced preview for oversized TSV files instead of forcing raw text fallback', async () => {
    mockFile(
      '#tax_id\tGeneID\tSymbol\n9606\t1\tA1BG\n9606\t2\tA2M\n9606\t3\tA3GALT2\npartial',
      35 * 1024 * 1024
    );

    render(<TabularFileViewerTab filePath="/ws/homo_sapiens.gene_info.tsv" />);

    expect(await screen.findByTestId('tabular-file-viewer')).toBeInTheDocument();
    expect(screen.getByTestId('table-grid')).toBeInTheDocument();
    expect(screen.getByText('#tax_id')).toBeInTheDocument();
    expect(screen.getByText('A1BG')).toBeInTheDocument();
    expect(screen.getByText(/preview rows/i)).toBeInTheDocument();
    expect(screen.getByText(/showing first/i)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^save$/i })).not.toBeInTheDocument();
    expect(screen.queryByTestId('tabular-file-fallback')).not.toBeInTheDocument();
    expect(mocks.readTextFile).not.toHaveBeenCalled();
    expect(mocks.readTextFileSlice).toHaveBeenCalledWith(
      '/ws/homo_sapiens.gene_info.tsv',
      5 * 1024 * 1024
    );
  });

  it('uses tab delimiters for TSV so commas inside cells stay literal', async () => {
    mockFile('read\tsequence\tnote\nr1\tACGT\tcomma, inside\nr2\tTGCA\tok\n');

    render(<TabularFileViewerTab filePath="/ws/reads.tsv" />);

    expect(await screen.findByTestId('tabular-file-viewer')).toBeInTheDocument();
    expect(screen.getByTestId('table-grid')).toBeInTheDocument();
    expect(screen.getByText('read')).toBeInTheDocument();
    expect(screen.getByText('comma, inside')).toBeInTheDocument();
    expect(screen.queryByText('comma')).not.toBeInTheDocument();
  });

  it('saves edited CSV cell values back to the source file without rich formatting', async () => {
    mockFile('sample,condition,notes\nA1,control,"alpha, beta"\nA2,treated,"line two"\n');

    render(<TabularFileViewerTab filePath="/ws/quoted-samples.csv" />);

    expect(await screen.findByTestId('tabular-file-viewer')).toBeInTheDocument();
    await editCell('control', 'edited');

    await waitFor(() => {
      expect(screen.getByText('unsaved')).toBeInTheDocument();
    });
    expect(documentLifecycle.dirty({ kind: 'file', filePath: '/ws/quoted-samples.csv' })).toBe(
      true
    );

    fireEvent.click(screen.getByRole('button', { name: /^save$/i }));

    await waitFor(() => {
      expect(mocks.writeTextFileAtomic).toHaveBeenCalledWith(
        expect.objectContaining({
          path: '/ws/quoted-samples.csv',
          content: 'sample,condition,notes\nA1,edited,"alpha, beta"\nA2,treated,line two\n',
        })
      );
    });
    expect(screen.queryByText('unsaved')).not.toBeInTheDocument();
    await waitFor(() => {
      expect(documentLifecycle.dirty({ kind: 'file', filePath: '/ws/quoted-samples.csv' })).toBe(
        false
      );
    });
  });

  it('records the original write failure and retains the unsaved cells', async () => {
    const filePath = '/ws/save-denied.csv';
    const tabId = 'af8c2ca1-a992-4ff8-b4b7-ee677af25ad7';
    mockFile('sample,condition\nA1,control\n');
    const failure = new Error('EACCES: table write denied');
    mocks.writeTextFileAtomic.mockRejectedValueOnce(failure);
    const report = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      render(<TabularFileViewerTab filePath={filePath} canvasTabId={tabId} />);
      await screen.findByTestId('tabular-file-viewer');
      await editCell('control', 'edited');
      await screen.findByText('unsaved');
      fireEvent.click(screen.getByRole('button', { name: /^save$/i }));
      await waitFor(() =>
        expect(report).toHaveBeenCalledWith(
          '[TabularFileViewerTab] Save failed:',
          { filePath, tabId, documentId: undefined },
          failure
        )
      );
      expect(screen.getByText('edited')).toBeInTheDocument();
      expect(documentLifecycle.dirty({ kind: 'file', filePath })).toBe(true);
    } finally {
      report.mockRestore();
    }
  });

  it('preserves a newer cell edit and dirty state when an earlier save completes', async () => {
    mockFile('sample,condition\nA1,control\n');
    let completeWrite!: () => void;
    mocks.writeTextFileAtomic.mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          completeWrite = resolve;
        })
    );
    render(<TabularFileViewerTab filePath="/ws/save-race.csv" />);
    await screen.findByTestId('tabular-file-viewer');
    await editCell('control', 'first edit');
    fireEvent.click(screen.getByRole('button', { name: /^save$/i }));
    await waitFor(() => expect(mocks.writeTextFileAtomic).toHaveBeenCalled());
    await editCell('first edit', 'newer human edit');
    await act(async () => completeWrite());
    expect(screen.getByText('newer human edit')).toBeInTheDocument();
    expect(screen.getByText('unsaved')).toBeInTheDocument();
    expect(documentLifecycle.dirty({ kind: 'file', filePath: '/ws/save-race.csv' })).toBe(true);
  });

  it('keeps a closed table view from overwriting a save already in flight', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'tabular-save-'));
    const filePath = join(directory, 'cells.csv');
    const source = 'sample,condition\nA1,control\n';
    await writeFile(filePath, source);
    mockFile(source);

    let release!: () => void;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    onTestFinished(async () => {
      release();
      await waitForFileDocumentSaves(filePath);
      await rm(directory, { recursive: true, force: true });
    });
    mocks.writeTextFileAtomic.mockImplementation(async (input) => {
      await held;
      await writeTextFileAtomicInMain(input);
    });
    async function openEdited(value: string) {
      const tab = render(<TabularFileViewerTab filePath={filePath} canvasTabId={value} />);
      const view = within(tab.container);
      await view.findByTestId('tabular-file-viewer');
      await editCell('control', value, tab.container);
      return tab;
    }
    const first = await openEdited('first');
    const second = await openEdited('second');
    for (const tab of [first, second]) {
      const view = within(tab.container);
      fireEvent.click(view.getByRole('button', { name: /^save$/i }));
      await view.findByRole('button', { name: /^saving$/i });
    }
    await waitFor(() => expect(mocks.writeTextFileAtomic).toHaveBeenCalledOnce());
    second.unmount();
    await act(async () => {
      release();
      await waitForFileDocumentSaves(filePath);
    });
    expect(await readFile(filePath, 'utf8')).toBe('sample,condition\nA1,first\n');
    expect(mocks.writeTextFileAtomic).toHaveBeenCalledOnce();
  });

  it('responds to a file save target so dirty table tabs can save before close', async () => {
    mockFile('sample,condition,notes\nA1,control,"alpha, beta"\nA2,treated,"line two"\n');

    render(<TabularFileViewerTab filePath="/ws/quoted-samples.csv" />);

    expect(await screen.findByTestId('tabular-file-viewer')).toBeInTheDocument();
    await editCell('control', 'edited');
    await waitFor(() => expect(screen.getByText('unsaved')).toBeInTheDocument());

    await act(async () => {
      expect(
        await documentLifecycle.save({ kind: 'file', filePath: '/ws/quoted-samples.csv' })
      ).toBe(true);
    });

    await waitFor(() => {
      expect(mocks.writeTextFileAtomic).toHaveBeenCalledWith(
        expect.objectContaining({
          path: '/ws/quoted-samples.csv',
          content: 'sample,condition,notes\nA1,edited,"alpha, beta"\nA2,treated,line two\n',
        })
      );
    });
    await waitFor(() => {
      expect(documentLifecycle.dirty({ kind: 'file', filePath: '/ws/quoted-samples.csv' })).toBe(
        false
      );
    });
  });

  it('saves edited first-row label values back to the source file as plain CSV data', async () => {
    mockFile('sample,condition,notes\nA1,control,"alpha, beta"\nA2,treated,"line two"\n');

    render(<TabularFileViewerTab filePath="/ws/quoted-samples.csv" />);

    expect(await screen.findByTestId('tabular-file-viewer')).toBeInTheDocument();
    fireEvent.doubleClick(screen.getByTestId('table-column-label-0'));
    const labelInput = await screen.findByTestId('table-column-label-input-0');
    fireEvent.change(labelInput, { target: { value: 'sample_id' } });
    fireEvent.keyDown(labelInput, { key: 'Enter' });

    await waitFor(() => {
      expect(screen.getByText('unsaved')).toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole('button', { name: /^save$/i }));

    await waitFor(() => {
      expect(mocks.writeTextFileAtomic).toHaveBeenCalledWith(
        expect.objectContaining({
          path: '/ws/quoted-samples.csv',
          content: 'sample_id,condition,notes\nA1,control,"alpha, beta"\nA2,treated,line two\n',
        })
      );
    });
  });

  it('can hide and re-show the first row as a column label row without changing file bytes', async () => {
    mockFile('sample,condition,notes\nA1,control,"alpha, beta"\nA2,treated,"line two"\n');

    render(<TabularFileViewerTab filePath="/ws/quoted-samples.csv" />);

    expect(await screen.findByTestId('tabular-file-viewer')).toBeInTheDocument();
    const toggle = screen.getByRole('switch', { name: /first row/i });
    const grid = screen.getByTestId('table-grid');
    const body = grid.querySelector('tbody') as HTMLElement;

    expect(toggle).toHaveAttribute('aria-checked', 'true');
    expect(
      within(screen.getByTestId('table-column-letters-row')).getByText('A')
    ).toBeInTheDocument();
    expect(
      within(screen.getByTestId('table-column-labels-row')).getByText('sample')
    ).toBeInTheDocument();
    expect(within(body).queryByText('sample')).not.toBeInTheDocument();

    fireEvent.click(toggle);

    expect(toggle).toHaveAttribute('aria-checked', 'false');
    expect(
      within(screen.getByTestId('table-column-letters-row')).getByText('A')
    ).toBeInTheDocument();
    expect(screen.queryByTestId('table-column-labels-row')).not.toBeInTheDocument();
    expect(within(body).getByText('sample')).toBeInTheDocument();
    expect(screen.getByText(/3 rows/)).toBeInTheDocument();
    expect(screen.queryByText('unsaved')).not.toBeInTheDocument();

    fireEvent.click(toggle);

    expect(toggle).toHaveAttribute('aria-checked', 'true');
    expect(
      within(screen.getByTestId('table-column-letters-row')).getByText('A')
    ).toBeInTheDocument();
    expect(
      within(screen.getByTestId('table-column-labels-row')).getByText('sample')
    ).toBeInTheDocument();
    expect(within(body).queryByText('sample')).not.toBeInTheDocument();
    expect(screen.getByText(/2 data rows/)).toBeInTheDocument();

    await editCell('control', 'edited');
    fireEvent.click(screen.getByRole('button', { name: /^save$/i }));

    await waitFor(() => {
      expect(mocks.writeTextFileAtomic).toHaveBeenCalledWith(
        expect.objectContaining({
          path: '/ws/quoted-samples.csv',
          content: 'sample,condition,notes\nA1,edited,"alpha, beta"\nA2,treated,line two\n',
        })
      );
    });
  });

  it('shows a raw-text fallback action when parsing fails', async () => {
    mockFile('sample,notes\nA1,"unterminated\nA2,ok\n');

    render(<TabularFileViewerTab filePath="/ws/bad.csv" />);

    expect(await screen.findByTestId('tabular-file-fallback')).toBeInTheDocument();
    expect(screen.getByText(/could not be parsed as a CSV table/i)).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /open as text/i }));

    await waitFor(() => {
      expect(mocks.openInFocusedPanel).toHaveBeenCalledWith('text', '/ws/bad.csv', 'bad.csv');
    });
  });

  it('returns a read-time ENOENT to the canvas missing-file state', async () => {
    mocks.stat.mockResolvedValue({ size: 64, isFile: true, isDirectory: false, mtime: 0 });
    mocks.readTextFile.mockRejectedValue(
      new Error("Error invoking remote method 'fs:readTextFile': ENOENT: no such file")
    );

    render(<TabularFileViewerTab filePath="/ws/disappeared-after-stat.csv" />);

    await waitFor(() => {
      expect(mocks.updateTabByEntityId).toHaveBeenCalledWith('/ws/disappeared-after-stat.csv', {
        loadStatus: 'missing',
        fileSizeBytes: undefined,
      });
    });
    expect(screen.queryByText('Failed to open table')).not.toBeInTheDocument();
    expect(screen.queryByText(/ENOENT|no such file/i)).not.toBeInTheDocument();
  });

  it('streams a 2 MB 12,025-row CSV without truncation, toggles first-row labels, and closes on unmount', async () => {
    const sizeBytes = 2 * 1024 * 1024;
    mocks.stat.mockResolvedValue({ size: sizeBytes, isFile: true, isDirectory: false, mtime: 0 });
    const initialRows = [
      ['gene_id', 'symbol', 'score'],
      ...Array.from({ length: 256 }, (_, i) => [`G${i + 1}`, `SYM_${i + 1}`, `${(i + 1) * 0.5}`]),
    ];
    const open = vi.fn().mockResolvedValue({
      ok: true as const,
      sessionId: 'stream-csv-1',
      format: 'csv' as const,
      sizeBytes,
      hasHeader: true,
      firstRow: initialRows[0],
      initialRows,
      totalSourceRows: 12_025,
      totalColumns: 3,
      bytesIndexed: sizeBytes,
      indexingComplete: true,
    });
    const readRows = vi.fn().mockImplementation(async ({ startRow, count, firstRowAsHeader }) => {
      const totalRows = 12_025 - (firstRowAsHeader ? 1 : 0);
      const end = Math.min(totalRows, startRow + count);
      const rows = [];
      for (let r = startRow; r < end; r++) {
        const sourceRow = r + (firstRowAsHeader ? 1 : 0);
        rows.push({
          sourceRow,
          dataRow: r,
          cells:
            sourceRow === 0
              ? initialRows[0]
              : [`G${sourceRow}`, `SYM_${sourceRow}`, `${sourceRow * 0.5}`],
        });
      }
      return {
        rows,
        totalRows,
        totalSourceRows: 12_025,
        totalColumns: 3,
        indexingComplete: true,
      };
    });
    const close = vi.fn().mockResolvedValue(undefined);
    mocks.tabularFiles = {
      open,
      readRows,
      search: vi.fn(),
      cancelSearch: vi.fn().mockResolvedValue(undefined),
      close,
      onSessionUpdated: vi.fn(() => () => {}),
    };

    const view = render(<TabularFileViewerTab filePath="/ws/variants.csv" />);

    expect(await screen.findByTestId('tabular-file-viewer')).toBeInTheDocument();
    expect(open).toHaveBeenCalledWith(
      expect.objectContaining({ path: '/ws/variants.csv', format: 'csv' })
    );
    expect(mocks.readTextFile).not.toHaveBeenCalled();
    expect(mocks.readTextFileSlice).not.toHaveBeenCalled();
    expect(screen.getByTestId('table-grid')).toHaveAttribute('data-virtualized', 'true');
    expect(screen.getByText('read-only')).toBeInTheDocument();
    expect(screen.queryByText('preview only')).not.toBeInTheDocument();
    expect(screen.queryByText(/showing first 1,000 rows/i)).not.toBeInTheDocument();
    expect(screen.getByText(/12,024 data rows x 3 cols · 2\.0 MB/)).toBeInTheDocument();
    expect(
      within(screen.getByTestId('table-column-labels-row')).getByText('gene_id')
    ).toBeInTheDocument();
    expect(screen.getByText('SYM_1')).toBeInTheDocument();

    const toggle = screen.getByRole('switch', { name: /first row/i });
    expect(toggle).toHaveAttribute('aria-checked', 'true');
    fireEvent.click(toggle);

    expect(toggle).toHaveAttribute('aria-checked', 'false');
    expect(screen.queryByTestId('table-column-labels-row')).not.toBeInTheDocument();
    expect(screen.getByText(/12,025 rows x 3 cols · 2\.0 MB/)).toBeInTheDocument();
    expect(
      within(screen.getByTestId('virtualized-table-body')).getByText('gene_id')
    ).toBeInTheDocument();

    view.unmount();
    expect(close).toHaveBeenCalledWith('stream-csv-1');
  });

  it('streams a 284 MB 385,740-row TSV with live indexing progress updates and streaming search', async () => {
    const sizeBytes = 284 * 1024 * 1024;
    mocks.stat.mockResolvedValue({ size: sizeBytes, isFile: true, isDirectory: false, mtime: 0 });
    const initialRows = [
      ['#tax_id', 'GeneID', 'Symbol'],
      ['9606', '1', 'A1BG'],
      ['9606', '2', 'A2M'],
    ];
    let emitUpdate: ((event: TabularFileSessionUpdateEvent) => void) | null = null;
    let indexedSourceRows = 10_001;
    let indexingDone = false;
    const close = vi.fn().mockResolvedValue(undefined);
    const search = vi.fn().mockResolvedValue({
      searchId: 'stream-tsv-1:search:1',
      matchCount: 1,
      totalMatchesCapped: false,
      complete: true,
    });
    const cancelSearch = vi.fn().mockResolvedValue(undefined);
    const readRows = vi.fn().mockImplementation(async ({ searchId }) => {
      if (searchId) {
        return {
          rows: [{ sourceRow: 200_000, dataRow: 199_999, cells: ['9606', '7157', 'TP53'] }],
          totalRows: 1,
          totalSourceRows: indexedSourceRows,
          totalColumns: 16,
          indexingComplete: indexingDone,
        };
      }
      return {
        rows: [
          { sourceRow: 1, dataRow: 0, cells: initialRows[1] },
          { sourceRow: 2, dataRow: 1, cells: initialRows[2] },
        ],
        totalRows: indexedSourceRows - 1,
        totalSourceRows: indexedSourceRows,
        totalColumns: 16,
        indexingComplete: indexingDone,
      };
    });
    mocks.tabularFiles = {
      open: vi.fn().mockResolvedValue({
        ok: true as const,
        sessionId: 'stream-tsv-1',
        format: 'tsv' as const,
        sizeBytes,
        hasHeader: true,
        firstRow: initialRows[0],
        initialRows,
        totalSourceRows: indexedSourceRows,
        totalColumns: 16,
        bytesIndexed: Math.round(sizeBytes * 0.35),
        indexingComplete: indexingDone,
      }),
      readRows,
      search,
      cancelSearch,
      close,
      onSessionUpdated: vi.fn((listener) => {
        emitUpdate = listener;
        return () => {
          emitUpdate = null;
        };
      }),
    };

    const view = render(<TabularFileViewerTab filePath="/ws/gene_info.tsv" />);

    expect(await screen.findByTestId('tabular-file-viewer')).toBeInTheDocument();
    expect(
      screen.getByText(/10,000\+ data rows \(indexing 35%\) x 16 cols · 284\.0 MB/)
    ).toBeInTheDocument();
    expect(screen.queryByText(/preview only/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/showing first/i)).not.toBeInTheDocument();

    act(() => {
      indexedSourceRows = 385_740;
      indexingDone = true;
      emitUpdate?.({
        kind: 'index',
        sessionId: 'stream-tsv-1',
        totalSourceRows: indexedSourceRows,
        totalColumns: 16,
        bytesIndexed: sizeBytes,
        indexingComplete: indexingDone,
      });
    });

    expect(screen.getByText(/385,739 data rows x 16 cols · 284\.0 MB/)).toBeInTheDocument();

    fireEvent.keyDown(screen.getByTestId('table-grid'), { key: 'f', ctrlKey: true });
    const searchInput = screen.getByTestId('table-search-input');
    fireEvent.change(searchInput, { target: { value: 'TP53' } });

    await waitFor(() => {
      expect(search).toHaveBeenCalledWith(
        expect.objectContaining({
          sessionId: 'stream-tsv-1',
          query: 'TP53',
          firstRowAsHeader: true,
        })
      );
    });
    expect(await screen.findByText('TP53')).toBeInTheDocument();
    expect(screen.getByTestId('table-search-count')).toHaveTextContent('1/385,739');

    fireEvent.keyDown(searchInput, { key: 'Escape' });
    await waitFor(() => {
      expect(cancelSearch).toHaveBeenCalledWith(
        expect.objectContaining({ sessionId: 'stream-tsv-1' })
      );
    });

    view.unmount();
    expect(close).toHaveBeenCalledWith('stream-tsv-1');
  });

  it('captures an index completion event emitted before open() finishes resolving', async () => {
    const sizeBytes = 2 * 1024 * 1024;
    mocks.stat.mockResolvedValue({ size: sizeBytes, isFile: true, isDirectory: false, mtime: 0 });
    const initialRows = [
      ['gene', 'pvalue'],
      ['Gnai3', '0.76'],
    ];
    let emitUpdate: ((event: TabularFileSessionUpdateEvent) => void) | null = null;
    const close = vi.fn().mockResolvedValue(undefined);
    mocks.tabularFiles = {
      open: vi.fn().mockImplementation(async () => {
        emitUpdate?.({
          kind: 'index',
          sessionId: 'stream-race-1',
          totalSourceRows: 12_025,
          totalColumns: 2,
          bytesIndexed: sizeBytes,
          indexingComplete: true,
        });
        return {
          ok: true as const,
          sessionId: 'stream-race-1',
          format: 'csv' as const,
          sizeBytes,
          hasHeader: true,
          firstRow: initialRows[0],
          initialRows,
          totalSourceRows: 1_400,
          totalColumns: 2,
          bytesIndexed: 256 * 1024,
          indexingComplete: false,
        };
      }),
      readRows: vi.fn().mockResolvedValue({
        rows: [{ sourceRow: 1, dataRow: 0, cells: initialRows[1] }],
        totalRows: 12_024,
        totalSourceRows: 12_025,
        totalColumns: 2,
        indexingComplete: true,
      }),
      search: vi.fn(),
      cancelSearch: vi.fn().mockResolvedValue(undefined),
      close,
      onSessionUpdated: vi.fn((listener) => {
        emitUpdate = listener;
        return () => {
          emitUpdate = null;
        };
      }),
    };

    const view = render(<TabularFileViewerTab filePath="/ws/fast-race.csv" />);

    expect(await screen.findByTestId('tabular-file-viewer')).toBeInTheDocument();
    expect(screen.getByText(/12,024 data rows x 2 cols · 2\.0 MB/)).toBeInTheDocument();
    expect(screen.queryByText(/indexing/i)).not.toBeInTheDocument();

    view.unmount();
    expect(close).toHaveBeenCalledWith('stream-race-1');
  });
});
