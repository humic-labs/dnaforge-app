import type { SequenceReadTrackData } from './sequence-read-track-renderer';

export const readCallInk = {
  light: { mutation: 0x991b28, mixed: 0x783d09, padding: 0x666666 },
  dark: { mutation: 0xffb4ac, mixed: 0xffd18a, padding: 0xb0b0b0 },
} as const;

export const alignmentPaddingDash = { widthScale: 0.70, opacity: 0.55 } as const;

export function readVariantMark(scale: number, detail: number, lane: 'alignment' | 'sanger') {
  const overviewAlpha = 0.32 * (1 - detail);
  return {
    width: Math.max(1.5, scale),
    substitutionAlpha: overviewAlpha + (lane === 'sanger' ? 0.16 : 0.2) * detail,
    gapAlpha: overviewAlpha + (lane === 'sanger' ? 0.22 : 0.2) * detail,
  };
}

export interface ReadVariantRun {
  start: number;
  end: number;
  gap: boolean;
}

export function readVariantRuns(
  changes: Iterable<number>,
  gaps: Iterable<number>
): ReadVariantRun[] {
  const byColumn = new Map<number, boolean>();
  for (const column of changes) byColumn.set(column, false);
  for (const column of gaps) byColumn.set(column, true);
  const runs: ReadVariantRun[] = [];
  for (const [column, gap] of [...byColumn].sort(([a], [b]) => a - b)) {
    const last = runs[runs.length - 1];
    if (last && last.end === column && last.gap === gap) last.end++;
    else runs.push({ start: column, end: column + 1, gap });
  }
  return runs;
}

export function firstVariantRunAfter(runs: readonly ReadVariantRun[], column: number): number {
  let low = 0;
  let high = runs.length;
  while (low < high) {
    const mid = (low + high) >>> 1;
    if (runs[mid].end <= column) low = mid + 1;
    else high = mid;
  }
  return low;
}

type SangerData = Extract<SequenceReadTrackData, { kind: 'sanger' }>;
interface SangerVariants {
  mutations: Set<number>;
  deletions: Set<number>;
  runs: ReadVariantRun[];
}
const variantsByRead = new WeakMap<SangerData, SangerVariants>();

export function sangerVariants(data: SangerData): SangerVariants {
  const cached = variantsByRead.get(data);
  if (cached) return cached;
  const cycle = data.cycleLength;
  const normalize = (column: number) => (cycle ? ((column % cycle) + cycle) % cycle : column);
  const substitutions = data.mutationColumns.map(normalize);
  const deletions = new Set(data.deletionColumns.map(normalize));
  const insertions = (data.insertionColumns ?? []).map(normalize);
  const result = {
    mutations: new Set([...substitutions, ...deletions, ...insertions]),
    deletions,
    runs: readVariantRuns(substitutions, [...deletions, ...insertions]),
  };
  variantsByRead.set(data, result);
  return result;
}
