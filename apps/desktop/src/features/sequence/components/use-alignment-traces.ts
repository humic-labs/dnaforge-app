import { useCallback, useLayoutEffect, useMemo, useState } from 'react';
import {
  decodeSequenceDocument,
  reverseComplement,
  type TraceData,
} from '@waypoint/sequence-utils';
import { rotateTrace } from '../../trace/rotate-trace';
import { reverseComplementTrace } from '../../trace/public';
import { platform } from '../../../platform';
import { sha256Hex } from '../../../shared/sha256-sync';
import {
  retainedEvidencePaths,
  resolveAlignmentQueryPath,
  type VerificationTrack,
} from '../../alignment-manager/public/trace-source';
import { buildAlignedChromatogramOptions } from '../tracks/aligned-chromatogram';
import type { ChromatogramLaneOptions } from '../tracks/chromatogram-lane';

type TraceRows = ReadonlyMap<string, ChromatogramLaneOptions>;
type TraceResult = { rows: TraceRows; missing: string[] };
const empty: TraceResult = { rows: new Map(), missing: [] };

type Tracks = readonly VerificationTrack[];
async function loadAlignmentTraces(
  referencePath: string | null,
  reference: string,
  tracks: Tracks
): Promise<TraceResult> {
  const sources = tracks.filter((track) => /\.(ab1|abi)$/i.test(track.queryPath));
  if (!sources.length || !reference || !referencePath) return empty;
  const runs = new Map<string, ReturnType<typeof retainedEvidencePaths>>();
  const load = async (track: VerificationTrack): Promise<[string, ChromatogramLaneOptions]> => {
    let source = resolveAlignmentQueryPath(track.queryPath, referencePath);
    let expectedHash: string | undefined;
    if (track.evidenceRunId) {
      const paths =
        runs.get(track.evidenceRunId) ?? retainedEvidencePaths(referencePath, track.evidenceRunId);
      runs.set(track.evidenceRunId, paths);
      const run = await paths;
      const frozen = run.queryPaths.get(track.id);
      expectedHash = run.queryHashes.get(track.id);
      if (!frozen || !expectedHash)
        throw new Error('The saved alignment has no trace for this read.');
      source = frozen;
    }
    const bytes = await platform().fs.readFile(source);
    if (expectedHash && expectedHash !== `sha256:${sha256Hex(bytes)}`)
      throw new Error('The saved trace has changed.');
    const { sequence: read } = decodeSequenceDocument(bytes, {
      path: source,
    });
    const trace = read.metadata?.trace as TraceData | undefined;
    if (!trace) throw new Error('No chromatogram was recorded for this read.');
    const alignment = track.alignment;
    const calls = alignment.alignedQuery.replace(/-/g, '').toUpperCase();
    const forward = read.sequence.toUpperCase();
    const opposite = reverseComplement(forward);
    if (calls === forward && calls === opposite)
      throw new Error('The orientation of this read is ambiguous.');
    let reverse = calls !== forward && calls === opposite;
    let start = 0;
    if (calls !== forward && calls !== opposite) {
      if (calls.length !== forward.length || track.testedReference?.topology !== 'circular')
        throw new Error('The saved read no longer matches its alignment.');
      const origins = [forward, opposite].map((sequence) => {
        const doubled = sequence + sequence;
        const first = doubled.indexOf(calls);
        const next = doubled.indexOf(calls, first + 1);
        return first >= 0 && (next < 0 || next >= sequence.length) ? first : -1;
      });
      if (origins[0] >= 0 === origins[1] >= 0)
        throw new Error('The original read origin cannot be resolved.');
      reverse = origins[1] >= 0;
      start = reverse ? origins[1] : origins[0];
    }
    const orientedSequence = reverse ? reverseComplement(read.sequence) : read.sequence;
    const sourceBaseIndices = trace.peakPositions.map((_, index) => {
      const oriented = (index + start) % calls.length;
      return reverse ? calls.length - oriented - 1 : oriented;
    });
    const orientedTrace = rotateTrace(reverse ? reverseComplementTrace(trace) : trace, start);
    const matchedReference = alignment.alignedReference.replace(/-/g, '').toUpperCase();
    const doubled = (reference + reference).toUpperCase();
    const offset = alignment.referenceOffset ?? doubled.indexOf(matchedReference);
    if (
      (alignment.referenceOffset === undefined &&
        doubled.indexOf(matchedReference, offset + 1) < reference.length &&
        doubled.indexOf(matchedReference, offset + 1) !== -1) ||
      offset < 0 ||
      offset >= reference.length ||
      doubled.slice(offset, offset + matchedReference.length) !== matchedReference
    )
      throw new Error('The saved alignment no longer matches its reference.');
    const { laneOptions } = buildAlignedChromatogramOptions({
      referenceSequence: reference,
      trace: orientedTrace,
      readSequence: orientedSequence.slice(start) + orientedSequence.slice(0, start),
      readQuality: read.quality?.length
        ? sourceBaseIndices.map((i) => read.quality![i])
        : undefined,
      alignedQuery: alignment.alignedQuery,
      alignedReference: alignment.alignedReference,
      referenceOffset: offset,
      includeInsertionColumns: true,
    });
    return [
      track.id,
      {
        ...laneOptions,
        sourceBaseIndices,
        sourcePeakPositions: sourceBaseIndices.map((i) => trace.peakPositions[i]),
        cycleLength:
          offset + matchedReference.length > reference.length ? reference.length : undefined,
      },
    ];
  };
  const results = await Promise.allSettled(sources.map(load));
  const rows = new Map<string, ChromatogramLaneOptions>();
  const missing: string[] = [];
  results.forEach((result, i) => {
    if (result.status === 'fulfilled') rows.set(...result.value);
    else {
      missing.push(sources[i].label);
      console.warn('Could not load the aligned chromatogram.', result.reason);
    }
  });
  return { rows, missing };
}

function createTraceLoader(referencePath: string | null, reference: string) {
  type Entry = { tracks: Tracks; promise: Promise<TraceResult>; result?: TraceResult };
  let latest: Entry | undefined;
  return {
    get(tracks: Tracks) {
      if (latest?.tracks === tracks) return latest;
      const entry: Entry = {
        tracks,
        promise: loadAlignmentTraces(referencePath, reference, tracks),
      };
      entry.promise = entry.promise.then((result) => {
        entry.result = result;
        return result;
      });
      latest = entry;
      return entry;
    },
    peek(tracks: Tracks) {
      return latest?.tracks === tracks ? latest.result : undefined;
    },
  };
}

export function useAlignmentTraces(
  referencePath: string | null,
  reference: string,
  tracks: Tracks,
  pinnedRevision?: string
) {
  const loader = useMemo(
    () => createTraceLoader(referencePath, reference),
    [referencePath, reference, pinnedRevision]
  );
  const [displayed, setDisplayed] = useState<{
    loader: typeof loader;
    tracks: Tracks;
    reference: string;
    pinnedRevision?: string;
    result: TraceResult;
  }>();
  useLayoutEffect(() => {
    let active = true;
    const publish = (result: TraceResult) => {
      if (active) setDisplayed({ loader, tracks, reference, pinnedRevision, result });
    };
    const entry = loader.get(tracks);
    if (entry.result) publish(entry.result);
    else void entry.promise.then(publish);
    return () => {
      active = false;
    };
  }, [tracks, loader, reference, pinnedRevision]);
  const prepare = useCallback((next: Tracks) => loader.get(next).promise, [loader]);
  const samePinnedTrace =
    referencePath &&
    pinnedRevision &&
    displayed?.pinnedRevision === pinnedRevision &&
    displayed.reference === reference;
  const previous =
    displayed?.tracks === tracks && (displayed.loader === loader || samePinnedTrace)
      ? displayed.result
      : empty;
  return { ...(loader.peek(tracks) ?? previous), prepare };
}
