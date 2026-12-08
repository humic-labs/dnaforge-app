import { useEffect, useMemo, useState, useCallback, useRef, useReducer } from 'react';
import type { Assembly } from '@waypoint/genome-renderer';
import {
  visibleTrackIds,
  type TrackInstance,
  type TrackStack,
  type QuantitativeBin,
} from '@waypoint/genome-data';
import { sha256Hex } from '../../shared/sha256-sync';
import type { TrackViewDocument } from '../../shared/track-view';
import type { SharedSequenceAxis } from './components/shared-sequence-read-model';
import { createBbiSourceSession } from './bbi-source-session';
import { getBbiReaderWorkerClient } from './bbi-reader-runtime';
import { alignmentColumnRuns, visibleReferenceRuns, projectSignalBins } from './projected-signal';

export type AlignedSignal = Extract<TrackInstance, { kind: 'quantitative'; projection: unknown }>;
export const isAlignedSignal = (track: TrackInstance): track is AlignedSignal =>
  track.kind === 'quantitative' && 'projection' in track;
export function useAlignmentSignals(
  doc: TrackViewDocument | undefined,
  stack: TrackStack | undefined,
  bases: string,
  axis: SharedSequenceAxis | undefined,
  revision: string,
  width: number
) {
  const [window, setWindow] = useState({ start: 0, end: 2048, span: 1 });
  const tracks = useMemo(() => stack?.filter(isAlignedSignal) ?? [], [stack]);
  const hasSignals = tracks.length > 0;
  const projection = useMemo(() => {
    if (!axis || !hasSignals) return;
    try {
      return { digest: sha256Hex(bases.toUpperCase()), runs: alignmentColumnRuns(axis), revision };
    } catch (error) {
      return { error: String(error) };
    }
  }, [axis, bases, hasSignals, revision]);
  const binding = useMemo(() => {
    try {
      if (!projection?.runs || !doc || !axis) return { lanes: [], error: projection?.error };
      const visible = visibleTrackIds(stack ?? []);
      const lanes = tracks
        .filter((instance) => visible.has(instance.id))
        .map((instance) => {
          const entry = doc.dataTracks.find((d) => d.trackId === instance.sourceId);
          const { contig, referenceBasesSha256 } = instance.projection;
          const frame = instance.binding.frame;
          if (
            !entry ||
            !entry.source.referenceReceipt.contigMap[contig] ||
            projection.digest !== referenceBasesSha256 ||
            frame.axisRevision !== revision ||
            doc.reference.assemblyId !== frame.referenceId ||
            axis.biologicalLength !== bases.length
          )
            throw Error(
              'The saved signal belongs to different reference bases or alignment columns. Reattach it to this alignment.'
            );
          const assembly: Assembly = {
            id: frame.referenceId,
            displayName: contig,
            totalLengthBp: bases.length,
            chromosomes: [
              {
                chromosome: {
                  id: contig,
                  displayName: contig,
                  length: bases.length,
                  cytobands: [],
                },
                order: 0,
                globalStartBp: 0,
                globalEndBp: bases.length,
              },
            ],
          };
          const sourceKey = JSON.stringify([
            entry.source,
            instance.sourceId,
            frame.referenceId,
            contig,
          ]);
          return { entry, instance, assembly, sourceKey };
        });
      return { lanes, runs: projection.runs };
    } catch (e) {
      return { lanes: [], error: String(e) };
    }
  }, [doc, tracks, stack, projection, axis, bases.length, revision]);
  const runs = useMemo(
    () => (projection?.runs ? visibleReferenceRuns(projection.runs, window.start, window.end) : []),
    [projection, window.start, window.end]
  );
  const queries = useRef(
    new Map<
      string,
      {
        sourceKey: string;
        projection: typeof projection;
        window: typeof window;
        controller: AbortController;
        data?: QuantitativeBin[];
        error?: string;
      }
    >()
  );
  const [generation, notify] = useReducer((n: number) => n + 1, 0);
  useEffect(() => {
    const cache = queries.current;
    return () => {
      for (const query of cache.values()) query.controller.abort();
      cache.clear();
    };
  }, []);
  useEffect(() => {
    const cache = queries.current;
    const visible = new Set(binding.lanes.map((lane) => lane.instance.id));
    const retained = new Set(tracks.map((track) => track.id));
    for (const [id, query] of cache) {
      if (visible.has(id)) continue;
      if (
        !retained.has(id) ||
        !query.data ||
        query.window !== window ||
        query.projection !== projection
      ) {
        query.controller.abort();
        cache.delete(id);
      }
    }
    if (!binding.runs || !binding.lanes.length) return;
    for (const { instance, entry, assembly, sourceKey } of binding.lanes) {
      const previous = cache.get(instance.id);
      if (
        previous &&
        previous.sourceKey === sourceKey &&
        previous.projection === projection &&
        previous.window === window
      )
        continue;
      previous?.controller.abort();
      const controller = new AbortController();
      const query = { sourceKey, projection, window, controller };
      cache.set(instance.id, query);
      const first = runs[0],
        last = runs.at(-1);
      if (!first || !last) {
        cache.set(instance.id, { ...query, data: [] });
        notify();
        continue;
      }
      const contig = instance.projection.contig;
      const load = async () => {
        const reader = getBbiReaderWorkerClient();
        const session = createBbiSourceSession({
          source: entry.source,
          assembly,
          reader,
          format: 'bigwig',
        });
        try {
          const [region] = await session.execute(controller.signal, ({ sourceKey: readerKey }) =>
            reader.queryQuantitative(
              readerKey,
              [
                {
                  refName: entry.source.referenceReceipt.contigMap[contig],
                  start: first.start,
                  end: last.end,
                },
              ],
              window.span,
              controller.signal
            )
          );
          if (controller.signal.aborted) return;
          const bins = Array.from(region.values, (value, i) => ({
            chrom: contig,
            value,
            start: region.starts[i],
            end: region.ends[i],
          }));
          cache.set(instance.id, { ...query, data: projectSignalBins(runs, bins, contig) });
          notify();
        } finally {
          await session.dispose().catch(() => undefined);
        }
      };
      void load().catch((error) => {
        if (controller.signal.aborted) return;
        cache.set(instance.id, { ...query, error: String(error) });
        notify();
      });
    }
  }, [binding, tracks, window, projection, runs]);
  const result = useMemo(() => {
    const data = new Map<string, QuantitativeBin[]>();
    let error = binding.error;
    for (const { instance, sourceKey } of binding.lanes) {
      const query = queries.current.get(instance.id);
      if (
        !query ||
        query.sourceKey !== sourceKey ||
        query.projection !== projection ||
        query.window !== window
      )
        continue;
      if (query.data) data.set(instance.id, query.data);
      error ??= query.error;
    }
    return { data, error };
  }, [binding, projection, window, generation]);
  const setViewport = useCallback(
    (start: number, end: number) => {
      if (!tracks.length) return;
      const span =
          2 ** Math.max(0, Math.ceil(Math.log2(Math.max(1, (end - start) / Math.max(1, width))))),
        step = 512 * span;
      const from = Math.floor(Math.max(0, start) / step) * step,
        to = Math.ceil(end / step) * step;
      setWindow((prev) =>
        prev.start === from && prev.end === to && prev.span === span
          ? prev
          : { start: from, end: to, span }
      );
    },
    [tracks.length, width]
  );
  return {
    binding,
    ...result,
    setViewport,
  };
}
