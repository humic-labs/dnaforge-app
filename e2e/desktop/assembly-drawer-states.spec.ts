import { readFileSync } from 'fs';
import { join, resolve } from 'path';
import { parseGenBankFull } from '@waypoint/sequence-utils';
import { test, expect } from './scenario-fixtures';
import { ensureAssemblyDrawerOpen } from './helpers/assembly-drawer';
import type { AppScenario } from '../../apps/desktop/src/test/scenarios/types';
import type {
  AssemblyState,
  DesignRegion,
  SequenceDesign,
} from '../../apps/desktop/src/features/design/types';

const FIXTURES_DIR = resolve(__dirname, '../../test-fixtures');
const DESIGN_ID = 'assembly-drawer-design';

const STATE_TREATMENT_TEXT: Partial<Record<AssemblyState, string>> = {
  validating: 'Recalculating assembly',
  running: 'Finalizing assembly',
};

test.describe('assembly-drawer states', () => {
  test('renders every assembly state treatment from scenario state', async ({
    desktopPage,
    applyScenario,
  }) => {
    const sequence = loadRealSequence();
    const states: AssemblyState[] = [
      'preflight',
      'drafting',
      'validating',
      'ready',
      'running',
      'assembled',
    ];

    for (const state of states) {
      await applyScenario(createAssemblyDrawerScenario(state, sequence));
      await ensureAssemblyDrawerOpen(desktopPage);

      const drawer = desktopPage.getByTestId('design-drawer');
      await expect(drawer).toHaveAttribute('data-assembly-state', state);

      const expectedTreatment = STATE_TREATMENT_TEXT[state];
      if (expectedTreatment) {
        await expect(drawer.getByTestId('assembly-state-treatment')).toContainText(
          expectedTreatment
        );
      } else {
        await expect(drawer.getByTestId('assembly-state-treatment')).toHaveCount(0);
      }

      const bridgedState = await desktopPage.evaluate((designId) => {
        return window.__test?.getAssemblyState?.(designId) ?? null;
      }, DESIGN_ID);
      expect(bridgedState?.state).toBe(state);
    }
  });

  test('surfaces validation errors persistently while drafting', async ({
    desktopPage,
    applyScenario,
  }) => {
    const sequence = loadRealSequence();
    await applyScenario(
      createAssemblyDrawerScenario('drafting', sequence, {
        topology: 'linear',
      })
    );

    await ensureAssemblyDrawerOpen(desktopPage);

    await expect(desktopPage.getByTestId('design-drawer')).toHaveAttribute(
      'data-assembly-state',
      'drafting'
    );
    await expect(desktopPage.getByTestId('assembly-issue-panel')).toHaveCount(0);
    await expect(desktopPage.getByTestId('accepted-assembly-finalize-card')).toContainText(
      'Unsupported assembly topology'
    );
  });
});

function loadRealSequence(): string {
  const gb = readFileSync(join(FIXTURES_DIR, 'sequences/circular/pUC19.gb'), 'utf8');
  return parseGenBankFull(gb).sequence;
}

function createAssemblyDrawerScenario(
  assemblyState: AssemblyState,
  sequence: string,
  overrides: Partial<SequenceDesign> = {}
): AppScenario {
  const design = createDesign(assemblyState, sequence, overrides);
  return {
    canvas: {
      tabs: [{ type: 'design', entityId: DESIGN_ID, label: 'Assembly Drawer Design' }],
    },
    designs: {
      designs: { [DESIGN_ID]: design },
      activeDesignId: DESIGN_ID,
      pendingDispatchId:
        assemblyState === 'validating' || assemblyState === 'running' ? 'dispatch-1' : null,
    },
  };
}

function createDesign(
  assemblyState: AssemblyState,
  sequence: string,
  overrides: Partial<SequenceDesign> = {}
): SequenceDesign {
  const now = new Date('2026-04-26T00:00:00.000Z');
  const regions: DesignRegion[] = [
    createRegion('fragment-1', sequence.slice(0, 420)),
    createRegion('fragment-2', sequence.slice(420, 840)),
  ];

  return {
    id: DESIGN_ID,
    name: 'Assembly Drawer Design',
    topology: 'circular',
    regions,
    spacers: [],
    version: 1,
    assemblyState,
    validationErrors: [],
    proposedPlans: [],
    status:
      assemblyState === 'ready'
        ? 'computed'
        : assemblyState === 'assembled'
          ? 'assembled'
          : 'draft',
    assemblyMethod: 'gibson',
    backboneSequenceId: null,
    defaultHomologyLength: 30,
    homologyRegions: [],
    designPrimers: [],
    selectedJunctionIndex: null,
    scrollToPosition: null,
    highlightRange: null,
    createdAt: now,
    updatedAt: now,
    ...overrides,
  };
}

function createRegion(id: string, sequence: string): DesignRegion {
  return {
    id,
    sourceSequenceId: 'pUC19.gb',
    sourceSequenceName: 'pUC19',
    sourceStart: 0,
    sourceEnd: sequence.length,
    sequence,
    annotations: [],
    sourceType: 'pcr',
  };
}
