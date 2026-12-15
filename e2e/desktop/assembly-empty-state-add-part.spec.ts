import { test, expect } from './scenario-fixtures';
import type { AppScenario } from '../../apps/desktop/src/test/scenarios/types';
import type { SequenceDesign, AssemblyMethod } from '../../apps/desktop/src/features/design/types';
import { ensureAssemblyDrawerOpen } from './helpers/assembly-drawer';

const DESIGN_ID = 'empty-assembly-design-e2e868';

function emptyDesignScenario(method: AssemblyMethod): AppScenario {
  const now = new Date('2026-06-23T00:00:00.000Z');
  const design: SequenceDesign = {
    id: DESIGN_ID,
    name: 'Empty assembly',
    topology: 'circular',
    regions: [],
    spacers: [],
    version: 0,
    assemblyState: 'preflight',
    validationErrors: [],
    proposedPlans: [],
    status: 'draft',
    assemblyMethod: method,
    backboneSequenceId: null,
    defaultHomologyLength: 30,
    homologyRegions: [],
    goldenGateConfig: method === 'goldengate' ? { enzyme: 'BsaI' } : undefined,
    goldenGateJunctions: method === 'goldengate' ? [] : undefined,
    designPrimers: [],
    selectedJunctionIndex: null,
    scrollToPosition: null,
    highlightRange: null,
    createdAt: now,
    updatedAt: now,
  };
  return {
    canvas: { tabs: [{ type: 'design', entityId: DESIGN_ID, label: 'Empty assembly' }] },
    designs: { designs: { [DESIGN_ID]: design }, activeDesignId: DESIGN_ID },
  };
}

for (const method of ['gibson', 'goldengate'] as const) {
  test(`Add blank part creates the first part from the empty state (${method})`, async ({
    desktopPage,
    applyScenario,
  }) => {
    await applyScenario(emptyDesignScenario(method));
    await ensureAssemblyDrawerOpen(desktopPage);

    const drawer = desktopPage.getByTestId('design-drawer');
    await expect(drawer.getByTestId('assembly-empty-parts-cue')).toContainText('No parts yet');
    await expect(drawer.getByTestId('assembly-part-card')).toHaveCount(0);

    const addButton = drawer.getByTestId('assembly-add-blank-part-empty');
    await expect(addButton).toBeVisible();
    await addButton.click();

    await expect(drawer.getByTestId('assembly-part-card')).toHaveCount(1);
  });
}
