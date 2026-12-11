import { testWithWorkspace } from '../electron-fixtures';
import type { TestWorkspace } from '../fixtures/git-workspace';

export const thrLTest = testWithWorkspace({
  name: 'e2e-cross-surface-residue',
  fixture: 'multiXrefThrL',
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
