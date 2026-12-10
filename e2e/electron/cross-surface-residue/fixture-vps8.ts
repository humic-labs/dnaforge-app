import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { AF_P39702_CIF, RCSB_8QX8_CIF } from './fixture-base';

export const VPS8_ALIAS_DISPLAY_LABEL = 'CORVET complex membrane-binding subunit';
export const VPS8_ALIAS_STABLE_FEATURE_LABEL = 'VPS8_LOCUS_TAG';

export function createVps8ProductLocusAliasFixture(workspaceGbFile: string): string {
  const sequencePath = join(dirname(workspaceGbFile), 'vps8-product-locus-alias.gb');
  const original = readFileSync(workspaceGbFile, 'utf8');
  const aliased = original.replace(
    '/label="VPS8 CDS (CORVET complex membrane-binding subunit VPS8)"',
    `/label="${VPS8_ALIAS_STABLE_FEATURE_LABEL}"
                     /product="${VPS8_ALIAS_DISPLAY_LABEL}"`
  );
  if (aliased === original) throw new Error('VPS8 fixture alias source label was not found');
  writeFileSync(sequencePath, aliased);
  return sequencePath;
}

export function vps8AlphaFoldCandidateResult() {
  const candidateP39702 = {
    id: 'alphafold:AF:P39702:F1:LATEST:all',
    provider: 'alphafold' as const,
    structure: {
      kind: 'uniprot' as const,
      accession: 'P39702',
      providerIdentityKey: 'AF:P39702:F1:LATEST',
    },
    label: 'P39702',
    group: 'alphafold' as const,
    rank: 0,
    metadata: {
      uniprotAccession: 'P39702',
      sourceUrl: 'https://alphafold.ebi.ac.uk/entry/P39702',
    },
    provenance: {
      resolverSource: 'protein_sequence' as const,
      identity: 1,
      structureIdentity: {
        kind: 'alphafold' as const,
        providerIdentityKey: 'AF:P39702:F1:LATEST',
        accession: 'P39702',
        fragment: 'F1',
        version: 'LATEST',
      },
    },
  };

  return {
    source: 'protein_sequence' as const,
    identity: 1,
    structure: candidateP39702.structure,
    recommendedCandidateId: candidateP39702.id,
    candidates: [candidateP39702],
  };
}

export function vps8Rcsb8qx8CandidateResult() {
  const candidate8qx8 = {
    id: 'rcsb:RCSB:8QX8:ENTRY:AUTH_ASYM:F:all',
    provider: 'pdb' as const,
    structure: {
      kind: 'pdb' as const,
      pdbId: '8QX8',
      providerIdentityKey: 'RCSB:8QX8:ENTRY:AUTH_ASYM:F',
      authAsymIds: ['F'],
      uniprotFallback: { accession: 'P39702' },
    },
    label: '8QX8',
    group: 'rcsb' as const,
    rank: 0,
    metadata: {
      pdbId: '8QX8',
      title: 'S. cerevisiae CORVET/HOPS complex VPS8 chain',
      method: 'ELECTRON MICROSCOPY',
      chainCount: 6,
      chainIds: ['A', 'B', 'C', 'D', 'E', 'F'],
      polymerTypes: ['Protein'],
      entityDescriptions: ['Vps8p', 'Vps16p', 'Vps18p', 'Vps33p', 'Vps11p', 'Vps39p'],
      organism: 'Saccharomyces cerevisiae S288C',
      sourceUrl: 'https://www.rcsb.org/structure/8QX8',
      uniprotAccession: 'P39702',
    },
    provenance: {
      resolverSource: 'protein_sequence' as const,
      identity: 1,
      structureIdentity: {
        kind: 'rcsb' as const,
        providerIdentityKey: 'RCSB:8QX8:ENTRY:AUTH_ASYM:F',
        pdbId: '8QX8',
        authAsymIds: ['F'],
      },
    },
  };
  const candidateP39702 = {
    ...vps8AlphaFoldCandidateResult().candidates[0],
    rank: 1,
  };

  return {
    source: 'protein_sequence' as const,
    identity: 1,
    structure: candidate8qx8.structure,
    recommendedCandidateId: candidate8qx8.id,
    candidates: [candidate8qx8, candidateP39702],
  };
}

export async function mockVps8AlphaFoldStructureByteFetches(
  page: import('playwright').Page
): Promise<void> {
  await page.evaluate(
    ({ p39702Cif }) => {
      const original = window.fetch.bind(window);
      window.__WAYPOINT_E2E_FETCH_LOG__ = [];
      window.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
        const url =
          typeof input === 'string'
            ? input
            : input instanceof URL
              ? input.toString()
              : (input as Request).url;
        if (!url.includes('/external/structure/bytes')) {
          return original(input, init);
        }
        const body = typeof init?.body === 'string' ? init.body : '{}';
        const parsed = JSON.parse(body) as {
          provider?: string;
          external_id?: string;
          accession?: string;
          fragment?: string;
          version?: string;
          model_id?: string;
        };
        if (parsed.provider !== 'alphafold' || parsed.accession !== 'P39702') {
          throw new Error(`Unexpected AlphaFold P39702 structure bytes request: ${body}`);
        }
        window.__WAYPOINT_E2E_FETCH_LOG__?.push({
          url,
          status: 200,
          body,
          externalId: parsed.external_id,
          accession: parsed.accession,
          mocked: true,
        });
        return new Response(p39702Cif, {
          status: 200,
          headers: {
            'Content-Type': 'chemical/x-cif',
            'X-Structure-Format': 'mmcif',
            'X-External-Id': 'AF:P39702:F1:V6:MODEL:AF-P39702-F1-model_v6',
          },
        });
      };
    },
    { p39702Cif: AF_P39702_CIF }
  );
}

export async function mockVps8Rcsb8qx8StructureByteFetches(
  page: import('playwright').Page
): Promise<void> {
  await page.evaluate(
    ({ cif8qx8, p39702Cif }) => {
      const original = window.fetch.bind(window);
      window.__WAYPOINT_E2E_FETCH_LOG__ = [];
      window.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
        const url =
          typeof input === 'string'
            ? input
            : input instanceof URL
              ? input.toString()
              : (input as Request).url;
        if (!url.includes('/external/structure/bytes')) {
          return original(input, init);
        }
        const body = typeof init?.body === 'string' ? init.body : '{}';
        const parsed = JSON.parse(body) as {
          provider?: string;
          pdb_id?: string;
          external_id?: string;
          accession?: string;
        };
        const identity = `${parsed.pdb_id ?? ''} ${parsed.external_id ?? ''} ${
          parsed.accession ?? ''
        }`.toUpperCase();
        if (identity.includes('8QX8')) {
          window.__WAYPOINT_E2E_FETCH_LOG__?.push({
            url,
            status: 200,
            body,
            externalId: parsed.external_id,
            pdbId: parsed.pdb_id,
            mocked: true,
          });
          return new Response(cif8qx8, {
            status: 200,
            headers: {
              'Content-Type': 'chemical/x-cif',
              'X-Structure-Format': 'mmcif',
              'X-External-Id': parsed.external_id || 'RCSB:8QX8:ENTRY:AUTH_ASYM:F',
            },
          });
        }
        if (identity.includes('P39702')) {
          return new Response(p39702Cif, {
            status: 200,
            headers: {
              'Content-Type': 'chemical/x-cif',
              'X-Structure-Format': 'mmcif',
              'X-External-Id': 'AF:P39702:F1:V6:MODEL:AF-P39702-F1-model_v6',
            },
          });
        }
        throw new Error(`Unexpected VPS8 structure bytes request: ${body}`);
      };
    },
    { cif8qx8: RCSB_8QX8_CIF, p39702Cif: AF_P39702_CIF }
  );
}
