// @vitest-environment node
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { Worker } from 'node:worker_threads';
import { build } from 'esbuild';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import * as XLSX from 'xlsx';

let workerPath: string;
vi.mock('./tabular-file-worker-entry?nodeWorker', () => ({
  default: () => new Worker(workerPath),
}));

const ipcMock = vi.hoisted(() => {
  type Handler = (...args: unknown[]) => unknown;
  const handlers = new Map<string, Handler>();
  return {
    handlers,
    ipcMain: {
      handle: vi.fn((channel: string, listener: Handler) => {
        handlers.set(channel, listener);
      }),
      removeHandler: vi.fn((channel: string) => {
        handlers.delete(channel);
      }),
      on: vi.fn(),
      removeListener: vi.fn(),
    },
  };
});

vi.mock('electron', () => ({
  app: { getPath: () => tmpdir() },
  ipcMain: ipcMock.ipcMain,
  ipcRenderer: {
    invoke: vi.fn(),
    send: vi.fn(),
    on: vi.fn(),
    removeListener: vi.fn(),
  },
}));

import { EventEmitter } from 'node:events';
import type { TabularFileSessionUpdateEvent } from '../shared/ipc/tabular-files.contract';
import { registerTabularFilesIpc } from './features/tabular-files';
import { TabularFileSessionRegistry } from './tabular-file-session';

function waitForEvent(
  events: TabularFileSessionUpdateEvent[],
  predicate: (event: TabularFileSessionUpdateEvent) => boolean,
  timeoutMs = 10_000
): Promise<TabularFileSessionUpdateEvent> {
  const existing = events.find(predicate);
  if (existing) return Promise.resolve(existing);
  return new Promise((resolve, reject) => {
    const startedAt = Date.now();
    const timer = setInterval(() => {
      const found = events.find(predicate);
      if (found) {
        clearInterval(timer);
        resolve(found);
        return;
      }
      if (Date.now() - startedAt > timeoutMs) {
        clearInterval(timer);
        reject(new Error('Timed out waiting for tabular session update event.'));
      }
    }, 10);
  });
}

describe('TabularFileSessionRegistry', () => {
  let dir = '';
  let largeCsvPath = '';
  const largeDataRowCount = 15_000;
  let registry: TabularFileSessionRegistry;

  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), 'dnaforge-tabular-session-'));
    workerPath = join(dir, 'tabular-worker.cjs');
    await build({
      entryPoints: [join(import.meta.dirname, 'tabular-file-worker-entry.ts')],
      outfile: workerPath,
      platform: 'node',
      format: 'cjs',
      bundle: true,
    });
    largeCsvPath = join(dir, 'large-dataset.csv');
    const lines: string[] = ['gene_id,sample,expression,pathway,notes'];
    const pad = 'x'.repeat(110);
    for (let i = 1; i <= largeDataRowCount; i++) {
      const marker =
        i === 14_950 ? 'TAIL_NEEDLE_ALPHA' : i === 14_951 ? 'TAIL_NEEDLE_BETA' : `note_${i}`;
      lines.push(
        `GENE_${i},SAMPLE_${i % 16},${(i * 0.25).toFixed(2)},PATHWAY_${i % 10},"${marker}_${pad}"`
      );
    }
    await writeFile(largeCsvPath, `${lines.join('\n')}\n`, 'utf8');
  });

  afterEach(async () => {
    if (registry) {
      await registry.closeAll();
    }
  });

  afterAll(async () => {
    if (dir) {
      await rm(dir, { recursive: true, force: true });
    }
  });

  function createRegistry(maxSessionsPerOwner?: number): TabularFileSessionRegistry {
    registry = new TabularFileSessionRegistry({
      resolveSafePath: async (filePath) => filePath,
      ...(maxSessionsPerOwner !== undefined ? { maxSessionsPerOwner } : {}),
    });
    return registry;
  }

  it('opens a multi-megabyte CSV immediately, indexes progressively, and reads random windows with and without header mode', async () => {
    const reg = createRegistry();
    const updates: TabularFileSessionUpdateEvent[] = [];

    const opened = await reg.open(
      1,
      { path: largeCsvPath, format: 'csv', initialPageSize: 128 },
      (ev) => updates.push(ev)
    );
    expect(opened.ok).toBe(true);
    if (!opened.ok) return;

    expect(opened.sizeBytes).toBeGreaterThan(2 * 1024 * 1024);
    expect(opened.hasHeader).toBe(true);
    expect(opened.firstRow).toEqual(['gene_id', 'sample', 'expression', 'pathway', 'notes']);
    expect(opened.initialRows.length).toBe(128);
    expect(opened.indexingComplete).toBe(false);
    expect(opened.totalSourceRows).toBeLessThan(largeDataRowCount + 1);
    expect(opened.totalColumns).toBe(5);

    const doneEvent = await waitForEvent(
      updates,
      (ev) => ev.kind === 'index' && ev.sessionId === opened.sessionId && ev.indexingComplete
    );
    expect(doneEvent.kind).toBe('index');
    if (doneEvent.kind !== 'index') return;
    expect(doneEvent.totalSourceRows).toBe(largeDataRowCount + 1);
    expect(doneEvent.totalColumns).toBe(5);
    expect(doneEvent.bytesIndexed).toBe(opened.sizeBytes);
    expect(doneEvent.indexError).toBeUndefined();

    const startWithHeader = await reg.readRows(1, {
      sessionId: opened.sessionId,
      startRow: 0,
      count: 2,
      firstRowAsHeader: true,
    });
    expect(startWithHeader.totalRows).toBe(largeDataRowCount);
    expect(startWithHeader.totalSourceRows).toBe(largeDataRowCount + 1);
    expect(startWithHeader.indexingComplete).toBe(true);
    expect(startWithHeader.rows.map((r) => [r.sourceRow, r.dataRow, r.cells[0]])).toEqual([
      [1, 0, 'GENE_1'],
      [2, 1, 'GENE_2'],
    ]);

    const startWithoutHeader = await reg.readRows(1, {
      sessionId: opened.sessionId,
      startRow: 0,
      count: 2,
      firstRowAsHeader: false,
    });
    expect(startWithoutHeader.totalRows).toBe(largeDataRowCount + 1);
    expect(startWithoutHeader.rows.map((r) => [r.sourceRow, r.dataRow, r.cells[0]])).toEqual([
      [0, 0, 'gene_id'],
      [1, 1, 'GENE_1'],
    ]);

    const midWithHeader = await reg.readRows(1, {
      sessionId: opened.sessionId,
      startRow: 7499,
      count: 2,
      firstRowAsHeader: true,
    });
    expect(midWithHeader.rows.map((r) => [r.sourceRow, r.dataRow, r.cells[0]])).toEqual([
      [7500, 7499, 'GENE_7500'],
      [7501, 7500, 'GENE_7501'],
    ]);

    const midWithoutHeader = await reg.readRows(1, {
      sessionId: opened.sessionId,
      startRow: 7500,
      count: 2,
      firstRowAsHeader: false,
    });
    expect(midWithoutHeader.rows.map((r) => [r.sourceRow, r.dataRow, r.cells[0]])).toEqual([
      [7500, 7500, 'GENE_7500'],
      [7501, 7501, 'GENE_7501'],
    ]);

    const tailWithHeader = await reg.readRows(1, {
      sessionId: opened.sessionId,
      startRow: 14_998,
      count: 10,
      firstRowAsHeader: true,
    });
    expect(tailWithHeader.rows.map((r) => [r.sourceRow, r.dataRow, r.cells[0]])).toEqual([
      [14_999, 14_998, 'GENE_14999'],
      [15_000, 14_999, 'GENE_15000'],
    ]);

    const tailWithoutHeader = await reg.readRows(1, {
      sessionId: opened.sessionId,
      startRow: 14_999,
      count: 10,
      firstRowAsHeader: false,
    });
    expect(tailWithoutHeader.rows.map((r) => [r.sourceRow, r.dataRow, r.cells[0]])).toEqual([
      [14_999, 14_999, 'GENE_14999'],
      [15_000, 15_000, 'GENE_15000'],
    ]);
  });

  it('handles quoted multi-line cells, TSV with embedded commas, UTF-8 BOM, and CRLF', async () => {
    const reg = createRegistry();
    const tsvPath = join(dir, 'complex.tsv');
    const content =
      '\uFEFFgene\tdescription\tscore\r\n' +
      'BRCA1\t"multi\r\nline, with ""quotes"", and commas"\t0.95\r\n' +
      'TP53\tplain,value,ok\t0.88\r\n' +
      'MYC\t"unicode café 🧬"\t0.77';
    await writeFile(tsvPath, content, 'utf8');

    const opened = await reg.open(1, { path: tsvPath, format: 'tsv' }, () => {});
    expect(opened.ok).toBe(true);
    if (!opened.ok) return;

    expect(opened.indexingComplete).toBe(true);
    expect(opened.hasHeader).toBe(true);
    expect(opened.totalSourceRows).toBe(4);
    expect(opened.totalColumns).toBe(3);
    expect(opened.firstRow).toEqual(['gene', 'description', 'score']);

    const page = await reg.readRows(1, {
      sessionId: opened.sessionId,
      startRow: 0,
      count: 10,
      firstRowAsHeader: true,
    });
    expect(page.rows).toEqual([
      {
        sourceRow: 1,
        dataRow: 0,
        cells: ['BRCA1', 'multi\r\nline, with "quotes", and commas', '0.95'],
      },
      {
        sourceRow: 2,
        dataRow: 1,
        cells: ['TP53', 'plain,value,ok', '0.88'],
      },
      {
        sourceRow: 3,
        dataRow: 2,
        cells: ['MYC', 'unicode café 🧬', '0.77'],
      },
    ]);
  });

  it('streams full-file search to tail rows, skips header row when configured, and supports cancellation', async () => {
    const reg = createRegistry();
    const updates: TabularFileSessionUpdateEvent[] = [];

    const opened = await reg.open(1, { path: largeCsvPath, format: 'csv' }, (ev) =>
      updates.push(ev)
    );
    expect(opened.ok).toBe(true);
    if (!opened.ok) return;

    await waitForEvent(
      updates,
      (ev) => ev.kind === 'index' && ev.sessionId === opened.sessionId && ev.indexingComplete
    );

    const searchUpdates: TabularFileSessionUpdateEvent[] = [];
    const searchStart = await reg.search(
      1,
      {
        sessionId: opened.sessionId,
        searchId: 'tail-search',
        query: 'tail_needle_',
        firstRowAsHeader: true,
      },
      (ev) => searchUpdates.push(ev)
    );
    expect(searchStart.searchId).toBe('tail-search');
    expect(searchStart.complete).toBe(false);

    const searchDone = await waitForEvent(
      searchUpdates,
      (ev) => ev.kind === 'search' && ev.searchId === 'tail-search' && ev.complete
    );
    expect(searchDone.kind).toBe('search');
    if (searchDone.kind !== 'search') return;
    expect(searchDone.matchCount).toBe(2);
    expect(searchDone.totalMatchesCapped).toBe(false);

    const matched = await reg.readRows(1, {
      sessionId: opened.sessionId,
      startRow: 0,
      count: 10,
      firstRowAsHeader: true,
      searchId: 'tail-search',
    });
    expect(matched.totalRows).toBe(2);
    expect(matched.rows.map((r) => [r.sourceRow, r.dataRow, r.cells[0]])).toEqual([
      [14_950, 14_949, 'GENE_14950'],
      [14_951, 14_950, 'GENE_14951'],
    ]);

    const headerSkipUpdates: TabularFileSessionUpdateEvent[] = [];
    await reg.search(
      1,
      {
        sessionId: opened.sessionId,
        searchId: 'header-skip',
        query: 'gene_id',
        firstRowAsHeader: true,
      },
      (ev) => headerSkipUpdates.push(ev)
    );
    const headerSkipDone = await waitForEvent(
      headerSkipUpdates,
      (ev) => ev.kind === 'search' && ev.searchId === 'header-skip' && ev.complete
    );
    expect(headerSkipDone.kind === 'search' && headerSkipDone.matchCount).toBe(0);

    const headerIncludeUpdates: TabularFileSessionUpdateEvent[] = [];
    await reg.search(
      1,
      {
        sessionId: opened.sessionId,
        searchId: 'header-include',
        query: 'gene_id',
        firstRowAsHeader: false,
      },
      (ev) => headerIncludeUpdates.push(ev)
    );
    const headerIncludeDone = await waitForEvent(
      headerIncludeUpdates,
      (ev) => ev.kind === 'search' && ev.searchId === 'header-include' && ev.complete
    );
    expect(headerIncludeDone.kind === 'search' && headerIncludeDone.matchCount).toBe(1);
    const headerRow = await reg.readRows(1, {
      sessionId: opened.sessionId,
      startRow: 0,
      count: 5,
      firstRowAsHeader: false,
      searchId: 'header-include',
    });
    expect(headerRow.rows.map((r) => [r.sourceRow, r.dataRow, r.cells[0]])).toEqual([
      [0, 0, 'gene_id'],
    ]);

    const cancelUpdates: TabularFileSessionUpdateEvent[] = [];
    const inflight = await reg.search(
      1,
      {
        sessionId: opened.sessionId,
        searchId: 'cancel-me',
        query: 'GENE_',
        firstRowAsHeader: true,
      },
      (ev) => cancelUpdates.push(ev)
    );
    expect(inflight.complete).toBe(false);
    reg.cancelSearch(1, { sessionId: opened.sessionId, searchId: 'cancel-me' });
    await new Promise((resolve) => setTimeout(resolve, 60));
    expect(
      cancelUpdates.some((ev) => ev.kind === 'search' && ev.searchId === 'cancel-me' && ev.complete)
    ).toBe(false);
  });

  it('opens an xlsx workbook with more than 1,500 rows without any 1,000-row cap and supports search', async () => {
    const reg = createRegistry();
    const workbookPath = join(dir, 'large-workbook.xlsx');
    const sheetRows: (string | number)[][] = [['well', 'clone', 'concentration']];
    for (let i = 1; i <= 1600; i++) {
      sheetRows.push([
        `W${i}`,
        i === 1550 ? 'CLONE_SPECIAL_1550' : `CLONE_${i}`,
        Number((i * 1.5).toFixed(1)),
      ]);
    }
    const book = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet(sheetRows), 'PlateData');
    const xlsxBytes = XLSX.write(book, { type: 'buffer', bookType: 'xlsx' }) as Buffer;
    await writeFile(workbookPath, xlsxBytes);

    const opened = await reg.open(
      1,
      { path: workbookPath, format: 'workbook', initialPageSize: 100 },
      () => {}
    );
    expect(opened.ok).toBe(true);
    if (!opened.ok) return;

    expect(opened.format).toBe('workbook');
    expect(opened.indexingComplete).toBe(true);
    expect(opened.hasHeader).toBe(true);
    expect(opened.totalSourceRows).toBe(1601);
    expect(opened.totalColumns).toBe(3);
    expect(opened.initialRows.length).toBe(100);

    const pastCap = await reg.readRows(1, {
      sessionId: opened.sessionId,
      startRow: 1598,
      count: 10,
      firstRowAsHeader: true,
    });
    expect(pastCap.totalRows).toBe(1600);
    expect(pastCap.rows).toEqual([
      { sourceRow: 1599, dataRow: 1598, cells: ['W1599', 'CLONE_1599', '2398.5'] },
      { sourceRow: 1600, dataRow: 1599, cells: ['W1600', 'CLONE_1600', '2400'] },
    ]);

    const searchEvents: TabularFileSessionUpdateEvent[] = [];
    const searchRes = await reg.search(
      1,
      {
        sessionId: opened.sessionId,
        searchId: 'wb-search',
        query: 'clone_special_1550',
        firstRowAsHeader: true,
      },
      (ev) => searchEvents.push(ev)
    );
    expect(searchRes.complete).toBe(true);
    expect(searchRes.matchCount).toBe(1);

    const found = await reg.readRows(1, {
      sessionId: opened.sessionId,
      startRow: 0,
      count: 5,
      firstRowAsHeader: true,
      searchId: 'wb-search',
    });
    expect(found.rows).toEqual([
      { sourceRow: 1550, dataRow: 1549, cells: ['W1550', 'CLONE_SPECIAL_1550', '2325'] },
    ]);
  });

  it('enforces owner isolation, per-owner session cap eviction, and releaseOwner cleanup', async () => {
    const reg = createRegistry(2);
    const csvPath = join(dir, 'small.csv');
    await writeFile(csvPath, 'colA,colB\n1,2\n3,4\n', 'utf8');

    const s1 = await reg.open(10, { path: csvPath, format: 'csv' }, () => {});
    const s2 = await reg.open(20, { path: csvPath, format: 'csv' }, () => {});
    expect(s1.ok && s2.ok).toBe(true);
    if (!s1.ok || !s2.ok) return;

    await expect(
      reg.readRows(20, {
        sessionId: s1.sessionId,
        startRow: 0,
        count: 5,
        firstRowAsHeader: true,
      })
    ).rejects.toThrow(/session not found/i);

    await expect(
      reg.search(
        20,
        {
          sessionId: s1.sessionId,
          searchId: 'intruder',
          query: '1',
          firstRowAsHeader: true,
        },
        () => {}
      )
    ).rejects.toThrow(/session not found/i);

    await reg.close(20, s1.sessionId);
    const stillOwned = await reg.readRows(10, {
      sessionId: s1.sessionId,
      startRow: 0,
      count: 5,
      firstRowAsHeader: true,
    });
    expect(stillOwned.rows.length).toBe(2);

    const s1b = await reg.open(10, { path: csvPath, format: 'csv' }, () => {});
    const s1c = await reg.open(10, { path: csvPath, format: 'csv' }, () => {});
    expect(s1b.ok && s1c.ok).toBe(true);
    if (!s1b.ok || !s1c.ok) return;

    await expect(
      reg.readRows(10, {
        sessionId: s1.sessionId,
        startRow: 0,
        count: 5,
        firstRowAsHeader: true,
      })
    ).rejects.toThrow(/session not found/i);

    await reg.releaseOwner(10);
    await expect(
      reg.readRows(10, {
        sessionId: s1c.sessionId,
        startRow: 0,
        count: 5,
        firstRowAsHeader: true,
      })
    ).rejects.toThrow(/session not found/i);

    const owner20StillOpen = await reg.readRows(20, {
      sessionId: s2.sessionId,
      startRow: 0,
      count: 5,
      firstRowAsHeader: true,
    });
    expect(owner20StillOpen.rows.length).toBe(2);
  });

  it('grows the initial probe read when the first row exceeds 256 KB', async () => {
    const reg = createRegistry();
    const wideRowPath = join(dir, 'giant-row.csv');
    const hugeCell = 'A'.repeat(300 * 1024);
    await writeFile(wideRowPath, `id,payload\n1,"${hugeCell}"\n2,small\n`, 'utf8');

    const opened = await reg.open(1, { path: wideRowPath, format: 'csv' }, () => {});
    expect(opened.ok).toBe(true);
    if (!opened.ok) return;
    expect(opened.totalSourceRows).toBe(3);
    expect(opened.initialRows[1][1].length).toBe(300 * 1024);
    expect(opened.initialRows[2]).toEqual(['2', 'small']);
  });

  it('rejects malformed quotes, single-column files, binary NUL files, directories, and missing files', async () => {
    const reg = createRegistry();

    const unclosedPath = join(dir, 'unclosed.csv');
    await writeFile(unclosedPath, 'a,b\n1,"never closed\n', 'utf8');
    const unclosed = await reg.open(1, { path: unclosedPath, format: 'csv' }, () => {});
    expect(unclosed.ok).toBe(false);
    if (!unclosed.ok) {
      expect(unclosed.error).toMatch(/unterminated quoted field/i);
      expect(unclosed.sizeBytes).toBeGreaterThan(0);
    }

    const singleColPath = join(dir, 'single.csv');
    await writeFile(singleColPath, 'only_one\n1\n2\n', 'utf8');
    const singleCol = await reg.open(1, { path: singleColPath, format: 'csv' }, () => {});
    expect(singleCol.ok).toBe(false);
    if (!singleCol.ok) {
      expect(singleCol.error).toMatch(/at least two columns/i);
    }

    const binaryPath = join(dir, 'binary.csv');
    await writeFile(binaryPath, Buffer.from([0x61, 0x2c, 0x62, 0x00, 0x0a, 0x31, 0x2c, 0x32]));
    const binary = await reg.open(1, { path: binaryPath, format: 'csv' }, () => {});
    expect(binary.ok).toBe(false);
    if (!binary.ok) {
      expect(binary.error).toMatch(/binary/i);
    }

    const directoryRes = await reg.open(1, { path: dir, format: 'csv' }, () => {});
    expect(directoryRes.ok).toBe(false);

    const missing = await reg.open(
      1,
      { path: join(dir, 'does-not-exist.csv'), format: 'csv' },
      () => {}
    );
    expect(missing.ok).toBe(false);
    if (!missing.ok) {
      expect(missing.sizeBytes).toBeNull();
    }
  });

  it('reports background indexing syntax errors via onUpdate without crashing', async () => {
    const reg = createRegistry();
    const brokenTailPath = join(dir, 'broken-tail.csv');
    const lines = ['colA,colB'];
    const pad = 'v'.repeat(120);
    for (let i = 1; i <= 3000; i++) {
      lines.push(`ROW_${i},${pad}`);
    }
    lines.push('BROKEN,"unterminated');
    await writeFile(brokenTailPath, `${lines.join('\n')}\n`, 'utf8');

    const updates: TabularFileSessionUpdateEvent[] = [];
    const opened = await reg.open(1, { path: brokenTailPath, format: 'csv' }, (ev) =>
      updates.push(ev)
    );
    expect(opened.ok).toBe(true);
    if (!opened.ok) return;
    expect(opened.indexingComplete).toBe(false);

    const terminal = await waitForEvent(
      updates,
      (ev) => ev.kind === 'index' && ev.sessionId === opened.sessionId && ev.indexingComplete
    );
    expect(terminal.kind).toBe('index');
    if (terminal.kind !== 'index') return;
    expect(terminal.indexError).toMatch(/unterminated quoted field/i);
  });

  it('forwards session updates over IPC and releases sessions when the owning sender is destroyed', async () => {
    const reg = createRegistry();
    const dispose = registerTabularFilesIpc(reg);
    try {
      const sentChannels: string[] = [];
      const sentPayloads: TabularFileSessionUpdateEvent[] = [];
      const emitter = new EventEmitter();
      let destroyed = false;
      const mainFrame = { url: 'file:///app/index.html' };
      const sender = Object.assign(emitter, {
        id: 42,
        mainFrame,
        isDestroyed: () => destroyed,
        send: (channel: string, payload: TabularFileSessionUpdateEvent) => {
          sentChannels.push(channel);
          sentPayloads.push(payload);
        },
      });
      const event = { sender, senderFrame: mainFrame };

      const openHandler = ipcMock.handlers.get('tabularFiles:open');
      const readHandler = ipcMock.handlers.get('tabularFiles:readRows');
      expect(openHandler).toBeDefined();
      expect(readHandler).toBeDefined();

      const opened = (await openHandler!(event, {
        path: largeCsvPath,
        format: 'csv',
        initialPageSize: 32,
      })) as { ok: true; sessionId: string };
      expect(opened.ok).toBe(true);

      await waitForEvent(
        sentPayloads,
        (ev) => ev.kind === 'index' && ev.sessionId === opened.sessionId && ev.indexingComplete
      );
      expect(sentChannels.length).toBeGreaterThan(0);
      expect(sentChannels.every((channel) => channel === 'tabularFiles:sessionUpdated')).toBe(true);

      destroyed = true;
      emitter.emit('destroyed');
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(reg.sessionCount).toBe(0);
    } finally {
      dispose();
    }
  });
});
