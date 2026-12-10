// @electron-lane linux
import type { Page } from '@playwright/test';
import { test, expect } from './electron-fixtures';
import type { AppScenario } from '../../apps/desktop/src/test/scenarios/types';
import type { DesignRegion, SequenceDesign } from '../../apps/desktop/src/features/design/types';

const DESIGN_ID = 'cut-site-audit-electron-design';

function pcrRegion(id: string, sequence: string): DesignRegion {
  return {
    id,
    sourceSequenceId: `src-${id}`,
    sourceSequenceName: id,
    sourceStart: 0,
    sourceEnd: sequence.length,
    sequence,
    annotations: [],
    sourceType: 'pcr',
  };
}

function createDesign(): SequenceDesign {
  const now = new Date('2026-06-20T00:00:00.000Z');
  return {
    id: DESIGN_ID,
    name: 'Cut-site audit',
    topology: 'circular',
    regions: [
      pcrRegion('p-site', 'AAAAGGTCTCAAAAGAGACCAAAACCGGTTAACCGGTTAACCGG'),
      pcrRegion('p-clean', 'GCTAGCTAGCTAGCTAGCTAGCTAGCTAGCTAGCTAGCTAGCTA'),
    ],
    spacers: [],
    version: 1,
    assemblyState: 'ready',
    validationErrors: [],
    proposedPlans: [],
    status: 'computed',
    assemblyMethod: 'goldengate',
    backboneSequenceId: null,
    defaultHomologyLength: 30,
    homologyRegions: [],
    goldenGateConfig: { enzyme: 'BsaI' },
    goldenGateJunctions: [],
    designPrimers: [],
    selectedJunctionIndex: null,
    scrollToPosition: null,
    highlightRange: null,
    createdAt: now,
    updatedAt: now,
  };
}

function createScenario(): AppScenario {
  return {
    canvas: {
      tabs: [{ type: 'design', entityId: DESIGN_ID, label: 'Cut-site audit' }],
    },
    designs: {
      designs: { [DESIGN_ID]: createDesign() },
      activeDesignId: DESIGN_ID,
    },
  };
}

async function ensureAssemblyDrawerOpen(page: Page): Promise<void> {
  const toggle = page.getByTestId('assembly-drawer-toggle');
  await expect(toggle).toBeVisible();
  if ((await toggle.getAttribute('aria-pressed')) !== 'true') {
    await toggle.click();
  }
  await expect(toggle).toHaveAttribute('aria-pressed', 'true');
}

function readAudit(page: Page) {
  return page.evaluate((id) => {
    const d = (
      window as unknown as {
        __test?: { getDesignStore?: () => { designs: Record<string, SequenceDesign> } };
      }
    ).__test?.getDesignStore?.().designs[id];
    return {
      activeCutSiteIndex: d?.activeCutSiteIndex ?? null,
      scrollToPosition: d?.scrollToPosition ?? null,
      highlightRange: d?.highlightRange ?? null,
    };
  }, DESIGN_ID);
}

test.describe('assembly internal cut-site audit (Electron)', () => {
  test('badge counts sites, stepper navigates, audit state drives the viewer', async ({ page }) => {
    await page.waitForFunction(() => !!window.__scenarios && !!window.__test, null, {
      timeout: 10000,
    });
    await page.evaluate((scenario) => {
      window.__scenarios!.applyScenarioDev(scenario);
    }, createScenario());

    await ensureAssemblyDrawerOpen(page);

    const badge = page.locator('[data-testid="assembly-part-validation-p-site"]');
    await expect(badge).toContainText('2 internal cut sites');

    const stepperLabel = page.getByTestId('internal-cut-site-stepper-label');
    await expect(stepperLabel).toContainText('of 2 internal cut sites');

    await page.getByTestId('internal-cut-site-next').click();
    await expect.poll(async () => (await readAudit(page)).activeCutSiteIndex).toBe(0);
    await expect(stepperLabel).toContainText('1 of 2');

    await page.getByTestId('internal-cut-site-next').click();
    await expect.poll(async () => (await readAudit(page)).activeCutSiteIndex).toBe(1);
    await expect(stepperLabel).toContainText('2 of 2');

    await page.getByTestId('internal-cut-site-next').click();
    await expect.poll(async () => (await readAudit(page)).activeCutSiteIndex).toBe(0);

    await page.getByTestId('internal-cut-site-prev').click();
    await expect.poll(async () => (await readAudit(page)).activeCutSiteIndex).toBe(1);
  });
});
