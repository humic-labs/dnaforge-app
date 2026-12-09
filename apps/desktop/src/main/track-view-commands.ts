import { createHash } from 'node:crypto';
import { isAbsolute, relative, resolve } from 'node:path';
import type {
  ReferenceChromosomeAliases,
  ReferenceContigNamingStyle,
  TrackViewCommand,
  TrackViewCommandResult,
  TrackViewSourceInput,
} from '@waypoint/domain-services';
import {
  createIndexedBbiTrackId,
  DEFAULT_QUANTITATIVE_TRACK_PRESENTATION,
  type AdmittedTrackSource,
} from '@waypoint/genome-data';
import {
  validateTrackViewDocument,
  TRACK_VIEW_SCHEMA,
  TRACK_VIEW_SUFFIX,
  type SavedTrackView,
} from '../shared/track-view';
import {
  MAX_INDEXED_SEQUENCE_DATA_LAYER_CONTIG_BASES,
  sequenceDataLayerIndexedTargetId,
} from '../shared/sequence-data-layer-indexed-target';
import { trackViewCommandSchema } from '../shared/track-view-commands';
import type { PreparedReferenceAssemblyEntryV1 } from '../shared/reference-assets-ipc';
import type { TrackViewLibrary } from './track-view-library';

interface Dependencies {
  library: Pick<TrackViewLibrary, 'read' | 'save'>;
  resolveProject(project: string): Promise<string>;
  resolvePath?(path: string): Promise<string>;
  capture?(root: string, mutating: boolean): (() => void) | Promise<() => void>;
  assertWritable(root: string, path: string): Promise<void>;
  references(): Promise<readonly PreparedReferenceAssemblyEntryV1[]>;
  reference(id: string): Promise<PreparedReferenceAssemblyEntryV1>;
  admit(
    input: TrackViewSourceInput,
    reference: PreparedReferenceAssemblyEntryV1,
    root: string
  ): Promise<AdmittedTrackSource>;
}

function scopedPath(root: string, path: string): string {
  const target = resolve(root, path);
  const within = relative(root, target);
  if (
    !within ||
    within === '..' ||
    within.startsWith('../') ||
    within.startsWith('..\\') ||
    isAbsolute(within)
  )
    throw new Error('The Track View path must be inside the selected project.');
  return target;
}

function filterAliases(
  aliases: PreparedReferenceAssemblyEntryV1['members'][number]['aliases']
): ReferenceChromosomeAliases | undefined {
  if (!aliases) return undefined;
  const out: ReferenceChromosomeAliases = {
    ...(aliases.refseq ? { refseq: aliases.refseq } : {}),
    ...(aliases.genbank ? { genbank: aliases.genbank } : {}),
    ...(aliases.ucsc ? { ucsc: aliases.ucsc } : {}),
    ...(aliases.ensembl ? { ensembl: aliases.ensembl } : {}),
  };
  return Object.keys(out).length > 0 ? out : undefined;
}

function classifyContigNaming(chroms: readonly string[]): ReferenceContigNamingStyle {
  if (chroms.length === 0) return 'other';
  let ucsc = 0;
  let ensembl = 0;
  let refseq = 0;
  for (const chrom of chroms) {
    if (/^chr(?:[0-9A-Za-z._-]+)$/u.test(chrom)) {
      ucsc += 1;
    } else if (/^(?:[1-9][0-9]?|X|Y|MT|M)$/u.test(chrom)) {
      ensembl += 1;
    } else if (/^(?:NC|NZ|NW|NT)_[0-9]+/u.test(chrom)) {
      refseq += 1;
    }
  }
  if (ucsc === chroms.length) return 'ucsc';
  if (ensembl === chroms.length) return 'ensembl';
  if (refseq === chroms.length) return 'refseq';
  if (ucsc > 0 || ensembl > 0 || refseq > 0) return 'mixed';
  return 'other';
}

function stablePileupSourceHash(input: string): string {
  let hash = 0xcbf29ce484222325n;
  const prime = 0x100000001b3n;
  for (const byte of new TextEncoder().encode(input)) {
    hash ^= BigInt(byte);
    hash = BigInt.asUintN(64, hash * prime);
  }
  return hash.toString(36);
}

function chromosomes(reference: PreparedReferenceAssemblyEntryV1) {
  return reference.members.map((member) => {
    if (!Number.isSafeInteger(member.lengthBp) || member.lengthBp! <= 0)
      throw new Error(`Reference chromosome ${member.chrom} has no verified length.`);
    const aliases = filterAliases(member.aliases);
    return {
      chrom: member.chrom,
      length: member.lengthBp!,
      ...(aliases ? { aliases } : {}),
    };
  });
}

function sequenceDataLayerTargets(reference: PreparedReferenceAssemblyEntryV1) {
  if (!reference.referenceIdentity) return {};
  const targets = reference.members.flatMap((member) =>
    member.manifest &&
    Number.isSafeInteger(member.lengthBp) &&
    member.lengthBp! > 0 &&
    member.lengthBp! <= MAX_INDEXED_SEQUENCE_DATA_LAYER_CONTIG_BASES &&
    reference.members.filter((entry) => entry.chrom === member.chrom).length === 1
      ? [
          {
            chrom: member.chrom,
            targetDocumentId: sequenceDataLayerIndexedTargetId({
              referenceId: reference.id,
              chrom: member.chrom,
              ...reference.referenceIdentity!,
            }),
          },
        ]
      : []
  );
  return targets.length ? { sequenceDataLayerTargets: targets } : {};
}

function summary(saved: SavedTrackView, operation: 'create' | 'inspect'): TrackViewCommandResult {
  const combined = [
    ...saved.document.dataTracks.map((track, idx) => ({
      order: track.order ?? idx,
      item: {
        trackId: track.trackId,
        label: track.label,
        visible: track.visible,
        color: `#${track.color.toString(16).padStart(6, '0')}`,
        heightPx: track.trackPx,
        family: 'data' as const,
      },
    })),
    ...saved.document.bamTracks.map((track, idx) => ({
      order: track.order ?? saved.document.dataTracks.length + idx,
      item: {
        trackId: track.trackId,
        label: track.label,
        visible: track.visible,
        color: `#${(track.color ?? 0xa8ceff).toString(16).padStart(6, '0')}`,
        heightPx: track.trackPx ?? 160,
        family: 'reads' as const,
      },
    })),
  ]
    .sort((a, b) => a.order - b.order)
    .map((entry) => entry.item);

  return {
    ok: true,
    operation,
    documentId: saved.document.id,
    name: saved.document.name,
    path: saved.path,
    revision: saved.revision,
    referenceId: saved.document.reference.assemblyId,
    viewport: saved.document.viewport,
    tracks: combined,
    ...(saved.warning ? { warning: saved.warning } : {}),
  };
}

export class TrackViewCommands {
  private readonly inflight = new Map<
    string,
    { hash: string; promise: Promise<TrackViewCommandResult> }
  >();
  constructor(private readonly dependencies: Dependencies) {}

  async run(input: TrackViewCommand): Promise<TrackViewCommandResult> {
    const request = trackViewCommandSchema.parse(input);
    if (request.operation === 'references')
      return {
        ok: true,
        operation: request.operation,
        references: (await this.dependencies.references()).map((entry) => {
          const chromEntries = chromosomes(entry);
          const preparedLocally =
            entry.members.some((member) => Boolean(member.manifest)) || Boolean(entry.portableView);
          const hasAnnotations =
            entry.members.some((member) => Boolean(member.manifest?.gffPath)) ||
            (entry.portableView?.trackTypes.length ?? 0) > 0;
          return {
            id: entry.id,
            name: entry.name,
            organism: entry.organism,
            ...(entry.assembly ? { assembly: entry.assembly } : {}),
            preparedLocally,
            hasAnnotations,
            contigNaming: classifyContigNaming(chromEntries.map((item) => item.chrom)),
            chromosomes: chromEntries,
            ...sequenceDataLayerTargets(entry),
          };
        }),
      };
    const root = await this.dependencies.resolveProject(request.project);
    const assertCurrent =
      (await this.dependencies.capture?.(root, request.operation === 'create')) ??
      (() => undefined);
    const intended = scopedPath(root, request.path);
    const path = scopedPath(root, await (this.dependencies.resolvePath?.(intended) ?? intended));
    assertCurrent();
    if (!path.endsWith(TRACK_VIEW_SUFFIX))
      throw new Error('Choose a native Track View file destination.');
    if (request.operation === 'inspect') {
      const saved = await this.dependencies.library.read(path);
      assertCurrent();
      return summary(saved, 'inspect');
    }
    await this.dependencies.assertWritable(root, path);
    const hash = createHash('sha256')
      .update(JSON.stringify({ ...request, project: root, path }))
      .digest('hex');
    const key = `${root}\0${request.requestId}`;
    const current = this.inflight.get(key);
    if (current) {
      if (current.hash !== hash)
        throw new Error('Track View request identity conflicts with different inputs.');
      return current.promise;
    }
    const promise = this.create({ ...request, project: root, path }, hash, assertCurrent);
    this.inflight.set(key, { hash, promise });
    try {
      return await promise;
    } finally {
      if (this.inflight.get(key)?.promise === promise) this.inflight.delete(key);
    }
  }

  private async create(
    request: Extract<TrackViewCommand, { operation: 'create' }>,
    hash: string,
    assertCurrent: () => void
  ): Promise<TrackViewCommandResult> {
    const root = request.project;
    const id = `track-view-${createHash('sha256').update(`${root}\0${request.requestId}`).digest('hex')}`;
    let existing: SavedTrackView | undefined;
    try {
      existing = await this.dependencies.library.read(id);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
    if (existing) {
      assertCurrent();
      if (existing.document.creationRequest?.inputHash !== hash || existing.path !== request.path)
        throw new Error('Track View request identity conflicts with an existing document.');
      return summary(existing, 'create');
    }
    const reference = await this.dependencies.reference(request.referenceId);
    assertCurrent();
    const chroms = chromosomes(reference);
    if (chroms.length === 0) throw new Error('The reference has no chromosomes.');
    let offset = 0;
    const selected = request.viewport;
    if (selected) {
      const chrom = chroms.find((entry) => entry.chrom === selected.chrom);
      if (!chrom || selected.end0 > chrom.length)
        throw new Error('The requested interval is outside its reference chromosome.');
      for (const entry of chroms) {
        if (entry === chrom) break;
        offset += entry.length;
      }
    }
    const dataTracks = [];
    const bamTracks = [];
    const ids = new Set<string>();
    const differentialViewsInput = request.differentialViews ?? [];
    const primaryDiffSignalIndices = new Set(
      differentialViewsInput.map((view) => view.signalTrackIndex)
    );
    const collapsedSampleIndices = new Set<number>();
    const collapsedGroupSignalIndices = new Set<number>();
    for (const view of differentialViewsInput) {
      if (view.rawReadsExpanded !== true) {
        for (const index of [...view.conditionA.sampleTrackIndices, ...view.conditionB.sampleTrackIndices]) {
          collapsedSampleIndices.add(index);
        }
      }
      if (view.groupSignalsExpanded !== true) {
        if (view.conditionA.signalTrackIndex !== undefined) {
          collapsedGroupSignalIndices.add(view.conditionA.signalTrackIndex);
        }
        if (view.conditionB.signalTrackIndex !== undefined) {
          collapsedGroupSignalIndices.add(view.conditionB.signalTrackIndex);
        }
      }
    }
    const trackIdsByIndex: string[] = [];
    for (const [order, track] of request.tracks.entries()) {
      const source =
        track.source.kind === 'path'
          ? { kind: 'path' as const, path: scopedPath(root, track.source.path) }
          : track.source;
      const scopedIndexPath = track.indexPath ? scopedPath(root, track.indexPath) : undefined;
      const scopedReferencePath = track.referencePath
        ? scopedPath(root, track.referencePath)
        : undefined;
      const admitted = await this.dependencies.admit(
        {
          ...track,
          source,
          ...(scopedIndexPath ? { indexPath: scopedIndexPath } : {}),
          ...(scopedReferencePath ? { referencePath: scopedReferencePath } : {}),
        },
        reference,
        root
      );
      assertCurrent();
      if (track.format === 'bam' || track.format === 'cram') {
        if (admitted.readerKind !== 'bam' || admitted.scientificKind !== 'reads') {
          throw new Error('Aligned-read admission returned an invalid track receipt.');
        }
        const bamPath =
          admitted.input?.kind === 'path'
            ? admitted.input.path
            : source.kind === 'path'
              ? source.path
              : '';
        const indexPath = admitted.index?.kind === 'path' ? admitted.index.path : scopedIndexPath;
        if (!bamPath || !indexPath) {
          throw new Error('Aligned-read admission did not return canonical alignment and index paths.');
        }
        const referencePath =
          admitted.reference?.kind === 'path' ? admitted.reference.path : scopedReferencePath;
        const trackId = `pileup-${reference.id}-${stablePileupSourceHash(bamPath)}`;
        if (ids.has(trackId)) throw new Error('The Track View contains a duplicate source.');
        ids.add(trackId);
        trackIdsByIndex[order] = trackId;
        bamTracks.push({
          trackId,
          label: track.label ?? admitted.provenance.label ?? `Track ${order + 1}`,
          order,
          visible: track.visible ?? !collapsedSampleIndices.has(order),
          color: track.color ? parseInt(track.color.slice(1), 16) : 0xa8ceff,
          trackPx: track.heightPx ?? 160,
          laneHeightPx: track.rowHeightPx ?? 3,
          maxLanes: track.maxRows ?? 40,
          coverageCutoffDepth: track.coverageCutoffDepth ?? 0,
          source: {
            bamPath,
            indexPath,
            ...(referencePath ? { referencePath } : {}),
            ...(admitted.alignedReadGeneration ? { generation: admitted.alignedReadGeneration } : {}),
          },
          admittedSource: admitted,
        });
        continue;
      }
      const trackId = createIndexedBbiTrackId({ assemblyId: reference.id, source });
      if (ids.has(trackId)) throw new Error('The Track View contains a duplicate source.');
      ids.add(trackId);
      trackIdsByIndex[order] = trackId;
      if (
        (track.range ||
          track.scaleMode ||
          track.palette ||
          track.colorByValue !== undefined ||
          track.zeroBaseline !== undefined ||
          track.scaleGroupId) &&
        admitted.scientificKind !== 'quantitative'
      ) {
        throw new Error('Quantitative display options require a quantitative signal.');
      }
      const isPrimaryDifferential = primaryDiffSignalIndices.has(order);
      const effectiveScaleMode = track.range
        ? 'fixed'
        : (track.scaleMode ?? (isPrimaryDifferential ? 'symmetric-zero' : 'robust-global'));
      const effectivePalette =
        track.palette ?? (isPrimaryDifferential ? ('balance' as const) : undefined);
      const effectiveColorByValue =
        track.colorByValue ?? (isPrimaryDifferential ? true : undefined);
      const effectiveZeroBaseline =
        track.zeroBaseline ?? (isPrimaryDifferential ? true : undefined);
      const defaultVisible =
        !collapsedSampleIndices.has(order) && !collapsedGroupSignalIndices.has(order);
      dataTracks.push({
        trackId,
        trackType: admitted.recommendedTypes?.[0] ?? 'generic-interval',
        label: track.label ?? admitted.provenance.label ?? `Track ${order + 1}`,
        order,
        color: track.color ? parseInt(track.color.slice(1), 16) : 0x3b82f6,
        trackPx: track.heightPx ?? (isPrimaryDifferential ? 120 : 96),
        laneHeightPx: 8,
        maxLanes: 32,
        visible: track.visible ?? defaultVisible,
        ...(admitted.scientificKind === 'quantitative'
          ? {
              quantitativePresentation: {
                ...DEFAULT_QUANTITATIVE_TRACK_PRESENTATION,
                ...(effectivePalette ? { palette: effectivePalette } : {}),
                ...(effectiveColorByValue !== undefined
                  ? { colorByValue: effectiveColorByValue }
                  : {}),
                ...(effectiveZeroBaseline !== undefined
                  ? { zeroBaseline: effectiveZeroBaseline }
                  : {}),
                scale:
                  effectiveScaleMode === 'fixed' && track.range
                    ? {
                        mode: 'fixed' as const,
                        transform: 'linear' as const,
                        ...track.range,
                        ...(track.scaleGroupId ? { groupId: track.scaleGroupId } : {}),
                      }
                    : {
                        mode: effectiveScaleMode === 'fixed' ? 'robust-global' : effectiveScaleMode,
                        transform: 'linear' as const,
                        ...(track.scaleGroupId ? { groupId: track.scaleGroupId } : {}),
                      },
              },
            }
          : {}),
        source: admitted,
      });
    }
    const resolveTrackIdAt = (index: number, role: string): string => {
      const resolved = trackIdsByIndex[index];
      if (!resolved) {
        throw new Error(`Differential view ${role} index ${index} is out of bounds.`);
      }
      return resolved;
    };
    const differentialSignalViews = differentialViewsInput.map((view, index) => ({
      contract: 'dnaforge.differential-signal-view.v1' as const,
      id: view.id ?? `diff-signal-${index + 1}`,
      label: view.label,
      signalTrackId: resolveTrackIdAt(view.signalTrackIndex, 'signalTrackIndex'),
      ...(view.metric ? { metric: view.metric } : {}),
      conditionA: {
        id: view.conditionA.id ?? 'condition-a',
        label: view.conditionA.label,
        ...(view.conditionA.color
          ? { color: parseInt(view.conditionA.color.slice(1), 16) }
          : { color: 0x2166ac }),
        ...(view.conditionA.signalTrackIndex !== undefined
          ? {
              signalTrackId: resolveTrackIdAt(
                view.conditionA.signalTrackIndex,
                'conditionA.signalTrackIndex'
              ),
            }
          : {}),
        sampleTrackIds: view.conditionA.sampleTrackIndices.map((idx) =>
          resolveTrackIdAt(idx, 'conditionA.sampleTrackIndices')
        ),
      },
      conditionB: {
        id: view.conditionB.id ?? 'condition-b',
        label: view.conditionB.label,
        ...(view.conditionB.color
          ? { color: parseInt(view.conditionB.color.slice(1), 16) }
          : { color: 0xb2182b }),
        ...(view.conditionB.signalTrackIndex !== undefined
          ? {
              signalTrackId: resolveTrackIdAt(
                view.conditionB.signalTrackIndex,
                'conditionB.signalTrackIndex'
              ),
            }
          : {}),
        sampleTrackIds: view.conditionB.sampleTrackIndices.map((idx) =>
          resolveTrackIdAt(idx, 'conditionB.sampleTrackIndices')
        ),
      },
      rawReadsExpanded: view.rawReadsExpanded === true,
      ...(view.groupSignalsExpanded !== undefined
        ? { groupSignalsExpanded: view.groupSignalsExpanded }
        : {}),
    }));
    const orderedAnnotationTrackIds = [...(reference.portableView?.trackTypes ?? [])];
    const visibilityByTrackId: Record<string, boolean> = {};
    const enableDefaultGenes =
      request.showReferenceAnnotations === true ||
      (bamTracks.length > 0 && request.showReferenceAnnotations !== false);
    if (request.showReferenceAnnotations === false) {
      for (const trackId of orderedAnnotationTrackIds.length > 0
        ? orderedAnnotationTrackIds
        : ['mRNA', 'gene', 'CDS', 'transcript']) {
        visibilityByTrackId[trackId] = false;
      }
    } else if (enableDefaultGenes && orderedAnnotationTrackIds.length > 0) {
      if (orderedAnnotationTrackIds.includes('mRNA')) {
        visibilityByTrackId.mRNA = true;
      } else if (orderedAnnotationTrackIds.includes('gene')) {
        visibilityByTrackId.gene = true;
      }
    }
    const now = new Date().toISOString();
    const document = validateTrackViewDocument({
      schema: TRACK_VIEW_SCHEMA,
      kind: 'track-view',
      id,
      name: request.name,
      createdAt: now,
      updatedAt: now,
      creationRequest: { id: request.requestId, inputHash: hash },
      reference: {
        assemblyId: reference.id,
        name: reference.name,
        chromosomes: chroms.map(({ chrom, length }) => ({ chrom, length })),
        sourceFingerprint: null,
        inventoryFingerprint: null,
        bundleFingerprint: reference.portableView?.bundleFingerprint ?? null,
        ...reference.referenceIdentity,
      },
      viewport: selected
        ? { start0: offset + selected.start0, end0: offset + selected.end0 }
        : { start0: 0, end0: Math.min(chroms[0].length, 100_000) },
      scope: selected ? { kind: 'chromosome', chrom: selected.chrom } : { kind: 'all' },
      annotation: {
        policy: { isoformMode: 'canonical', laneLimit: 2 },
        orderedTrackIds: orderedAnnotationTrackIds,
        visibilityByTrackId,
      },
      dataTracks,
      bamTracks,
      ...(differentialSignalViews.length > 0 ? { differentialSignalViews } : {}),
    });
    await this.dependencies.assertWritable(root, request.path);
    assertCurrent();
    return summary(
      await this.dependencies.library.save({
        document,
        expectedRevision: null,
        destination: { workspaceRoot: root, path: request.path },
      }),
      'create'
    );
  }
}
