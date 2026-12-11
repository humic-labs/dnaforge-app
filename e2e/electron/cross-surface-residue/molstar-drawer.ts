import { expect } from '../electron-fixtures';
import { topDrawerResidueLocator } from './viewport';
import { showStructureSequences } from '../helpers/structure-viewer-controls';

async function expandTopDrawerChain(page: import('playwright').Page, chain: string): Promise<void> {
  await showStructureSequences(page.locator('[data-testid="structure-drawer-content"]'));
  const row = page
    .locator('[data-testid="structure-drawer-content"] [data-testid="structure-sequence-viewer"]')
    .getByTestId(`chain-track-${chain}`);
  await expect(row).toHaveCount(1, { timeout: 30_000 });
  if ((await row.getAttribute('data-collapsed')) === 'collapsed') {
    await row.getByRole('button', { name: /^Expand chain .* sequence$/ }).click();
  }
}

export async function expectTopDrawerResidueVisible(
  page: import('playwright').Page,
  args: {
    chain: string;
    position: number;
    authAsymId?: string;
    labelAsymId?: string;
  }
): Promise<import('playwright').Locator> {
  await expandTopDrawerChain(page, args.chain);
  const residue = topDrawerResidueLocator(page, args.chain, args.position);
  await expect(residue).toHaveCount(1, { timeout: 30_000 });
  await expect(residue).toBeVisible({ timeout: 30_000 });
  await expect(residue).toHaveAttribute('data-chain-id', args.chain);
  await expect(residue).toHaveAttribute('data-position', String(args.position));
  if (args.authAsymId) {
    await expect(residue).toHaveAttribute('data-auth-asym-id', args.authAsymId);
  }
  if (args.labelAsymId) {
    await expect(residue).toHaveAttribute('data-label-asym-id', args.labelAsymId);
  }
  return residue;
}

export async function scrollTopDrawerResidueIntoView(
  page: import('playwright').Page,
  args: {
    chain: string;
    position: number;
  }
): Promise<void> {
  await expandTopDrawerChain(page, args.chain);
  const residue = topDrawerResidueLocator(page, args.chain, args.position);
  await expect(residue).toHaveCount(1, { timeout: 30_000 });
  await residue.evaluate((element) => {
    const scroller = element.closest<HTMLElement>('[data-testid="chain-sequence"]');
    element.scrollIntoView({ block: 'nearest', inline: 'center' });
    const table = element.closest<HTMLElement>('[data-testid="structure-chain-table"]');
    const header = element
      .closest<HTMLElement>('[data-testid^="chain-track-"]')
      ?.querySelector<HTMLElement>('[data-testid="chain-header"]');
    if (table && header) {
      const overlap = header.getBoundingClientRect().bottom - element.getBoundingClientRect().top;
      if (overlap > 0) table.scrollTop -= overlap + 4;
    }
    if (!scroller) return;
    const residueRect = element.getBoundingClientRect();
    const scrollerRect = scroller.getBoundingClientRect();
    const targetLeft = scrollerRect.left + scrollerRect.width / 2 - residueRect.width / 2;
    scroller.scrollLeft += residueRect.left - targetLeft;
  });
}

export async function getTopDrawerResidueReality(
  page: import('playwright').Page,
  args: {
    chain: string;
    position: number;
  }
): Promise<{
  residueCount: number;
  visibleResidueCount: number;
  selectedVisibleResidueCount: number;
  state: string | null;
  text: string;
  authAsymId: string | null;
  labelAsymId: string | null;
  residueVisible: boolean;
  sequenceVisible: boolean;
  frameCount: number;
  frameStyle: { borderTopColor: string; backgroundColor: string } | null;
  residueInsideSequenceViewer: boolean;
  residueInsideChainSequenceViewport: boolean;
  residueAboveMolstarCanvas: boolean;
  hitTestInsideResidue: boolean;
  residueRect: {
    left: number;
    top: number;
    right: number;
    bottom: number;
    width: number;
    height: number;
  };
  sequenceRect: {
    left: number;
    top: number;
    right: number;
    bottom: number;
    width: number;
    height: number;
  };
  chainSequenceRect: {
    left: number;
    top: number;
    right: number;
    bottom: number;
    width: number;
    height: number;
  } | null;
  canvasRect: {
    left: number;
    top: number;
    right: number;
    bottom: number;
    width: number;
    height: number;
  } | null;
  hitTestTarget: {
    tagName: string;
    testId: string | null;
    closestTestId: string | null;
    className: string;
    text: string;
  } | null;
}> {
  return page.evaluate(({ chain, position }) => {
    const selector =
      `[data-testid="structure-drawer-content"] [data-testid="structure-sequence-viewer"] ` +
      `[data-testid="chain-track-${chain}"] [data-testid="residue-${chain}-${position}"]`;
    const residues = Array.from(document.querySelectorAll<HTMLElement>(selector));
    const toRect = (rect: DOMRect) => ({
      left: rect.left,
      top: rect.top,
      right: rect.right,
      bottom: rect.bottom,
      width: rect.width,
      height: rect.height,
    });
    const isVisible = (element: HTMLElement) => {
      const rect = element.getBoundingClientRect();
      const style = window.getComputedStyle(element);
      return (
        rect.width > 0 &&
        rect.height > 0 &&
        style.display !== 'none' &&
        style.visibility !== 'hidden' &&
        style.opacity !== '0'
      );
    };
    const visibleResidues = residues.filter(isVisible);
    const residue = visibleResidues[0] ?? residues[0] ?? null;
    if (!residue) {
      throw new Error(`No top drawer residue element matched ${selector}`);
    }
    const sequenceViewer = residue.closest<HTMLElement>(
      '[data-testid="structure-sequence-viewer"]'
    );
    const chainSequence = residue.closest<HTMLElement>('[data-testid="chain-sequence"]');
    const panel = residue.closest<HTMLElement>('[data-testid="structure-3d-panel"]');
    const canvas =
      panel?.querySelector<HTMLCanvasElement>('.molstar-viewer-container canvas, canvas') ?? null;
    const frame = residue.querySelector<HTMLElement>(
      `[data-testid="residue-${chain}-${position}-interaction-frame"]`
    );
    const residueRect = residue.getBoundingClientRect();
    const sequenceRect = sequenceViewer?.getBoundingClientRect() ?? new DOMRect();
    const chainSequenceRect = chainSequence?.getBoundingClientRect() ?? null;
    const canvasRect = canvas?.getBoundingClientRect() ?? null;
    const hitTestPoints: Array<[number, number]> = [
      [0.5, 0.5],
      [0.25, 0.5],
      [0.75, 0.5],
      [0.5, 0.25],
      [0.5, 0.75],
    ];
    let hitTestTarget: {
      tagName: string;
      testId: string | null;
      closestTestId: string | null;
      className: string;
      text: string;
    } | null = null;
    const hitTestInsideResidue = hitTestPoints.some(([xRatio, yRatio]) => {
      const x = residueRect.left + residueRect.width * xRatio;
      const y = residueRect.top + residueRect.height * yRatio;
      const hit = document.elementFromPoint(x, y);
      if (!hitTestTarget && hit instanceof HTMLElement) {
        hitTestTarget = {
          tagName: hit.tagName,
          testId: hit.getAttribute('data-testid'),
          closestTestId:
            hit.closest<HTMLElement>('[data-testid]')?.getAttribute('data-testid') ?? null,
          className: hit.className,
          text: hit.textContent?.trim().slice(0, 80) ?? '',
        };
      }
      return (
        hit instanceof HTMLElement &&
        hit.closest(`[data-testid="residue-${chain}-${position}"]`) === residue
      );
    });
    const selectedVisibleResidueCount = sequenceViewer
      ? Array.from(
          sequenceViewer.querySelectorAll<HTMLElement>(
            '[data-testid^="residue-"][data-state="selected"]'
          )
        ).filter(isVisible).length
      : 0;
    const frameStyle = frame ? window.getComputedStyle(frame) : null;

    return {
      residueCount: residues.length,
      visibleResidueCount: visibleResidues.length,
      selectedVisibleResidueCount,
      state: residue.getAttribute('data-state'),
      text: residue.textContent?.trim() ?? '',
      authAsymId: residue.getAttribute('data-auth-asym-id'),
      labelAsymId: residue.getAttribute('data-label-asym-id'),
      residueVisible: isVisible(residue),
      sequenceVisible: sequenceViewer ? isVisible(sequenceViewer) : false,
      frameCount: residue.querySelectorAll(
        `[data-testid="residue-${chain}-${position}-interaction-frame"]`
      ).length,
      frameStyle: frameStyle
        ? {
            borderTopColor: frameStyle.borderTopColor,
            backgroundColor: frameStyle.backgroundColor,
          }
        : null,
      residueInsideSequenceViewer:
        residueRect.left >= sequenceRect.left &&
        residueRect.right <= sequenceRect.right &&
        residueRect.top >= sequenceRect.top &&
        residueRect.bottom <= sequenceRect.bottom,
      residueInsideChainSequenceViewport: chainSequenceRect
        ? residueRect.left >= chainSequenceRect.left &&
          residueRect.right <= chainSequenceRect.right &&
          residueRect.top >= chainSequenceRect.top &&
          residueRect.bottom <= chainSequenceRect.bottom
        : false,
      residueAboveMolstarCanvas: canvasRect ? residueRect.bottom <= canvasRect.top + 2 : false,
      hitTestInsideResidue,
      residueRect: toRect(residueRect),
      sequenceRect: toRect(sequenceRect),
      chainSequenceRect: chainSequenceRect ? toRect(chainSequenceRect) : null,
      canvasRect: canvasRect ? toRect(canvasRect) : null,
      hitTestTarget,
    };
  }, args);
}

export async function expectTopDrawerResidueSelected(
  page: import('playwright').Page,
  args: {
    chain: string;
    position: number;
    authAsymId?: string;
    labelAsymId?: string;
    expectedSelectedVisibleResidueCount?: number;
  }
): Promise<import('playwright').Locator> {
  if (args.expectedSelectedVisibleResidueCount !== undefined) {
    await showStructureSequences(page.locator('[data-testid="structure-drawer-content"]'));
    const selectedRows = page
      .locator(
        '[data-testid="structure-drawer-content"] [data-testid^="chain-track-"][data-collapsed="collapsed"]'
      )
      .filter({
        has: page.locator('[data-selection-state="all"], [data-selection-state="partial"]'),
      });
    const selectedChainIds = await selectedRows.evaluateAll((rows) =>
      rows.map((row) => row.getAttribute('data-testid')!.slice('chain-track-'.length))
    );
    for (const chain of selectedChainIds) {
      await expandTopDrawerChain(page, chain);
    }
  }
  await scrollTopDrawerResidueIntoView(page, args);
  const residue = await expectTopDrawerResidueVisible(page, args);
  await expect(residue).toHaveAttribute('data-state', 'selected', { timeout: 10_000 });
  const frame = residue.locator(
    `[data-testid="residue-${args.chain}-${args.position}-interaction-frame"]`
  );
  await expect(frame).toHaveCount(1);
  await expect(frame).toHaveCSS('border-top-color', 'rgb(51, 255, 25)');
  await expect(frame).toHaveCSS('background-color', 'rgba(51, 255, 25, 0.12)');
  const reality = await getTopDrawerResidueReality(page, args);
  expect(reality.residueCount).toBe(1);
  expect(reality.visibleResidueCount).toBe(1);
  expect(reality.state).toBe('selected');
  if (args.authAsymId) expect(reality.authAsymId).toBe(args.authAsymId);
  if (args.labelAsymId) expect(reality.labelAsymId).toBe(args.labelAsymId);
  expect(reality.text.length).toBeGreaterThan(0);
  expect(reality.residueVisible).toBe(true);
  expect(reality.sequenceVisible).toBe(true);
  expect(reality.frameCount).toBe(1);
  expect(reality.frameStyle).toEqual({
    borderTopColor: 'rgb(51, 255, 25)',
    backgroundColor: 'rgba(51, 255, 25, 0.12)',
  });
  expect(reality.residueInsideSequenceViewer).toBe(true);
  expect(reality.residueInsideChainSequenceViewport).toBe(true);
  expect(reality.residueAboveMolstarCanvas).toBe(true);
  expect(
    reality.hitTestInsideResidue,
    `selected top-drawer residue is not the topmost hit-test target: ${JSON.stringify(reality)}`
  ).toBe(true);
  if (args.expectedSelectedVisibleResidueCount !== undefined) {
    expect(reality.selectedVisibleResidueCount).toBe(args.expectedSelectedVisibleResidueCount);
  }
  return residue;
}

export async function openFixtureStructureDrawer(
  page: import('playwright').Page,
  documentId: string,
  label: string,
  resolverResult: unknown
): Promise<void> {
  await page.evaluate(
    (result) => window.__test!.setStructureDrawerResolverResultForTest(result),
    resolverResult
  );
  const opened = await page.evaluate(
    ({ path, label }) => window.__test!.openStructureDrawerForCdsLabel(path, label),
    { path: documentId, label }
  );
  expect(opened).toMatchObject({ ok: true });
}

export async function selectFirstStructureCandidate(
  page: import('playwright').Page
): Promise<void> {
  await page.locator('[data-testid="structure-candidate-row"]').first().click();
  await expect
    .poll(async () => page.evaluate(() => window.__test!.getStructureDrawerState().status), {
      timeout: 30_000,
      intervals: [100, 250, 500],
    })
    .toBe('ready');
  await expect(page.locator('[data-testid="structure-3d-panel"]')).toHaveAttribute(
    'data-render-state',
    'loaded',
    { timeout: 30_000 }
  );
}
