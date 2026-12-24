import { TRACK_ADMISSION_REQUEST_V1, parseTrackAdmissionRequestV1 } from '@waypoint/genome-data';

import { platform } from '../../platform';
import type { TrackListing, TrackStoreBridge } from '../../shared/track-store';
import type { AlignmentReferenceIdentity } from './alignment-header-client';
import { datasetForAdmittedTrack } from './admitted-track-dataset';
import { useLaneContractStore } from './lane-contract-store';
import { admitTrackSource } from './track-admission';

export const GRCH38_TRACK_STORE_ACCESSION = 'GCF_000001405.40' as const;
export const GRCH38_EPDNEW_PROMOTERS_TRACK_SLUG = 'epdnew-human-promoters' as const;
export const GRCH38_EPDNEW_PREDICTED_TATA_TRACK_SLUG = 'epdnew-human-predicted-tata-box' as const;

export const GRCH38_EPDNEW_PROMOTERS_TRACK_ID =
  `bundled:${GRCH38_TRACK_STORE_ACCESSION}:${GRCH38_EPDNEW_PROMOTERS_TRACK_SLUG}` as const;
export const GRCH38_EPDNEW_PREDICTED_TATA_TRACK_ID =
  `bundled:${GRCH38_TRACK_STORE_ACCESSION}:${GRCH38_EPDNEW_PREDICTED_TATA_TRACK_SLUG}` as const;

export interface BundledReferenceTrackSpec {
  readonly accession: string;
  readonly slug: string;
  readonly trackId: string;
  readonly label: string;
  readonly color: number;
  readonly trackPx: number;
  readonly laneHeightPx: number;
  readonly maxLanes: number;
}

export const GRCH38_BUNDLED_REFERENCE_TRACKS: readonly BundledReferenceTrackSpec[] = Object.freeze([
  {
    accession: GRCH38_TRACK_STORE_ACCESSION,
    slug: GRCH38_EPDNEW_PROMOTERS_TRACK_SLUG,
    trackId: GRCH38_EPDNEW_PROMOTERS_TRACK_ID,
    label: 'EPDnew promoters / TSS',
    color: 0x0d9488,
    trackPx: 72,
    laneHeightPx: 12,
    maxLanes: 6,
  },
  {
    accession: GRCH38_TRACK_STORE_ACCESSION,
    slug: GRCH38_EPDNEW_PREDICTED_TATA_TRACK_SLUG,
    trackId: GRCH38_EPDNEW_PREDICTED_TATA_TRACK_ID,
    label: 'Predicted TATA-box motifs',
    color: 0xd97706,
    trackPx: 72,
    laneHeightPx: 12,
    maxLanes: 4,
  },
]);

const GRCH38_ASSEMBLY_IDENTIFIERS = new Set([
  'grch38',
  'grch38.p14',
  'hg38',
  'gcf_000001405.40',
  'gca_000001405.15',
]);

const GRCH38_CHR1_LENGTH_BP = 248_956_422;

export function bundledReferenceTracksForAssembly(input: {
  readonly assemblyId: string;
  readonly assemblyDisplayName?: string;
  readonly datasetVersion?: string;
  readonly references: ReadonlyArray<AlignmentReferenceIdentity>;
}): readonly BundledReferenceTrackSpec[] {
  const candidates = [input.assemblyId, input.assemblyDisplayName, input.datasetVersion]
    .filter((value): value is string => typeof value === 'string' && value.trim().length > 0)
    .map((value) => value.trim().toLowerCase());
  const matchesId = candidates.some(
    (value) =>
      GRCH38_ASSEMBLY_IDENTIFIERS.has(value) ||
      value.startsWith('grch38') ||
      value.includes('(hg38)') ||
      value.includes('grch38')
  );
  const matchesChr1 = input.references.some(
    (ref) =>
      (ref.name === 'chr1' || ref.name === '1' || ref.name === 'NC_000001.11') &&
      ref.length === GRCH38_CHR1_LENGTH_BP
  );
  return matchesId || matchesChr1 ? GRCH38_BUNDLED_REFERENCE_TRACKS : [];
}

function joinStorePath(root: string, ...segments: readonly string[]): string {
  const normalizedRoot = root.replace(/[\\/]+$/, '');
  const separator = normalizedRoot.includes('\\') && !normalizedRoot.includes('/') ? '\\' : '/';
  return [normalizedRoot, ...segments].join(separator);
}

export function resolveBundledTrackFilePath(
  storeRoot: string,
  listing: TrackListing
): string | null {
  if (!listing.current || !listing.meta) return null;
  return joinStorePath(
    storeRoot,
    listing.accession,
    listing.track,
    listing.current.version,
    listing.meta.file.name
  );
}

export interface AttachBundledReferenceTracksResult {
  readonly attached: readonly string[];
  readonly skipped: readonly string[];
  readonly errors: ReadonlyArray<{
    readonly trackId: string;
    readonly label: string;
    readonly message: string;
  }>;
}

export async function attachBundledReferenceTracks(input: {
  readonly laneOwnerId: string;
  readonly assemblyId: string;
  readonly assemblyDisplayName?: string;
  readonly datasetVersion?: string;
  readonly references: ReadonlyArray<AlignmentReferenceIdentity>;
  readonly signal?: AbortSignal;
  readonly trackStore?: TrackStoreBridge;
  readonly admit?: typeof admitTrackSource;
}): Promise<AttachBundledReferenceTracksResult> {
  const specs = bundledReferenceTracksForAssembly(input);
  if (specs.length === 0 || input.references.length === 0) {
    return { attached: [], skipped: [], errors: [] };
  }

  const trackStore = input.trackStore ?? platform().trackStore;
  if (!trackStore) return { attached: [], skipped: [], errors: [] };
  const admit = input.admit ?? admitTrackSource;
  const [storeRoot, listings] = await Promise.all([
    trackStore.root(),
    trackStore.listTracks(GRCH38_TRACK_STORE_ACCESSION),
  ]);
  if (input.signal?.aborted || listings.length === 0) {
    return { attached: [], skipped: [], errors: [] };
  }

  const listingBySlug = new Map(listings.map((listing) => [listing.track, listing]));
  const existingLanes = useLaneContractStore.getState().lanesForOwner(input.laneOwnerId);
  const existingIds = new Set(existingLanes.map((lane) => lane.dataset.trackId));

  const attached: string[] = [];
  const skipped: string[] = [];
  const errors: Array<{
    readonly trackId: string;
    readonly label: string;
    readonly message: string;
  }> = [];
  const pendingAdd: Array<{
    readonly spec: BundledReferenceTrackSpec;
    readonly dataset: ReturnType<typeof datasetForAdmittedTrack>;
    readonly source: Awaited<ReturnType<typeof admit>>;
  }> = [];

  for (const spec of specs) {
    if (input.signal?.aborted) break;
    if (existingIds.has(spec.trackId)) {
      skipped.push(spec.trackId);
      continue;
    }
    const listing = listingBySlug.get(spec.slug);
    const filePath = listing ? resolveBundledTrackFilePath(storeRoot, listing) : null;
    if (!filePath) {
      errors.push({
        trackId: spec.trackId,
        label: spec.label,
        message: `Bundled track "${spec.label}" is not installed in the local track store.`,
      });
      continue;
    }
    try {
      const request = parseTrackAdmissionRequestV1({
        contract: TRACK_ADMISSION_REQUEST_V1,
        assemblyId: input.assemblyId,
        source: { kind: 'local-file', path: filePath },
        formatId: 'gff3',
        scientificKind: 'interval',
        label: spec.label,
        ingress: { kind: 'session', sessionId: `bundled-reference:${spec.accession}:${spec.slug}` },
      });
      const source = await admit({
        request,
        assemblyId: input.assemblyId,
        assemblyReferences: input.references,
        signal: input.signal,
        localAuthorityContext: 'bundled-track-store',
      });
      if (input.signal?.aborted) break;
      if (
        source.assemblyId !== input.assemblyId ||
        source.referenceReceipt.status !== 'compatible'
      ) {
        throw new Error(`Bundled track "${spec.label}" is incompatible with ${input.assemblyId}.`);
      }
      const baseDataset = datasetForAdmittedTrack({
        trackId: spec.trackId,
        label: spec.label,
        source,
      });
      const dataset = {
        ...baseDataset,
        color: spec.color,
        trackPx: spec.trackPx,
        laneHeightPx: spec.laneHeightPx,
        maxLanes: spec.maxLanes,
      };
      pendingAdd.push({ spec, dataset, source });
    } catch (error) {
      if (input.signal?.aborted) break;
      errors.push({
        trackId: spec.trackId,
        label: spec.label,
        message: error instanceof Error ? error.message : String(error),
      });
    }
  }

  if (!input.signal?.aborted) {
    const store = useLaneContractStore.getState();
    for (const item of pendingAdd) {
      const status = store.addLane(
        input.laneOwnerId,
        input.assemblyId,
        item.dataset,
        true,
        item.source
      );
      if (status === 'added') attached.push(item.spec.trackId);
      else skipped.push(item.spec.trackId);
    }
  }

  return { attached, skipped, errors };
}
