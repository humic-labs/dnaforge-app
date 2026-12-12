import { test, expect } from './scenario-fixtures';
import type { Locator, Page } from './base-fixtures';
import { ensureAssemblyDrawerOpen } from './helpers/assembly-drawer';
import { createWorkbenchScenario, DESIGN_ID } from './junction-workbench/fixtures';
import type { DesktopTestWindow } from '../helpers/desktop-test-window';

test.describe('assembly drawer part controls @evidence', () => {
  test('opens by default and exposes source-colored part rows plus paste targets', async ({
    desktopPage,
    applyScenario,
  }) => {
    await applyScenario(createWorkbenchScenario({ variant: 'gibson-2region' }));

    await expect(desktopPage.getByTestId('assembly-drawer-toggle')).toHaveAttribute(
      'aria-pressed',
      'true'
    );
    await ensureAssemblyDrawerOpen(desktopPage);

    const drawer = desktopPage.getByTestId('design-drawer');
    await expect(drawer.getByText('Linked 1D workbench')).toHaveCount(0);
    await expect(drawer.getByText('Experimental junction view')).toHaveCount(0);
    await expect(drawer.getByText('Drag digest fragments here to add')).toHaveCount(0);
    await expect(desktopPage.getByTestId('assembly-rail')).toHaveCount(0);
    await expect(drawer.getByTestId('assembly-part-card')).toHaveCount(2);
    await expect(drawer.getByTestId('assembly-product-boundary').first()).toBeVisible();
    await expect
      .poll(async () => await readDrawerPartNames(desktopPage))
      .toEqual(['fragment-1', 'fragment-2']);
    await expect
      .poll(async () => await readDrawerPartColors(desktopPage))
      .toEqual(['#3b82f6', '#10b981']);

    await desktopPage.evaluate(async () => {
      const modulePath = '/src/features/sequence-clipboard/store.ts';
      const {
        useRichSequenceClipboardStore,
      }: typeof import('../../apps/desktop/src/features/sequence-clipboard/store') = await import(
        modulePath
      );
      const store = useRichSequenceClipboardStore.getState();
      store.setCopiedRegion({
        sequence: 'GATTACA',
        sourceId: 'fixture:sequence:copied-source',
        sourceName: 'Copied source',
        start: 12,
        end: 19,
        annotations: [],
        sourceType: 'pcr',
      });
    });

    await expect(drawer.getByTestId('assembly-paste-clipboard-summary')).toHaveCount(0);
    await expect(drawer.getByText('Copied source')).toHaveCount(0);
    await expect(drawer.getByTestId('assembly-paste-insert-slot-1')).toHaveCount(0);
    const partsStep = drawer.getByTestId('assembly-drawer-step-parts');
    const assemblyStep = drawer.getByTestId('assembly-drawer-step-assembly');
    await expect(partsStep.getByTestId('assembly-part-card')).toHaveCount(2);
    await expect(partsStep.getByTestId('junction-workbench-card')).toHaveCount(0);
    await expect(partsStep.getByTestId('assembly-card-view-toggle')).toHaveCount(0);
    await expect(partsStep.getByTestId('assembly-pcr-product-list')).toHaveCount(0);
    await expect(assemblyStep.getByTestId('junction-workbench-card')).toHaveCount(2);
    await expect(assemblyStep.getByTestId('assembly-card-view-toggle')).toHaveCount(0);

    await drawer
      .getByTestId('assembly-product-boundary')
      .first()
      .getByRole('button', { name: /Create new part/i })
      .click();
    await expect
      .poll(async () => await readDesignRegionNames(desktopPage), { timeout: 3000 })
      .toEqual(['fragment-1', 'Empty slot', 'fragment-2']);

    const placeholderPaste = drawer
      .locator('button[data-testid^="assembly-placeholder-paste-"]')
      .first();
    await expect(placeholderPaste).toBeVisible();
    await expect(placeholderPaste.getByText('Paste', { exact: true })).toBeVisible();
    await expect(placeholderPaste).toHaveAccessibleName('Paste Copied source into this empty part');
    await expect(placeholderPaste).toHaveAttribute('data-paste-source-name', 'Copied source');
    await expect(placeholderPaste).toHaveAttribute('data-paste-sequence-length', '7');
    const pasteContext = placeholderPaste.locator(
      '[data-testid^="assembly-placeholder-paste-context-"]'
    );
    await expect(pasteContext).toHaveText('PCR · Copied source · 7 bp');
    await expect(
      drawer.getByTestId('assembly-part-card').nth(1).getByText('0 bp', { exact: true })
    ).toHaveCount(0);
    await pasteContext.click();

    await expect
      .poll(async () => await readDesignRegionNames(desktopPage), { timeout: 3000 })
      .toEqual(['fragment-1', 'Copied source', 'fragment-2']);
  });

  test('previews part-card reorder before committing the design order', async ({
    desktopPage,
    applyScenario,
  }) => {
    await applyScenario(createWorkbenchScenario({ variant: 'gibson-3region' }));
    await ensureAssemblyDrawerOpen(desktopPage);

    await expect
      .poll(async () => await readDrawerPartNames(desktopPage))
      .toEqual(['fragment-1', 'fragment-2', 'fragment-3']);
    await expect
      .poll(async () => await readDesignRegionNames(desktopPage))
      .toEqual(['fragment-1', 'fragment-2', 'fragment-3']);

    const drawer = desktopPage.getByTestId('design-drawer');
    const firstItem = drawer.getByTestId('assembly-part-card-item').nth(0);
    const secondItem = drawer.getByTestId('assembly-part-card-item').nth(1);
    const firstCard = drawer.getByTestId('assembly-part-card').nth(0);
    const secondCard = drawer.getByTestId('assembly-part-card').nth(1);
    const firstHandle = drawer.getByTestId('assembly-part-drag-handle-fragment-1');
    const thirdCard = desktopPage.getByTestId('assembly-part-card').nth(2);
    const firstCardBox = await firstCard.boundingBox();
    const secondCardBox = await secondCard.boundingBox();
    const handleBox = await firstHandle.boundingBox();
    const thirdBox = await thirdCard.boundingBox();
    if (!firstCardBox || !secondCardBox || !handleBox || !thirdBox) {
      throw new Error('Missing part-card drag geometry.');
    }
    const expectedSlotShift = secondCardBox.y - firstCardBox.y;
    expect(expectedSlotShift).toBeGreaterThan(firstCardBox.height);
    await expect(firstHandle).toHaveCSS('cursor', 'grab');

    await desktopPage.mouse.move(
      handleBox.x + handleBox.width / 2,
      handleBox.y + handleBox.height / 2
    );
    await desktopPage.mouse.down();
    await desktopPage.mouse.move(
      thirdBox.x + thirdBox.width / 2,
      thirdBox.y + thirdBox.height + 12
    );

    await expect(firstItem).toHaveAttribute('data-reorder-shift', 'dragging');
    await expect(secondItem).toHaveAttribute('data-reorder-shift', 'up');
    await expect(secondItem).not.toHaveAttribute('data-reorder-transform-y', '0');
    expect(await readCssTranslateY(firstItem)).toBeGreaterThan(40);
    expect(await readCssTranslateY(secondItem)).toBeLessThan(0);
    await expectPartItemMatchesCardOnly(firstItem, firstCard);
    await expect
      .poll(async () => await readDrawerPartNames(desktopPage), { timeout: 3000 })
      .toEqual(['fragment-1', 'fragment-2', 'fragment-3']);
    await expect
      .poll(async () => await readDesignRegionNames(desktopPage))
      .toEqual(['fragment-1', 'fragment-2', 'fragment-3']);

    await desktopPage.mouse.up();

    await expect
      .poll(async () => await readDesignRegionNames(desktopPage), { timeout: 3000 })
      .toEqual(['fragment-2', 'fragment-3', 'fragment-1']);
    await expect
      .poll(async () => await readDrawerPartNames(desktopPage), { timeout: 3000 })
      .toEqual(['fragment-2', 'fragment-3', 'fragment-1']);
    await expect
      .poll(async () => await readDrawerPartColors(desktopPage), { timeout: 3000 })
      .toEqual(['#10b981', '#f59e0b', '#3b82f6']);
  });

  test('interstitial insertion action adds blank parts and spacers at explicit positions', async ({
    desktopPage,
    applyScenario,
  }) => {
    await applyScenario(createWorkbenchScenario({ variant: 'gibson-2region' }));
    await ensureAssemblyDrawerOpen(desktopPage);

    const drawer = desktopPage.getByTestId('design-drawer');
    await expect(
      drawer.getByTestId('assembly-drawer-step-parts').getByTestId('junction-workbench-card')
    ).toHaveCount(0);
    await expect(
      drawer.getByTestId('assembly-drawer-step-assembly').getByTestId('junction-workbench-card')
    ).toHaveCount(2);
    const boundary = drawer.getByTestId('assembly-product-boundary').first();
    await expect(boundary).toHaveAttribute('data-active', 'false');
    await expect(boundary).toHaveAttribute('data-left-kind', 'part');
    await expect(boundary).toHaveAttribute('data-right-kind', 'part');
    await expect(boundary).toHaveAttribute('data-can-add-spacer', 'true');
    await expect(boundary.getByRole('button', { name: /Create new part/i })).toBeVisible();
    await expect(boundary.getByRole('button', { name: /Add spacer sequence/i })).toBeVisible();
    await drawer.getByTestId('assembly-part-card').nth(0).hover();
    await expect(boundary).toHaveAttribute('data-upper-active', 'true');
    await expect(boundary).toHaveAttribute('data-lower-active', 'false');
    await drawer.getByTestId('assembly-part-card').nth(1).hover();
    await expect(boundary).toHaveAttribute('data-upper-active', 'false');
    await expect(boundary).toHaveAttribute('data-lower-active', 'true');
    await boundary.hover();
    await expect(boundary).toHaveAttribute('data-active', 'true');
    await expect(boundary).toHaveAttribute('data-upper-active', 'true');
    await expect(boundary).toHaveAttribute('data-lower-active', 'true');
    await boundary.getByRole('button', { name: /Add spacer sequence/i }).click();
    await expect(drawer.getByTestId('assembly-spacer-segment-0')).toBeVisible();
    await drawer.getByTestId('assembly-spacer-sequence-0').fill('AAGC');
    await expect(drawer.getByTestId('assembly-spacer-sequence-0')).toHaveValue('AAGC');
    await expect
      .poll(async () => await readDesignSpacers(desktopPage), { timeout: 3000 })
      .toEqual([{ junctionIndex: 0, sequence: 'AAGC' }]);

    await expect(
      drawer.locator('[data-testid="assembly-product-boundary"][data-adjacent-to-spacer="true"]')
    ).toHaveCount(2);
    await expect(
      drawer
        .locator('[data-testid="assembly-product-boundary"][data-adjacent-to-spacer="true"]')
        .first()
        .getByRole('button', { name: /Add spacer sequence/i })
    ).toHaveCount(0);
    await drawer
      .locator(
        '[data-testid="assembly-product-boundary"][data-left-kind="part"][data-right-kind="spacer"]'
      )
      .getByRole('button', { name: /Create new part/i })
      .click();
    await expect
      .poll(async () => await readDesignRegionNames(desktopPage), { timeout: 3000 })
      .toEqual(['fragment-1', 'Empty slot', 'fragment-2']);
    await expect
      .poll(async () => await readDesignSpacers(desktopPage), { timeout: 3000 })
      .toEqual([{ junctionIndex: 1, sequence: 'AAGC' }]);
  });

  test('creates an empty placeholder part card from the drawer action', async ({
    desktopPage,
    applyScenario,
  }) => {
    await applyScenario(createWorkbenchScenario({ variant: 'gibson-2region' }));
    await ensureAssemblyDrawerOpen(desktopPage);

    await desktopPage
      .getByTestId('design-drawer')
      .getByTestId('assembly-product-boundary')
      .last()
      .getByRole('button', { name: /Create new part/i })
      .click();

    await expect
      .poll(async () => await readDesignRegionNames(desktopPage), { timeout: 3000 })
      .toEqual(['fragment-1', 'fragment-2', 'Empty slot']);
    await expect
      .poll(async () => await readDrawerPartNames(desktopPage), { timeout: 3000 })
      .toEqual(['fragment-1', 'fragment-2', 'Empty part']);
    await expect
      .poll(async () => await readDrawerPartColors(desktopPage), { timeout: 3000 })
      .toEqual(['#3b82f6', '#10b981', '#9ca3af']);
    await expect(desktopPage.getByText('No sequence assigned')).toHaveCount(0);
  });
});

async function readDrawerPartNames(page: Page): Promise<string[]> {
  return page
    .getByTestId('design-drawer')
    .getByTestId('assembly-part-card')
    .evaluateAll((cards) => cards.map((card) => card.getAttribute('data-source-name') ?? ''));
}

async function readDrawerPartColors(page: Page): Promise<string[]> {
  return page
    .getByTestId('design-drawer')
    .getByTestId('assembly-part-card')
    .evaluateAll((cards) => cards.map((card) => card.getAttribute('data-source-color') ?? ''));
}

async function readDesignRegionNames(page: Page): Promise<string[]> {
  return page.evaluate((designId) => {
    const store = (window as unknown as DesktopTestWindow).__test?.getDesignStore?.();
    const design = store?.designs?.[designId];
    if (!design) throw new Error(`Missing design ${designId}`);
    return design.regions.map((region) => region.sourceSequenceName ?? '');
  }, DESIGN_ID);
}

async function readDesignSpacers(
  page: Page
): Promise<Array<{ junctionIndex: number; sequence: string }>> {
  return page.evaluate((designId) => {
    const store = (window as unknown as DesktopTestWindow).__test?.getDesignStore?.();
    const design = store?.designs?.[designId];
    if (!design) throw new Error(`Missing design ${designId}`);
    return [...(design.spacers ?? [])]
      .map((spacer) => ({ junctionIndex: spacer.junctionIndex, sequence: spacer.sequence }))
      .sort((a, b) => a.junctionIndex - b.junctionIndex);
  }, DESIGN_ID);
}

async function expectPartItemMatchesCardOnly(item: Locator, card: Locator): Promise<void> {
  const [itemBox, cardBox] = await Promise.all([item.boundingBox(), card.boundingBox()]);
  if (!itemBox || !cardBox) {
    throw new Error('Missing part item or card geometry.');
  }
  expect(Math.abs(itemBox.height - cardBox.height)).toBeLessThanOrEqual(1);
  expect(Math.abs(itemBox.width - cardBox.width)).toBeLessThanOrEqual(1);
}

async function readCssTranslateY(locator: Locator): Promise<number> {
  return locator.evaluate((element) => {
    const transform =
      (element as HTMLElement).style.transform || window.getComputedStyle(element).transform;
    if (!transform || transform === 'none') return 0;
    const translateY = /^translateY\((-?\d+(?:\.\d+)?)px\)$/.exec(transform);
    if (translateY) return Number(translateY[1]);
    const matrix = /^matrix\([^,]+,[^,]+,[^,]+,[^,]+,[^,]+,\s*(-?\d+(?:\.\d+)?)\)$/.exec(transform);
    if (matrix) return Number(matrix[1]);
    return new DOMMatrixReadOnly(transform).m42;
  });
}
