import {
  normalizeQuantitativeTrackPresentation,
  sameAdmittedTrackSourceIdentity,
  type PileupReferenceInterval,
} from '@waypoint/genome-data';
import {
  levelInRange,
  maxLevelForAssembly,
  pickLevel,
  PREFETCH_MARGIN_TILES,
  TileCache,
  TileCoordinator,
  tileKeyString,
  visibleTiles,
  type Assembly,
  type TileEntry,
  type TileKey,
  type Viewport,
  type VisibleTile,
} from '@waypoint/genome-renderer';

import {
  canonicalOriginFromUri,
  isValidOriginFailureClass,
  isValidOriginPhase,
  type OriginLifecycleEvent,
} from '../../shared/genome/remote-origin-errors';
import type { Lane } from './lane-contract-store';
import { composeMultiLodViewport, type TrackCoverageKind } from './multi-lod-tile-compositor';
import {
  TrackOriginStateMachine,
  type TrackOriginHealthProjection,
} from './track-origin-state-machine';
import {
  createAdmittedTrackTileSource,
  type UcscRenderableRecord,
  type UcscTileSource,
} from './ucsc-tile-source';

const MAX_CACHE_ENTRIES = 192;
const MAX_CACHE_BYTES = 64 * 1024 * 1024;
const MAX_PINNED_OVERVIEW_TILE_BYTES = 2 * 1024 * 1024;
const TILE_STALL_TIMEOUT_MS = 15_000;
const RETRY_MAX_DELAY_MS = 30_000;
const MAX_AUTOMATIC_RETRIES = 5;
const ZOOM_FLING_WINDOW_MS = 120;
const ZOOM_FLING_SETTLE_MS = 80;

export interface UcscStreamingDebug {
  readonly status: 'idle' | 'zoom-in' | 'loading' | 'ready' | 'error';
  readonly viewport?: { readonly start: number; readonly end: number };
  readonly trackIds: ReadonlyArray<string>;
  readonly recordCounts: Readonly<Record<string, number>>;
  readonly compositionCounts?: Readonly<Record<string, number>>;
  readonly errorsByTrackId?: Readonly<Record<string, string>>;
  readonly recoveringTrackIds?: ReadonlyArray<string>;
  readonly originHealthByTrackId?: Readonly<Record<string, TrackOriginHealthProjection>>;
  readonly coverageByTrackId?: Readonly<Record<string, TrackCoverageKind>>;
  readonly message?: string;
}

interface RendererTrackDataTarget {
  hasTrackInstance(trackId: string): boolean;
  setTrackData(trackId: string, data: { records: ReadonlyArray<UcscRenderableRecord> }): void;
}

export interface UcscStreamingPresentationTarget {
  getRenderer(): RendererTrackDataTarget | null;
  requestRender(): void;
  publishDebug(debug: UcscStreamingDebug): void;
  publishTrackRecords?(
    trackId: string,
    records: ReadonlyArray<UcscRenderableRecord>,
    revision: string
  ): void;
  publishTrackPendingIntervals?(
    trackId: string,
    intervals: ReadonlyArray<PileupReferenceInterval>
  ): void;
}

type SourceLane = Lane & { source: NonNullable<Lane['source']> };

type SourceRecovery =
  | { readonly phase: 'active' }
  | { readonly phase: 'retrying'; readonly attempt: number; readonly reason: string }
  | {
      readonly phase: 'recovering';
      readonly attempt: number;
      readonly reason: string;
      readonly timer: ReturnType<typeof setTimeout>;
    }
  | { readonly phase: 'blocked'; readonly reason: string; readonly permanent: boolean };

interface SourceLifetime {
  generation: number;
  recovery: SourceRecovery;
}

export class UcscTrackStreamingController {
  private readonly assembly: Assembly;
  private lanes: ReadonlyArray<SourceLane>;
  private readonly sources: UcscTileSource[];
  private readonly createSource: typeof createAdmittedTrackTileSource;
  private readonly resetOrigins?: (origins: ReadonlyArray<string>) => Promise<unknown>;
  private readonly now: () => number;
  private readonly cache: TileCache;
  private readonly coordinator: TileCoordinator;
  private readonly target: UcscStreamingPresentationTarget;
  private readonly originStateMachine: TrackOriginStateMachine;
  private readonly publicationSignatures = new Map<string, string>();
  private readonly pendingIntervalSignatures = new Map<string, string>();
  private readonly publicationRecordCounts = new Map<string, number>();
  private readonly compositionCounts = new Map<string, number>();
  private readonly sourceLifetimes = new Map<string, SourceLifetime>();
  private readonly sourceOrigins = new Map<string, string>();
  private readonly originProbeLeaders = new Map<string, string>();
  private readonly presentationKeys = new Set<string>();
  private readonly overviewControllers = new Map<string, AbortController>();
  private readonly overviewAttemptedGenerations = new Map<string, number>();
  private smoothingHaloTrackIds = new Set<string>();
  private presentationRenderer: RendererTrackDataTarget | null = null;
  private viewport: Viewport | null = null;
  private lastObservedLevel: number | null = null;
  private levelChangeTimestamps: number[] = [];
  private flingSettleTimer: ReturnType<typeof setTimeout> | null = null;
  private retryGeneration = 0;
  private disposed = false;

  constructor(input: {
    readonly assembly: Assembly;
    readonly lanes: ReadonlyArray<Lane>;
    readonly target: UcscStreamingPresentationTarget;
    readonly createSource?: typeof createAdmittedTrackTileSource;
    readonly resetOrigins?: (origins: ReadonlyArray<string>) => Promise<unknown>;
    readonly now?: () => number;
  }) {
    this.assembly = input.assembly;
    this.lanes = input.lanes.filter(isSourceLane);
    this.smoothingHaloTrackIds = smoothingHaloTrackIds(input.lanes);
    this.createSource = input.createSource ?? createAdmittedTrackTileSource;
    this.resetOrigins = input.resetOrigins;
    this.now = input.now ?? (() => Date.now());
    this.originStateMachine = new TrackOriginStateMachine({
      now: this.now,
      onProbeReady: (origin) => this.handleOriginProbeReady(origin),
    });
    this.sources = this.lanes.map((lane) =>
      this.makeSource({
        assembly: this.assembly,
        trackId: lane.dataset.trackId,
        source: lane.source,
      })
    );
    this.cache = new TileCache({
      maxEntries: MAX_CACHE_ENTRIES,
      maxBytes: MAX_CACHE_BYTES,
    });
    this.target = input.target;
    this.coordinator = new TileCoordinator({
      assembly: this.assembly,
      sources: this.sources,
      cache: this.cache,
      canFetchSource: (sourceId) => this.canFetchSource(sourceId),
      onTileReady: (key) => this.handleTileReady(key),
      onTileError: (key, reason, retryable) => this.handleTileError(key, reason, retryable),
    });
  }

  setViewport(viewport: Viewport): void {
    if (this.disposed) return;
    this.viewport = viewport;
    if (this.sources.length === 0) {
      this.clearFlingSettleTimer();
      this.cache.setPins([]);
      this.cache.setRetained([]);
      this.presentationKeys.clear();
      this.coordinator.setViewport(viewport);
      this.lastObservedLevel = this.coordinator.level;
      this.target.publishDebug({ status: 'idle', trackIds: [], recordCounts: {} });
      return;
    }

    const maxLevel = maxLevelForAssembly(this.assembly);
    const referenceLevel = this.lastObservedLevel ?? this.coordinator.level;
    const targetLevel = pickLevel(viewport, maxLevel, referenceLevel);
    const now = this.now();
    this.levelChangeTimestamps = this.levelChangeTimestamps.filter(
      (timestamp) => now - timestamp <= ZOOM_FLING_WINDOW_MS
    );
    if (this.lastObservedLevel !== null && targetLevel !== this.lastObservedLevel) {
      this.levelChangeTimestamps.push(now);
    }
    this.lastObservedLevel = targetLevel;

    if (
      this.levelChangeTimestamps.length >= 2 &&
      this.needsFetchAtLevel(viewport, targetLevel)
    ) {
      this.clearFlingSettleTimer();
      this.flingSettleTimer = setTimeout(() => {
        this.flingSettleTimer = null;
        if (this.disposed || !this.viewport) return;
        this.commitViewportFetch(this.viewport);
        this.presentCurrentViewport();
      }, ZOOM_FLING_SETTLE_MS);
      this.presentCurrentViewport(undefined, targetLevel);
      return;
    }

    this.clearFlingSettleTimer();
    this.commitViewportFetch(viewport);
    this.presentCurrentViewport();
  }

  refreshPresentationOwner(reseededTrackIds: ReadonlyArray<string> = []): boolean {
    if (this.disposed) return true;
    const renderer = this.target.getRenderer();
    if (!renderer || this.sources.some((source) => !renderer.hasTrackInstance(source.trackId))) {
      return false;
    }
    if (renderer !== this.presentationRenderer) {
      this.beginPresentationGeneration(renderer);
    } else {
      for (const trackId of reseededTrackIds) {
        this.publicationSignatures.delete(trackId);
        this.publicationRecordCounts.delete(trackId);
      }
    }
    this.presentCurrentViewport();
    return true;
  }

  updateActiveLanes(lanes: ReadonlyArray<Lane>): void {
    if (this.disposed) return;
    const nextLanes = lanes.filter(isSourceLane);
    const previousByTrackId = new Map(
      this.lanes.map(
        (lane, index) => [lane.dataset.trackId, { lane, source: this.sources[index] }] as const
      )
    );
    const nextSources: UcscTileSource[] = [];
    let sourcesChanged = nextLanes.length !== this.lanes.length;
    for (const lane of nextLanes) {
      const previous = previousByTrackId.get(lane.dataset.trackId);
      if (previous && sameAdmittedTrackSourceIdentity(previous.lane.source, lane.source)) {
        nextSources.push(previous.source);
        previousByTrackId.delete(lane.dataset.trackId);
        continue;
      }
      sourcesChanged = true;
      if (previous) {
        this.removeSource(lane.dataset.trackId, previous.source);
        previousByTrackId.delete(lane.dataset.trackId);
      }
      nextSources.push(
        this.makeSource({
          assembly: this.assembly,
          trackId: lane.dataset.trackId,
          source: lane.source,
        })
      );
    }
    for (const [trackId, previous] of previousByTrackId) {
      sourcesChanged = true;
      this.removeSource(trackId, previous.source);
    }
    const nextHalo = smoothingHaloTrackIds(lanes);
    const haloChanged = !sameStringSet(this.smoothingHaloTrackIds, nextHalo);
    this.smoothingHaloTrackIds = nextHalo;
    if (!sourcesChanged && !haloChanged) return;
    this.lanes = nextLanes;
    this.sources.splice(0, this.sources.length, ...nextSources);
    if (this.viewport) {
      this.clearFlingSettleTimer();
      this.commitViewportFetch(this.viewport);
      this.presentCurrentViewport();
    }
  }

  retryFailedTiles(): void {
    if (this.disposed || !this.viewport) return;
    this.clearFlingSettleTimer();
    this.overviewAttemptedGenerations.clear();
    const affectedOrigins = new Set<string>();
    const blockedSourceIds = new Set<string>();
    for (const [sourceId, lifetime] of this.sourceLifetimes) {
      const origin = this.sourceOrigins.get(sourceId);
      if (origin && this.originStateMachine.snapshot(origin).phase !== 'online') {
        affectedOrigins.add(origin);
      }
      if (lifetime.recovery.phase === 'active') continue;
      if (lifetime.recovery.phase === 'blocked') blockedSourceIds.add(sourceId);
      if (origin) affectedOrigins.add(origin);
      this.cancelSourceRecovery(sourceId, lifetime);
      lifetime.recovery = { phase: 'active' };
    }
    if (blockedSourceIds.size > 0) {
      this.cache.setPins(
        this.cache
          .entries()
          .filter((entry) => !blockedSourceIds.has(entry.key.sourceId) && this.cache.isPinned(entry.key))
          .map((entry) => entry.key)
      );
      this.cache.setRetained(
        this.cache
          .entries()
          .filter(
            (entry) => !blockedSourceIds.has(entry.key.sourceId) && this.cache.isRetained(entry.key)
          )
          .map((entry) => entry.key)
      );
      for (const entry of this.cache.entries()) {
        if (blockedSourceIds.has(entry.key.sourceId)) this.cache.evict(entry.key);
      }
    }
    this.originStateMachine.resetOrigin();
    this.originProbeLeaders.clear();
    const generation = ++this.retryGeneration;
    const originsToReset = [...affectedOrigins];
    if (this.resetOrigins && originsToReset.length > 0) {
      void this.resetOrigins(originsToReset)
        .catch(() => undefined)
        .finally(() => {
          if (this.disposed || !this.viewport || generation !== this.retryGeneration) return;
          this.commitViewportFetch(this.viewport);
          this.presentCurrentViewport();
        });
      return;
    }
    this.commitViewportFetch(this.viewport);
    this.presentCurrentViewport();
  }

  resetOrigin(origin: string): void {
    if (this.disposed || !this.viewport) return;
    const normalizedOrigin = canonicalOriginFromUri(origin) ?? origin;
    this.clearFlingSettleTimer();
    const blockedSourceIds = new Set<string>();
    for (const [sourceId, lifetime] of this.sourceLifetimes) {
      if (this.sourceOrigins.get(sourceId) !== normalizedOrigin) continue;
      this.overviewAttemptedGenerations.delete(sourceId);
      if (lifetime.recovery.phase === 'active') continue;
      if (lifetime.recovery.phase === 'blocked') blockedSourceIds.add(sourceId);
      this.cancelSourceRecovery(sourceId, lifetime);
      lifetime.recovery = { phase: 'active' };
    }
    if (blockedSourceIds.size > 0) {
      this.cache.setPins(
        this.cache
          .entries()
          .filter(
            (entry) => !blockedSourceIds.has(entry.key.sourceId) && this.cache.isPinned(entry.key)
          )
          .map((entry) => entry.key)
      );
      this.cache.setRetained(
        this.cache
          .entries()
          .filter(
            (entry) => !blockedSourceIds.has(entry.key.sourceId) && this.cache.isRetained(entry.key)
          )
          .map((entry) => entry.key)
      );
      for (const entry of this.cache.entries()) {
        if (blockedSourceIds.has(entry.key.sourceId)) this.cache.evict(entry.key);
      }
    }
    this.originStateMachine.resetOrigin(normalizedOrigin);
    this.originProbeLeaders.delete(normalizedOrigin);
    const generation = ++this.retryGeneration;
    if (this.resetOrigins) {
      void this.resetOrigins([normalizedOrigin])
        .catch(() => undefined)
        .finally(() => {
          if (this.disposed || !this.viewport || generation !== this.retryGeneration) return;
          this.commitViewportFetch(this.viewport);
          this.presentCurrentViewport();
        });
      return;
    }
    this.commitViewportFetch(this.viewport);
    this.presentCurrentViewport();
  }

  notifyLifecycle(event: OriginLifecycleEvent): void {
    if (this.disposed) return;
    const readyOrigins = this.originStateMachine.notifyLifecycle(event);
    if (event === 'offline' || event === 'suspend') {
      this.clearFlingSettleTimer();
      this.originProbeLeaders.clear();
      for (const [sourceId, origin] of this.sourceOrigins) {
        if (!origin) continue;
        const lifetime = this.sourceLifetimes.get(sourceId);
        if (lifetime) lifetime.generation += 1;
      }
      this.coordinator.cancelPendingWhere((entry) => this.sourceOrigins.has(entry.key.sourceId));
      this.pruneAbortedOverviewControllers();
      this.presentCurrentViewport();
      return;
    }
    this.overviewAttemptedGenerations.clear();
    for (const origin of readyOrigins) {
      this.pickOriginProbeLeader(origin);
    }
    if (this.viewport) {
      this.clearFlingSettleTimer();
      this.commitViewportFetch(this.viewport);
      this.presentCurrentViewport();
    }
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.clearFlingSettleTimer();
    this.originStateMachine.dispose();
    for (const [sourceId, lifetime] of this.sourceLifetimes)
      this.cancelSourceRecovery(sourceId, lifetime);
    this.sourceLifetimes.clear();
    this.sourceOrigins.clear();
    this.originProbeLeaders.clear();
    this.overviewControllers.clear();
    this.overviewAttemptedGenerations.clear();
    this.presentationKeys.clear();
    this.cache.clear();
    this.publicationSignatures.clear();
    this.pendingIntervalSignatures.clear();
    this.publicationRecordCounts.clear();
    this.compositionCounts.clear();
    this.presentationRenderer = null;
    for (const source of this.sources) void source.dispose?.();
  }

  private canFetchSource(sourceId: string): boolean {
    const phase = this.sourceLifetimes.get(sourceId)?.recovery.phase;
    if (phase !== 'active' && phase !== 'retrying') return false;
    const origin = this.sourceOrigins.get(sourceId);
    if (!origin) return true;
    if (!this.originStateMachine.canFetchOrigin(origin)) return false;
    if (this.originStateMachine.snapshot(origin).phase === 'probing') {
      const leader = this.ensureOriginProbeLeader(origin);
      return leader === sourceId;
    }
    return true;
  }

  private handleTileReady(key: TileKey): void {
    const origin = this.sourceOrigins.get(key.sourceId);
    let shouldWakeOriginSiblings = false;
    if (origin) {
      const originPhase = this.originStateMachine.snapshot(origin).phase;
      if (originPhase !== 'online') {
        this.originStateMachine.recordSuccess(origin);
        this.originProbeLeaders.delete(origin);
        shouldWakeOriginSiblings = this.hasOriginSourcesNeedingTiles(origin);
      }
    }
    if (shouldWakeOriginSiblings && this.viewport) {
      this.commitViewportFetch(this.viewport);
    }
    this.presentCurrentViewport(key.sourceId);
    this.maybePrefetchCoarseOverview(key.sourceId);
  }

  private handleTileError(key: TileKey, reason: string, retryable: boolean): void {
    const lifetime = this.sourceLifetimes.get(key.sourceId);
    if (!lifetime) return;
    const tileData = this.cache.peek(key)?.data;
    if (tileData?.errorScope === 'request') {
      if (lifetime.recovery.phase === 'retrying') lifetime.recovery = { phase: 'active' };
      this.presentCurrentViewport();
      return;
    }
    if (!retryable || this.presentationKeys.has(tileKeyString(key))) {
      if (!retryable) {
        this.cancelSourceRecovery(key.sourceId, lifetime);
        lifetime.recovery = { phase: 'blocked', reason, permanent: true };
      } else {
        const origin =
          canonicalOriginFromUri(tileData?.errorOrigin) ??
          tileData?.errorOrigin ??
          this.sourceOrigins.get(key.sourceId) ??
          null;
        if (origin) {
          this.sourceOrigins.set(key.sourceId, origin);
          this.cancelOriginPending(origin);
          this.originProbeLeaders.delete(origin);
          this.originStateMachine.recordFailure({
            origin,
            phase: isValidOriginPhase(tileData?.errorOriginPhase)
              ? tileData.errorOriginPhase
              : undefined,
            failureClass: isValidOriginFailureClass(tileData?.errorFailureClass)
              ? tileData.errorFailureClass
              : undefined,
            retryAfterMs: tileData?.errorRetryAfterMs,
            retryable: true,
            message: reason,
          });
        } else {
          this.failSource(key.sourceId, lifetime, reason, retryable);
        }
      }
    }
    this.presentCurrentViewport();
  }

  private handleOriginProbeReady(origin: string): void {
    if (this.disposed) return;
    const leader = this.pickOriginProbeLeader(origin);
    if (!leader) return;
    if (this.viewport) {
      this.commitViewportFetch(this.viewport);
      this.presentCurrentViewport();
    }
  }

  private pickOriginProbeLeader(origin: string): string | null {
    for (const source of this.sources) {
      if (this.sourceOrigins.get(source.id) !== origin) continue;
      const lifetime = this.sourceLifetimes.get(source.id);
      if (!lifetime || lifetime.recovery.phase === 'blocked') continue;
      this.originProbeLeaders.set(origin, source.id);
      return source.id;
    }
    this.originProbeLeaders.delete(origin);
    return null;
  }

  private ensureOriginProbeLeader(origin: string): string | null {
    const existing = this.originProbeLeaders.get(origin);
    if (existing) {
      const lifetime = this.sourceLifetimes.get(existing);
      if (
        lifetime &&
        lifetime.recovery.phase !== 'blocked' &&
        this.sourceOrigins.get(existing) === origin
      ) {
        return existing;
      }
    }
    return this.pickOriginProbeLeader(origin);
  }

  private hasOriginSourcesNeedingTiles(origin: string): boolean {
    const viewport = this.viewport;
    const level = this.coordinator.level;
    if (!viewport || level === null) return false;
    for (const source of this.sources) {
      if (this.sourceOrigins.get(source.id) !== origin) continue;
      if (!levelInRange(source, level)) continue;
      const lifetime = this.sourceLifetimes.get(source.id);
      if (!lifetime || lifetime.recovery.phase === 'blocked') continue;
      const coreTiles = visibleTiles(viewport, level, this.assembly, 0);
      for (const tile of coreTiles) {
        if (this.cache.peek({ sourceId: source.id, level, index: tile.index })?.state !== 'ready') {
          return true;
        }
      }
    }
    return false;
  }

  private needsFetchAtLevel(viewport: Viewport, level: number): boolean {
    for (const source of this.sources) {
      if (!levelInRange(source, level)) continue;
      if (!this.canFetchSource(source.id)) continue;
      const coreTiles = visibleTiles(viewport, level, this.assembly, 0);
      for (const tile of coreTiles) {
        if (this.cache.peek({ sourceId: source.id, level, index: tile.index })?.state !== 'ready') {
          return true;
        }
      }
    }
    return false;
  }

  private cancelOriginPending(origin: string): void {
    for (const [sourceId, sourceOrigin] of this.sourceOrigins) {
      if (sourceOrigin !== origin) continue;
      const lifetime = this.sourceLifetimes.get(sourceId);
      if (lifetime) lifetime.generation += 1;
    }
    this.coordinator.cancelPendingWhere(
      (entry) => this.sourceOrigins.get(entry.key.sourceId) === origin
    );
  }

  private clearFlingSettleTimer(): void {
    if (this.flingSettleTimer !== null) {
      clearTimeout(this.flingSettleTimer);
      this.flingSettleTimer = null;
    }
  }

  private commitViewportFetch(viewport: Viewport): void {
    const steps = this.convergenceSteps(viewport);
    if (steps > 1) {
      this.cache.setPins(this.cache.entries().map((entry) => entry.key));
      const liveSources = this.sources.splice(0, this.sources.length);
      try {
        for (let index = 0; index < steps - 1; index += 1) {
          this.coordinator.setViewport(viewport);
        }
      } finally {
        this.sources.push(...liveSources);
      }
    }
    const level = pickLevel(viewport, maxLevelForAssembly(this.assembly), this.coordinator.level);
    const coreKeys: TileKey[] = [];
    const haloKeys: TileKey[] = [];
    for (const source of this.sources) {
      if (!levelInRange(source, level)) continue;
      const includeHalo = this.smoothingHaloTrackIds.has(source.trackId);
      const tiles = visibleTiles(
        viewport,
        level,
        this.assembly,
        includeHalo ? PREFETCH_MARGIN_TILES : 0
      );
      for (const tile of tiles) {
        const key: TileKey = { sourceId: source.id, level, index: tile.index };
        if (tile.core) coreKeys.push(key);
        else haloKeys.push(key);
      }
    }

    const refreshKeys = new Set<string>();
    for (const source of this.sources) {
      const origin = this.sourceOrigins.get(source.id);
      const isSourceRetrying = this.sourceLifetimes.get(source.id)?.recovery.phase === 'retrying';
      const isOriginProbeLeader =
        origin !== undefined &&
        this.originStateMachine.snapshot(origin).phase === 'probing' &&
        this.ensureOriginProbeLeader(origin) === source.id;
      if (!isSourceRetrying && !isOriginProbeLeader) continue;
      const keys = coreKeys.filter((key) => key.sourceId === source.id);
      if (keys.length > 0 && keys.every((key) => this.cache.peek(key)?.state === 'ready')) {
        refreshKeys.add(tileKeyString(keys[0]));
        this.publicationSignatures.delete(source.trackId);
      }
    }

    const maxLevel = maxLevelForAssembly(this.assembly);
    const overviewSourceIds = new Set(
      this.sources
        .filter(
          (source) =>
            source.source.scientificKind === 'quantitative' && levelInRange(source, maxLevel)
        )
        .map((source) => source.id)
    );
    const overviewPinnedKeys = this.cache
      .entries()
      .filter(
        (entry) =>
          entry.state === 'ready' &&
          entry.key.level === maxLevel &&
          entry.byteSize <= MAX_PINNED_OVERVIEW_TILE_BYTES &&
          overviewSourceIds.has(entry.key.sourceId) &&
          !refreshKeys.has(tileKeyString(entry.key))
      )
      .map((entry) => entry.key);

    const pinnedKeys = [...coreKeys, ...haloKeys, ...overviewPinnedKeys];
    const retainedKeys = this.cache
      .entries()
      .filter((entry) => {
        if (!this.sourceLifetimes.has(entry.key.sourceId)) return false;
        const ks = tileKeyString(entry.key);
        if (entry.state === 'pending' && this.overviewControllers.has(ks)) return true;
        return entry.state === 'ready' && entry.key.level !== level && !refreshKeys.has(ks);
      })
      .map((entry) => entry.key);

    this.cache.setPins(pinnedKeys.filter((key) => !refreshKeys.has(tileKeyString(key))));
    this.cache.setRetained(retainedKeys);
    for (const key of coreKeys) {
      if (refreshKeys.has(tileKeyString(key))) this.cache.evict(key);
    }
    this.cache.setPins(pinnedKeys);
    this.presentationKeys.clear();
    for (const key of coreKeys) this.presentationKeys.add(tileKeyString(key));
    this.coordinator.setViewport(viewport);
    this.lastObservedLevel = this.coordinator.level;
  }

  private makeSource(input: Parameters<typeof createAdmittedTrackTileSource>[0]): UcscTileSource {
    const source = this.createSource(input);
    const lifetime: SourceLifetime = { generation: 0, recovery: { phase: 'active' } };
    this.sourceLifetimes.set(source.id, lifetime);
    const origin = canonicalOriginFromUri(input.source.uri);
    if (origin) this.sourceOrigins.set(source.id, origin);
    const isCurrent = (generation: number): boolean =>
      !this.disposed &&
      this.sourceLifetimes.get(source.id) === lifetime &&
      lifetime.generation === generation;
    return {
      ...source,
      async fetchTile(level, index, segments, signal, context) {
        const generation = lifetime.generation;
        const request = new AbortController();
        let abort: () => void;
        const aborted = new Promise<never>((_resolve, reject) => {
          abort = () => {
            request.abort();
            reject(new DOMException('Track request cancelled.', 'AbortError'));
          };
          signal.addEventListener('abort', abort, { once: true });
          if (signal.aborted) abort();
        });
        let timer: ReturnType<typeof setTimeout> | undefined;
        const stalled = new Promise<Awaited<ReturnType<UcscTileSource['fetchTile']>>>((resolve) => {
          timer = setTimeout(() => {
            request.abort();
            resolve({
              key: { sourceId: source.id, level, index },
              state: 'error',
              count: 0,
              byteSize: 0,
              errorReason: 'The track request timed out.',
              errorRetryable: true,
              errorScope: 'source',
              ...(origin
                ? { errorOrigin: origin, errorFailureClass: 'transient_network' as const }
                : {}),
            });
          }, TILE_STALL_TIMEOUT_MS);
        });
        try {
          const data = await Promise.race([
            source.fetchTile(level, index, segments, request.signal, context),
            stalled,
            aborted,
          ]);
          if (!isCurrent(generation))
            throw new DOMException('Track source was replaced.', 'AbortError');
          return data;
        } finally {
          if (timer !== undefined) clearTimeout(timer);
          signal.removeEventListener('abort', abort!);
        }
      },
    };
  }

  private failSource(
    sourceId: string,
    lifetime: SourceLifetime,
    reason: string,
    retryable: boolean
  ): void {
    const previous = lifetime.recovery;
    if (previous.phase === 'blocked' || previous.phase === 'recovering') return;
    const attempt = previous.phase === 'retrying' ? previous.attempt + 1 : 1;
    this.cancelSourceRecovery(sourceId, lifetime);
    if (!retryable || attempt > MAX_AUTOMATIC_RETRIES) {
      lifetime.recovery = { phase: 'blocked', reason, permanent: !retryable };
      return;
    }
    const delay = Math.min(RETRY_MAX_DELAY_MS, 250 * 2 ** Math.min(attempt - 1, 7));
    const recovery: SourceRecovery = {
      phase: 'recovering',
      attempt,
      reason,
      timer: setTimeout(() => {
        if (
          this.disposed ||
          this.sourceLifetimes.get(sourceId) !== lifetime ||
          lifetime.recovery !== recovery
        )
          return;
        lifetime.recovery = { phase: 'retrying', attempt, reason };
        if (this.viewport) {
          this.commitViewportFetch(this.viewport);
          this.presentCurrentViewport();
        }
      }, delay),
    };
    lifetime.recovery = recovery;
  }

  private cancelSourceRecovery(sourceId: string, lifetime: SourceLifetime): void {
    if (lifetime.recovery.phase === 'recovering') clearTimeout(lifetime.recovery.timer);
    lifetime.generation += 1;
    this.coordinator.cancelPendingWhere((entry) => entry.key.sourceId === sourceId);
    this.pruneAbortedOverviewControllers();
  }

  private pruneAbortedOverviewControllers(): void {
    for (const [ks, controller] of this.overviewControllers) {
      if (controller.signal.aborted) this.overviewControllers.delete(ks);
    }
  }

  private maybePrefetchCoarseOverview(sourceId: string): void {
    const viewport = this.viewport;
    const currentLevel = this.coordinator.level;
    if (this.disposed || !viewport || currentLevel === null || this.flingSettleTimer !== null) {
      return;
    }
    const maxLevel = maxLevelForAssembly(this.assembly);
    if (currentLevel >= maxLevel) return;
    const source = this.sources.find((candidate) => candidate.id === sourceId);
    if (!source || source.source.scientificKind !== 'quantitative') return;
    if (!levelInRange(source, maxLevel)) return;
    const lifetime = this.sourceLifetimes.get(source.id);
    if (!lifetime || lifetime.recovery.phase !== 'active') return;
    const origin = this.sourceOrigins.get(source.id);
    if (origin && this.originStateMachine.snapshot(origin).phase !== 'online') return;
    if (this.overviewAttemptedGenerations.get(source.id) === lifetime.generation) return;

    const coreTiles = visibleTiles(viewport, currentLevel, this.assembly, 0);
    if (
      coreTiles.length === 0 ||
      !coreTiles.every(
        (tile) =>
          this.cache.peek({ sourceId: source.id, level: currentLevel, index: tile.index })
            ?.state === 'ready'
      )
    ) {
      return;
    }

    const overviewTiles: ReadonlyArray<VisibleTile> = visibleTiles(
      { globalStart: 0, globalEnd: this.assembly.totalLengthBp, viewportPx: 1024 },
      maxLevel,
      this.assembly,
      0
    );
    const missingTiles = overviewTiles.filter(
      (tile) => !this.cache.peek({ sourceId: source.id, level: maxLevel, index: tile.index })
    );
    if (missingTiles.length === 0) {
      this.overviewAttemptedGenerations.set(source.id, lifetime.generation);
      return;
    }

    const generation = lifetime.generation;
    this.overviewAttemptedGenerations.set(source.id, generation);
    for (const tile of missingTiles) {
      const overviewKey: TileKey = { sourceId: source.id, level: maxLevel, index: tile.index };
      const ks = tileKeyString(overviewKey);
      const ac = new AbortController();
      const priority = {
        purpose: 'coarser' as const,
        epoch: this.coordinator.epoch,
        core: false,
        marginDistanceTiles: 0,
      };
      const entry: TileEntry = {
        key: overviewKey,
        state: 'pending',
        epoch: this.coordinator.epoch,
        byteSize: 0,
        abort: ac,
        priority,
      };
      this.overviewControllers.set(ks, ac);
      this.cache.set(entry);
      source
        .fetchTile(maxLevel, tile.index, tile.segments, ac.signal, { priority })
        .then((data) => {
          if (this.overviewControllers.get(ks) === ac) this.overviewControllers.delete(ks);
          if (
            this.disposed ||
            this.sourceLifetimes.get(source.id) !== lifetime ||
            lifetime.generation !== generation ||
            this.cache.peek(overviewKey) !== entry
          ) {
            return;
          }
          if (data.state === 'error') {
            if (this.presentationKeys.has(ks)) {
              this.cache.resolve(overviewKey, data);
              this.handleTileError(
                overviewKey,
                data.errorReason ?? 'error',
                data.errorRetryable !== false
              );
            } else {
              this.cache.evict(overviewKey);
            }
            return;
          }
          this.cache.resolve(overviewKey, data);
          if (data.byteSize <= MAX_PINNED_OVERVIEW_TILE_BYTES) {
            this.cache.pin(overviewKey);
          }
          if (this.presentationKeys.has(ks) || this.coordinator.level === maxLevel) {
            this.handleTileReady(overviewKey);
          } else if (this.viewport && this.coordinator.level !== null) {
            this.presentCurrentViewport(source.id);
          }
        })
        .catch((err) => {
          if (this.overviewControllers.get(ks) === ac) this.overviewControllers.delete(ks);
          const name = (err as { name?: string } | undefined)?.name;
          if (name === 'AbortError' && ac.signal.aborted) {
            if (this.overviewAttemptedGenerations.get(source.id) === generation) {
              this.overviewAttemptedGenerations.delete(source.id);
            }
            return;
          }
          if (this.cache.peek(overviewKey) !== entry) return;
          if (this.presentationKeys.has(ks)) {
            entry.state = 'error';
            entry.abort = undefined;
            entry.priority = undefined;
            this.handleTileError(overviewKey, 'fetch-failed', true);
          } else {
            this.cache.evict(overviewKey);
          }
        });
    }
  }

  private removeSource(trackId: string, source: UcscTileSource): void {
    const lifetime = this.sourceLifetimes.get(source.id);
    if (lifetime) this.cancelSourceRecovery(source.id, lifetime);
    this.overviewAttemptedGenerations.delete(source.id);
    for (const [ks, controller] of this.overviewControllers) {
      if (ks.startsWith(`${source.id}:`)) {
        controller.abort();
        this.overviewControllers.delete(ks);
      }
    }
    this.sourceLifetimes.delete(source.id);
    const origin = this.sourceOrigins.get(source.id);
    this.sourceOrigins.delete(source.id);
    if (origin && this.originProbeLeaders.get(origin) === source.id) {
      this.originProbeLeaders.delete(origin);
    }
    this.cache.setPins(
      this.cache
        .entries()
        .filter((entry) => entry.key.sourceId !== source.id && this.cache.isPinned(entry.key))
        .map((entry) => entry.key)
    );
    this.cache.setRetained(
      this.cache
        .entries()
        .filter((entry) => entry.key.sourceId !== source.id && this.cache.isRetained(entry.key))
        .map((entry) => entry.key)
    );
    for (const entry of this.cache.entries())
      if (entry.key.sourceId === source.id) this.cache.evict(entry.key);
    this.publicationSignatures.delete(trackId);
    this.publicationRecordCounts.delete(trackId);
    this.pendingIntervalSignatures.delete(trackId);
    this.compositionCounts.delete(trackId);
    void source.dispose?.();
  }

  private convergenceSteps(viewport: Viewport): number {
    const maxLevel = maxLevelForAssembly(this.assembly);
    let level = this.coordinator.level;
    let steps = 0;
    for (let index = 0; index < 48; index += 1) {
      const next = pickLevel(viewport, maxLevel, level);
      if (next === level) break;
      steps += 1;
      level = next;
    }
    return Math.max(1, steps);
  }

  private publishCompositionIfChanged(
    renderer: RendererTrackDataTarget | null,
    source: UcscTileSource,
    records: ReadonlyArray<UcscRenderableRecord>,
    signature: string
  ): { readonly changed: boolean; readonly count: number } {
    if (this.publicationSignatures.get(source.trackId) === signature) {
      return {
        changed: false,
        count: this.publicationRecordCounts.get(source.trackId) ?? records.length,
      };
    }
    const compositionCount = (this.compositionCounts.get(source.trackId) ?? 0) + 1;
    this.compositionCounts.set(source.trackId, compositionCount);
    let changed = false;
    if (renderer?.hasTrackInstance(source.trackId)) {
      renderer.setTrackData(source.trackId, { records });
      this.presentationRenderer ??= renderer;
      changed = true;
    }
    this.publicationSignatures.set(source.trackId, signature);
    this.publicationRecordCounts.set(source.trackId, records.length);
    this.target.publishTrackRecords?.(source.trackId, records, signature);
    return { changed, count: records.length };
  }

  private presentCurrentViewport(freshSourceId?: string, overrideLevel?: number): void {
    const viewport = this.viewport;
    const level = overrideLevel ?? this.coordinator.level;
    if (this.disposed || !viewport || level === null) return;

    const maxLevel = maxLevelForAssembly(this.assembly);
    const renderer = this.target.getRenderer();
    const trackIds = this.sources.map((source) => source.trackId);
    const recordCounts: Record<string, number> = {};
    const compositionCounts: Record<string, number> = {};
    const errorsByTrackId: Record<string, string> = {};
    const recoveringTrackIds: string[] = [];
    const originHealthByTrackId: Record<string, TrackOriginHealthProjection> = {};
    const coverageByTrackId: Record<string, TrackCoverageKind> = {};
    let loading = false;
    let zoomIn = false;
    let changed = false;

    for (const source of this.sources) {
      compositionCounts[source.trackId] = this.compositionCounts.get(source.trackId) ?? 0;
      const lifetime = this.sourceLifetimes.get(source.id);
      const origin = this.sourceOrigins.get(source.id);
      const originHealth = origin ? this.originStateMachine.snapshot(origin) : undefined;
      if (originHealth) originHealthByTrackId[source.trackId] = originHealth;

      const supportedLevel = levelInRange(source, level);
      const includeHalo = this.smoothingHaloTrackIds.has(source.trackId);
      const allTiles = supportedLevel
        ? visibleTiles(viewport, level, this.assembly, includeHalo ? PREFETCH_MARGIN_TILES : 0)
        : [];
      const coreTiles = allTiles.filter((tile) => tile.core);
      const haloTiles = includeHalo ? allTiles.filter((tile) => !tile.core) : [];
      const composition = supportedLevel
        ? composeMultiLodViewport({
            assembly: this.assembly,
            cache: this.cache,
            sourceId: source.id,
            scientificKind: source.source.scientificKind,
            targetLevel: level,
            maxLevel,
            coreTiles,
            haloTiles,
          })
        : null;

      if (composition) {
        coverageByTrackId[source.trackId] = composition.coverage;
        if (composition.hasDisplayableData) {
          const published = this.publishCompositionIfChanged(
            renderer,
            source,
            composition.records,
            composition.signature
          );
          changed = published.changed || changed;
          recordCounts[source.trackId] = published.count;
          compositionCounts[source.trackId] = this.compositionCounts.get(source.trackId) ?? 0;
        }
      } else {
        coverageByTrackId[source.trackId] = 'empty';
      }

      if (lifetime?.recovery.phase === 'blocked') {
        this.publishPendingIntervals(source.trackId, []);
        errorsByTrackId[source.trackId] = lifetime.recovery.reason;
        continue;
      }

      if (origin) {
        if (originHealth?.phase === 'offline') {
          this.publishPendingIntervals(source.trackId, []);
          errorsByTrackId[source.trackId] = originHealth.message ?? 'Offline — showing cached data';
          continue;
        }
        if (this.originStateMachine.isExhausted(origin)) {
          this.publishPendingIntervals(source.trackId, []);
          errorsByTrackId[source.trackId] = originHealth?.message ?? 'Remote host unavailable.';
          continue;
        }
        if (
          originHealth &&
          (originHealth.phase === 'degraded' ||
            originHealth.phase === 'rate_limited' ||
            originHealth.phase === 'unreachable')
        ) {
          this.publishPendingIntervals(source.trackId, []);
          recoveringTrackIds.push(source.trackId);
          loading = true;
          continue;
        }
      }

      if (lifetime?.recovery.phase === 'recovering') {
        this.publishPendingIntervals(source.trackId, []);
        recoveringTrackIds.push(source.trackId);
        loading = true;
        continue;
      }

      if (!supportedLevel || !composition) {
        this.publishPendingIntervals(source.trackId, []);
        zoomIn = true;
        recordCounts[source.trackId] = 0;
        changed = this.publishEmptyIfChanged(renderer, source, level) || changed;
        continue;
      }

      const coreEntries = coreTiles.map((tile) =>
        this.cache.peek({ sourceId: source.id, level, index: tile.index })
      );
      const failed = coreEntries.find((entry) => entry?.state === 'error');
      if (failed) {
        this.publishPendingIntervals(source.trackId, []);
        errorsByTrackId[source.trackId] = failed.data?.errorReason ?? 'track-tile-error';
        continue;
      }

      if (!composition.exactCoreReady) {
        this.publishPendingIntervals(source.trackId, composition.pendingIntervals);
        if (lifetime?.recovery.phase === 'retrying' || originHealth?.phase === 'probing') {
          recoveringTrackIds.push(source.trackId);
        }
        loading = true;
        continue;
      }

      if (lifetime?.recovery.phase === 'retrying') {
        if (freshSourceId === source.id) lifetime.recovery = { phase: 'active' };
        else {
          recoveringTrackIds.push(source.trackId);
          loading = true;
        }
      }

      if (originHealth?.phase === 'probing') {
        recoveringTrackIds.push(source.trackId);
        loading = true;
      }

      this.publishPendingIntervals(source.trackId, []);
      recordCounts[source.trackId] =
        this.publicationRecordCounts.get(source.trackId) ?? composition.records.length;
    }

    if (changed) this.target.requestRender();
    const range = { start: viewport.globalStart, end: viewport.globalEnd };
    const originFields =
      Object.keys(originHealthByTrackId).length > 0 ? { originHealthByTrackId } : {};
    const coverageFields =
      Object.keys(coverageByTrackId).length > 0 ? { coverageByTrackId } : {};
    const firstError = Object.values(errorsByTrackId)[0];
    if (firstError) {
      this.target.publishDebug({
        status: 'error',
        viewport: range,
        trackIds,
        recordCounts,
        compositionCounts,
        errorsByTrackId,
        recoveringTrackIds,
        ...originFields,
        ...coverageFields,
        message: firstError,
      });
      return;
    }
    if (loading) {
      this.target.publishDebug({
        status: 'loading',
        viewport: range,
        trackIds,
        recordCounts,
        compositionCounts,
        recoveringTrackIds,
        ...originFields,
        ...coverageFields,
      });
      return;
    }
    if (zoomIn) {
      this.target.publishDebug({
        status: 'zoom-in',
        viewport: range,
        trackIds,
        recordCounts,
        compositionCounts,
        ...originFields,
        ...coverageFields,
      });
      return;
    }
    this.target.publishDebug({
      status: 'ready',
      viewport: range,
      trackIds,
      recordCounts,
      compositionCounts,
      ...originFields,
      ...coverageFields,
    });
  }

  private beginPresentationGeneration(renderer: RendererTrackDataTarget): void {
    this.presentationRenderer = renderer;
    this.publicationSignatures.clear();
    this.pendingIntervalSignatures.clear();
    this.publicationRecordCounts.clear();
  }

  private publishPendingIntervals(
    trackId: string,
    intervals: ReadonlyArray<PileupReferenceInterval>
  ): void {
    const signature = intervals
      .map((interval) => `${interval.startBp}:${interval.endBp}`)
      .join('|');
    if (this.pendingIntervalSignatures.get(trackId) === signature) return;
    this.pendingIntervalSignatures.set(trackId, signature);
    this.target.publishTrackPendingIntervals?.(trackId, intervals);
  }

  private publishEmptyIfChanged(
    renderer: RendererTrackDataTarget | null,
    source: UcscTileSource,
    level: number
  ): boolean {
    const signature = `unsupported-level:${level}`;
    if (this.publicationSignatures.get(source.trackId) === signature) return false;
    const rendered = renderer?.hasTrackInstance(source.trackId) === true;
    if (rendered) renderer.setTrackData(source.trackId, { records: [] });
    this.target.publishTrackRecords?.(source.trackId, [], signature);
    if (rendered) this.presentationRenderer ??= renderer;
    this.publicationSignatures.set(source.trackId, signature);
    this.publicationRecordCounts.set(source.trackId, 0);
    return rendered;
  }
}

function isSourceLane(lane: Lane): lane is SourceLane {
  return lane.visible && lane.dataset.kind !== 'pileup' && lane.source !== undefined;
}

function smoothingHaloTrackIds(lanes: ReadonlyArray<Lane>): Set<string> {
  return new Set(
    lanes.flatMap((lane) => {
      if (!lane.visible || lane.source?.scientificKind !== 'quantitative') return [];
      const presentation = normalizeQuantitativeTrackPresentation(
        lane.dataset.quantitativePresentation
      );
      return (presentation.smoothingSigmaBins ?? 0) > 0 ? [lane.dataset.trackId] : [];
    })
  );
}

function sameStringSet(left: ReadonlySet<string>, right: ReadonlySet<string>): boolean {
  return left.size === right.size && [...left].every((value) => right.has(value));
}
