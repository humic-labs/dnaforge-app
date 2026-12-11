// @electron-lane linux
import { test, expect, type ElectronTestFixtures } from './electron-fixtures';
import {
  approveExpectedToolMutations,
  createTextSSE,
  createToolCallSSE,
  getCapturedToolRequests,
  sendWhenReady,
  setupCapturingToolLLM,
} from './helpers/ai-tool-call-mock';
import { extractToolTraffic } from '../helpers/tool-failure-gate';

type ElectronPage = ElectronTestFixtures['page'];

const PRESET_ID = 'real-assembly-gibson-pcr-pcr-spacer';
const DESIGN_ID = 'real-assembly-pipeline-design:gibson-pcr-pcr-spacer';
const REPLACEMENT_SPACER = 'AACCGG';

type DesignProduct = {
  designId: string;
  version: number;
  regionSequences: string[];
  spacers: Array<{ junctionIndex: number; sequence: string; name?: string }>;
  composedSequence: string;
};

async function applyAssemblyPreset(page: ElectronPage): Promise<void> {
  await page.waitForFunction(
    () =>
      typeof (window as unknown as { __scenarios?: { applyDevScenarioPreset?: unknown } })
        .__scenarios?.applyDevScenarioPreset === 'function',
    undefined,
    { timeout: 30_000 }
  );
  await page.evaluate(async (presetId) => {
    await (
      window as unknown as {
        __scenarios: { applyDevScenarioPreset: (id: string) => Promise<void> };
      }
    ).__scenarios.applyDevScenarioPreset(presetId);
  }, PRESET_ID);
}

async function readDesignProduct(page: ElectronPage): Promise<DesignProduct> {
  return page.evaluate((designId) => {
    type Design = {
      id: string;
      version: number;
      regions: Array<{ sequence: string }>;
      spacers: Array<{ junctionIndex: number; sequence: string; name?: string }>;
    };
    const store = (
      window as unknown as {
        __test?: { getDesignStore?: () => { designs: Record<string, Design> } };
      }
    ).__test?.getDesignStore?.();
    const design = store?.designs[designId];
    if (!design) throw new Error(`Missing design ${designId}`);

    const composedSequence = design.regions
      .map((region, index) => {
        const spacer = design.spacers.find((candidate) => candidate.junctionIndex === index);
        return `${region.sequence}${spacer?.sequence ?? ''}`;
      })
      .join('');

    return {
      designId: design.id,
      version: design.version,
      regionSequences: design.regions.map((region) => region.sequence),
      spacers: design.spacers,
      composedSequence,
    };
  }, DESIGN_ID);
}

test.describe('Route A — in-app chat edits an assembly spacer (Electron)', () => {
  test('chat replaces a spacer and the new bases REACH THE COMPOSED PRODUCT', async ({ page }) => {
    test.setTimeout(180_000);

    await applyAssemblyPreset(page);

    const before = await readDesignProduct(page);
    expect(before.designId).toBe(DESIGN_ID);
    expect(before.spacers).toHaveLength(1);
    expect(before.spacers[0].junctionIndex).toBe(0);
    expect(before.spacers[0].sequence).not.toBe(REPLACEMENT_SPACER);
    expect(before.regionSequences).toHaveLength(2);

    await page.evaluate(() => {
      (window as unknown as { __test?: { openChatTab?: () => void } }).__test?.openChatTab?.();
    });

    await setupCapturingToolLLM(page, [
      createToolCallSSE([{ name: 'get_design', input: { designId: DESIGN_ID, level: 'detail' } }]),
      createToolCallSSE([
        {
          name: 'set_junction_spacer',
          input: {
            designId: DESIGN_ID,
            junctionIndex: 0,
            sequence: REPLACEMENT_SPACER,
            name: 'agent replacement',
            expectedDesignVersion: before.version,
          },
        },
      ]),
      createToolCallSSE([{ name: 'get_design', input: { designId: DESIGN_ID, level: 'detail' } }]),
      createTextSSE(
        'I replaced junction 0 with AACCGG and verified those bases in the composed product.'
      ),
    ]);

    await sendWhenReady(
      page,
      'Replace junction 0 with AACCGG, then read the design again and verify the actual product.'
    );
    await approveExpectedToolMutations(page, ['set_junction_spacer']);

    await expect(page.locator('[data-testid="assistant-message"]').last()).toContainText(
      /verified those bases in the composed product/i,
      { timeout: 60_000 }
    );

    const traffic = extractToolTraffic(await getCapturedToolRequests(page));
    expect(traffic.unreadableRequestCount).toBe(0);
    expect(new Set(traffic.calls.map(({ name }) => name))).toEqual(
      new Set(['get_design', 'set_junction_spacer'])
    );
    const nameByCallId = new Map(traffic.calls.map(({ id, name }) => [id, name]));
    const spacerResults = traffic.results.filter(
      ({ toolUseId }) => nameByCallId.get(toolUseId) === 'set_junction_spacer'
    );
    expect(spacerResults.length).toBeGreaterThan(0);
    expect(spacerResults.every(({ isError }) => !isError)).toBe(true);

    const processToggle = page.getByTestId('agent-trace-group-toggle').first();
    await expect(processToggle).toBeVisible({ timeout: 30_000 });
    await processToggle.click();
    await expect(
      page.locator(
        '[data-testid="tool-result"][data-tool-name="set_junction_spacer"][data-tool-status="completed"]'
      )
    ).toBeVisible({ timeout: 30_000 });

    await expect
      .poll(async () => (await readDesignProduct(page)).version, { timeout: 30_000 })
      .toBeGreaterThan(before.version);

    const after = await readDesignProduct(page);
    expect(after.spacers).toEqual([
      expect.objectContaining({
        junctionIndex: 0,
        sequence: REPLACEMENT_SPACER,
        name: 'agent replacement',
      }),
    ]);

    expect(after.composedSequence).toBe(
      `${after.regionSequences[0]}${REPLACEMENT_SPACER}${after.regionSequences[1]}`
    );
    expect(
      after.composedSequence.slice(
        after.regionSequences[0].length,
        after.regionSequences[0].length + REPLACEMENT_SPACER.length
      )
    ).toBe(REPLACEMENT_SPACER);
    expect(after.composedSequence.length).toBe(before.composedSequence.length);
  });
});
