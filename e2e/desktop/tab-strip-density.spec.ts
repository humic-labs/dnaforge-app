import type { RendererTestWindow } from '../../apps/desktop/src/test/renderer-test-bridge';
import { test, expect, applyScenarioInPage } from './scenario-fixtures';
import { PUC19, PUC19_GENBANK, withSequenceFile } from './helpers/sequence-fixtures';
import { withSequenceTab } from '../../apps/desktop/src/test/scenarios/canvas';
import type { AppScenario } from '../../apps/desktop/src/test/scenarios/types';

const FLOOR_PX = 56;

const SYNTHETIC_PREFIX = 'fixture:sequence:tab-density:';

async function openTabs(page: import('@playwright/test').Page, count: number): Promise<void> {
  let scenario: AppScenario = {
    workspace: { folders: [{ path: '/workspace/tab-density', name: 'Tab density' }] },
    canvas: { tabs: [], activeTabIndex: count - 1 },
  };
  for (let i = 0; i < count; i++) {
    const documentId = `${SYNTHETIC_PREFIX}${i}`;
    const sourcePath = `/workspace/tab-density/seq-${i}.gb`;
    scenario = withSequenceFile(
      withSequenceTab(scenario, {
        documentId,
        sourcePath,
        label: `a-rather-long-sequence-name-${i}.gb`,
      }),
      {
        documentId,
        sourcePath,

        sequence: { ...PUC19, id: documentId, name: `a-rather-long-sequence-name-${i}` },
        fileContent: PUC19_GENBANK,
      }
    );
  }
  await applyScenarioInPage(page, scenario);
  await expect(page.locator('[data-tab-label^="a-rather-long-sequence-name-"]')).toHaveCount(count);
}

function readStrip(page: import('@playwright/test').Page) {
  return page.evaluate(() => {
    const strip = document.querySelector('[data-tab-bar]')?.firstElementChild as HTMLElement | null;
    if (!strip) return null;
    const tabs = [...strip.querySelectorAll<HTMLElement>('[data-tab-label]')];
    const widths = tabs.map((t) => t.getBoundingClientRect().width);
    const visible = (el: Element | null) =>
      Boolean(el) && getComputedStyle(el as Element).display !== 'none';
    return {
      count: tabs.length,
      minWidth: widths.length ? Math.min(...widths) : 0,
      maxWidth: widths.length ? Math.max(...widths) : 0,
      scrolls: strip.scrollWidth > strip.clientWidth + 1,
      labelsShown: tabs.filter((t) => visible(t.querySelector('[data-testid^="tab-label-"]')))
        .length,
      iconsShown: tabs.filter((t) => visible(t.querySelector('.tab-icon'))).length,

      narrowestLabelWidth: Math.min(
        ...tabs.map((t) => {
          const l = t.querySelector<HTMLElement>('[data-testid^="tab-label-"]');
          return l ? l.getBoundingClientRect().width : 0;
        })
      ),
      activeHasClose: tabs.some((t) => visible(t.querySelector('.tab-trailing-pinned'))),

      tabsWithCloseInDom: tabs.filter((t) => {
        const c = t.querySelector<HTMLElement>('.tab-trailing');
        return (
          Boolean(c) &&
          getComputedStyle(c!).display !== 'none' &&
          c!.getBoundingClientRect().width > 0
        );
      }).length,
      ellipsisModes: [
        ...new Set(
          tabs.map((t) => {
            const l = t.querySelector('[data-testid^="tab-label-"]');
            return l ? getComputedStyle(l).textOverflow : 'missing';
          })
        ),
      ],
      maskModes: [
        ...new Set(
          tabs.map((t) => {
            const l = t.querySelector('[data-testid^="tab-label-"]');
            if (!l) return 'missing';
            const style = getComputedStyle(l);
            return style.maskImage || style.webkitMaskImage;
          })
        ),
      ],
      renderedEllipses: tabs.filter((t) =>
        (t.querySelector('[data-testid^="tab-label-"]')?.textContent ?? '').includes('…')
      ).length,
      activeLabelWidth: (() => {
        const active = tabs.find((t) => t.querySelector('.tab-trailing-pinned'));
        const l = active?.querySelector<HTMLElement>('[data-testid^="tab-label-"]');
        return l ? l.getBoundingClientRect().width : 0;
      })(),
    };
  });
}

test.describe('tab strip density', () => {
  test.afterEach(async ({ desktopPage }) => {
    await desktopPage.evaluate((prefix) => {
      const canvas = (window as unknown as RendererTestWindow).__test?.getCanvasStore?.() as {
        panels: unknown;
        closeTab: (panelId: string, tabId: string) => void;
      };
      const raw = canvas.panels as Record<string, unknown> | unknown[];
      const panels = (Array.isArray(raw) ? raw : Object.values(raw ?? {})) as Array<{
        id: string;
        tabs?: Array<{ id: string; entityId?: string }>;
      }>;
      for (const panel of panels) {
        for (const tab of [...(panel.tabs ?? [])]) {
          if (String(tab.entityId ?? '').startsWith(prefix)) canvas.closeTab(panel.id, tab.id);
        }
      }
    }, SYNTHETIC_PREFIX);
  });
  test('a few tabs stay wide and fully labelled', async ({ desktopPage }) => {
    await openTabs(desktopPage, 4);
    const s = await readStrip(desktopPage);
    expect(s).not.toBeNull();
    expect(s!.labelsShown).toBe(s!.count);
    expect(s!.minWidth).toBeGreaterThan(FLOOR_PX);
  });

  test('🟥 no tab is ever squeezed below the floor, however many are open', async ({
    desktopPage,
  }) => {
    await openTabs(desktopPage, 45);
    const s = await readStrip(desktopPage);
    expect(s!.count).toBeGreaterThanOrEqual(40);
    expect(s!.minWidth).toBeGreaterThanOrEqual(FLOOR_PX - 1);
  });

  test('past the floor the strip SCROLLS instead of shrinking further', async ({ desktopPage }) => {
    await openTabs(desktopPage, 45);
    const s = await readStrip(desktopPage);
    expect(s!.scrolls).toBe(true);
  });

  test('🟥 the NAME survives at every density — the icon is what gives way', async ({
    desktopPage,
  }) => {
    await openTabs(desktopPage, 45);
    const s = await readStrip(desktopPage);
    expect(s!.labelsShown).toBe(s!.count);
    expect(s!.iconsShown).toBe(0);
  });

  test('a few characters of the name are still readable at maximum density', async ({
    desktopPage,
  }) => {
    await openTabs(desktopPage, 45);
    const s = await readStrip(desktopPage);
    expect(s!.narrowestLabelWidth).toBeGreaterThan(24);
  });

  test('the ACTIVE tab keeps a readable name, not just a close button', async ({ desktopPage }) => {
    await openTabs(desktopPage, 45);
    const s = await readStrip(desktopPage);
    expect(s!.activeLabelWidth).toBeGreaterThan(40);
  });

  test('the icon is still there when there is room for it', async ({ desktopPage }) => {
    await openTabs(desktopPage, 4);
    const s = await readStrip(desktopPage);
    expect(s!.iconsShown).toBe(s!.count);
  });

  test('🟥 EVERY tab keeps a close control, at every density', async ({ desktopPage }) => {
    await openTabs(desktopPage, 45);
    const s = await readStrip(desktopPage);
    expect(s!.tabsWithCloseInDom).toBe(s!.count);
    expect(s!.activeHasClose).toBe(true);
  });

  test('hovering a crowded tab reveals its close button', async ({ desktopPage }) => {
    await openTabs(desktopPage, 45);
    const opacity = await desktopPage.evaluate(() => {
      const strip = document.querySelector('[data-tab-bar]')?.firstElementChild as HTMLElement;
      const sr = strip.getBoundingClientRect();

      const t = [...strip.querySelectorAll<HTMLElement>('[data-tab-label]')].find((x) => {
        const r = x.getBoundingClientRect();
        return !x.querySelector('.tab-trailing-pinned') && r.left >= sr.left && r.right <= sr.right;
      });
      if (!t) return null;
      const before = getComputedStyle(t.querySelector('.tab-trailing')!).opacity;
      return { before, hasTab: true, id: t.getAttribute('data-testid') };
    });
    expect(opacity?.before).toBe('0');

    const testId = opacity!.id!;
    await desktopPage.hover(`[data-testid="${testId}"]`);
    await expect(desktopPage.locator(`[data-testid="${testId}"] .tab-trailing`)).toHaveCSS(
      'opacity',
      '1'
    );

    const beforeCount = (await readStrip(desktopPage))!.count;
    await desktopPage.locator(`[data-testid="${testId}"] .tab-trailing button`).click();
    await expect(desktopPage.locator(`[data-testid="${testId}"]`)).toHaveCount(0);
    expect((await readStrip(desktopPage))!.count).toBe(beforeCount - 1);
  });

  test('🟥 no ellipsis, ever — the name fades instead', async ({ desktopPage }) => {
    await openTabs(desktopPage, 45);
    const s = await readStrip(desktopPage);
    expect(s!.ellipsisModes).toEqual(['clip']);
    expect(s!.renderedEllipses).toBe(0);
    expect(s!.maskModes).toHaveLength(1);
    expect(s!.maskModes[0]).toContain('linear-gradient');
    expect(s!.maskModes[0]).not.toBe('none');
  });

  test('selecting an off-screen tab brings it into view', async ({ desktopPage }) => {
    await openTabs(desktopPage, 45);
    const broughtIntoView = await desktopPage.evaluate(() => {
      const strip = document.querySelector('[data-tab-bar]')?.firstElementChild as HTMLElement;
      strip.scrollLeft = strip.scrollWidth;
      const first = strip.querySelector<HTMLElement>('[data-tab-label]')!;
      const id = first.getAttribute('data-testid')!.replace(/^tab-/, '');
      const canvas = (window as unknown as RendererTestWindow).__test?.getCanvasStore?.() as {
        setActiveTab: (panelId: string, tabId: string) => void;
      };
      canvas.setActiveTab('main', id);
      return new Promise<boolean>((resolve) => {
        setTimeout(() => {
          const box = first.getBoundingClientRect();
          const stripBox = strip.getBoundingClientRect();
          resolve(box.left >= stripBox.left - 1 && box.right <= stripBox.right + 1);
        }, 400);
      });
    });
    expect(broughtIntoView).toBe(true);
  });
});
