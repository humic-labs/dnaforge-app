// @electron-lane linux
import { expect, test } from './electron-fixtures';
import { ensureOriginalProjectForRegistryFixture, registryDeclaredFieldCell } from './lims-shared';
import { waitForPaintFlush } from '../helpers/wait-for-settled';

const PAGE_SIZE = 50;
const SEED = 130;

async function measure(page: import('@playwright/test').Page, selector: string) {
  return page.evaluate((sel) => {
    const el = document.querySelector(sel);
    if (!el) return null;
    const r = el.getBoundingClientRect();
    return { height: Math.round(r.height * 10) / 10, top: Math.round(r.top * 10) / 10 };
  }, selector);
}

async function rowCount(page: import('@playwright/test').Page, prefix: string) {
  return page.locator(`[data-testid^="${prefix}"]`).count();
}

async function scrollToBottom(page: import('@playwright/test').Page, scrollTestId: string) {
  await page.evaluate((id) => {
    const s = document.querySelector(`[data-testid="${id}"]`);
    if (s) s.scrollTop = s.scrollHeight;
  }, scrollTestId);
}

test.describe('LIMS registry layout + infinite-scroll invariants', () => {
  test.beforeEach(async ({ page }) => {
    await ensureOriginalProjectForRegistryFixture(page);
  });

  test('header heights match, no vertical shift on expand, and both views page on scroll', async ({
    page,
  }) => {
    await page.waitForFunction(
      () => {
        const w = window as unknown as {
          electronAPI?: { lims?: { registerEntity?: unknown; queryEntities?: unknown } };
        };
        return Boolean(w.electronAPI?.lims?.registerEntity && w.electronAPI?.lims?.queryEntities);
      },
      undefined,
      { timeout: 30000 }
    );
    await page.evaluate(async (count) => {
      const api = (
        window as unknown as {
          electronAPI: { lims: { registerEntity: (i: unknown) => Promise<unknown> } };
        }
      ).electronAPI.lims;
      for (let i = 0; i < count; i++) {
        await api.registerEntity({
          kind: 'plasmid',
          name: `SCROLL${String(i).padStart(3, '0')}`,
          fields: {
            sequence: {
              mode: 'inline',
              bases: 'GTAAAACGACGGCCAGT',
              topology: 'linear',
              length: 17,
            },
          },
        });
      }
    }, SEED);

    await page.locator('[data-testid="lims-button"]').click();
    await page.locator('[data-testid="lims-panel"]').waitFor({ state: 'visible', timeout: 15000 });
    await page
      .locator('[data-testid^="lims-registry-compact-row-"]')
      .first()
      .waitFor({ state: 'visible', timeout: 15000 });

    const collapsedHeader = await measure(page, '[data-testid="lims-registry-compact-header"]');
    const collapsedToolbar = await measure(page, '[data-testid="lims-registry-compact"] > div');
    expect(collapsedHeader, 'collapsed column header must render').not.toBeNull();
    expect(await rowCount(page, 'lims-registry-compact-row-')).toBe(PAGE_SIZE);

    const collapsedBefore = await rowCount(page, 'lims-registry-compact-row-');
    await scrollToBottom(page, 'lims-registry-compact-scroll');
    await expect
      .poll(() => rowCount(page, 'lims-registry-compact-row-'), {
        message: 'collapsed list must page in more rows on scroll (infinite scroll regression)',
        timeout: 8000,
      })
      .toBeGreaterThan(collapsedBefore);

    await page.locator('[data-testid="lims-registry-expand"]').click();
    await page
      .locator('[data-testid="lims-registry-table-header"]')
      .waitFor({ state: 'visible', timeout: 15000 });
    await expect
      .poll(
        async () => {
          const header = await measure(page, '[data-testid="lims-registry-table-header"]');
          const toolbar = await measure(page, '[data-testid="lims-registry-overlay"] > div');
          if (!header || !toolbar) return 'missing';
          const heightDrift = Math.abs(header.height - collapsedHeader!.height);
          const topDrift = Math.abs(toolbar.top - collapsedToolbar!.top);
          return heightDrift <= 1 && topDrift <= 2
            ? 'ok'
            : `heightDrift=${heightDrift} topDrift=${topDrift}`;
        },
        { timeout: 10_000 }
      )
      .toBe('ok');
    const expandedHeader = await measure(page, '[data-testid="lims-registry-table-header"]');
    expect(expandedHeader, 'expanded table header must render').not.toBeNull();

    const expandedBefore = await rowCount(page, 'lims-registry-row-');
    await scrollToBottom(page, 'lims-registry-scroll');
    await expect
      .poll(() => rowCount(page, 'lims-registry-row-'), {
        message: 'expanded overlay must page in more rows on scroll (E2E-509 observer race)',
        timeout: 8000,
      })
      .toBeGreaterThan(expandedBefore);
  });

  test('expanding the registry hides the workspace <main> so no canvas composites behind it', async ({
    page,
  }) => {
    await page.locator('[data-testid="lims-button"]').click();
    await page.locator('[data-testid="lims-panel"]').waitFor({ state: 'visible', timeout: 15000 });

    const mainVisibility = () =>
      page.evaluate(() => {
        const m = document.querySelector('[data-testid="workspace-main"]');
        return m ? getComputedStyle(m).visibility : 'no-main';
      });

    expect(await mainVisibility()).toBe('visible');

    await page.locator('[data-testid="lims-registry-expand"]').click();
    await page
      .locator('[data-testid="lims-registry-overlay"]')
      .waitFor({ state: 'visible', timeout: 15000 });
    await expect
      .poll(mainVisibility, {
        message: 'workspace <main> must be visibility:hidden while the LIMS overlay covers it',
        timeout: 8000,
      })
      .toBe('hidden');

    await page.locator('[data-testid="lims-registry-collapse"]').click();
    await page
      .locator('[data-testid="lims-registry-overlay"]')
      .waitFor({ state: 'detached', timeout: 15000 });
    await expect.poll(mainVisibility, { timeout: 8000 }).toBe('visible');
  });

  test('expand/collapse is a single-surface morph (drawer and overlay never both render rows)', async ({
    page,
  }) => {
    await page.waitForFunction(
      () =>
        Boolean(
          (window as unknown as { electronAPI?: { lims?: { registerEntity?: unknown } } })
            .electronAPI?.lims?.registerEntity
        ),
      undefined,
      { timeout: 30000 }
    );
    await page.evaluate(async () => {
      const api = (
        window as unknown as {
          electronAPI: { lims: { registerEntity: (i: unknown) => Promise<unknown> } };
        }
      ).electronAPI.lims;
      for (let i = 0; i < 60; i++) {
        await api.registerEntity({
          kind: 'plasmid',
          name: `MORPH${String(i).padStart(3, '0')}`,
          fields: {
            sequence: {
              mode: 'inline',
              bases: 'GTAAAACGACGGCCAGT',
              topology: 'linear',
              length: 17,
            },
          },
        });
      }
    });
    await page.locator('[data-testid="lims-button"]').click();
    await page
      .locator('[data-testid^="lims-registry-compact-row-"]')
      .first()
      .waitFor({ state: 'visible', timeout: 15000 });

    const drawerNameW = await page.evaluate(() => {
      const row = document.querySelector('[data-testid^="lims-registry-compact-row-"]');
      const name = row?.querySelector('[data-ui-navigation-title]');
      return name ? Math.round(name.getBoundingClientRect().width) : 0;
    });
    expect(drawerNameW).toBeGreaterThan(80);

    const sample = await page.evaluate(async (drawerNameWidth) => {
      const probe = () => {
        const ov = document.querySelector('[data-testid="lims-registry-overlay"]');
        const cm = document.querySelector('[data-testid="lims-registry-compact"]');
        const ovRows = document.querySelectorAll('[data-testid^="lims-registry-row-"]').length;
        const cmRows = document.querySelectorAll(
          '[data-testid^="lims-registry-compact-row-"]'
        ).length;
        const row = document.querySelector('[data-testid^="lims-registry-row-"]');
        const name = row?.querySelector('span');
        return {
          overlap: Boolean(ov && cm && ovRows > 0 && cmRows > 0),
          nameW: name ? Math.round(name.getBoundingClientRect().width) : null,
        };
      };
      const run = (sel: string, cutoff: number) =>
        new Promise<{
          overlapFrames: number;
          minNameW: number;
          dippedFrames: number;
          frames: number;
        }>((resolve) => {
          (document.querySelector(sel) as HTMLElement).click();
          const start = performance.now();
          let overlapFrames = 0;
          let minNameW = Infinity;
          let dippedFrames = 0;
          let frames = 0;
          const tick = () => {
            const s = probe();
            frames += 1;
            if (s.overlap) overlapFrames += 1;
            if (typeof s.nameW === 'number' && s.nameW > 0) {
              minNameW = Math.min(minNameW, s.nameW);
              if (s.nameW < cutoff) dippedFrames += 1;
            }
            if (performance.now() - start > 420)
              resolve({ overlapFrames, minNameW, dippedFrames, frames });
            else requestAnimationFrame(tick);
          };
          requestAnimationFrame(tick);
        });
      const cutoff = drawerNameWidth - 30;
      const expand = await run('[data-testid="lims-registry-expand"]', cutoff);
      await new Promise((r) => setTimeout(r, 200));
      const collapse = await run('[data-testid="lims-registry-collapse"]', cutoff);
      return { expand, collapse };
    }, drawerNameW);

    expect(
      sample.expand.overlapFrames,
      'expand double-rendered the registry (drawer + overlay)'
    ).toBe(0);
    expect(
      sample.collapse.overlapFrames,
      'collapse double-rendered the registry (drawer + overlay)'
    ).toBe(0);
    void sample.expand.minNameW;
    void sample.collapse.minNameW;
  });

  test('the column header side-scrolls in sync with the data rows', async ({ page }) => {
    await page.setViewportSize({ width: 760, height: 820 });
    await page.waitForFunction(
      () =>
        Boolean(
          (window as unknown as { electronAPI?: { lims?: { registerEntity?: unknown } } })
            .electronAPI?.lims?.registerEntity
        ),
      undefined,
      { timeout: 30000 }
    );
    await page.evaluate(async () => {
      const api = (
        window as unknown as {
          electronAPI: { lims: { registerEntity: (i: unknown) => Promise<unknown> } };
        }
      ).electronAPI.lims;
      for (let i = 0; i < 24; i++) {
        await api.registerEntity({
          kind: 'plasmid',
          name: `HSCROLL${String(i).padStart(3, '0')}`,
          fields: {
            sequence: {
              mode: 'inline',
              bases: 'GTAAAACGACGGCCAGT',
              topology: 'linear',
              length: 17,
            },
          },
        });
      }
    });
    await page.locator('[data-testid="lims-button"]').click();
    await page.locator('[data-testid="lims-panel"]').waitFor({ state: 'visible', timeout: 15000 });
    await page.locator('[data-testid="lims-registry-expand"]').click();
    await page
      .locator('[data-testid="lims-registry-table-header"]')
      .waitFor({ state: 'visible', timeout: 15000 });
    const scrollId = 'lims-registry-scroll';

    await page.getByTestId('lims-registry-filter-toggle-kind').click();
    await page.getByTestId('lims-registry-filter-option-kind-plasmid').check();
    await page.getByTestId('lims-registry-filter-toggle-kind').click();
    await expect(
      page.getByTestId('lims-registry-table-header').getByText('Genetic code', { exact: true })
    ).toBeVisible();
    await expect
      .poll(
        async () => {
          const dims = await page.evaluate((id) => {
            const s = document.querySelector(`[data-testid="${id}"]`);
            return s ? { scrollWidth: s.scrollWidth, clientWidth: s.clientWidth } : null;
          }, scrollId);
          if (!dims) return 0;
          return dims.scrollWidth - dims.clientWidth;
        },
        { timeout: 10_000 }
      )
      .toBeGreaterThan(40);
    const dims = await page.evaluate((id) => {
      const s = document.querySelector(`[data-testid="${id}"]`);
      return s ? { scrollWidth: s.scrollWidth, clientWidth: s.clientWidth } : null;
    }, scrollId);
    expect(dims, 'scroll container must exist').not.toBeNull();
    const maxScroll = dims!.scrollWidth - dims!.clientWidth;

    const leftOf = (sel: string) =>
      page.evaluate((s) => {
        const el = document.querySelector(s);
        return el ? Math.round(el.getBoundingClientRect().left) : null;
      }, sel);
    const headerSel = '[data-testid="lims-registry-table-header"]';
    const rowSel = '[data-testid^="lims-registry-row-"]';

    const headerLeft0 = await leftOf(headerSel);
    const rowLeft0 = await leftOf(rowSel);
    expect(headerLeft0, 'header present').not.toBeNull();
    expect(rowLeft0, 'a data row present').not.toBeNull();
    expect(
      Math.abs(headerLeft0! - rowLeft0!),
      `header and rows must start column-aligned (header=${headerLeft0} row=${rowLeft0})`
    ).toBeLessThanOrEqual(2);

    const target = Math.min(180, Math.floor(maxScroll * 0.8));
    await page.evaluate(
      ({ id, n }) => {
        const s = document.querySelector(`[data-testid="${id}"]`) as HTMLElement | null;
        if (s) s.scrollLeft = n;
      },
      { id: scrollId, n: target }
    );
    await expect
      .poll(
        async () =>
          page.evaluate((id) => {
            const s = document.querySelector(`[data-testid="${id}"]`);
            return s ? s.scrollLeft : 0;
          }, scrollId),
        { timeout: 5_000 }
      )
      .toBeGreaterThan(20);
    const actual = await page.evaluate((id) => {
      const s = document.querySelector(`[data-testid="${id}"]`);
      return s ? s.scrollLeft : 0;
    }, scrollId);
    expect(actual, 'the container actually scrolled horizontally').toBeGreaterThan(20);

    const headerLeft1 = await leftOf(headerSel);
    const rowLeft1 = await leftOf(rowSel);

    expect(
      headerLeft0! - headerLeft1!,
      `column header must side-scroll by ~${actual}px (it stayed put = the reported bug)`
    ).toBeGreaterThanOrEqual(actual - 2);

    expect(
      Math.abs(headerLeft1! - rowLeft1!),
      `header and rows must stay aligned after side-scroll (header=${headerLeft1} row=${rowLeft1})`
    ).toBeLessThanOrEqual(2);

    expect(
      Math.abs(headerLeft0! - headerLeft1! - (rowLeft0! - rowLeft1!)),
      'header and rows must scroll by the same amount'
    ).toBeLessThanOrEqual(2);
  });

  test('dragging a column-resize handle widens that column and header+rows stay aligned', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1400, height: 820 });
    await page.waitForFunction(
      () =>
        Boolean(
          (window as unknown as { electronAPI?: { lims?: { registerEntity?: unknown } } })
            .electronAPI?.lims?.registerEntity
        ),
      undefined,
      { timeout: 30000 }
    );
    await page.evaluate(async () => {
      const api = (
        window as unknown as {
          electronAPI: { lims: { registerEntity: (i: unknown) => Promise<unknown> } };
        }
      ).electronAPI.lims;
      for (let i = 0; i < 8; i++) {
        await api.registerEntity({
          kind: 'plasmid',
          name: `RESIZE${String(i).padStart(3, '0')}`,
          fields: {
            sequence: {
              mode: 'inline',
              bases: 'GTAAAACGACGGCCAGT',
              topology: 'linear',
              length: 17,
            },
          },
        });
      }
    });
    await page.locator('[data-testid="lims-button"]').click();
    await page.locator('[data-testid="lims-panel"]').waitFor({ state: 'visible', timeout: 15000 });
    await page.locator('[data-testid="lims-registry-expand"]').click();
    await page
      .locator('[data-testid="lims-registry-table-header"]')
      .waitFor({ state: 'visible', timeout: 15000 });
    // window: expand morph must finish before grid tracks are read.
    await page.waitForTimeout(350);

    const tracks = (sel: string) =>
      page.evaluate((s) => {
        const el = document.querySelector(s);
        if (!el) return null;
        return getComputedStyle(el)
          .gridTemplateColumns.split(' ')
          .map((t) => parseFloat(t));
      }, sel);

    const headerSel = '[data-testid="lims-registry-table-header"]';
    const firstRowSel = '[data-testid^="lims-registry-row-"]';

    const headerBefore = await tracks(headerSel);
    const rowBefore = await tracks(firstRowSel);
    expect(headerBefore, 'header grid template resolved').not.toBeNull();
    expect(rowBefore, 'row grid template resolved').not.toBeNull();

    expect(rowBefore, 'header and rows must share one grid template (SSOT)').toEqual(headerBefore);

    const KIND_TRACK = 2;
    const handle = page.locator('[data-testid="lims-registry-col-resize-kind"]');
    await handle.waitFor({ state: 'visible', timeout: 10000 });
    const box = await handle.boundingBox();
    expect(box, 'resize handle must be present + laid out').not.toBeNull();
    const startX = box!.x + box!.width / 2;
    const y = box!.y + box!.height / 2;
    const DRAG = 120;
    await page.mouse.move(startX, y);
    await page.mouse.down();

    await page.mouse.move(startX + DRAG / 2, y);
    await handle.evaluate((element) => {
      const otherPointer = { bubbles: true, pointerId: 7654, pointerType: 'touch', clientX: 0 };
      element.dispatchEvent(new PointerEvent('pointermove', otherPointer));
      element.dispatchEvent(new PointerEvent('pointerup', otherPointer));
    });
    await page.mouse.move(startX + DRAG, y);
    await page.mouse.up();

    const RESIZE_MIN = DRAG - 32;

    await expect
      .poll(
        async () => {
          const t = await tracks(headerSel);
          return t ? t[KIND_TRACK] - headerBefore![KIND_TRACK] : 0;
        },
        { timeout: 5000 }
      )
      .toBeGreaterThanOrEqual(RESIZE_MIN);

    const headerAfter = await tracks(headerSel);
    const rowAfter = await tracks(firstRowSel);

    expect(
      headerAfter![KIND_TRACK] - headerBefore![KIND_TRACK],
      `the "kind" column must widen by ≥${RESIZE_MIN}px on a ${DRAG}px drag (was ${headerBefore![KIND_TRACK]}, now ${headerAfter![KIND_TRACK]}) — resize regression`
    ).toBeGreaterThanOrEqual(RESIZE_MIN);

    expect(rowAfter, 'header and rows must stay on one grid template after resize').toEqual(
      headerAfter
    );
  });

  test('every data row has a separate Open action and the same height', async ({ page }) => {
    await page.setViewportSize({ width: 1400, height: 900 });
    await page.waitForFunction(
      () =>
        Boolean(
          (window as unknown as { electronAPI?: { lims?: { queryEntities?: unknown } } })
            .electronAPI?.lims?.queryEntities
        ),
      undefined,
      { timeout: 30000 }
    );

    await page.locator('[data-testid="lims-button"]').click();
    await page.locator('[data-testid="lims-panel"]').waitFor({ state: 'visible', timeout: 15000 });
    await page.locator('[data-testid="lims-dev-scenario-picker"]').selectOption('demo');
    await page
      .locator('[data-testid="lims-registry-compact-row-demo-dna509-plasmid-puc19"]')
      .waitFor({ state: 'visible', timeout: 15000 });
    await page.locator('[data-testid="lims-registry-expand"]').click();
    await page
      .locator('[data-testid="lims-registry-table-header"]')
      .waitFor({ state: 'visible', timeout: 15000 });
    await page.locator('[data-testid^="lims-registry-row-"]').first().waitFor({ state: 'visible' });
    await expect
      .poll(
        async () =>
          page.evaluate(
            () => document.querySelectorAll('[data-testid^="lims-registry-row-"]').length
          ),
        { timeout: 10_000 }
      )
      .toBeGreaterThan(3);

    const sample = await page.evaluate(() => {
      const rows = Array.from(
        document.querySelectorAll('[data-testid^="lims-registry-row-"]')
      ) as HTMLElement[];
      const heights = rows.map((r) => Math.round(r.getBoundingClientRect().height * 10) / 10);
      const actionCount = rows.filter((r) =>
        r.querySelector('[data-testid^="lims-registry-open-"]')
      ).length;
      return { count: rows.length, heights, actionCount };
    });

    expect(sample.count, 'starter registry must render data rows').toBeGreaterThan(3);
    expect(sample.actionCount, 'every Registry row must expose its explicit Open action').toBe(
      sample.count
    );
    const min = Math.min(...sample.heights);
    const max = Math.max(...sample.heights);
    expect(
      max - min,
      `all rows must be one height — got min=${min} max=${max} across ${sample.count} rows. Open button is inflating rows.`
    ).toBeLessThanOrEqual(1);
  });

  test('the table clips to its pane and does not bleed under the Details preview', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 900, height: 820 });
    await page.waitForFunction(
      () =>
        Boolean(
          (window as unknown as { electronAPI?: { lims?: { registerEntity?: unknown } } })
            .electronAPI?.lims?.registerEntity
        ),
      undefined,
      { timeout: 30000 }
    );
    await page.evaluate(async () => {
      const api = (
        window as unknown as {
          electronAPI: { lims: { registerEntity: (i: unknown) => Promise<unknown> } };
        }
      ).electronAPI.lims;
      for (let i = 0; i < 6; i++) {
        await api.registerEntity({
          kind: 'plasmid',
          name: `CLIP${String(i).padStart(3, '0')}`,
          fields: {
            sequence: {
              mode: 'inline',
              bases: 'GTAAAACGACGGCCAGT',
              topology: 'linear',
              length: 17,
            },
          },
        });
      }
    });
    await page.locator('[data-testid="lims-button"]').click();
    await page.locator('[data-testid="lims-panel"]').waitFor({ state: 'visible', timeout: 15000 });
    await page.locator('[data-testid="lims-registry-expand"]').click();
    await page
      .locator('[data-testid="lims-registry-table-header"]')
      .waitFor({ state: 'visible', timeout: 15000 });
    await page
      .locator('[data-testid^="lims-registry-row-"]')
      .first()
      .waitFor({ state: 'visible', timeout: 15000 });
    await waitForPaintFlush(page, 2);

    await page.locator('[data-testid^="lims-registry-row-"]').first().click();
    await page.locator('[data-testid="lims-registry-preview"]').waitFor({ state: 'visible' });
    const selectedRow = page.locator('[data-testid^="lims-registry-row-"][aria-current="true"]');
    await expect(selectedRow).toHaveCount(1);
    await expect(selectedRow).toHaveClass(/bg-accent\/15/);
    await expect(selectedRow).not.toHaveClass(/hover:bg-bg-muted/);

    const geom = await page.evaluate(() => {
      const scroll = document.querySelector('[data-testid="lims-registry-scroll"]') as HTMLElement;
      const preview = document.querySelector(
        '[data-testid="lims-registry-preview"]'
      ) as HTMLElement;
      const cs = getComputedStyle(scroll);
      return {
        overflowX: cs.overflowX,
        scrollRight: scroll.getBoundingClientRect().right,
        scrollWidth: scroll.scrollWidth,
        clientWidth: scroll.clientWidth,
        previewLeft: preview.getBoundingClientRect().left,
      };
    });

    expect(
      geom.scrollWidth - geom.clientWidth,
      'with preview open + narrow window the table must overflow horizontally'
    ).toBeGreaterThan(20);

    expect(geom.overflowX, 'registry scroll container must clip its overflow').not.toBe('visible');

    expect(
      geom.scrollRight,
      `table right edge (${geom.scrollRight}) must not extend past the preview's left edge (${geom.previewLeft})`
    ).toBeLessThanOrEqual(geom.previewLeft + 2);
  });

  test('Strain schema exposes species fields and visible filters narrow the inventory', async ({
    page,
  }) => {
    await page.waitForFunction(
      () => {
        const w = window as unknown as { electronAPI?: { lims?: { registerEntity?: unknown } } };
        return Boolean(w.electronAPI?.lims?.registerEntity);
      },
      undefined,
      { timeout: 30000 }
    );
    await page.evaluate(async () => {
      const api = (
        window as unknown as {
          electronAPI: { lims: { registerEntity: (i: unknown) => Promise<unknown> } };
        }
      ).electronAPI.lims;
      const strain = (id: string, name: string, species: string, taxid: string) =>
        api.registerEntity({
          id,
          kind: 'strain',
          name,
          fields: { genotypeCanonical: 'wt', species, speciesTaxid: taxid },
          registrationStatus: 'registered',
        });
      await strain('org-mg1655', 'E. coli MG1655', 'Escherichia coli', '511145');
      await strain('org-w3110', 'E. coli W3110', 'Escherichia coli', '316407');
      await strain('org-n16961', 'V. cholerae N16961', 'Vibrio cholerae', '666');
      await api.registerEntity({
        id: 'org-oligo',
        kind: 'oligo',
        name: 'Species column oligo control',
        fields: {
          sequence: { mode: 'inline', bases: 'GTAAAACGACGGCCAGT', topology: 'linear', length: 17 },
        },
      });
    });

    await page.locator('[data-testid="lims-button"]').click();
    await page.locator('[data-testid="lims-panel"]').waitFor({ state: 'visible', timeout: 15000 });
    await page.locator('[data-testid="lims-registry-expand"]').click();
    await page
      .locator('[data-testid="lims-registry-table-header"]')
      .waitFor({ state: 'visible', timeout: 15000 });

    const header = page.getByTestId('lims-registry-table-header');
    await expect(header.getByText('Species (scientific name)', { exact: true })).toHaveCount(0);
    await expect(header.getByText('Organism', { exact: true })).toHaveCount(0);
    await expect(page.getByTestId('lims-registry-row-org-oligo')).toBeVisible();

    await page.getByTestId('lims-registry-filter-toggle-kind').click();
    await page.getByTestId('lims-registry-filter-option-kind-strain').check();
    await page.getByTestId('lims-registry-filter-toggle-kind').click();
    await expect(page.getByTestId('lims-registry-row-org-oligo')).toHaveCount(0);
    await expect(
      await registryDeclaredFieldCell(page, 'org-mg1655', 'Species (scientific name)')
    ).toHaveText('Escherichia coli');
    await expect(
      await registryDeclaredFieldCell(page, 'org-mg1655', 'Species NCBI taxid')
    ).toHaveText('511145');
    await expect(
      await registryDeclaredFieldCell(page, 'org-w3110', 'Species (scientific name)')
    ).toHaveText('Escherichia coli');
    await expect(
      await registryDeclaredFieldCell(page, 'org-n16961', 'Species (scientific name)')
    ).toHaveText('Vibrio cholerae');

    await page.getByTestId('lims-registry-filter-toggle-name').click();
    await page.getByTestId('lims-registry-filter-input-name').fill('E. coli');
    await expect(page.locator('[data-testid="lims-registry-row-org-mg1655"]')).toBeVisible();
    await expect(page.locator('[data-testid="lims-registry-row-org-w3110"]')).toBeVisible();
    await expect(page.locator('[data-testid="lims-registry-row-org-n16961"]')).toHaveCount(0);
  });

  test('Escape peels ONE registry layer per press — details → side view → hide', async ({
    page,
  }) => {
    await page.waitForFunction(
      () => {
        const w = window as unknown as { electronAPI?: { lims?: { registerEntity?: unknown } } };
        return Boolean(w.electronAPI?.lims?.registerEntity);
      },
      undefined,
      { timeout: 30000 }
    );
    await page.evaluate(async () => {
      const api = (
        window as unknown as {
          electronAPI: { lims: { registerEntity: (i: unknown) => Promise<unknown> } };
        }
      ).electronAPI.lims;
      for (let i = 0; i < 3; i++) {
        await api.registerEntity({
          kind: 'plasmid',
          name: `ESC${i}`,
          fields: {
            sequence: {
              mode: 'inline',
              bases: 'GTAAAACGACGGCCAGT',
              topology: 'linear',
              length: 17,
            },
          },
        });
      }
    });

    await page.locator('[data-testid="lims-button"]').click();
    const panel = page.locator('[data-testid="lims-panel"]');
    await panel.waitFor({ state: 'visible', timeout: 15000 });

    await page.locator('[data-testid="lims-registry-expand"]').click();
    await page
      .locator('[data-testid="lims-registry-scroll"]')
      .waitFor({ state: 'visible', timeout: 10000 });
    await page.locator('[data-testid^="lims-registry-row-"]').first().click();
    await expect(page.locator('[data-testid="lims-registry-preview"]')).toBeVisible();

    await page.keyboard.press('Escape');
    await expect(page.locator('[data-testid="lims-registry-preview"]')).toHaveCount(0);
    await expect(page.locator('[data-testid="lims-registry-scroll"]')).toBeVisible();
    await expect(panel).toBeVisible();

    await page.keyboard.press('Escape');
    await expect(page.locator('[data-testid="lims-registry-scroll"]')).toHaveCount(0);
    await expect(page.locator('[data-testid="lims-registry-compact"]')).toBeVisible();
    await expect(panel).toBeVisible();

    await page.keyboard.press('Escape');
    await expect(panel).toHaveCount(0);
  });
});
