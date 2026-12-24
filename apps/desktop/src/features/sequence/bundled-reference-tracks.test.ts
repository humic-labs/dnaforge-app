import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AdmittedTrackSource } from '@waypoint/genome-data';

import {
  TRACK_CURRENT_SCHEMA,
  TRACK_META_SCHEMA,
  type TrackListing,
  type TrackStoreBridge,
} from '../../shared/track-store';
import {
  GRCH38_EPDNEW_PREDICTED_TATA_TRACK_ID,
  GRCH38_EPDNEW_PREDICTED_TATA_TRACK_SLUG,
  GRCH38_EPDNEW_PROMOTERS_TRACK_ID,
  GRCH38_EPDNEW_PROMOTERS_TRACK_SLUG,
  GRCH38_TRACK_STORE_ACCESSION,
  attachBundledReferenceTracks,
  bundledReferenceTracksForAssembly,
} from './bundled-reference-tracks';
import { useLaneContractStore } from './lane-contract-store';

function makeListing(slug: string, label: string, evidence: 'measured' | 'computed'): TrackListing {
  return {
    accession: GRCH38_TRACK_STORE_ACCESSION,
    track: slug,
    current: { schema: TRACK_CURRENT_SCHEMA, version: '0123456789ab' },
    meta: {
      schema: TRACK_META_SCHEMA,
      track: slug,
      version: '0123456789ab',
      assembly: {
        accession: GRCH38_TRACK_STORE_ACCESSION,
        lengthBp: 3_088_269_832,
        aliases: ['GRCh38', 'hg38'],
      },
      file: {
        name: `${slug}.gff3.gz`,
        format: 'gff3',
        sha256: 'a'.repeat(64),
        byteLength: 1024,
      },
      residency: { kind: 'managed' },
      kinds: ['promoter'],
      label,
      evidence,
      license: { spdx: 'CC-BY-4.0', attribution: 'EPDnew CC BY 4.0' },
    },
    versions: ['0123456789ab'],
    problems: [],
  };
}

function makeFakeTrackStore(listings: readonly TrackListing[]): TrackStoreBridge {
  return {
    root: async () => '/tracks-root',
    listAssemblies: async () => [GRCH38_TRACK_STORE_ACCESSION],
    listTracks: async () => listings,
    readMeta: async () => {
      throw new Error('unused');
    },
    readTrackFile: async () => {
      throw new Error('unused');
    },
    refresh: async () => ({ seeded: 0 }),
  };
}

function makeAdmittedSource(path: string, label: string): AdmittedTrackSource {
  return {
    admissionVersion: 2,
    request: {
      contract: 'dnaforge.track-admission-request.v1',
      assemblyId: 'grch38',
      source: { kind: 'local-file', path },
      formatId: 'gff3',
      scientificKind: 'interval',
      label,
      ingress: { kind: 'session', sessionId: 'test' },
    },
    admittedAt: '2026-12-09T00:00:00.000Z',
    uri: `file://${path}`,
    input: { kind: 'path', path },
    formatId: 'gff3',
    recommendedTypes: ['generic-interval'],
    fingerprint: `gff3:sha256:${'b'.repeat(64)}`,
    readerKind: 'interval-text',
    scientificKind: 'interval',
    assemblyId: 'grch38',
    referenceReceipt: {
      assemblyId: 'grch38',
      referenceSignature: 'ref-sig',
      sourceSignature: 'src-sig',
      contigMap: { chr1: 'chr1' },
      checkedContigs: 1,
      status: 'compatible',
      checkedAt: '2026-12-09T00:00:00.000Z',
    },
    provenance: {
      provider: 'local-file',
      sourceKind: 'local-file',
      label,
      bundledTrackStore: true,
    },
  };
}

afterEach(() => {
  useLaneContractStore.getState().clearOwner('tab-grch38');
});

describe('bundled GRCh38 reference tracks', () => {
  it('matches GRCh38/hg38 human references and ignores unrelated assemblies', () => {
    expect(
      bundledReferenceTracksForAssembly({
        assemblyId: 'grch38',
        assemblyDisplayName: 'GRCh38 (human)',
        references: [{ name: 'chr1', length: 248_956_422 }],
      }).map((spec) => spec.trackId)
    ).toEqual([GRCH38_EPDNEW_PROMOTERS_TRACK_ID, GRCH38_EPDNEW_PREDICTED_TATA_TRACK_ID]);

    expect(
      bundledReferenceTracksForAssembly({
        assemblyId: 'sacCer3',
        assemblyDisplayName: 'Saccharomyces cerevisiae (sacCer3)',
        references: [{ name: 'chrI', length: 230_218 }],
      })
    ).toEqual([]);
  });

  it('attaches both GRCh38 tracks as independently toggleable lanes without duplicates', async () => {
    const trackStore = makeFakeTrackStore([
      makeListing(GRCH38_EPDNEW_PROMOTERS_TRACK_SLUG, 'EPDnew promoters / TSS', 'measured'),
      makeListing(GRCH38_EPDNEW_PREDICTED_TATA_TRACK_SLUG, 'Predicted TATA-box motifs', 'computed'),
    ]);
    const admit = vi.fn(
      async ({
        request,
      }: {
        request: { source: { kind: string; path?: string }; label?: string };
      }) => makeAdmittedSource(request.source.path ?? '/missing', request.label ?? 'Track')
    );

    const first = await attachBundledReferenceTracks({
      laneOwnerId: 'tab-grch38',
      assemblyId: 'grch38',
      assemblyDisplayName: 'GRCh38 (human)',
      references: [{ name: 'chr1', length: 248_956_422 }],
      trackStore,
      admit: admit as unknown as Parameters<typeof attachBundledReferenceTracks>[0]['admit'],
    });
    expect(first).toEqual({
      attached: [GRCH38_EPDNEW_PROMOTERS_TRACK_ID, GRCH38_EPDNEW_PREDICTED_TATA_TRACK_ID],
      skipped: [],
      errors: [],
    });
    expect(admit).toHaveBeenCalledTimes(2);
    expect(admit.mock.calls[0]?.[0]).toMatchObject({
      localAuthorityContext: 'bundled-track-store',
    });

    const store = useLaneContractStore.getState();
    const lanes = store.lanesForOwner('tab-grch38');
    expect(lanes.map((lane) => [lane.dataset.trackId, lane.dataset.label, lane.visible])).toEqual([
      [GRCH38_EPDNEW_PROMOTERS_TRACK_ID, 'EPDnew promoters / TSS', true],
      [GRCH38_EPDNEW_PREDICTED_TATA_TRACK_ID, 'Predicted TATA-box motifs', true],
    ]);

    store.setLaneVisible('tab-grch38', GRCH38_EPDNEW_PREDICTED_TATA_TRACK_ID, false);
    expect(
      useLaneContractStore
        .getState()
        .lanesForOwner('tab-grch38')
        .map((lane) => [lane.dataset.trackId, lane.visible])
    ).toEqual([
      [GRCH38_EPDNEW_PROMOTERS_TRACK_ID, true],
      [GRCH38_EPDNEW_PREDICTED_TATA_TRACK_ID, false],
    ]);

    store.setLaneVisible('tab-grch38', GRCH38_EPDNEW_PROMOTERS_TRACK_ID, false);
    store.setLaneVisible('tab-grch38', GRCH38_EPDNEW_PREDICTED_TATA_TRACK_ID, true);
    expect(
      useLaneContractStore
        .getState()
        .lanesForOwner('tab-grch38')
        .map((lane) => [lane.dataset.trackId, lane.visible])
    ).toEqual([
      [GRCH38_EPDNEW_PROMOTERS_TRACK_ID, false],
      [GRCH38_EPDNEW_PREDICTED_TATA_TRACK_ID, true],
    ]);

    const second = await attachBundledReferenceTracks({
      laneOwnerId: 'tab-grch38',
      assemblyId: 'grch38',
      assemblyDisplayName: 'GRCh38 (human)',
      references: [{ name: 'chr1', length: 248_956_422 }],
      trackStore,
      admit: admit as unknown as Parameters<typeof attachBundledReferenceTracks>[0]['admit'],
    });
    expect(second).toEqual({
      attached: [],
      skipped: [GRCH38_EPDNEW_PROMOTERS_TRACK_ID, GRCH38_EPDNEW_PREDICTED_TATA_TRACK_ID],
      errors: [],
    });
  });
});
