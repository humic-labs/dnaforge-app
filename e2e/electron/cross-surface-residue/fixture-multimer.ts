export function atpEMultimerCandidateResult() {
  const authAsymIds = ['I', 'J', 'L', 'M', 'N', 'O', 'P', 'Q', 'R', 'S'];
  const candidate6oqr = {
    id: 'rcsb:RCSB:6OQR:ENTRY:AUTH_ASYM:I,J,L,M,N,O,P,Q,R,S',
    provider: 'pdb' as const,
    structure: {
      kind: 'pdb' as const,
      pdbId: '6OQR',
      providerIdentityKey: 'RCSB:6OQR:ENTRY:AUTH_ASYM:I,J,L,M,N,O,P,Q,R,S',
      authAsymIds,
      uniprotFallback: { accession: 'P68699' },
    },
    label: '6OQR',
    group: 'rcsb' as const,
    rank: 0,
    metadata: {
      pdbId: '6OQR',
      title: 'E. coli ATP Synthase ADP State 1a',
      method: 'ELECTRON MICROSCOPY',
      resolution: 3.1,
      chainCount: 26,
      chainIds: ['G', 'W', 'A', 'B', 'C', 'X', 'Y', 'H', 'D', 'E', 'F', ...authAsymIds, 'a'],
      polymerTypes: ['Protein'],
      entityDescriptions: [
        'ATP synthase subunit gamma',
        'ATP synthase subunit delta',
        'ATP synthase subunit alpha',
        'ATP synthase subunit beta',
        'ATP synthase subunit c',
        'ATP synthase subunit a',
      ],
      organism: 'Escherichia coli',
      sourceUrl: 'https://www.rcsb.org/structure/6OQR',
      uniprotAccession: 'P68699',
    },
    provenance: {
      resolverSource: 'protein_sequence' as const,
      identity: 1,
      structureIdentity: {
        kind: 'rcsb' as const,
        providerIdentityKey: 'RCSB:6OQR:ENTRY:AUTH_ASYM:I,J,L,M,N,O,P,Q,R,S',
        pdbId: '6OQR',
        authAsymIds,
      },
    },
  };

  return {
    source: 'protein_sequence' as const,
    identity: 1,
    structure: candidate6oqr.structure,
    recommendedCandidateId: candidate6oqr.id,
    candidates: [candidate6oqr],
  };
}

export function atpDMultimerCandidateResult() {
  const authAsymIds = ['D', 'E', 'F'];
  const observedChainIdentity = 457 / 458;
  const candidate6oqr = {
    id: 'rcsb:RCSB:6OQR:ENTRY:AUTH_ASYM:D,E,F',
    provider: 'pdb' as const,
    structure: {
      kind: 'pdb' as const,
      pdbId: '6OQR',
      providerIdentityKey: 'RCSB:6OQR:ENTRY:AUTH_ASYM:D,E,F',
      authAsymIds,
      uniprotFallback: { accession: 'A0A192CEZ8' },
    },
    label: '6OQR',
    group: 'rcsb' as const,
    rank: 0,
    metadata: {
      pdbId: '6OQR',
      title: 'E. coli ATP Synthase ADP State 1a',
      method: 'ELECTRON MICROSCOPY',
      resolution: 3.1,
      chainCount: 26,
      chainIds: [
        'G',
        'W',
        'A',
        'B',
        'C',
        'X',
        'Y',
        'H',
        'D',
        'E',
        'F',
        'I',
        'J',
        'L',
        'M',
        'N',
        'O',
        'P',
        'Q',
        'R',
        'S',
        'a',
      ],
      polymerTypes: ['Protein'],
      entityDescriptions: [
        'ATP synthase subunit gamma',
        'ATP synthase subunit delta',
        'ATP synthase subunit alpha',
        'ATP synthase subunit beta',
        'ATP synthase subunit c',
        'ATP synthase subunit a',
      ],
      organism: 'Escherichia coli',
      sourceUrl: 'https://www.rcsb.org/structure/6OQR',
      uniprotAccession: 'A0A192CEZ8',
    },
    provenance: {
      resolverSource: 'protein_sequence' as const,
      identity: observedChainIdentity,
      structureIdentity: {
        kind: 'rcsb' as const,
        providerIdentityKey: 'RCSB:6OQR:ENTRY:AUTH_ASYM:D,E,F',
        pdbId: '6OQR',
        authAsymIds,
      },
    },
  };

  return {
    source: 'protein_sequence' as const,
    identity: observedChainIdentity,
    structure: candidate6oqr.structure,
    recommendedCandidateId: candidate6oqr.id,
    candidates: [candidate6oqr],
  };
}
