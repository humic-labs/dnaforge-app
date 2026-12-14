import { RCSB_1FS0_CIF, RCSB_1FS0_PDB, RCSB_3OAA_PDB, RCSB_6OQR_CIF } from './fixture-base';

export function atpGSingleCandidateResult() {
  const candidate1fs0 = {
    id: 'rcsb:RCSB:1FS0:ENTRY:AUTH_ASYM:G',
    provider: 'pdb' as const,
    structure: {
      kind: 'pdb' as const,
      pdbId: '1FS0',
      providerIdentityKey: 'RCSB:1FS0:ENTRY:AUTH_ASYM:G',
      authAsymIds: ['G'],
    },
    label: '1FS0',
    group: 'rcsb' as const,
    rank: 0,
    metadata: {
      pdbId: '1FS0',
      title: 'E. coli F1 ATP synthase gamma/epsilon complex',
      method: 'X-RAY DIFFRACTION',
      chainCount: 2,
      chainIds: ['E', 'G'],
      polymerTypes: ['Protein'],
      entityDescriptions: ['ATP synthase epsilon chain', 'ATP synthase gamma chain'],
      organism: 'Escherichia coli',
      sourceUrl: 'https://www.rcsb.org/structure/1FS0',
    },
    provenance: {
      resolverSource: 'protein_sequence' as const,
      identity: 1,
      structureIdentity: {
        kind: 'rcsb' as const,
        providerIdentityKey: 'RCSB:1FS0:ENTRY:AUTH_ASYM:G',
        pdbId: '1FS0',
        authAsymIds: ['G'],
      },
    },
  };

  return {
    source: 'protein_sequence' as const,
    identity: 1,
    structure: candidate1fs0.structure,
    recommendedCandidateId: candidate1fs0.id,
    candidates: [candidate1fs0],
  };
}

export async function mockAtpGStructureByteFetches(
  page: import('playwright').Page,
  options: { oneFs0Format?: 'pdb' | 'mmcif' } = {}
): Promise<void> {
  await page.evaluate(
    ({ pdb1fs0, cif1fs0, pdb3oaa, cif6oqr, oneFs0Format }) => {
      const original = window.fetch.bind(window);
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
        const parsed = JSON.parse(body) as { pdb_id?: string; external_id?: string };
        const identity = `${parsed.pdb_id ?? ''} ${parsed.external_id ?? ''}`.toUpperCase();
        const fixture = identity.includes('6OQR')
          ? { body: cif6oqr, contentType: 'chemical/x-cif', format: 'mmcif' }
          : identity.includes('3OAA')
            ? { body: pdb3oaa, contentType: 'chemical/x-pdb', format: 'pdb' }
            : oneFs0Format === 'mmcif'
              ? { body: cif1fs0, contentType: 'chemical/x-cif', format: 'mmcif' }
              : { body: pdb1fs0, contentType: 'chemical/x-pdb', format: 'pdb' };
        return new Response(fixture.body, {
          status: 200,
          headers: {
            'Content-Type': fixture.contentType,
            'X-Structure-Format': fixture.format,
            'X-External-Id': parsed.external_id || `RCSB:${parsed.pdb_id}:ENTRY`,
          },
        });
      };
    },
    {
      pdb1fs0: RCSB_1FS0_PDB,
      cif1fs0: RCSB_1FS0_CIF,
      pdb3oaa: RCSB_3OAA_PDB,
      cif6oqr: RCSB_6OQR_CIF,
      oneFs0Format: options.oneFs0Format ?? 'pdb',
    }
  );
}
