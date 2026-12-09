import { describe, expect, it, vi } from 'vitest';
import type { UcscTrackSource } from '@waypoint/genome-data';
import type { Assembly } from '@waypoint/genome-renderer';

import type { Lane } from './lane-contract-store';
import {
  UcscTrackStreamingController,
  type UcscStreamingDebug,
} from './ucsc-track-streaming-controller';

describe('UCSC visible tiles under cache pressure', () => {
  it('stops automatic retries after repeated transient failures, then permits an explicit retry', async () => {
    vi.useFakeTimers();
    const assembly: Assembly = {
      id: 'retry-reference',
      displayName: 'Retry reference',
      totalLengthBp: 1024,
      chromosomes: [
        {
          chromosome: { id: 'chr1', displayName: 'chr1', length: 1024, cytobands: [] },
          globalStartBp: 0,
          globalEndBp: 1024,
          order: 0,
        },
      ],
    };
    const source = { fingerprint: 'retry-source', scientificKind: 'interval' } as UcscTrackSource;
    const lane: Lane = {
      visible: true,
      dataset: {
        kind: 'annotation',
        trackType: 'generic-interval',
        trackId: 'retry-track',
        label: 'Retry track',
        records: [],
      },
      source,
    };
    let debug: UcscStreamingDebug | undefined;
    const fetchTile = vi.fn(async (level: number, index: number) => ({
      key: { sourceId: 'retry-source', level, index },
      state: 'error' as const,
      count: 0,
      byteSize: 0,
      errorReason: 'Service unavailable',
      errorRetryable: true,
    }));
    const controller = new UcscTrackStreamingController({
      assembly,
      lanes: [lane],
      target: {
        getRenderer: () => null,
        requestRender: vi.fn(),
        publishDebug: (next) => {
          debug = next;
        },
      },
      createSource: () => ({
        id: 'retry-source',
        trackId: 'retry-track',
        source,
        levelRange: [0, 0],
        fetchTile,
      }),
    });
    try {
      controller.setViewport({ globalStart: 0, globalEnd: 1024, viewportPx: 1024 });
      await vi.advanceTimersByTimeAsync(60_000);
      expect(debug?.status).toBe('error');
      expect(debug?.recoveringTrackIds).toEqual([]);
      const attempts = fetchTile.mock.calls.length;
      await vi.advanceTimersByTimeAsync(300_000);
      expect(fetchTile).toHaveBeenCalledTimes(attempts);
      controller.retryFailedTiles();
      await vi.advanceTimersByTimeAsync(1);
      expect(fetchTile.mock.calls.length).toBeGreaterThan(attempts);
      expect(debug?.recoveringTrackIds).toEqual(['retry-track']);
    } finally {
      controller.dispose();
      vi.useRealTimers();
    }
  });
  it('preserves the surviving source and its published data across hide, show, and remove', async () => {
    const assembly: Assembly = {
      id: 'two-track-reference',
      displayName: 'Two-track reference',
      totalLengthBp: 4096,
      chromosomes: [
        {
          chromosome: { id: 'chr1', displayName: 'chr1', length: 4096, cytobands: [] },
          globalStartBp: 0,
          globalEndBp: 4096,
          order: 0,
        },
      ],
    };
    const source: UcscTrackSource = {
      admissionVersion: 1,
      uri: 'ucsc://two-track-reference/a',
      formatId: 'ucsc-native',
      readerKind: 'ucsc-rest',
      scientificKind: 'interval',
      assemblyId: assembly.id,
      referenceReceipt: {
        assemblyId: assembly.id,
        referenceSignature: 'reference',
        sourceSignature: 'source-a',
        contigMap: { chr1: 'chr1' },
        checkedContigs: 1,
        status: 'compatible',
        checkedAt: '2026-09-29T00:00:00.000Z',
      },
      provenance: {
        provider: 'ucsc',
        sourceKind: 'ucsc-native',
        catalogId: 'two-track-reference:a',
        ucscGenome: 'two-track-reference',
        track: 'a',
        label: 'A',
      },
      fingerprint: 'source-a',
    };
    const lane = (id: string): Lane => ({
      visible: true,
      dataset: {
        kind: 'annotation',
        trackType: 'generic-interval',
        trackId: id,
        label: id,
        records: [],
      },
      source:
        id === 'a'
          ? source
          : {
              ...source,
              uri: 'ucsc://two-track-reference/b',
              fingerprint: 'source-b',
              provenance: { ...source.provenance, catalogId: 'two-track-reference:b', track: 'b' },
            },
    });
    const a = lane('a');
    const b = lane('b');
    const fetches = new Map<string, number>();
    let debug: UcscStreamingDebug | undefined;
    const setTrackData = vi.fn();
    const renderer = { hasTrackInstance: () => true, setTrackData };
    const controller = new UcscTrackStreamingController({
      assembly,
      lanes: [a, b],
      target: {
        getRenderer: () => renderer,
        requestRender: vi.fn(),
        publishDebug: (next) => {
          debug = next;
        },
      },
      createSource: ({ trackId, source: admitted }) => ({
        id: `source:${trackId}`,
        trackId,
        source: admitted,
        levelRange: [0, 2],
        fetchTile: async (level, index) => {
          fetches.set(trackId, (fetches.get(trackId) ?? 0) + 1);
          return {
            key: { sourceId: `source:${trackId}`, level, index },
            state: 'ready',
            count: 1,
            byteSize: 32,
            payload: { records: [{ chrom: 'chr1', start: index * 1024, end: index * 1024 + 10 }] },
          };
        },
      }),
    });
    try {
      controller.setViewport({ globalStart: 0, globalEnd: 1024, viewportPx: 1024 });
      await vi.waitFor(() => expect(debug?.status).toBe('ready'));
      const aFetches = fetches.get('a');
      setTrackData.mockClear();

      controller.updateActiveLanes([a]);
      controller.refreshPresentationOwner();
      expect(debug?.status).toBe('ready');
      expect(debug?.trackIds).toEqual(['a']);
      expect(fetches.get('a')).toBe(aFetches);
      expect(setTrackData).not.toHaveBeenCalledWith('a', expect.anything());

      setTrackData.mockClear();
      controller.updateActiveLanes([a, b]);
      controller.refreshPresentationOwner();
      await vi.waitFor(() => expect(debug?.status).toBe('ready'));
      expect(fetches.get('a')).toBe(aFetches);
      expect(setTrackData).not.toHaveBeenCalledWith('a', expect.anything());
      expect(setTrackData).toHaveBeenCalledWith(
        'b',
        expect.objectContaining({ records: expect.any(Array) })
      );

      setTrackData.mockClear();
      controller.updateActiveLanes([b]);
      controller.refreshPresentationOwner();
      expect(fetches.get('b')).toBeGreaterThan(0);
      expect(setTrackData).not.toHaveBeenCalledWith('b', expect.anything());
    } finally {
      controller.dispose();
    }
  });

  it('finishes a large visible interval view and a later pan when prefetch exceeds the cache budget', async () => {
    const assembly: Assembly = {
      id: 'pressure-reference',
      displayName: 'Pressure reference',
      totalLengthBp: 4096,
      chromosomes: [
        {
          chromosome: { id: 'chr1', displayName: 'chr1', length: 4096, cytobands: [] },
          globalStartBp: 0,
          globalEndBp: 4096,
          order: 0,
        },
      ],
    };
    const source: UcscTrackSource = {
      admissionVersion: 1,
      uri: 'https://example.org/large.bb',
      formatId: 'bigbed',
      readerKind: 'bbi',
      scientificKind: 'interval',
      assemblyId: assembly.id,
      referenceReceipt: {
        assemblyId: assembly.id,
        referenceSignature: 'reference',
        sourceSignature: 'source',
        contigMap: { chr1: 'chr1' },
        checkedContigs: 1,
        status: 'compatible',
        checkedAt: '2026-09-29T00:00:00.000Z',
      },
      provenance: {
        provider: 'ucsc',
        sourceKind: 'ucsc-native',
        catalogId: 'pressure:large',
        ucscGenome: 'pressure',
        track: 'large',
        label: 'Large intervals',
      },
      fingerprint: 'pressure-source',
    };
    const lane: Lane = {
      visible: true,
      dataset: {
        kind: 'annotation',
        trackType: 'generic-interval',
        trackId: 'large',
        label: 'Large intervals',
        records: [],
      },
      source,
    };
    let debug: UcscStreamingDebug | undefined;
    const setTrackData = vi.fn();
    const controller = new UcscTrackStreamingController({
      assembly,
      lanes: [lane],
      target: {
        getRenderer: () => ({ hasTrackInstance: () => true, setTrackData }),
        requestRender: vi.fn(),
        publishDebug: (next) => {
          debug = next;
        },
      },
      createSource: () => ({
        id: 'pressure-source',
        trackId: 'large',
        source,
        levelRange: [0, 2],
        fetchTile: async (level, index) => ({
          key: { sourceId: 'pressure-source', level, index },
          state: 'ready',
          count: 1,
          byteSize: 48 * 1024 * 1024,
          payload: {
            records: [
              {
                chrom: 'chr1',
                start: index * 1024 * 2 ** level,
                end: index * 1024 * 2 ** level + 10,
              },
            ],
          },
        }),
      }),
    });
    try {
      controller.setViewport({ globalStart: 0, globalEnd: 2048, viewportPx: 2048 });
      await vi.waitFor(() => expect(debug?.status).toBe('ready'));
      expect(setTrackData).toHaveBeenLastCalledWith('large', {
        records: [
          { chrom: 'chr1', start: 0, end: 10 },
          { chrom: 'chr1', start: 1024, end: 1034 },
        ],
      });

      controller.setViewport({ globalStart: 2048, globalEnd: 4096, viewportPx: 2048 });
      await vi.waitFor(() => expect(debug?.status).toBe('ready'));
      expect(setTrackData).toHaveBeenLastCalledWith('large', {
        records: [
          { chrom: 'chr1', start: 2048, end: 2058 },
          { chrom: 'chr1', start: 3072, end: 3082 },
        ],
      });
    } finally {
      controller.dispose();
    }
  });

  it('renders clipped coarse fallback during zoom-in without blanking and upgrades atomically on exact ready', async () => {
    const assembly: Assembly = {
      id: 'zoom-fallback-ref',
      displayName: 'Zoom fallback reference',
      totalLengthBp: 4096,
      chromosomes: [
        {
          chromosome: { id: 'chr1', displayName: 'chr1', length: 4096, cytobands: [] },
          globalStartBp: 0,
          globalEndBp: 4096,
          order: 0,
        },
      ],
    };
    const source = {
      fingerprint: 'zoom-signal',
      scientificKind: 'quantitative',
      uri: 'https://hgdownload.soe.ucsc.edu/goldenPath/hg38/signal.bw',
    } as UcscTrackSource;
    const lane: Lane = {
      visible: true,
      dataset: {
        kind: 'quantitative',
        trackType: 'quantitative',
        trackId: 'sig-1',
        label: 'Signal 1',
        records: [],
        quantitativePresentation: {
          version: 1,
          graph: 'bar',
          showRange: true,
          smoothingSigmaBins: 0,
          scale: { mode: 'robust-global', transform: 'linear' },
        },
      },
      source,
    };

    const pendingFine = new Map<
      string,
      (value: {
        key: { sourceId: string; level: number; index: number };
        state: 'ready';
        count: number;
        byteSize: number;
        payload: { records: Array<{ chrom: string; start: number; end: number; value: number }> };
      }) => void
    >();
    let debug: UcscStreamingDebug | undefined;
    const setTrackData = vi.fn();
    const controller = new UcscTrackStreamingController({
      assembly,
      lanes: [lane],
      target: {
        getRenderer: () => ({ hasTrackInstance: () => true, setTrackData }),
        requestRender: vi.fn(),
        publishDebug: (next) => {
          debug = next;
        },
      },
      createSource: () => ({
        id: 'zoom-signal',
        trackId: 'sig-1',
        source,
        levelRange: [0, 2],
        fetchTile: (level, index) => {
          if (level === 2) {
            return Promise.resolve({
              key: { sourceId: 'zoom-signal', level, index },
              state: 'ready',
              count: 2,
              byteSize: 128,
              payload: {
                records: [
                  { chrom: 'chr1', start: 0, end: 1024, value: 10 },
                  { chrom: 'chr1', start: 2048, end: 3072, value: 20 },
                ],
              },
            });
          }
          return new Promise((resolve) => {
            pendingFine.set(`${level}:${index}`, resolve);
          });
        },
      }),
    });

    try {
      controller.setViewport({ globalStart: 0, globalEnd: 4096, viewportPx: 256 });
      await vi.waitFor(() => expect(debug?.status).toBe('ready'));
      expect(debug?.coverageByTrackId?.['sig-1']).toBe('exact');

      controller.setViewport({ globalStart: 0, globalEnd: 512, viewportPx: 1024 });
      expect(debug?.status).toBe('loading');
      expect(debug?.coverageByTrackId?.['sig-1']).toBe('coarse-fallback');
      expect(setTrackData).toHaveBeenLastCalledWith('sig-1', {
        records: [{ chrom: 'chr1', start: 0, end: 1024, value: 10 }],
      });

      const resolveCore = pendingFine.get('0:0');
      expect(resolveCore).toBeTypeOf('function');
      resolveCore!({
        key: { sourceId: 'zoom-signal', level: 0, index: 0 },
        state: 'ready',
        count: 1,
        byteSize: 64,
        payload: { records: [{ chrom: 'chr1', start: 100, end: 200, value: 42 }] },
      });
      await vi.waitFor(() => expect(debug?.status).toBe('ready'));
      expect(debug?.coverageByTrackId?.['sig-1']).toBe('exact');
      expect(setTrackData).toHaveBeenLastCalledWith('sig-1', {
        records: [{ chrom: 'chr1', start: 100, end: 200, value: 42 }],
      });
    } finally {
      controller.dispose();
    }
  });

  it('coordinates shared origin backoff across sibling tracks while keeping independent origins healthy', async () => {
    vi.useFakeTimers();
    const assembly: Assembly = {
      id: 'multi-origin-ref',
      displayName: 'Multi-origin reference',
      totalLengthBp: 4096,
      chromosomes: [
        {
          chromosome: { id: 'chr1', displayName: 'chr1', length: 4096, cytobands: [] },
          globalStartBp: 0,
          globalEndBp: 4096,
          order: 0,
        },
      ],
    };
    const makeLane = (trackId: string, uri: string): Lane => ({
      visible: true,
      dataset: {
        kind: 'quantitative',
        trackType: 'quantitative',
        trackId,
        label: trackId,
        records: [],
        quantitativePresentation: {
          version: 1,
          graph: 'bar',
          showRange: true,
          smoothingSigmaBins: 0,
          scale: { mode: 'robust-global', transform: 'linear' },
        },
      },
      source: {
        fingerprint: trackId,
        scientificKind: 'quantitative',
        uri,
      } as UcscTrackSource,
    });

    const lanes = [
      makeLane('ucsc-1', 'https://hgdownload.soe.ucsc.edu/goldenPath/hg38/k562.bw'),
      makeLane('ucsc-2', 'https://hgdownload.soe.ucsc.edu/goldenPath/hg38/a549.bw'),
      makeLane('ucsc-3', 'https://hgdownload.soe.ucsc.edu/goldenPath/hg38/adipose.bw'),
      makeLane('s3-atac', 'https://s3.amazonaws.com/bucket/atac.bw'),
    ];
    let ucscAvailable = false;
    const fetchCounts = new Map<string, number>();
    const resetOrigins = vi.fn().mockResolvedValue(undefined);
    let debug: UcscStreamingDebug | undefined;
    const setTrackData = vi.fn();

    const controller = new UcscTrackStreamingController({
      assembly,
      lanes,
      resetOrigins,
      target: {
        getRenderer: () => ({ hasTrackInstance: () => true, setTrackData }),
        requestRender: vi.fn(),
        publishDebug: (next) => {
          debug = next;
        },
      },
      createSource: ({ trackId, source }) => ({
        id: `src:${trackId}`,
        trackId,
        source,
        levelRange: [0, 2],
        fetchTile: async (level, index) => {
          fetchCounts.set(trackId, (fetchCounts.get(trackId) ?? 0) + 1);
          if (trackId === 's3-atac' || ucscAvailable) {
            return {
              key: { sourceId: `src:${trackId}`, level, index },
              state: 'ready',
              count: 1,
              byteSize: 64,
              payload: { records: [{ chrom: 'chr1', start: 0, end: 100, value: 5 }] },
            };
          }
          return {
            key: { sourceId: `src:${trackId}`, level, index },
            state: 'error',
            count: 0,
            byteSize: 0,
            errorReason: 'Upstream host temporarily unreachable',
            errorRetryable: true,
            errorOrigin: 'https://hgdownload.soe.ucsc.edu',
            errorOriginPhase: 'unreachable',
            errorFailureClass: 'transient_network',
            errorRetryAfterMs: 4000,
          };
        },
      }),
    });

    try {
      controller.setViewport({ globalStart: 0, globalEnd: 1024, viewportPx: 1024 });
      await vi.advanceTimersByTimeAsync(0);

      expect(setTrackData).toHaveBeenCalledWith('s3-atac', {
        records: [{ chrom: 'chr1', start: 0, end: 100, value: 5 }],
      });
      expect(debug?.recoveringTrackIds).toEqual(['ucsc-1', 'ucsc-2', 'ucsc-3']);
      expect(debug?.originHealthByTrackId?.['ucsc-1']?.phase).toBe('unreachable');
      expect(debug?.originHealthByTrackId?.['s3-atac']?.phase).toBe('online');

      const countsAfterOutage = {
        ucsc1: fetchCounts.get('ucsc-1') ?? 0,
        ucsc2: fetchCounts.get('ucsc-2') ?? 0,
        ucsc3: fetchCounts.get('ucsc-3') ?? 0,
      };
      await vi.advanceTimersByTimeAsync(3900);
      expect(fetchCounts.get('ucsc-1')).toBe(countsAfterOutage.ucsc1);
      expect(fetchCounts.get('ucsc-2')).toBe(countsAfterOutage.ucsc2);
      expect(fetchCounts.get('ucsc-3')).toBe(countsAfterOutage.ucsc3);

      ucscAvailable = true;
      await vi.advanceTimersByTimeAsync(200);
      expect(debug?.status).toBe('ready');
      expect(debug?.originHealthByTrackId?.['ucsc-1']?.phase).toBe('online');
      expect(debug?.originHealthByTrackId?.['ucsc-2']?.phase).toBe('online');
      expect(debug?.originHealthByTrackId?.['ucsc-3']?.phase).toBe('online');

      controller.notifyLifecycle('offline');
      expect(debug?.originHealthByTrackId?.['ucsc-1']?.phase).toBe('offline');
      expect(debug?.coverageByTrackId?.['ucsc-1']).toBe('exact');

      controller.notifyLifecycle('online');
      await vi.advanceTimersByTimeAsync(0);
      expect(debug?.status).toBe('ready');

      ucscAvailable = false;
      controller.setViewport({ globalStart: 1024, globalEnd: 2048, viewportPx: 1024 });
      await vi.advanceTimersByTimeAsync(0);
      controller.retryFailedTiles();
      await vi.advanceTimersByTimeAsync(0);
      expect(resetOrigins).toHaveBeenCalledWith(['https://hgdownload.soe.ucsc.edu:443']);

      resetOrigins.mockClear();
      ucscAvailable = true;
      controller.resetOrigin('https://hgdownload.soe.ucsc.edu:443');
      await vi.advanceTimersByTimeAsync(0);
      expect(resetOrigins).toHaveBeenCalledWith(['https://hgdownload.soe.ucsc.edu:443']);
      expect(debug?.status).toBe('ready');
      expect(debug?.originHealthByTrackId?.['ucsc-1']?.phase).toBe('online');
    } finally {
      controller.dispose();
      vi.useRealTimers();
    }
  });

  it('debounces rapid zoom flings while rendering fallback and fetches only the final settled level', async () => {
    vi.useFakeTimers();
    const assembly: Assembly = {
      id: 'fling-ref',
      displayName: 'Fling reference',
      totalLengthBp: 16384,
      chromosomes: [
        {
          chromosome: { id: 'chr1', displayName: 'chr1', length: 16384, cytobands: [] },
          globalStartBp: 0,
          globalEndBp: 16384,
          order: 0,
        },
      ],
    };
    const source = {
      fingerprint: 'fling-source',
      scientificKind: 'quantitative',
      uri: 'https://hgdownload.soe.ucsc.edu/fling.bw',
    } as UcscTrackSource;
    const lane: Lane = {
      visible: true,
      dataset: {
        kind: 'quantitative',
        trackType: 'quantitative',
        trackId: 'fling-track',
        label: 'Fling Track',
        records: [],
        quantitativePresentation: {
          version: 1,
          graph: 'bar',
          showRange: true,
          smoothingSigmaBins: 0,
          scale: { mode: 'robust-global', transform: 'linear' },
        },
      },
      source,
    };
    const fetchedLevels: number[] = [];
    let debug: UcscStreamingDebug | undefined;
    const controller = new UcscTrackStreamingController({
      assembly,
      lanes: [lane],
      target: {
        getRenderer: () => ({ hasTrackInstance: () => true, setTrackData: vi.fn() }),
        requestRender: vi.fn(),
        publishDebug: (next) => {
          debug = next;
        },
      },
      createSource: () => ({
        id: 'fling-source',
        trackId: 'fling-track',
        source,
        levelRange: [0, 4],
        fetchTile: async (level, index) => {
          fetchedLevels.push(level);
          return {
            key: { sourceId: 'fling-source', level, index },
            state: 'ready',
            count: 1,
            byteSize: 64,
            payload: { records: [{ chrom: 'chr1', start: 0, end: 512, value: level }] },
          };
        },
      }),
    });

    try {
      controller.setViewport({ globalStart: 0, globalEnd: 16384, viewportPx: 256 });
      await vi.advanceTimersByTimeAsync(0);
      expect(debug?.status).toBe('ready');
      fetchedLevels.length = 0;

      controller.setViewport({ globalStart: 0, globalEnd: 8192, viewportPx: 512 });
      await vi.advanceTimersByTimeAsync(16);
      controller.setViewport({ globalStart: 0, globalEnd: 4096, viewportPx: 1024 });
      await vi.advanceTimersByTimeAsync(16);
      controller.setViewport({ globalStart: 0, globalEnd: 512, viewportPx: 1024 });

      expect(fetchedLevels).not.toContain(2);
      expect(fetchedLevels).not.toContain(1);
      expect(fetchedLevels).not.toContain(0);

      await vi.advanceTimersByTimeAsync(90);
      expect(fetchedLevels).not.toContain(2);
      expect(fetchedLevels).not.toContain(1);
      expect(fetchedLevels).toContain(0);
      expect(debug?.status).toBe('ready');
      expect(debug?.coverageByTrackId?.['fling-track']).toBe('exact');
    } finally {
      controller.dispose();
      vi.useRealTimers();
    }
  });

  it('prefetches and pins the coarsest quantitative overview from deep zoom for instant zoom-out fallback', async () => {
    const assembly: Assembly = {
      id: 'deep-start-ref',
      displayName: 'Deep start reference',
      totalLengthBp: 16_384,
      chromosomes: [
        {
          chromosome: { id: 'chr1', displayName: 'chr1', length: 16_384, cytobands: [] },
          globalStartBp: 0,
          globalEndBp: 16_384,
          order: 0,
        },
      ],
    };
    const source = {
      fingerprint: 'deep-start-signal',
      scientificKind: 'quantitative',
      uri: 'https://hgdownload.soe.ucsc.edu/goldenPath/hg38/deep.bw',
    } as UcscTrackSource;
    const lane: Lane = {
      visible: true,
      dataset: {
        kind: 'quantitative',
        trackType: 'quantitative',
        trackId: 'deep-sig',
        label: 'Deep Signal',
        records: [],
        quantitativePresentation: {
          version: 1,
          graph: 'bar',
          showRange: true,
          smoothingSigmaBins: 0,
          scale: { mode: 'robust-global', transform: 'linear' },
        },
      },
      source,
    };

    const fetched: Array<{ level: number; index: number; purpose?: string; core?: boolean }> = [];
    const pendingZoomOut = new Map<
      string,
      (value: {
        key: { sourceId: string; level: number; index: number };
        state: 'ready';
        count: number;
        byteSize: number;
        payload: { records: Array<{ chrom: string; start: number; end: number; value: number }> };
      }) => void
    >();
    let debug: UcscStreamingDebug | undefined;
    const setTrackData = vi.fn();
    const controller = new UcscTrackStreamingController({
      assembly,
      lanes: [lane],
      target: {
        getRenderer: () => ({ hasTrackInstance: () => true, setTrackData }),
        requestRender: vi.fn(),
        publishDebug: (next) => {
          debug = next;
        },
      },
      createSource: () => ({
        id: 'deep-start-signal',
        trackId: 'deep-sig',
        source,
        levelRange: [0, 4],
        fetchTile: (level, index, _segments, _signal, context) => {
          fetched.push({
            level,
            index,
            purpose: context?.priority?.purpose,
            core: context?.priority?.core,
          });
          if (level === 3) {
            return new Promise((resolve) => {
              pendingZoomOut.set(`${level}:${index}`, resolve);
            });
          }
          if (level === 4) {
            return Promise.resolve({
              key: { sourceId: 'deep-start-signal', level, index },
              state: 'ready',
              count: 2,
              byteSize: 256,
              payload: {
                records: [
                  { chrom: 'chr1', start: 0, end: 8_192, value: 11 },
                  { chrom: 'chr1', start: 8_192, end: 16_384, value: 22 },
                ],
              },
            });
          }
          return Promise.resolve({
            key: { sourceId: 'deep-start-signal', level, index },
            state: 'ready',
            count: 1,
            byteSize: 64,
            payload: {
              records: [
                {
                  chrom: 'chr1',
                  start: index * 1024 * 2 ** level,
                  end: index * 1024 * 2 ** level + 100,
                  value: 7,
                },
              ],
            },
          });
        },
      }),
    });

    try {
      controller.setViewport({ globalStart: 0, globalEnd: 512, viewportPx: 1024 });
      await vi.waitFor(() => expect(debug?.status).toBe('ready'));
      await vi.waitFor(() =>
        expect(fetched).toContainEqual({
          level: 4,
          index: 0,
          purpose: 'coarser',
          core: false,
        })
      );

      controller.setViewport({ globalStart: 0, globalEnd: 8_192, viewportPx: 1024 });
      expect(debug?.status).toBe('loading');
      expect(debug?.coverageByTrackId?.['deep-sig']).toBe('coarse-fallback');
      expect(setTrackData).toHaveBeenLastCalledWith('deep-sig', {
        records: [{ chrom: 'chr1', start: 0, end: 8_192, value: 11 }],
      });

      const resolveLevel3 = pendingZoomOut.get('3:0');
      expect(resolveLevel3).toBeTypeOf('function');
      resolveLevel3!({
        key: { sourceId: 'deep-start-signal', level: 3, index: 0 },
        state: 'ready',
        count: 1,
        byteSize: 128,
        payload: { records: [{ chrom: 'chr1', start: 1_000, end: 2_000, value: 99 }] },
      });
      await vi.waitFor(() => expect(debug?.status).toBe('ready'));
      expect(debug?.coverageByTrackId?.['deep-sig']).toBe('exact');
    } finally {
      controller.dispose();
    }
  });

  it('isolates background overview prefetch failures from a healthy zoomed-in track', async () => {
    const assembly: Assembly = {
      id: 'overview-fail-ref',
      displayName: 'Overview fail reference',
      totalLengthBp: 16_384,
      chromosomes: [
        {
          chromosome: { id: 'chr1', displayName: 'chr1', length: 16_384, cytobands: [] },
          globalStartBp: 0,
          globalEndBp: 16_384,
          order: 0,
        },
      ],
    };
    const source = {
      fingerprint: 'overview-fail-signal',
      scientificKind: 'quantitative',
      uri: 'https://hgdownload.soe.ucsc.edu/goldenPath/hg38/overview-fail.bw',
    } as UcscTrackSource;
    const lane: Lane = {
      visible: true,
      dataset: {
        kind: 'quantitative',
        trackType: 'quantitative',
        trackId: 'overview-fail',
        label: 'Overview Fail',
        records: [],
        quantitativePresentation: {
          version: 1,
          graph: 'bar',
          showRange: true,
          smoothingSigmaBins: 0,
          scale: { mode: 'robust-global', transform: 'linear' },
        },
      },
      source,
    };

    let overviewAttempts = 0;
    let debug: UcscStreamingDebug | undefined;
    const controller = new UcscTrackStreamingController({
      assembly,
      lanes: [lane],
      target: {
        getRenderer: () => ({ hasTrackInstance: () => true, setTrackData: vi.fn() }),
        requestRender: vi.fn(),
        publishDebug: (next) => {
          debug = next;
        },
      },
      createSource: () => ({
        id: 'overview-fail-signal',
        trackId: 'overview-fail',
        source,
        levelRange: [0, 4],
        fetchTile: async (level, index) => {
          if (level === 4) {
            overviewAttempts += 1;
            return {
              key: { sourceId: 'overview-fail-signal', level, index },
              state: 'error',
              count: 0,
              byteSize: 0,
              errorReason: 'Overview timeout',
              errorRetryable: true,
            };
          }
          return {
            key: { sourceId: 'overview-fail-signal', level, index },
            state: 'ready',
            count: 1,
            byteSize: 64,
            payload: { records: [{ chrom: 'chr1', start: 0, end: 100, value: 3 }] },
          };
        },
      }),
    });

    try {
      controller.setViewport({ globalStart: 0, globalEnd: 512, viewportPx: 1024 });
      await vi.waitFor(() => expect(overviewAttempts).toBe(1));
      await Promise.resolve();
      expect(debug?.status).toBe('ready');
      expect(debug?.errorsByTrackId).toBeUndefined();
      expect(overviewAttempts).toBe(1);
    } finally {
      controller.dispose();
    }
  });
});
