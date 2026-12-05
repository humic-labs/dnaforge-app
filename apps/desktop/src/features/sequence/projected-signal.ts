import type { QuantitativeBin } from '@waypoint/genome-data';
import type { SharedSequenceAxis } from './components/shared-sequence-read-model';

export interface ColumnRun {
  start: number;
  end: number;
  column: number;
}

export function alignmentColumnRuns(axis: SharedSequenceAxis): ColumnRun[] {
  const runs: ColumnRun[] = [];
  let previous = -1;
  for (let pos = 0; pos < axis.biologicalLength; pos++) {
    const column = axis.bioToColumn(pos);
    if (
      column == null ||
      column <= previous ||
      column >= axis.length ||
      axis.columnToBio(column) !== pos
    )
      throw new Error('The signal requires a complete, forward reference-to-column mapping.');
    const last = runs.at(-1);
    if (last && column === previous + 1) last.end++;
    else runs.push({ start: pos, end: pos + 1, column });
    previous = column;
  }
  return runs;
}

export function visibleReferenceRuns(runs: readonly ColumnRun[], start: number, end: number) {
  return runs.flatMap((run) => {
    const from = Math.max(run.start, start - run.column + run.start);
    const to = Math.min(run.end, end - run.column + run.start);
    return to > from ? [{ start: from, end: to, column: run.column + from - run.start }] : [];
  });
}

export function projectSignalBins(
  runs: readonly ColumnRun[],
  bins: readonly QuantitativeBin[],
  chrom: string
) {
  return bins.flatMap((bin) => {
    if (!Number.isFinite(bin.value) || bin.chrom !== chrom) return [];
    let lo = 0,
      hi = runs.length;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (runs[mid].end <= bin.start) lo = mid + 1;
      else hi = mid;
    }
    const result: QuantitativeBin[] = [];
    for (let i = lo; i < runs.length && runs[i].start < bin.end; i++) {
      const r = runs[i],
        start = Math.max(r.start, bin.start),
        end = Math.min(r.end, bin.end);
      if (end > start)
        result.push({
          chrom,
          start: r.column + start - r.start,
          end: r.column + end - r.start,
          value: bin.value,
        });
    }
    return result;
  });
}
