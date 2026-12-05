import { useEffect, useMemo, useState, useCallback } from 'react';
import type { Assembly } from '@waypoint/genome-renderer';
import type { TrackInstance, TrackStack, QuantitativeBin } from '@waypoint/genome-data';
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
  const tracks = useMemo(
    () => stack?.filter(isAlignedSignal).filter((t) => t.visible) ?? [],
    [stack]
  );
  const binding = useMemo(() => {
    try {
      if (!axis || !doc || !tracks.length) return { lanes: [] };
      const digest = sha256Hex(bases.toUpperCase()),
        runs = alignmentColumnRuns(axis);
      const lanes = tracks.map((instance) => {
        const entry = doc.dataTracks.find((d) => d.trackId === instance.sourceId);
        const { contig, referenceBasesSha256 } = instance.projection;
        const frame = instance.binding.frame;
        if (
          !entry ||
          !entry.source.referenceReceipt.contigMap[contig] ||
          digest !== referenceBasesSha256 ||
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
              chromosome: { id: contig, displayName: contig, length: bases.length, cytobands: [] },
              order: 0,
              globalStartBp: 0,
              globalEndBp: bases.length,
            },
          ],
        };
        return { entry, instance, assembly };
      });
      return { lanes, runs };
    } catch (e) {
      return { lanes: [], error: String(e) };
    }
  }, [doc, tracks, axis, bases, revision]);
  const [loaded, setLoaded] = useState<{
    binding: typeof binding;
    window: typeof window;
    data: Map<string, QuantitativeBin[]>;
    error?: string;
  }>();
  useEffect(() => {
    if (!binding.runs || !binding.lanes.length) return;
    const ctl = new AbortController(),
      reader = getBbiReaderWorkerClient();
    const runs = visibleReferenceRuns(binding.runs, window.start, window.end);
    const first = runs[0],
      last = runs.at(-1);
    if (!first || !last) return;
    const sessions: ReturnType<typeof createBbiSourceSession>[] = [];
    void Promise.all(
      binding.lanes.map(async ({ entry, instance, assembly }) => {
        const contig = instance.projection.contig;
        const session = createBbiSourceSession({
          source: entry.source,
          assembly,
          reader,
          format: 'bigwig',
        });
        sessions.push(session);
        const [region] = await session.execute(ctl.signal, ({ sourceKey }) =>
          reader.queryQuantitative(
            sourceKey,
            [
              {
                refName: entry.source.referenceReceipt.contigMap[contig],
                start: first.start,
                end: last.end,
              },
            ],
            window.span,
            ctl.signal
          )
        );
        const bins = Array.from(region.values, (value, i) => ({
          chrom: contig,
          value,
          start: region.starts[i],
          end: region.ends[i],
        }));
        return [instance.id, projectSignalBins(runs, bins, contig)] as const;
      })
    )
      .then((rows) => {
        if (!ctl.signal.aborted) setLoaded({ binding, window, data: new Map(rows) });
      })
      .catch((e) => {
        if (!ctl.signal.aborted) setLoaded({ binding, window, data: new Map(), error: String(e) });
      })
      .finally(() =>
        Promise.all(sessions.map((session) => session.dispose().catch(() => undefined)))
      );
    return () => ctl.abort();
  }, [binding, window]);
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
    data: loaded?.binding === binding && loaded.window === window ? loaded.data : undefined,
    error: binding.error ?? (loaded?.binding === binding ? loaded.error : undefined),
    setViewport,
  };
}
