import type { PileupReferenceInterval } from '@waypoint/genome-data';
import {
  tileKeyString,
  tileSpanBp,
  type Assembly,
  type TileCache,
  type TileEntry,
  type VisibleTile,
} from '@waypoint/genome-renderer';

import { isUcscTilePayload, type UcscRenderableRecord } from './ucsc-tile-source';

export type TrackCoverageKind = 'exact' | 'coarse-fallback' | 'partial' | 'empty';

export interface MultiLodCompositionResult {
  readonly records: ReadonlyArray<UcscRenderableRecord>;
  readonly coverage: TrackCoverageKind;
  readonly exactCoreReady: boolean;
  readonly hasDisplayableData: boolean;
  readonly pendingIntervals: ReadonlyArray<PileupReferenceInterval>;
  readonly signature: string;
  readonly exactTileCount: number;
  readonly fallbackTileCount: number;
  readonly totalCoreTiles: number;
}

interface SlotContribution {
  readonly entry: TileEntry;
  readonly clipStart?: number;
  readonly clipEnd?: number;
}

export function composeMultiLodViewport(input: {
  readonly assembly: Assembly;
  readonly cache: TileCache;
  readonly sourceId: string;
  readonly scientificKind: string;
  readonly targetLevel: number;
  readonly maxLevel: number;
  readonly coreTiles: ReadonlyArray<VisibleTile>;
  readonly haloTiles: ReadonlyArray<VisibleTile>;
}): MultiLodCompositionResult {
  const {
    assembly,
    cache,
    sourceId,
    scientificKind,
    targetLevel,
    maxLevel,
    coreTiles,
    haloTiles,
  } = input;

  const sortedCore = [...coreTiles].sort((left, right) => left.index - right.index);
  const sortedHalo = [...haloTiles].sort((left, right) => left.index - right.index);

  const contributions: SlotContribution[] = [];
  const signatureParts: string[] = [];
  const pendingIntervals: PileupReferenceInterval[] = [];
  let exactTileCount = 0;
  let fallbackTileCount = 0;

  for (const tile of sortedCore) {
    const exactKey = { sourceId, level: targetLevel, index: tile.index };
    const exactEntry = cache.peek(exactKey);
    if (exactEntry?.state === 'ready') {
      exactTileCount += 1;
      contributions.push({ entry: exactEntry });
      signatureParts.push(`E:${tileKeyString(exactKey)}`);
      continue;
    }

    const slotStart = tile.globalStart;
    const slotEnd = Math.min(tile.globalEnd, assembly.totalLengthBp);
    pendingIntervals.push({
      startBp: slotStart,
      endBp: slotEnd,
      state: 'pending',
    });

    const fallback = findBestFallbackEntries(
      cache,
      sourceId,
      targetLevel,
      maxLevel,
      slotStart,
      slotEnd
    );
    if (fallback.length > 0) {
      fallbackTileCount += 1;
      for (const entry of fallback) {
        contributions.push({ entry, clipStart: slotStart, clipEnd: slotEnd });
        signatureParts.push(`F:${tileKeyString(entry.key)}:${slotStart}-${slotEnd}`);
      }
    }
  }

  const exactCoreReady = sortedCore.length > 0 && exactTileCount === sortedCore.length;

  if (exactCoreReady && sortedHalo.length > 0) {
    for (const halo of sortedHalo) {
      const haloKey = { sourceId, level: targetLevel, index: halo.index };
      const haloEntry = cache.peek(haloKey);
      if (haloEntry?.state === 'ready') {
        contributions.push({ entry: haloEntry });
        signatureParts.push(`H:${tileKeyString(haloKey)}`);
      }
    }
  }

  let coverage: TrackCoverageKind;
  if (sortedCore.length === 0 || exactCoreReady) {
    coverage = 'exact';
  } else if (exactTileCount + fallbackTileCount === sortedCore.length) {
    coverage = 'coarse-fallback';
  } else if (exactTileCount + fallbackTileCount > 0) {
    coverage = 'partial';
  } else {
    coverage = 'empty';
  }

  const hasDisplayableData = exactTileCount > 0 || fallbackTileCount > 0;
  const records = hasDisplayableData
    ? scientificKind === 'quantitative'
      ? composeQuantitativeContributions(contributions)
      : composeIntervalContributions(contributions)
    : [];

  return {
    records,
    coverage,
    exactCoreReady,
    hasDisplayableData,
    pendingIntervals: exactCoreReady ? [] : pendingIntervals,
    signature: `L${targetLevel}|${signatureParts.join('|')}`,
    exactTileCount,
    fallbackTileCount,
    totalCoreTiles: sortedCore.length,
  };
}

function findBestFallbackEntries(
  cache: TileCache,
  sourceId: string,
  targetLevel: number,
  maxLevel: number,
  slotStart: number,
  slotEnd: number
): TileEntry[] {
  if (slotEnd <= slotStart) return [];

  for (let level = targetLevel + 1; level <= maxLevel; level += 1) {
    const span = tileSpanBp(level);
    const i0 = Math.max(0, Math.floor(slotStart / span));
    const i1 = Math.max(i0, Math.floor((slotEnd - 1) / span));
    const found: TileEntry[] = [];
    for (let index = i0; index <= i1; index += 1) {
      const entry = cache.peek({ sourceId, level, index });
      if (entry?.state === 'ready') found.push(entry);
    }
    if (found.length > 0) return found;
  }

  const maxFinerDepth = Math.max(0, targetLevel - 2);
  for (let level = targetLevel - 1; level >= maxFinerDepth; level -= 1) {
    const span = tileSpanBp(level);
    const i0 = Math.max(0, Math.floor(slotStart / span));
    const i1 = Math.max(i0, Math.floor((slotEnd - 1) / span));
    const found: TileEntry[] = [];
    for (let index = i0; index <= i1; index += 1) {
      const entry = cache.peek({ sourceId, level, index });
      if (entry?.state === 'ready') found.push(entry);
    }
    if (found.length > 0) return found;
  }

  return [];
}

function recordsFromContribution(contribution: SlotContribution): UcscRenderableRecord[] {
  if (!isUcscTilePayload(contribution.entry.data?.payload)) return [];
  const raw = contribution.entry.data.payload.records;
  if (contribution.clipStart === undefined || contribution.clipEnd === undefined) {
    return raw as UcscRenderableRecord[];
  }
  const clipStart = contribution.clipStart;
  const clipEnd = contribution.clipEnd;
  const clipped: UcscRenderableRecord[] = [];
  for (const record of raw) {
    if (record.end <= clipStart || record.start >= clipEnd) continue;
    clipped.push(record);
  }
  return clipped;
}

function composeQuantitativeContributions(
  contributions: ReadonlyArray<SlotContribution>
): ReadonlyArray<UcscRenderableRecord> {
  const all: UcscRenderableRecord[] = [];
  let needsSort = false;
  let lastStart = Number.NEGATIVE_INFINITY;
  let nonQuantitative = false;

  for (const contribution of contributions) {
    for (const record of recordsFromContribution(contribution)) {
      if (!('value' in record)) {
        nonQuantitative = true;
      }
      if (record.start < lastStart) needsSort = true;
      lastStart = record.start;
      all.push(record);
    }
  }

  if (nonQuantitative) {
    return deduplicateRecords(all);
  }

  if (needsSort) {
    all.sort((left, right) => left.start - right.start || left.end - right.end);
  }

  const unique: UcscRenderableRecord[] = [];
  let previous: UcscRenderableRecord | null = null;
  for (const record of all) {
    if (
      previous &&
      'value' in previous &&
      'value' in record &&
      previous.chrom === record.chrom &&
      previous.start === record.start &&
      previous.end === record.end &&
      previous.value === record.value
    ) {
      continue;
    }
    unique.push(record);
    previous = record;
  }
  return unique;
}

function composeIntervalContributions(
  contributions: ReadonlyArray<SlotContribution>
): ReadonlyArray<UcscRenderableRecord> {
  const collected: UcscRenderableRecord[] = [];
  for (const contribution of contributions) {
    collected.push(...recordsFromContribution(contribution));
  }
  return deduplicateRecords(collected);
}

function deduplicateRecords(
  records: ReadonlyArray<UcscRenderableRecord>
): ReadonlyArray<UcscRenderableRecord> {
  const seen = new Set<string>();
  const unique: UcscRenderableRecord[] = [];
  for (const record of records) {
    const identity = recordIdentity(record);
    if (seen.has(identity)) continue;
    seen.add(identity);
    unique.push(record);
  }
  unique.sort((left, right) => left.start - right.start || left.end - right.end);
  return unique;
}

function recordIdentity(record: UcscRenderableRecord): string {
  if ('id' in record && typeof record.id === 'string') return `variant\u0000${record.id}`;
  const transcriptId = 'transcriptId' in record ? record.transcriptId : '';
  const name = 'name' in record ? (record.name ?? '') : '';
  const value = 'value' in record ? String(record.value) : '';
  return [record.chrom, record.start, record.end, transcriptId, name, value].join('\u0000');
}
