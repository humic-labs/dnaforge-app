import { test, expect, Locator, Page } from './base-fixtures';

const SUBPIXEL_TOLERANCE_PX = 2;

const LONG_TEXT =
  'Resuspend the pellet in 500 uL of ice-cold buffer and incubate for twenty ' +
  'minutes with gentle inversion every two minutes until fully homogeneous.';

const MULTILINE_TEXT = [
  'Step 1 - thaw',
  'Step 2 - mix',
  'Step 3 - spin',
  'Step 4 - wash',
  'Step 5 - elute',
  'Step 6 - store',
  'Step 7 - label',
  'Step 8 - log',
].join('\n');

const TALL_ROWS = [1, 2] as const;
const WRAP_OFF_ROW = 3;
const SHORT_ROW = 0;

type PageStoreBridge = {
  initialize: () => Promise<void>;
  createPage: (title: string) => Promise<string>;
  savePage: (pageId: string, content: unknown) => Promise<void>;
};

type CanvasStoreBridge = {
  openWithSmartPlacement: (kind: string, entityId: string, label: string) => void;
};

type TestBridge = {
  getPageStore: () => PageStoreBridge;
  getCanvasStore: () => CanvasStoreBridge;
};

async function seedTallRowTable(page: Page): Promise<void> {
  await page.waitForFunction(
    () => Boolean((window as unknown as { __test?: TestBridge }).__test?.getPageStore),
    null,
    { timeout: 60000 }
  );
  await page.locator('[data-testid="files-button"]').waitFor({ state: 'visible', timeout: 60000 });

  await page.evaluate(
    async ({ longText, multilineText }) => {
      const bridge = (window as unknown as { __test: TestBridge }).__test;
      const pageStore = bridge.getPageStore();
      await pageStore.initialize();
      const pageId = await pageStore.createPage('E2E-2778 tall row selection outline');

      const wrapped = (value: string) => ({ value, type: 'text', format: { wrap: true } });
      const plain = (value: string) => ({ value, type: 'text' });

      const cells = [
        [plain('A1'), plain('B1'), plain('C1')],
        [wrapped(`${longText} ${longText}`), wrapped('pH 7.4'), plain('short')],
        [wrapped(multilineText), wrapped('25 C'), plain('short')],
        [plain(longText), plain('B4'), plain('C4')],
      ];

      await pageStore.savePage(pageId, {
        type: 'doc',
        content: [
          {
            type: 'embed',
            attrs: {
              type: 'table',
              refId: 'e2e-2778-tall-row-outline',
              data: {
                rows: 4,
                cols: 3,
                cells,
                name: 'OutlineGeometry',
                columnWidths: { 0: 220, 1: 110, 2: 110 },
              },
            },
          },
        ],
      });

      bridge.getCanvasStore().openWithSmartPlacement('page', pageId, 'E2E-2778');
    },
    { longText: LONG_TEXT, multilineText: MULTILINE_TEXT }
  );

  await page.locator('[data-testid="table-grid"]').waitFor({ state: 'visible', timeout: 30000 });
  await page.locator('[data-cell-position="0,0"]').waitFor({ state: 'visible', timeout: 30000 });
}

function cellWrapper(page: Page, row: number, col: number): Locator {
  return page.locator(`[data-cell-position="${row},${col}"]`);
}

function cellTd(page: Page, row: number, col: number): Locator {
  return cellWrapper(page, row, col).locator('xpath=ancestor::td[1]');
}

async function tdHeight(page: Page, row: number, col: number): Promise<number> {
  const box = await cellTd(page, row, col).boundingBox();
  return box?.height ?? 0;
}

async function boxOf(
  locator: Locator
): Promise<{ x: number; y: number; width: number; height: number }> {
  const box = await locator.boundingBox();
  if (!box) throw new Error('Element must be laid out to measure it');
  return box;
}

async function expectOutlineCoversCell(
  overlay: Locator,
  td: Locator,
  label: string
): Promise<{ cellHeight: number; outlineHeight: number }> {
  const tdBox = await td.boundingBox();
  const overlayBox = await overlay.boundingBox();
  expect(tdBox, `${label}: the <td> must be laid out`).not.toBeNull();
  expect(overlayBox, `${label}: the outline must be laid out`).not.toBeNull();

  const cellTop = tdBox?.y ?? 0;
  const cellHeight = tdBox?.height ?? 0;
  const outlineTop = overlayBox?.y ?? 0;
  const outlineHeight = overlayBox?.height ?? 0;

  expect(outlineHeight, `${label}: outline height vs cell height`).toBeGreaterThanOrEqual(
    cellHeight - SUBPIXEL_TOLERANCE_PX
  );
  expect(outlineTop, `${label}: outline top vs cell top`).toBeLessThanOrEqual(
    cellTop + SUBPIXEL_TOLERANCE_PX
  );
  expect(
    outlineTop + outlineHeight,
    `${label}: outline bottom vs cell bottom`
  ).toBeGreaterThanOrEqual(cellTop + cellHeight - SUBPIXEL_TOLERANCE_PX);

  return { cellHeight, outlineHeight };
}

async function focusCell(page: Page, row: number, col: number): Promise<Locator> {
  const wrapper = cellWrapper(page, row, col);
  await wrapper.click({ position: { x: 5, y: 5 } });
  const ring = wrapper.locator('[data-testid="cell-focus-ring"]');
  await ring.waitFor({ state: 'visible', timeout: 5000 });
  return ring;
}

test.describe('selection outline geometry in a tall table row', () => {
  test.beforeEach(async ({ desktopPage }) => {
    await seedTallRowTable(desktopPage);
    await expect
      .poll(async () => tdHeight(desktopPage, TALL_ROWS[0], 0), { timeout: 15000 })
      .toBeGreaterThan(80);
  });

  test('focus ring on a short cell covers the full height of its tall row', async ({
    desktopPage,
  }) => {
    for (const row of TALL_ROWS) {
      for (const col of [1, 2]) {
        const label = `cell ${row},${col}`;
        const ring = await focusCell(desktopPage, row, col);
        const { cellHeight, outlineHeight } = await expectOutlineCoversCell(
          ring,
          cellTd(desktopPage, row, col),
          label
        );
        expect(
          cellHeight,
          `${label}: row must be tall for this test to mean anything`
        ).toBeGreaterThan(80);
        expect(outlineHeight, `${label}: outline must not overshoot the cell`).toBeLessThanOrEqual(
          cellHeight + 8
        );
      }
    }
  });

  test('focus ring on the tall cell itself still covers it', async ({ desktopPage }) => {
    for (const row of TALL_ROWS) {
      const label = `tall cell ${row},0`;
      const ring = await focusCell(desktopPage, row, 0);
      const { cellHeight } = await expectOutlineCoversCell(
        ring,
        cellTd(desktopPage, row, 0),
        label
      );
      expect(cellHeight, `${label}: must be the tall cell`).toBeGreaterThan(80);
    }
  });

  test('wrap-off long text keeps a one-line row with a correct outline', async ({
    desktopPage,
  }) => {
    const label = `wrap-off cell ${WRAP_OFF_ROW},0`;
    const ring = await focusCell(desktopPage, WRAP_OFF_ROW, 0);
    const { cellHeight } = await expectOutlineCoversCell(
      ring,
      cellTd(desktopPage, WRAP_OFF_ROW, 0),
      label
    );
    expect(cellHeight, `${label}: wrap is off, so the row must stay one line`).toBeLessThan(40);

    const shortLabel = `short cell ${SHORT_ROW},0`;
    const shortRing = await focusCell(desktopPage, SHORT_ROW, 0);
    const short = await expectOutlineCoversCell(
      shortRing,
      cellTd(desktopPage, SHORT_ROW, 0),
      shortLabel
    );
    expect(short.cellHeight, `${shortLabel}: must stay a short row`).toBeLessThan(40);
  });

  test('selected-range edge on a short cell covers the full height of its tall row', async ({
    desktopPage,
  }) => {
    const tallRow = TALL_ROWS[0];
    await cellWrapper(desktopPage, SHORT_ROW, 0).click({ position: { x: 5, y: 5 } });
    await cellWrapper(desktopPage, tallRow, 2).click({
      position: { x: 5, y: 5 },
      modifiers: ['Shift'],
    });

    for (const col of [1, 2]) {
      const label = `range edge at ${tallRow},${col}`;
      const wrapper = cellWrapper(desktopPage, tallRow, col);
      await expect(wrapper, `${label}: cell must be in the selected range`).toHaveAttribute(
        'data-table-selected',
        'true'
      );
      const edge = wrapper.locator('div[class*="border-accent/70"]');
      await expect(edge, `${label}: range border overlay must be drawn`).toHaveCount(1);

      const { cellHeight } = await expectOutlineCoversCell(
        edge,
        cellTd(desktopPage, tallRow, col),
        label
      );
      expect(
        cellHeight,
        `${label}: row must be tall for this test to mean anything`
      ).toBeGreaterThan(80);
    }
  });
  test('editing a cell in a tall row does not move the text or the suggestion anchor', async ({
    desktopPage,
  }) => {
    const row = TALL_ROWS[0];
    const col = 1;
    const wrapper = cellWrapper(desktopPage, row, col);

    await wrapper.click({ position: { x: 5, y: 5 } });
    const cellTop = (await boxOf(cellTd(desktopPage, row, col))).y;
    const displayedTop = (await boxOf(wrapper.locator('div:not([aria-hidden])').first())).y;

    await wrapper.dblclick();
    const input = wrapper.locator('input');
    await input.waitFor({ state: 'visible', timeout: 5000 });
    const inputBox = await boxOf(input);

    const cellHeight = (await boxOf(cellTd(desktopPage, row, col))).height;
    expect(cellHeight, 'row must be tall for this test to mean anything').toBeGreaterThan(80);

    expect(
      Math.abs(inputBox.y - displayedTop),
      'edit input top vs displayed text top'
    ).toBeLessThanOrEqual(4);

    expect(inputBox.height, 'edit input must not stretch to the cell height').toBeLessThan(
      cellHeight / 2
    );
    expect(
      inputBox.y + inputBox.height - cellTop,
      'suggestion anchor must stay near the top of a tall cell'
    ).toBeLessThan(40);
  });

  test('@evidence every selection visual traces its cell in a tall row', async ({
    desktopPage,
  }) => {
    const tallRow = TALL_ROWS[0];

    const short = await focusCell(desktopPage, tallRow, 1);
    const { cellHeight: tallCellHeight } = await expectOutlineCoversCell(
      short,
      cellTd(desktopPage, tallRow, 1),
      'reported symptom: short cell in a tall row'
    );
    expect(tallCellHeight, 'the row must actually be tall').toBeGreaterThan(80);

    const tall = await focusCell(desktopPage, tallRow, 0);
    await expectOutlineCoversCell(
      tall,
      cellTd(desktopPage, tallRow, 0),
      'the tall cell itself must not regress'
    );

    const control = await focusCell(desktopPage, WRAP_OFF_ROW, 0);
    const { cellHeight: controlHeight } = await expectOutlineCoversCell(
      control,
      cellTd(desktopPage, WRAP_OFF_ROW, 0),
      'wrap-off control'
    );
    expect(
      controlHeight,
      'wrap off must keep the row one line tall, or the tall cases prove nothing'
    ).toBeLessThan(40);
  });
});
