// @electron-lane linux
// @evidence-fidelity: MolStar stubbed
import type { Page } from '@playwright/test';
import { expect, test } from './electron-fixtures';
import { openStructureSettings } from './helpers/structure-viewer-controls';

const STRUCTURE_ID = 'e2e-248-query-in-complex-scene';
const FOCUS_STRUCTURE_ID = 'e2e-248-focus-in-context-scene';
const SWITCHBACK_STRUCTURE_ID = 'e2e-248-recipe-switchback-scene';
const ALPHAFOLD_MONOMER_ID = 'e2e-560-alphafold-monomer-menu';
const PDB_MONOMER_ID = 'e2e-560-pdb-monomer-menu';

const STANDARD_RECIPE_IDS = [
  'cartoon',
  'ball-and-stick',
  'spacefill',
  'surface',
  'illustrative',
  'hybrid',
] as const;

const COMPLEX_RECIPE_IDS = [
  'query-in-complex',
  'query-in-complex-surface',
  'assembly-overview',
  'illustrative',
  'ball-and-stick',
] as const;

const LEGACY_PICKER_RECIPE_IDS = [
  'surface-detail',
  'atomic-detail',
  'confidence',
  'focus-in-context',
] as const;

const QUERY_IN_COMPLEX_ATTRS = {
  id: STRUCTURE_ID,
  source: 'pdb',
  sourceId: 'RCSB:1FS0:ENTRY',
  providerIdentityKey: 'RCSB:1FS0:ENTRY',
  pdbId: '1FS0',
  label: 'MG1655 atpG complex fixture',
  title: 'ATP synthase gamma/epsilon complex',
  showSequenceViewer: true,
  view: complexCartoonViewState(),
  scene: {
    schemaVersion: 1,
    sceneId: 'scene:mg1655:atpG:1FS0',
    sceneKind: 'complex',
    primaryResourceId: 'RCSB:1FS0:ENTRY',
    queryAnchor: {
      memberId: 'member:atpG',
      label: 'atpG',
      targetSelection: {
        providerIdentityKey: 'RCSB:1FS0:ENTRY',
        pdbId: '1FS0',
        entityIds: ['2'],
        authAsymIds: ['G'],
      },
    },
    activeFocus: {
      memberId: 'member:atpG',
      role: 'query_anchor',
      mappingStatus: 'mapped_current_sequence',
      selection: {
        providerIdentityKey: 'RCSB:1FS0:ENTRY',
        pdbId: '1FS0',
        entityIds: ['2'],
        authAsymIds: ['G'],
      },
    },
    members: [
      {
        memberId: 'member:atpG',
        kind: 'protein',
        displayName: 'ATP synthase gamma chain',
        pdbEntityId: '2',
        authAsymIds: ['G'],
        selection: {
          providerIdentityKey: 'RCSB:1FS0:ENTRY',
          pdbId: '1FS0',
          entityIds: ['2'],
          authAsymIds: ['G'],
        },
        relationToAnchor: 'query',
        mappingStatus: 'mapped_current_sequence',
      },
      {
        memberId: 'member:atpC',
        kind: 'protein',
        displayName: 'ATP synthase epsilon chain',
        pdbEntityId: '3',
        authAsymIds: ['E'],
        selection: {
          providerIdentityKey: 'RCSB:1FS0:ENTRY',
          pdbId: '1FS0',
          entityIds: ['3'],
          authAsymIds: ['E'],
        },
        relationToAnchor: 'known_partner',
        mappingStatus: 'mapped_workspace',
      },
    ],
    layers: [],
    provenance: {
      createdBy: 'electron-e2e',
      provider: 'rcsb',
    },
  },
} satisfies Record<string, unknown>;

const SCOPED_QUERY_COMPLEX_ATTRS = {
  ...QUERY_IN_COMPLEX_ATTRS,
  sourceId: 'RCSB:1FS0:ENTRY:AUTH_ASYM:G',
  providerIdentityKey: 'RCSB:1FS0:ENTRY:AUTH_ASYM:G',
  authAsymIds: ['G'],
  view: complexCartoonViewState(),
  scene: {
    ...QUERY_IN_COMPLEX_ATTRS.scene,
    sceneKind: 'complex',
    primaryResourceId: 'RCSB:1FS0:ENTRY',
    members: [
      QUERY_IN_COMPLEX_ATTRS.scene.members[0],
      {
        memberId: 'member:chain:E',
        kind: 'protein',
        displayName: 'Chain E',
        authAsymIds: ['E'],
        selection: {
          providerIdentityKey: 'RCSB:1FS0:ENTRY:AUTH_ASYM:G',
          pdbId: '1FS0',
          authAsymIds: ['E'],
          chainIds: ['E'],
        },
        relationToAnchor: 'known_partner',
        mappingStatus: 'unmapped',
      },
    ],
  },
} satisfies Record<string, unknown>;

type PersistedStructureAttrs = {
  view?: {
    activeRecipeId?: string | null;
    layerOverrides?: Array<{
      layerId?: string;
      visible?: boolean;
      representation?: { kind?: string };
      color?: { mode?: string };
      material?: { alpha?: number };
    }>;
    recipe?: {
      id?: string;
      canvas?: {
        outlineEnabled?: boolean;
        aoEnabled?: boolean;
        advancedSettings?: {
          outlineEnabled?: boolean;
          aoEnabled?: boolean;
          ambientIntensity?: number;
        };
      };
      layers?: Array<{
        id?: string;
        target?: { kind?: string };
        representation?: { kind?: string };
        color?: { mode?: string };
        material?: { alpha?: number };
      }>;
    };
  };
  scene?: {
    queryAnchor?: {
      memberId?: string;
      targetSelection?: {
        entityIds?: string[];
        authAsymIds?: string[];
      };
    };
    activeFocus?: {
      memberId?: string;
      role?: string;
      selection?: {
        entityIds?: string[];
        authAsymIds?: string[];
      };
    };
  };
};

test.describe('Structure view recipes', () => {
  test.beforeEach(async ({ page }) => {
    await page.route('**/toolbox/status', (route) =>
      route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ capabilities: [] }),
      })
    );
  });

  test('monomer recipe menus are provider-neutral and omit legacy presets', async ({ page }) => {
    const expectNoRendererFailures = captureRendererFailures(page);
    const cases = [
      {
        structureId: ALPHAFOLD_MONOMER_ID,
        label: 'S288C Vps8 AlphaFold fixture',
        attrs: {
          id: ALPHAFOLD_MONOMER_ID,
          source: 'alphafold',
          sourceId: 'AF:P39702:F1:V6:MODEL:AF-P39702-F1-model_v6',
          providerIdentityKey: 'AF:P39702:F1:V6:MODEL:AF-P39702-F1-model_v6',
          accession: 'P39702',
          version: 'V6',
          modelId: 'AF-P39702-F1-model_v6',
          label: 'Vps8 AlphaFold',
        },
      },
      {
        structureId: PDB_MONOMER_ID,
        label: 'MG1655 atpG PDB fixture',
        attrs: {
          id: PDB_MONOMER_ID,
          source: 'pdb',
          sourceId: 'RCSB:1FS0:ENTRY',
          providerIdentityKey: 'RCSB:1FS0:ENTRY',
          pdbId: '1FS0',
          label: 'ATP synthase gamma/epsilon PDB',
        },
      },
    ];

    for (const testCase of cases) {
      await openStructureRecipeFixture(page, testCase.structureId, {
        label: testCase.label,
        attrs: testCase.attrs,
      });
      await expectRecipeMenu(page, STANDARD_RECIPE_IDS);
      for (const legacyRecipeId of LEGACY_PICKER_RECIPE_IDS) {
        await expect(
          page.getByTestId(`structure-view-recipe-option-${legacyRecipeId}`)
        ).toHaveCount(0);
      }
      await closeTabs(page);
    }

    expectNoRendererFailures();
  });

  test('scene-scoped complexes persist recipe-backed Cartoon Context and Styled Spacefill views', async ({
    page,
  }) => {
    const expectNoRendererFailures = captureRendererFailures(page);
    await openStructureRecipeFixture(page, STRUCTURE_ID);
    await openRecipeSettings(page);

    const recipeTrigger = page.getByTestId('structure-view-recipe-trigger').first();
    await expect(recipeTrigger).toContainText('Cartoon');
    await expectRecipeMenu(page, COMPLEX_RECIPE_IDS);

    const queryInComplexOption = page.getByTestId('structure-view-recipe-option-query-in-complex');
    await expect(queryInComplexOption).toBeVisible();
    await expect(queryInComplexOption).toContainText('Cartoon Context');
    await expect(page.getByTestId('structure-view-recipe-option-cartoon')).toHaveCount(0);
    await queryInComplexOption.click();
    await expect(recipeTrigger).toContainText('Cartoon Context');

    await expectPersistedAttrs(page, STRUCTURE_ID, {
      view: {
        activeRecipeId: 'query-in-complex',
        recipe: {
          id: 'query-in-complex',
          canvas: {
            outlineEnabled: false,
            aoEnabled: false,
            advancedSettings: {
              outlineEnabled: false,
              aoEnabled: false,
            },
          },
        },
      },
      scene: {
        queryAnchor: {
          memberId: 'member:atpG',
          targetSelection: {
            entityIds: ['2'],
            authAsymIds: ['G'],
          },
        },
      },
    });
    await expectNoFlatViewerStyleFields(page, STRUCTURE_ID);

    const attrs = await getPersistedAttrs(page, STRUCTURE_ID);
    const layers = attrs?.view?.recipe?.layers ?? [];
    expect(layers).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          id: 'context-complex-cartoon',
          target: expect.objectContaining({ kind: 'whole-complex' }),
          representation: expect.objectContaining({ kind: 'cartoon' }),
        }),
        expect.objectContaining({
          id: 'query-anchor-cartoon',
          target: expect.objectContaining({ kind: 'query-anchor' }),
          representation: expect.objectContaining({ kind: 'cartoon' }),
        }),
        expect.objectContaining({
          id: 'ligands-ball-and-stick',
          target: expect.objectContaining({ kind: 'member-kind' }),
          representation: expect.objectContaining({ kind: 'ball-and-stick' }),
        }),
      ])
    );
    expect(layers.some((layer) => layer.representation?.kind === 'surface')).toBe(false);

    await recipeTrigger.click();
    const illustrativeOption = page.getByTestId('structure-view-recipe-option-illustrative');
    await expect(illustrativeOption).toBeVisible();
    await illustrativeOption.click();
    await expect(recipeTrigger).toContainText('Styled Spacefill');

    const illustrativeAttrs = await getPersistedAttrs(page, STRUCTURE_ID);
    expect(illustrativeAttrs?.view?.activeRecipeId).toBe('illustrative');
    expect(illustrativeAttrs?.view?.recipe?.id).toBe('illustrative');
    expect(illustrativeAttrs?.view?.recipe?.layers?.some(isSurfaceOverlayLayer)).toBe(false);
    await expectNoFlatViewerStyleFields(page, STRUCTURE_ID);

    await closeTabs(page);
    expectNoRendererFailures();
  });

  test('query-focused recipes hide the focus picker without changing query anchor or viewer cache identity', async ({
    page,
  }) => {
    const expectNoRendererFailures = captureRendererFailures(page);
    await openStructureRecipeFixture(page, FOCUS_STRUCTURE_ID);

    const viewer = page.getByTestId('molstar-viewer-stub');
    const initialViewerCacheKey = await viewer.getAttribute('data-viewer-cache-key');
    expect(initialViewerCacheKey).toBeTruthy();
    await openRecipeSettings(page);
    const recipeTrigger = page.getByTestId('structure-view-recipe-trigger').first();
    await recipeTrigger.click();
    await page.getByTestId('structure-view-recipe-option-query-in-complex').click();
    await expect(recipeTrigger).toContainText('Cartoon Context');

    await expectPersistedAttrs(page, FOCUS_STRUCTURE_ID, {
      view: {
        activeRecipeId: 'query-in-complex',
        recipe: {
          id: 'query-in-complex',
        },
      },
      scene: {
        queryAnchor: {
          memberId: 'member:atpG',
          targetSelection: {
            entityIds: ['2'],
            authAsymIds: ['G'],
          },
        },
        activeFocus: {
          memberId: 'member:atpG',
          role: 'query_anchor',
          selection: {
            entityIds: ['2'],
            authAsymIds: ['G'],
          },
        },
      },
    });
    await expectNoFlatViewerStyleFields(page, FOCUS_STRUCTURE_ID);
    await expect(page.getByTestId('structure-focus-select')).toHaveCount(0);
    await expect(viewer).toHaveAttribute('data-viewer-cache-key', initialViewerCacheKey!);

    await closeTabs(page);
    expectNoRendererFailures();
  });

  test('scoped query co-complex attrs render context chain cues without collapsing query scope', async ({
    page,
  }) => {
    const expectNoRendererFailures = captureRendererFailures(page);
    await openStructureRecipeFixture(page, 'e2e-248-scoped-query-complex-scene', {
      label: 'MG1655 atpG scoped complex fixture',
      attrs: SCOPED_QUERY_COMPLEX_ATTRS,
    });

    await expect(page.getByTestId('structure-member-focus-strip')).toHaveCount(0);
    await expect(page.getByTestId('structure-focus-select')).toHaveCount(0);

    const stub = page.getByTestId('molstar-viewer-stub');
    await expect(stub).toHaveAttribute(
      'data-structure-key',
      'provider:RCSB:1FS0:ENTRY:AUTH_ASYM:G'
    );
    await expect(stub).toHaveAttribute('data-viewer-cache-key', /::pane-host:pane:/);

    await closeTabs(page);
    expectNoRendererFailures();
  });

  test('legacy context recipes and unfinished layer controls are not exposed from shipped controls', async ({
    page,
  }) => {
    const expectNoRendererFailures = captureRendererFailures(page);
    await openStructureRecipeFixture(page, FOCUS_STRUCTURE_ID);

    const viewer = page.getByTestId('molstar-viewer-stub');
    const initialViewerCacheKey = await viewer.getAttribute('data-viewer-cache-key');
    expect(initialViewerCacheKey).toBeTruthy();

    const recipeTrigger = page.getByTestId('structure-view-recipe-trigger').first();
    await expectRecipeMenu(page, COMPLEX_RECIPE_IDS);
    for (const legacyRecipeId of LEGACY_PICKER_RECIPE_IDS) {
      await expect(page.getByTestId(`structure-view-recipe-option-${legacyRecipeId}`)).toHaveCount(
        0
      );
    }
    await recipeTrigger.click();
    await expect(page.getByTestId('structure-layers-trigger')).toHaveCount(0);
    await expect(page.getByTestId('structure-layer-toggle-opaque-context-surface')).toHaveCount(0);

    await expectPersistedAttrs(page, FOCUS_STRUCTURE_ID, {
      view: {
        activeRecipeId: 'cartoon',
      },
      scene: {
        queryAnchor: {
          memberId: 'member:atpG',
          targetSelection: {
            entityIds: ['2'],
            authAsymIds: ['G'],
          },
        },
      },
    });
    await expect(viewer).toHaveAttribute('data-viewer-cache-key', initialViewerCacheKey!);
    const attrs = await getPersistedAttrs(page, FOCUS_STRUCTURE_ID);
    expect(attrs?.view?.layerOverrides).toBeUndefined();

    await closeTabs(page);
    expectNoRendererFailures();
  });

  test('switching back to Cartoon Context clears stale illustrative and outline state', async ({
    page,
  }) => {
    const expectNoRendererFailures = captureRendererFailures(page);
    await openStructureRecipeFixture(page, SWITCHBACK_STRUCTURE_ID);

    const recipeTrigger = page.getByTestId('structure-view-recipe-trigger').first();

    await selectRecipe(page, 'illustrative');
    await expect(recipeTrigger).toContainText('Styled Spacefill');
    await expectPersistedAttrs(page, SWITCHBACK_STRUCTURE_ID, {
      view: {
        activeRecipeId: 'illustrative',
        recipe: {
          id: 'illustrative',
          canvas: {
            outlineEnabled: true,
            aoEnabled: true,
          },
        },
      },
    });
    let attrs = await getPersistedAttrs(page, SWITCHBACK_STRUCTURE_ID);
    expect(attrs?.view?.recipe?.layers?.some(isSurfaceOverlayLayer)).toBe(false);
    await expectNoFlatViewerStyleFields(page, SWITCHBACK_STRUCTURE_ID);

    await selectRecipe(page, 'query-in-complex');
    await expect(recipeTrigger).toContainText('Cartoon Context');
    await expectPersistedAttrs(page, SWITCHBACK_STRUCTURE_ID, {
      view: {
        activeRecipeId: 'query-in-complex',
        recipe: {
          id: 'query-in-complex',
          canvas: {
            outlineEnabled: false,
            aoEnabled: false,
            advancedSettings: {
              outlineEnabled: false,
              aoEnabled: false,
              ambientIntensity: 0.4,
            },
          },
        },
      },
    });

    attrs = await getPersistedAttrs(page, SWITCHBACK_STRUCTURE_ID);
    expect(attrs?.view?.recipe?.layers).toEqual([
      expect.objectContaining({
        id: 'context-complex-cartoon',
        target: expect.objectContaining({ kind: 'whole-complex' }),
        representation: expect.objectContaining({ kind: 'cartoon' }),
        color: expect.objectContaining({ mode: 'context-muted' }),
      }),
      expect.objectContaining({
        id: 'query-anchor-cartoon',
        target: expect.objectContaining({ kind: 'query-anchor' }),
        representation: expect.objectContaining({ kind: 'cartoon' }),
        color: expect.objectContaining({ mode: 'source-default' }),
      }),
      expect.objectContaining({
        id: 'ligands-ball-and-stick',
        target: expect.objectContaining({ kind: 'member-kind' }),
        representation: expect.objectContaining({ kind: 'ball-and-stick' }),
        color: expect.objectContaining({ mode: 'element' }),
      }),
    ]);
    expect(attrs?.view?.recipe?.layers?.some(isSurfaceOverlayLayer)).toBe(false);
    await expectNoFlatViewerStyleFields(page, SWITCHBACK_STRUCTURE_ID);

    await closeTabs(page);
    expectNoRendererFailures();
  });
});

async function openStructureRecipeFixture(
  page: Page,
  structureId: string,
  options: { label?: string; attrs?: Record<string, unknown> } = {}
): Promise<void> {
  await page.waitForFunction(() => Boolean(window.__test), { timeout: 15_000 });
  await page.evaluate(() => {
    window.__WAYPOINT_E2E_MOLSTAR_STUB__ = true;
    window.__test?.closeAllTabs?.();
    window.__clearStructureCache?.();
    return window.__test?.clearStructureBytesCacheForTest?.();
  });

  const tabId = await page.evaluate(
    ({ id, attrs, label }) =>
      window.__test!.getCanvasStore().openWithSmartPlacement('structure', id, label, {
        ...attrs,
        id,
      }),
    {
      id: structureId,
      attrs: options.attrs ?? QUERY_IN_COMPLEX_ATTRS,
      label: options.label ?? 'MG1655 atpG complex fixture',
    }
  );
  expect(tabId).toBeTruthy();

  const panel = page.locator('[data-testid="structure-3d-panel"]');
  await expect(panel).toBeVisible({ timeout: 10_000 });
  await expect(panel).toHaveAttribute('data-render-state', 'loaded', { timeout: 20_000 });
  await expect(page.locator('[data-testid="molstar-viewer-stub"]')).toHaveAttribute(
    'data-load-status',
    'loaded',
    { timeout: 10_000 }
  );
}

async function openRecipeSettings(page: Page): Promise<void> {
  await openStructureSettings(page, page.getByTestId('structure-3d-panel'));
}

async function selectRecipe(page: Page, recipeId: string): Promise<void> {
  await openRecipeSettings(page);
  await page.getByTestId('structure-view-recipe-trigger').first().click();
  await page.getByTestId(`structure-view-recipe-option-${recipeId}`).click();
}

async function expectRecipeMenu(page: Page, expectedRecipeIds: readonly string[]): Promise<void> {
  await openRecipeSettings(page);
  await page.getByTestId('structure-view-recipe-trigger').first().click();
  for (const recipeId of expectedRecipeIds) {
    await expect(page.getByTestId(`structure-view-recipe-option-${recipeId}`)).toBeVisible();
  }
  const actualRecipeIds = await page
    .locator('[data-testid^="structure-view-recipe-option-"]')
    .evaluateAll((nodes) =>
      nodes
        .map((node) => node.getAttribute('data-testid') ?? '')
        .filter(Boolean)
        .map((testId) => testId.replace('structure-view-recipe-option-', ''))
    );
  expect(actualRecipeIds).toEqual(expectedRecipeIds);
}

async function expectPersistedAttrs(
  page: Page,
  structureId: string,
  expected: Partial<PersistedStructureAttrs>
): Promise<void> {
  await expect
    .poll(async () => getPersistedAttrs(page, structureId), { timeout: 5_000 })
    .toMatchObject(expected);
}

async function getPersistedAttrs(
  page: Page,
  structureId: string
): Promise<PersistedStructureAttrs | null> {
  return page.evaluate(
    (id) => window.__test!.getStructureAttrsForTest(id) as PersistedStructureAttrs | null,
    structureId
  );
}

async function expectNoFlatViewerStyleFields(page: Page, structureId: string): Promise<void> {
  const attrs = (await page.evaluate(
    (id) => window.__test!.getStructureAttrsForTest(id),
    structureId
  )) as Record<string, unknown> | null;
  expect(attrs).toBeTruthy();
  for (const key of [
    'activePresetId',
    'representation',
    'colorMode',
    'showWater',
    'spin',
    'enableOutlines',
    'enableAO',
    'showSurfaceOverlay',
    'advancedSettings',
  ]) {
    expect(attrs).not.toHaveProperty(key);
  }
}

function complexCartoonViewState() {
  return {
    schemaVersion: 1,
    activeRecipeId: 'cartoon',
    recipe: {
      schemaVersion: 1,
      id: 'cartoon',
      name: 'Cartoon',
      origin: 'builtin',
      layers: [
        visualLayer({
          id: 'cartoon-context-complex-cartoon',
          target: { kind: 'whole-complex' },
          representation: 'cartoon',
          color: { mode: 'context-muted' },
          order: 10,
        }),
        visualLayer({
          id: 'cartoon-query-anchor-cartoon',
          target: { kind: 'query-anchor' },
          representation: 'cartoon',
          color: { mode: 'source-default' },
          order: 20,
        }),
        visualLayer({
          id: 'cartoon-ligands-ball-and-stick',
          target: { kind: 'member-kind', memberKinds: ['ligand', 'ion'] },
          representation: 'ball-and-stick',
          color: { mode: 'element' },
          order: 30,
        }),
      ],
      canvas: {
        outlineEnabled: false,
        aoEnabled: false,
        ambientIntensity: 0.4,
        advancedSettings: {
          outlineEnabled: false,
          aoEnabled: false,
          ambientIntensity: 0.4,
        },
      },
    },
    showWater: false,
    spin: false,
  };
}

function visualLayer(input: {
  id: string;
  target: Record<string, unknown>;
  representation: string;
  color: Record<string, unknown>;
  order: number;
}) {
  return {
    id: input.id,
    target: input.target,
    representation: { kind: input.representation },
    color: input.color,
    visible: true,
    order: input.order,
  };
}

function isSurfaceOverlayLayer(layer: {
  representation?: { kind?: string };
  material?: { alpha?: number };
}) {
  return layer?.representation?.kind === 'surface' && (layer.material?.alpha ?? 1) < 1;
}

async function closeTabs(page: Page): Promise<void> {
  await page.evaluate(() => {
    window.__test?.closeAllTabs?.();
  });
}

function captureRendererFailures(page: Page): () => void {
  const failures: string[] = [];
  page.on('pageerror', (err) => {
    failures.push(`pageerror: ${err.message}`);
  });
  page.on('console', (msg) => {
    if (msg.type() !== 'error') return;
    const text = msg.text();
    if (text.includes('ResizeObserver loop completed with undelivered notifications')) return;
    failures.push(`console.error: ${text}`);
  });
  return () => {
    expect(failures).toEqual([]);
  };
}
