import type { InstalledRendererTestWindow } from '../../apps/desktop/src/test/renderer-test-bridge';
import { test, expect, Page } from './base-fixtures';

function attachLogger(page: Page) {
  page.on('console', (msg) => {
    const txt = msg.text();
    if (txt.includes('[E2E-38]')) {
      // eslint-disable-next-line no-console
      console.log(`  >>> ${txt}`);
    }
  });
}

async function waitForTable(page: Page) {
  await page.locator('[data-cell-position="0,0"]').first().waitFor({
    state: 'visible',
    timeout: 10000,
  });
}

async function startEditing(page: Page, row: number, col: number) {
  const cell = page.locator(`[data-cell-position="${row},${col}"]`).first();
  await cell.dblclick();
  await cell.locator('input').waitFor({ state: 'visible' });
}

async function getEditingValue(page: Page, row: number, col: number): Promise<string> {
  return page.locator(`[data-cell-position="${row},${col}"] input`).first().inputValue();
}

async function getActiveTagAndValue(page: Page) {
  return page.evaluate(() => {
    const el = document.activeElement as HTMLInputElement | null;
    return {
      tag: el?.tagName ?? null,
      value: el && 'value' in el ? el.value : null,
      cellPosition:
        (el?.closest('[data-cell-position]') as HTMLElement | null)?.getAttribute(
          'data-cell-position'
        ) ?? null,
    };
  });
}

test.describe('formula autocomplete + reference-picking', () => {
  test.beforeEach(async ({ desktopPage }) => {
    attachLogger(desktopPage);
    await desktopPage.evaluate(async () => {
      const w = window as unknown as InstalledRendererTestWindow;
      await w.__test.seedTablePage(5, 5);
    });
    await waitForTable(desktopPage);
  });

  test('Tab in autocomplete inserts =SUM( and keeps focus on the input', async ({
    desktopPage,
  }) => {
    await startEditing(desktopPage, 0, 0);
    const input = desktopPage.locator('[data-cell-position="0,0"] input').first();
    await input.fill('=su');

    await expect(desktopPage.locator('.formula-autocomplete-dropdown')).toBeVisible();

    await input.press('Tab');

    expect(await getEditingValue(desktopPage, 0, 0)).toBe('=SUM(');
    const active = await getActiveTagAndValue(desktopPage);
    expect(active.cellPosition).toBe('0,0');
    expect(active.tag).toBe('INPUT');
  });

  test('single-click on another cell mid-formula inserts single-cell ref', async ({
    desktopPage,
  }) => {
    await startEditing(desktopPage, 3, 1);
    const input = desktopPage.locator('[data-cell-position="3,1"] input').first();
    await input.fill('=sum(');

    await desktopPage.locator('[data-cell-position="1,2"]').first().click();

    expect(await getEditingValue(desktopPage, 3, 1)).toBe('=sum(C2');
    const active = await getActiveTagAndValue(desktopPage);
    expect(active.cellPosition).toBe('3,1');
  });

  test('clicking a cell after an arithmetic operator does not insert a comma', async ({
    desktopPage,
  }) => {
    await startEditing(desktopPage, 3, 1);
    const input = desktopPage.locator('[data-cell-position="3,1"] input').first();
    await input.fill('=');

    await desktopPage.locator('[data-cell-position="0,0"]').first().click();
    expect(await getEditingValue(desktopPage, 3, 1)).toBe('=A1');

    await input.press('+');
    expect(await getEditingValue(desktopPage, 3, 1)).toBe('=A1+');

    await desktopPage.locator('[data-cell-position="0,1"]').first().click();
    expect(await getEditingValue(desktopPage, 3, 1)).toBe('=A1+B1');
  });

  test('Enter auto-closes a single missing ) on commit', async ({ desktopPage }) => {
    for (const [row, num] of [
      [1, '10'],
      [2, '20'],
      [3, '30'],
    ] as const) {
      await startEditing(desktopPage, row, 2);
      await desktopPage.locator(`[data-cell-position="${row},2"] input`).first().fill(num);
      await desktopPage.locator(`[data-cell-position="${row},2"] input`).first().press('Enter');
    }

    await startEditing(desktopPage, 0, 0);
    const input = desktopPage.locator('[data-cell-position="0,0"] input').first();
    await input.fill('=sum(C2:C4');
    await input.press('Enter');

    await startEditing(desktopPage, 0, 0);
    expect(await getEditingValue(desktopPage, 0, 0)).toBe('=sum(C2:C4)');
  });

  test('drag-selecting a range puts the active cell at drag END (Excel-style)', async ({
    desktopPage,
  }) => {
    const start = desktopPage.locator('[data-cell-position="1,1"]').first();
    const end = desktopPage.locator('[data-cell-position="3,3"]').first();
    const sb = await start.boundingBox();
    const eb = await end.boundingBox();
    if (!sb || !eb) throw new Error('cells not laid out');

    const sx = sb.x + sb.width / 2;
    const sy = sb.y + sb.height / 2;
    const ex = eb.x + eb.width / 2;
    const ey = eb.y + eb.height / 2;

    await desktopPage.mouse.move(sx, sy);
    await desktopPage.mouse.down();
    await desktopPage.mouse.move((sx + ex) / 2, (sy + ey) / 2, { steps: 8 });
    await desktopPage.mouse.move(ex, ey, { steps: 8 });
    await desktopPage.mouse.up();

    const focusedPos = await desktopPage.evaluate(() => {
      const ring = document.querySelector('[data-testid="cell-focus-ring"]');
      const cell = ring?.closest('[data-cell-position]');
      return cell?.getAttribute('data-cell-position') ?? null;
    });
    expect(focusedPos).toBe('3,3');
  });

  test('drag-select a range mid-formula inserts range ref AND keeps focus', async ({
    desktopPage,
  }) => {
    await startEditing(desktopPage, 3, 1);
    const input = desktopPage.locator('[data-cell-position="3,1"] input').first();
    await input.fill('=sum(');

    const start = desktopPage.locator('[data-cell-position="1,2"]').first();
    const end = desktopPage.locator('[data-cell-position="2,3"]').first();

    const startBox = await start.boundingBox();
    const endBox = await end.boundingBox();
    if (!startBox || !endBox) throw new Error('cells not laid out');

    const sx = startBox.x + startBox.width / 2;
    const sy = startBox.y + startBox.height / 2;
    const ex = endBox.x + endBox.width / 2;
    const ey = endBox.y + endBox.height / 2;

    await desktopPage.mouse.move(sx, sy);
    await desktopPage.mouse.down();
    await desktopPage.mouse.move((sx + ex) / 2, (sy + ey) / 2, { steps: 8 });
    await desktopPage.mouse.move(ex, ey, { steps: 8 });
    await desktopPage.mouse.up();

    await expect
      .poll(async () => {
        const value = await getEditingValue(desktopPage, 3, 1);
        const active = await getActiveTagAndValue(desktopPage);
        return value === '=sum(C2:D3' && active.cellPosition === '3,1' && active.tag === 'INPUT'
          ? 'ok'
          : `${value} @${active.cellPosition}/${active.tag}`;
      })
      .toBe('ok');
  });
});
