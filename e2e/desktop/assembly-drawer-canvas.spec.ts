import { readFileSync } from 'fs';
import { join, resolve } from 'path';
import { parseGenBankFull } from '@waypoint/sequence-utils';
import { test, expect } from './scenario-fixtures';
import { ensureAssemblyDrawerOpen } from './helpers/assembly-drawer';
import type { AppScenario } from '../../apps/desktop/src/test/scenarios/types';
import type { DesignRegion, SequenceDesign } from '../../apps/desktop/src/features/design/types';
import { assertCanvasHasContent } from '../helpers/canvas-pixel-assertions';

const FIXTURES_DIR = resolve(__dirname, '../../test-fixtures');
const DESIGN_ID = 'assembly-drawer-canvas-design';
const WORKSPACE_ROOT = '/mock/assembly-workspace';
const MINIMAP_CANVAS_SELECTOR = '[data-testid="sequence-minimap"] canvas';

test.describe('assembly-drawer canvas', () => {
  test('WorkspaceViewer keeps drawing at min, default, and max drawer widths', async ({
    desktopPage,
    applyScenario,
  }) => {
    await desktopPage.setViewportSize({ width: 1920, height: 1080 });
    const sequence = loadRealSequence();

    for (const width of [480, 800, 1100]) {
      await desktopPage.evaluate(
        ({ designId, drawerWidth }) => {
          localStorage.setItem(`resizable-drawer:assembly-wide:${designId}`, String(drawerWidth));
        },
        { designId: DESIGN_ID, drawerWidth: width }
      );

      await applyScenario(createCanvasScenario(sequence));
      await ensureAssemblyDrawerOpen(desktopPage);

      await expect(desktopPage.getByTestId('design-drawer')).toHaveCSS('width', `${width}px`);
      await expect(desktopPage.locator(MINIMAP_CANVAS_SELECTOR)).toBeVisible({ timeout: 10000 });
      await expect
        .poll(
          async () =>
            desktopPage.locator(MINIMAP_CANVAS_SELECTOR).evaluate((canvas) => {
              const target = canvas as HTMLCanvasElement;
              return target.width * target.height;
            }),
          { timeout: 10000 }
        )
        .toBeGreaterThan(300 * 150);

      await assertCanvasHasContent(desktopPage, 'sequence-minimap', {
        minNonBackground: 100,
      });
    }
  });

  test('keeps the sequence canvas usable beside the drawer in a narrow panel', async ({
    desktopPage,
    applyScenario,
  }) => {
    await desktopPage.setViewportSize({ width: 800, height: 800 });
    await applyScenario(createCanvasScenario(loadRealSequence()));
    await ensureAssemblyDrawerOpen(desktopPage);

    await desktopPage.getByTestId('sequence-renderer-visibility-sequence').click();

    const viewer = desktopPage.getByTestId('sequence-viewer-container');
    await expect(viewer).toBeVisible();
    await expect
      .poll(() => viewer.evaluate((element) => element.getBoundingClientRect().width))
      .toBeGreaterThanOrEqual(320);
    await expect(desktopPage.getByTestId('design-drawer')).toBeVisible();
    await assertCanvasHasContent(desktopPage, 'sequence-viewer-container', {
      canvasSelector: '[data-testid="sequence-canvas-main"]',
    });
  });

  test('@evidence unbound finalization keeps the DNAForge destination picker and proposes one safe package path', async ({
    desktopPage,
    applyScenario,
  }) => {
    await applyScenario(createCanvasScenario(loadRealSequence()));
    await ensureAssemblyDrawerOpen(desktopPage);

    for (const [stepId, label] of [
      ['parts', 'Parts'],
      ['assembly', 'Assembly'],
      ['export', 'Finalize and Export'],
    ] as const) {
      const title = desktopPage.getByTestId(`assembly-drawer-step-title-${stepId}`);
      await expect(title).toHaveText(label);
      await expect(title).toHaveCSS('font-size', '20px');
    }

    await desktopPage
      .getByTestId('assembly-drawer-step-export')
      .evaluate((element) => element.scrollIntoView({ block: 'start' }));
    await expect(desktopPage.getByTestId('assembly-save-location-picker')).toBeVisible();
    await desktopPage.getByTestId(`assembly-picker-folder-${WORKSPACE_ROOT}`).click();
    await expect(desktopPage.getByTestId('accepted-assembly-save-path')).toContainText(
      'Assembly-Drawer-Canvas-accepted/Assembly-Drawer-Canvas-accepted.gb'
    );
  });
});

function loadRealSequence(): string {
  const gb = readFileSync(join(FIXTURES_DIR, 'sequences/circular/pUC19.gb'), 'utf8');
  return parseGenBankFull(gb).sequence;
}

function createCanvasScenario(sequence: string): AppScenario {
  return {
    canvas: {
      tabs: [{ type: 'design', entityId: DESIGN_ID, label: 'Assembly Drawer Canvas' }],
    },
    designs: {
      designs: { [DESIGN_ID]: createDesign(sequence) },
      activeDesignId: DESIGN_ID,
    },
    workspace: {
      folders: [{ path: WORKSPACE_ROOT, name: 'Assembly Workspace' }],
    },
  };
}

function createDesign(sequence: string): SequenceDesign {
  const now = new Date('2026-04-26T00:00:00.000Z');
  return {
    id: DESIGN_ID,
    name: 'Assembly Drawer Canvas',
    topology: 'circular',
    regions: [
      createRegion('fragment-1', sequence.slice(0, 600)),
      createRegion('fragment-2', sequence.slice(600, 1200)),
    ],
    spacers: [],
    version: 1,
    assemblyState: 'drafting',
    validationErrors: [],
    proposedPlans: [],
    status: 'draft',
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
