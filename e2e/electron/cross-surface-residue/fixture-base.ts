import { test } from '../electron-fixtures';
import { createTestWorkspace } from '../fixtures/git-workspace';
import type { TestWorkspace } from '../fixtures/git-workspace';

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
