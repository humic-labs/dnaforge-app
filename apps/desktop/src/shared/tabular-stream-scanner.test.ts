// @vitest-environment node
import { describe, expect, it } from 'vitest';
import {
  SparseRowCheckpointIndex,
  TabularByteIndexer,
  TabularRowDecoder,
  TabularStreamSearcher,
  inferStreamHeaderRow,
  padRowCells,
} from './tabular-stream-scanner';

const encoder = new TextEncoder();

function feedInChunks(
  bytes: Uint8Array,
  chunkSize: number,
  onChunk: (chunk: Uint8Array) => { ok: boolean; error?: string }
) {
  for (let offset = 0; offset < bytes.byteLength; offset += chunkSize) {
    const res = onChunk(bytes.subarray(offset, Math.min(bytes.byteLength, offset + chunkSize)));
    if (!res.ok) return res;
  }
  return { ok: true as const };
}

function readWindow(
  bytes: Uint8Array,
  index: SparseRowCheckpointIndex,
  delimiter: ',' | '\t',
  startRow: number,
  count: number,
  chunkSize = 17
): string[][] {
  const { byteOffset, skipRows } = index.seek(startRow);
  const decoder = new TabularRowDecoder({
    delimiter,
    skipRows,
    maxRows: count,
    stripLeadingBom: byteOffset === 0,
  });
  const slice = bytes.subarray(byteOffset);
  for (let offset = 0; offset < slice.byteLength; offset += chunkSize) {
    const res = decoder.push(
      slice.subarray(offset, Math.min(slice.byteLength, offset + chunkSize))
    );
    if (!res.ok) throw new Error(res.error);
    if (res.done) return res.rows;
  }
  const done = decoder.finish();
  if (!done.ok) throw new Error(done.error);
  return done.rows;
}

describe('SparseRowCheckpointIndex', () => {
  it('compacts checkpoints in place and doubles stride to stay bounded for arbitrarily many rows', () => {
    const index = new SparseRowCheckpointIndex(2, 8);
    for (let row = 0; row < 200; row++) {
      index.recordRow(row, row * 100);
    }
    expect(index.checkpointCount).toBeLessThanOrEqual(8);
    expect(index.currentStride).toBeGreaterThan(2);

    for (const target of [0, 1, 17, 63, 64, 128, 199]) {
      const seek = index.seek(target);
      expect(seek.startRow + seek.skipRows).toBe(target);
      expect(seek.byteOffset).toBe(seek.startRow * 100);
      expect(seek.skipRows).toBeGreaterThanOrEqual(0);
      expect(seek.skipRows).toBeLessThan(index.currentStride * 2);
    }
  });
});

describe('TabularByteIndexer + TabularRowDecoder', () => {
  it('handles UTF-8 BOM, CRLF, bare CR, empty lines, multi-line quoted cells, and escaped quotes across tiny chunk boundaries', () => {
    const csv =
      '\uFEFFid,note,seq\r\n' +
      '\r\n' +
      '1,"hello ""world""\nline two",ACGT\r\n' +
      '   \n' +
      '2,"comma, inside",TGCA\r' +
      '3,plain,GGGG\n' +
      '4,"emoji 🧬 & café",CCCC';
    const bytes = encoder.encode(csv);

    for (const chunkSize of [1, 2, 3, 7, 19, bytes.byteLength]) {
      const indexer = new TabularByteIndexer(',', { initialStride: 2, maxCheckpoints: 4 });
      const pushRes = feedInChunks(bytes, chunkSize, (c) => indexer.push(c));
      expect(pushRes).toEqual({ ok: true });
      expect(indexer.finish()).toEqual({ ok: true });
      expect(indexer.rowsIndexed).toBe(5);
      expect(indexer.columnsFound).toBe(3);

      const all = readWindow(bytes, indexer.index, ',', 0, 10, chunkSize);
      expect(all).toEqual([
        ['id', 'note', 'seq'],
        ['1', 'hello "world"\nline two', 'ACGT'],
        ['2', 'comma, inside', 'TGCA'],
        ['3', 'plain', 'GGGG'],
        ['4', 'emoji 🧬 & café', 'CCCC'],
      ]);

      expect(readWindow(bytes, indexer.index, ',', 3, 2, chunkSize)).toEqual([
        ['3', 'plain', 'GGGG'],
        ['4', 'emoji 🧬 & café', 'CCCC'],
      ]);
    }
  });

  it('indexes and randomly seeks across 5,000 TSV rows with bounded checkpoints', () => {
    const lines = ['gene\tlog2fc\tpadj\tnote'];
    for (let i = 1; i <= 5000; i++) {
      lines.push(`GENE_${i}\t${(i * 0.125).toFixed(3)}\t1e-4\t"row ""${i}"" comma, ok"`);
    }
    const bytes = encoder.encode(`${lines.join('\n')}\n`);
    const indexer = new TabularByteIndexer('\t', { initialStride: 16, maxCheckpoints: 32 });
    expect(feedInChunks(bytes, 4096, (c) => indexer.push(c))).toEqual({ ok: true });
    expect(indexer.finish()).toEqual({ ok: true });

    expect(indexer.rowsIndexed).toBe(5001);
    expect(indexer.columnsFound).toBe(4);
    expect(indexer.index.checkpointCount).toBeLessThanOrEqual(32);

    expect(readWindow(bytes, indexer.index, '\t', 0, 2)).toEqual([
      ['gene', 'log2fc', 'padj', 'note'],
      ['GENE_1', '0.125', '1e-4', 'row "1" comma, ok'],
    ]);
    expect(readWindow(bytes, indexer.index, '\t', 2500, 3)).toEqual([
      ['GENE_2500', '312.500', '1e-4', 'row "2500" comma, ok'],
      ['GENE_2501', '312.625', '1e-4', 'row "2501" comma, ok'],
      ['GENE_2502', '312.750', '1e-4', 'row "2502" comma, ok'],
    ]);
    expect(readWindow(bytes, indexer.index, '\t', 5000, 5)).toEqual([
      ['GENE_5000', '625.000', '1e-4', 'row "5000" comma, ok'],
    ]);
  });

  it('reports RFC 4180 quote syntax errors consistently', () => {
    const unterminated = new TabularByteIndexer(',');
    unterminated.push(encoder.encode('a,b\n1,"oops\n'));
    expect(unterminated.finish()).toEqual({ ok: false, error: 'Unterminated quoted field.' });

    const trailing = new TabularByteIndexer(',');
    expect(trailing.push(encoder.encode('a,b\n"x"y,2\n'))).toEqual({
      ok: false,
      error: 'Unexpected text after closing quote.',
    });

    const unexpected = new TabularByteIndexer(',');
    expect(unexpected.push(encoder.encode('a,b\nx"y,2\n'))).toEqual({
      ok: false,
      error: 'Unexpected quote in an unquoted field.',
    });
  });

  it('infers headers and pads ragged rows without truncating wider rows', () => {
    expect(
      inferStreamHeaderRow([
        ['gene', 'pvalue'],
        ['Gnai3', '0.01'],
      ])
    ).toBe(true);
    expect(
      inferStreamHeaderRow([
        ['', 'gene'],
        ['1', 'Gnai3'],
      ])
    ).toBe(false);
    expect(padRowCells(['a', 'b'], 4)).toEqual(['a', 'b', '', '']);
    expect(padRowCells(['a', 'b', 'c'], 2)).toEqual(['a', 'b', 'c']);
  });
});

describe('TabularStreamSearcher', () => {
  it('matches ASCII and Unicode queries case-insensitively across chunk boundaries without crossing cell delimiters', () => {
    const csv =
      '\uFEFFgene,desc\n' +
      'Gnai3,"alpha ""quoted"" beta"\n' +
      'Cdc45,ab,cd\n' +
      'Krt14,"Café gene"\n' +
      'Trp53,"line1\nSPECIAL_TOKEN"\n';
    const bytes = encoder.encode(csv);

    const runSearch = (query: string, skipFirstRow: boolean, chunkSize = 3) => {
      const matches: number[] = [];
      const searcher = new TabularStreamSearcher({
        delimiter: ',',
        query,
        skipFirstRow,
        onMatch: (row) => {
          matches.push(row);
          return true;
        },
      });
      expect(feedInChunks(bytes, chunkSize, (c) => searcher.push(c))).toEqual({ ok: true });
      expect(searcher.finish()).toEqual({ ok: true });
      return matches;
    };

    expect(runSearch('gene', true)).toEqual([3]);
    expect(runSearch('gene', false)).toEqual([0, 3]);
    expect(runSearch('quoted', true)).toEqual([1]);
    expect(runSearch('ab,cd', true)).toEqual([]);
    expect(runSearch('café', true)).toEqual([3]);
    expect(runSearch('special_token', true)).toEqual([4]);
  });
});
