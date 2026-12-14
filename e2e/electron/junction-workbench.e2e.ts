// @electron-lane linux
import { readFileSync } from 'fs';
import { join, resolve } from 'path';
import type { Page } from '@playwright/test';
import { parseGenBankFull } from '@waypoint/sequence-utils';
import { test, expect } from './electron-fixtures';
import { assertCanvasHasContent } from '../helpers/canvas-pixel-assertions';
import type { AppScenario } from '../../apps/desktop/src/test/scenarios/types';
import type { DesignRegion, SequenceDesign } from '../../apps/desktop/src/features/design/types';
import { computeDraftAssembly } from '../../apps/desktop/src/features/design/algorithms/draft-assembly';
const FIXTURES_DIR = resolve(__dirname, '../../test-fixtures');
const DESIGN_ID = 'junction-workbench-electron-design';
const SOURCE_DOCUMENT_ID = 'fixture:sequence:junction-workbench:puc19';
const SOURCE_PATH = '/workspace/cache-only-puc19.gb';

async function ensureAssemblyDrawerOpen(page: Page): Promise<void> {
  const toggle = page.getByTestId('assembly-drawer-toggle');
  await expect(toggle).toBeVisible();
  if ((await toggle.getAttribute('aria-pressed')) !== 'true') {
    await toggle.click();
  }
  await expect(toggle).toHaveAttribute('aria-pressed', 'true');
}

test.describe('junction workbench Electron', () => {
  test('real Gibson PCR/PCR fixture renders linked rows and preserves primers', async ({
    page,
  }) => {
    await page.waitForFunction(() => !!window.__scenarios && !!window.__test, null, {
      timeout: 10000,
    });
    await page.evaluate((scenario) => {
      window.__test?.setJunctionWorkbenchEnabled?.(true);
      window.__test?.setJunctionWorkbenchViewportVariant?.('legacy-linked-camera');
      window.__scenarios!.applyScenarioDev(scenario);
    }, createScenario());

    await ensureAssemblyDrawerOpen(page);
    await expect(page.getByTestId('junction-workbench')).toBeVisible();
    await assertCanvasHasContent(page, 'junction-workbench', {
      canvasSelector: 'canvas',
      minNonBackground: 500,
    });

    const before = await getAssemblySnapshot(page);
    expect(before.primerPairCount).toBeGreaterThanOrEqual(4);
    expect(before.version).toBe(1);

    const workbench = page.getByTestId('junction-workbench');
    const handleOverlay = workbench.locator('[data-testid="junction-handle-overlay"]').first();
    const handleButton = workbench
      .locator('[data-testid^="junction-field-handle-"][role="slider"]')
      .first();
    await expect(handleOverlay).toBeAttached();
    await expect(handleButton).toBeAttached();
    await expect(handleButton).toHaveClass(/opacity-0/);
    await expect(handleButton).toHaveClass(/group-hover\/junction-card:opacity-100/);
    await expect(handleButton).toHaveClass(/group-hover\/junction-card:pointer-events-auto/);
    const handleCard = handleOverlay.locator(
      'xpath=ancestor::*[@data-linked-viewer-frame="true"][1]'
    );
    await expect(handleCard).toBeVisible();
    await handleCard.hover();
    await expect
      .poll(() => handleButton.evaluate((node) => getComputedStyle(node).opacity))
      .toBe('1');
    await expect(workbench.locator('[data-testid="sequence-scrollbar-1d"]')).toHaveCount(0);
    await expect(
      workbench.locator('[data-testid="linked-camera-scrollbar"]').first()
    ).toBeVisible();

    const rowFacts = await workbench
      .getByTestId('linked-camera-group')
      .first()
      .evaluate((el) =>
        Array.from(el.querySelectorAll<HTMLElement>('[data-testid^="junction-row-"]')).map(
          (row) => ({
            kind: (row.dataset.testid ?? '').replace('junction-row-', ''),
            rowBp: Number(row.getAttribute('data-row-bp') ?? 0),
            anchorRowPosition: Number(row.getAttribute('data-anchor-row-position') ?? 0),
            visibleColumnCount: Number(row.getAttribute('data-visible-column-count') ?? 0),
            contributingColumnCount: Number(
              row.getAttribute('data-contributing-column-count') ?? 0
            ),
            mutedColumnCount: Number(row.getAttribute('data-muted-column-count') ?? 0),
            strandCount: Number(row.getAttribute('data-strand-count') ?? 0),
            primerCount: Number(row.getAttribute('data-primer-count') ?? 0),
            sourceContextStatus: row.getAttribute('data-source-context-status') ?? '',
          })
        )
      );
    const leftSource = rowFacts.find((row) => row.kind === 'left-source');
    const rightSource = rowFacts.find((row) => row.kind === 'right-source');
    const product = rowFacts.find((row) => row.kind === 'product');
    expect(leftSource).toBeDefined();
    expect(rightSource).toBeDefined();
    expect(product).toBeDefined();

    for (const sourceRow of [leftSource!, rightSource!]) {
      expect(sourceRow.visibleColumnCount).toBeGreaterThan(sourceRow.contributingColumnCount);
      expect(sourceRow.mutedColumnCount).toBeGreaterThan(0);
      expect(sourceRow.strandCount).toBe(2);
      expect(sourceRow.sourceContextStatus).toBe('windowed');
    }
    expect(product!.strandCount).toBe(2);
    expect(product!.primerCount).toBeGreaterThan(0);
    expect(product!.sourceContextStatus).toBe('');

    const after = await getAssemblySnapshot(page);
    expect(after.primerPairCount).toBe(before.primerPairCount);
    expect(after.version).toBe(before.version);
    expect(after.firstEncoding).toEqual(before.firstEncoding);
  });

  test('Optimize overhangs applies a real change on the two-PCR Golden Gate design', async ({
    page,
  }) => {
    await page.waitForFunction(
      () =>
        typeof window.__scenarios?.applyScenarioDev === 'function' &&
        typeof (window.__scenarios as { realAssemblyGoldenGatePcrPcr?: unknown })
          .realAssemblyGoldenGatePcrPcr === 'function' &&
        !!window.__test,
      null,
      { timeout: 10000 }
    );
    await page.evaluate(() => {
      window.__test?.setJunctionWorkbenchEnabled?.(true);
      window.__test?.setJunctionWorkbenchViewportVariant?.('registered-assembly-viewport');
      const scenarios = window.__scenarios as {
        realAssemblyGoldenGatePcrPcr: () => unknown;
        applyScenarioDev: (scenario: unknown) => void | Promise<void>;
      };
      return scenarios.applyScenarioDev(scenarios.realAssemblyGoldenGatePcrPcr());
    });

    await ensureAssemblyDrawerOpen(page);
    await expect(page.getByTestId('junction-workbench')).toBeVisible();
    await expect(page.getByTestId('assembly-workbench-optimize')).toHaveAttribute(
      'data-kind',
      'goldengate-ranked'
    );
    await expect(page.getByTestId('assembly-workbench-auto-optimize')).toHaveCount(0);
    await expect(page.getByTestId('assembly-workbench-goldengate-optimizer-run')).toBeVisible();

    const before = await readGoldenGateSummary(page);
    expect(before.overhangs).toEqual(['AGTG', 'TATT']);

    await page.getByTestId('assembly-workbench-goldengate-optimizer-run').click();
    await page.locator('[data-implicit-best="true"]').click();
    await page.getByTestId('assembly-workbench-goldengate-optimizer-apply').click();
    await expect
      .poll(async () => (await readGoldenGateSummary(page)).version, { timeout: 15_000 })
      .toBeGreaterThan(before.version);

    const after = await readGoldenGateSummary(page);
    expect(after.overhangs.join('|')).not.toBe(before.overhangs.join('|'));
    expect(after.overhangs).toHaveLength(before.overhangs.length);
    expect(after.overhangs.every((overhang) => overhang.length === 4)).toBe(true);
    expect(after.overhangs[after.overhangs.length - 1]).toBeTruthy();
  });
});

async function readGoldenGateSummary(page: Page): Promise<{
  version: number;
  overhangs: string[];
}> {
  return page.evaluate(() => {
    const store = window.__test?.getDesignStore?.();
    const design = store?.activeDesignId ? store.designs[store.activeDesignId] : null;
    if (!design) throw new Error('No active design.');
    return {
      version: design.version,
      overhangs: (design.goldenGateJunctions ?? []).map(
        (junction: { overhang: string }) => junction.overhang
      ),
    };
  });
}

async function getAssemblySnapshot(page: Page) {
  return page.evaluate((designId) => {
    const design = window.__test?.getDesignStore?.().designs[designId];
    return {
      version: design.version,
      firstEncoding: design.homologyRegions[0].encoding,
      primerPairCount: design.designPrimers.length,
    };
  }, DESIGN_ID);
}

function createScenario(): AppScenario {
  const sequence = loadRealSequence();
  const design = createDesign(sequence);
  const draft = computeDraftAssembly(design);
  design.homologyRegions = draft.homologyRegions;
  design.designPrimers = draft.designPrimers;
  design.assemblyState = 'ready';
  design.status = 'computed';
  design.version = 1;

  return {
    canvas: {
      tabs: [{ type: 'design', entityId: DESIGN_ID, label: 'Electron Junction Workbench' }],
    },
    sequences: {
      [SOURCE_DOCUMENT_ID]: {
        id: SOURCE_DOCUMENT_ID,
        name: 'pUC19',
        sequence,
        length: sequence.length,
        circular: true,
        annotations: [],
      },
    },
    sequenceSources: {
      [SOURCE_DOCUMENT_ID]: { sourcePath: SOURCE_PATH, name: 'pUC19' },
    },
    designs: {
      designs: { [DESIGN_ID]: design },
      activeDesignId: DESIGN_ID,
    },
  };
}

function loadRealSequence(): string {
  const gb = readFileSync(join(FIXTURES_DIR, 'sequences/circular/pUC19.gb'), 'utf8');
  return parseGenBankFull(gb).sequence;
}

function createDesign(sequence: string): SequenceDesign {
  const now = new Date('2026-04-26T00:00:00.000Z');
  const partLength = 360;
  return {
    id: DESIGN_ID,
    name: 'Electron Junction Workbench',
    topology: 'circular',
    regions: [0, 1, 2, 3].map((index) => {
      const start = 180 + index * partLength;
      return createRegion(`fragment-${index + 1}`, sequence, start, start + partLength);
    }),
    spacers: [],
    version: 0,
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

function createRegion(
  id: string,
  sourceSequence: string,
  start: number,
  end: number
): DesignRegion {
  return {
    id,
    sourceSequenceId: `opaque-${id}`,
    sourceSequenceName: id,
    sourceStart: start,
    sourceEnd: end,
    sequence: sourceSequence.slice(start, end),
    annotations: [],
    sourceAnnotations: [
      {
        name: `${id} upstream context`,
        type: 'misc_feature',
        start: Math.max(0, start - 40),
        end: Math.max(0, start - 12),
        strand: 'forward',
        color: '#64748b',
      },
      {
        name: `${id} downstream context`,
        type: 'misc_feature',
        start: Math.min(sourceSequence.length, end + 12),
        end: Math.min(sourceSequence.length, end + 40),
        strand: 'forward',
        color: '#64748b',
      },
    ],
    sourceType: 'pcr',
  };
}
