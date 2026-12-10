import { test } from '../electron-fixtures';
import { createTestWorkspace } from '../fixtures/git-workspace';
import type { TestWorkspace } from '../fixtures/git-workspace';
import type { CodingDnaSelectionSnapshot } from './bridge';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

export const thrLTest = test.extend<{ workspace: TestWorkspace }>({
  // eslint-disable-next-line no-empty-pattern
  workspace: async ({}, use) => {
    const ws = createTestWorkspace({
      name: 'e2e-cross-surface-residue',
      fixture: 'multiXrefThrL',
    });
    await use(ws);
    ws.cleanup();
  },
});

export const FORWARD_LINK = {
  structureId: 'drawer-alphafold-P0AD86',
  cdsLabel: 'thrL',
  translation: 'MKRISTTITTTITITTGNGAG',
  cdsStart: 100,
  cdsEnd: 162,
  strand: 1 as const,
};

export const SCOPED_PDB_LINK = {
  ...FORWARD_LINK,
  structureId: 'drawer-pdb-1ABC-auth-H',
  residueTarget: {
    chain: 'H',
    baseChain: 'B',
    labelAsymId: 'B',
    authAsymId: 'H',
    entityId: '1',
    residueMappingKind: 'identity' as const,
  },
};

export const MG1655_ATPG_CDS_START = 1;
export const MG1655_ATPG_CDS_END = 864;
export const MG1655_ATPD_CDS_END = 1_383;
export const S288C_VPS8_CDS_START = 0;
export const S288C_VPS8_TRANSLATED_AA_COUNT = 1_274;
export const VPS8_P39702_STRUCTURE_ID = 'structure:alphafold:AF:P39702:F1:LATEST:all';
export const VPS8_P39702_STRUCTURE_KEY = 'provider:AF:P39702:F1:LATEST';
export const VPS8_8QX8_STRUCTURE_ID = 'structure:rcsb:RCSB:8QX8:ENTRY:AUTH_ASYM:F:all';
export const VPS8_8QX8_STRUCTURE_KEY = 'provider:RCSB:8QX8:ENTRY:AUTH_ASYM:F';
export const ATPG_1FS0_STRUCTURE_ID = 'structure:rcsb:RCSB:1FS0:ENTRY:AUTH_ASYM:G';
export const ATPG_1FS0_STRUCTURE_KEY = 'provider:RCSB:1FS0:ENTRY:AUTH_ASYM:G';
export const ATPE_6OQR_MULTIMER_STRUCTURE_ID =
  'structure:rcsb:RCSB:6OQR:ENTRY:AUTH_ASYM:I,J,L,M,N,O,P,Q,R,S';
export const ATPE_6OQR_MULTIMER_STRUCTURE_KEY =
  'provider:RCSB:6OQR:ENTRY:AUTH_ASYM:I,J,L,M,N,O,P,Q,R,S';
export const ATPD_6OQR_MULTIMER_STRUCTURE_ID = 'structure:rcsb:RCSB:6OQR:ENTRY:AUTH_ASYM:D,E,F';
export const ATPD_6OQR_MULTIMER_STRUCTURE_KEY = 'provider:RCSB:6OQR:ENTRY:AUTH_ASYM:D,E,F';
export const RCSB_1FS0_PDB = readFileSync(
  join(__dirname, '../../../test-fixtures/structure-complexes/rcsb/1FS0.pdb'),
  'utf8'
);
export const RCSB_1FS0_CIF = readFileSync(
  join(__dirname, '../../../test-fixtures/structure-complexes/rcsb/1FS0.cif'),
  'utf8'
);
export const RCSB_3OAA_PDB = readFileSync(
  join(__dirname, '../../../test-fixtures/structure-complexes/rcsb/3OAA.pdb'),
  'utf8'
);
export const RCSB_6OQR_CIF = readFileSync(
  join(__dirname, '../../../test-fixtures/structure-complexes/rcsb/6OQR.cif'),
  'utf8'
);
export const RCSB_8QX8_CIF = readFileSync(
  join(__dirname, '../../../test-fixtures/structure-complexes/rcsb/8QX8.cif'),
  'utf8'
);
export const AF_P39702_CIF = readFileSync(
  join(__dirname, '../../../test-fixtures/structure-complexes/alphafold/AF-P39702-F1-model_v6.cif'),
  'utf8'
);

export function vps8ForwardCodonForResidueIndex(residueIndex: number): CodingDnaSelectionSnapshot {
  return {
    start: S288C_VPS8_CDS_START + residueIndex * 3,
    end: S288C_VPS8_CDS_START + residueIndex * 3 + 2,
    strand: 1,
  };
}
