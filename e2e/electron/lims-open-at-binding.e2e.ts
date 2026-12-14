// @electron-lane linux
import { expect, test } from './electron-fixtures';

type Hero = {
  heroId: string;
  name: string;
  bindingStart: number;
  bindingEnd: number;
  targetId: string;
  targetName: string;
};

test.describe('LIMS open-plasmid-at-binding-site', () => {
  test('clicking a hero oligo’s linked target opens it scrolled to the binding site (genome-scale)', async ({
    page,
  }) => {
    test.skip(
      true,
      'known issue: product gap — E2E-6140. Registry Open does nothing for a record whose sequence is a loose file outside every open project; same as the 0.10.0 base.'
    );
    test.setTimeout(180_000);
    const failures: string[] = [];
    const scrollEvents: Array<{ event: string; detail: unknown }> = [];
    page.on('pageerror', (error) => failures.push(`pageerror: ${error.message}`));
    page.on('console', (message) => {
      const event = message.text();
      if (
        /\[SequenceViewer\] (scrollToBiologicalPosition|Found line, scrolling|Restoring scroll via coordinator|SCROLL RESET TO 0!)/.test(
          event
        )
      ) {
        void message
          .args()
          .at(-1)
          ?.jsonValue()
          .then((detail) => {
            scrollEvents.push({ event: event.split(':')[0], detail });
            if (scrollEvents.length > 50) scrollEvents.shift();
          })
          .catch(() => undefined);
      }
      if (
        message.type() === 'error' &&
        /LIMS|registry|No handler|IPC|openSequenceFile|seedMockDemo|sequence/i.test(message.text())
      ) {
        failures.push(`console:${message.type()}: ${message.text()}`);
      }
    });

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
    await expect(page.locator('[data-testid="lims-panel"]')).toBeVisible();
    const scenarioPicker = page.locator('[data-testid="lims-dev-scenario-picker"]');
    await scenarioPicker.selectOption('mock-primer-demo');
    await expect(page.getByText(/^Replaced the registry with the mock primer demo:/)).toBeVisible();
    await expect(scenarioPicker).toBeEnabled({ timeout: 30000 });

    const heroIds = await (async () => {
      let ids: string[] = [];
      await expect
        .poll(
          async () => {
            ids = await page.evaluate(() =>
              (
                window as unknown as {
                  electronAPI: {
                    lims: {
                      queryEntities: (i: Record<string, unknown>) => Promise<Array<{ id: string }>>;
                    };
                  };
                }
              ).electronAPI.lims
                .queryEntities({ kind: 'oligo', nameLike: 'chrIV', limit: 10 })
                .then((rows) => rows.map((r) => r.id))
            );
            return ids.length;
          },
          {
            timeout: 20000,
            message: 'clicking the mock-primer-demo menu item must seed the chr-IV hero oligos',
          }
        )
        .toBeGreaterThanOrEqual(1);
      return ids;
    })();

    const target = await page.evaluate(
      async ({ heroIds }) => {
        let best: Hero | null = null;
        for (const heroId of heroIds) {
          const preview = await (
            window as unknown as {
              electronAPI: {
                lims: {
                  getRegistryPreview: (i: { entityId: string }) => Promise<{
                    entity: { name: string };
                    outgoingLinks: Array<{
                      entity: { id: string; name: string };
                      link: { type: string; payload: Record<string, unknown> };
                    }>;
                  }>;
                };
              };
            }
          ).electronAPI.lims.getRegistryPreview({ entityId: heroId });
          const link = preview.outgoingLinks.find((entry) => entry.link.type === 'amplifies');
          const payload = link?.link.payload ?? {};
          const bindingStart = payload.bindingStart;
          const bindingEnd = payload.bindingEnd;
          if (
            link &&
            typeof bindingStart === 'number' &&
            typeof bindingEnd === 'number' &&
            (!best || bindingStart > best.bindingStart)
          ) {
            best = {
              heroId,
              name: preview.entity.name,
              bindingStart,
              bindingEnd,
              targetId: link.entity.id,
              targetName: link.entity.name,
            };
          }
        }
        return best;
      },
      { heroIds }
    );
    expect(target, 'a hero oligo must carry target binding coordinates').toBeTruthy();
    const hero = target as Hero;
    expect(hero.targetName).toContain('chromosome IV');
    expect(hero.bindingStart).toBeGreaterThan(100_000);

    await page.locator('[data-testid="lims-registry-compact-search"]').fill(hero.name);
    await page
      .locator(`[data-testid="lims-registry-compact-row-${hero.heroId}"]`)
      .click({ timeout: 20000 });

    await expect(page.getByTestId('lims-registry-overlay')).toHaveCSS('right', '0px');
    const openLink = page.locator(`[data-testid="lims-registry-link-open-${hero.targetId}"]`);
    await expect(openLink).toBeVisible({ timeout: 45000 });
    await openLink.click();

    await expect(page.locator('[data-testid="sequence-loaded"]')).toBeVisible({ timeout: 60000 });
    const activeTab = await page.evaluate(() => {
      const store = (
        window as unknown as {
          __canvasStore: {
            getState: () => {
              focusedPanelId: string | null;
              panels: Record<
                string,
                {
                  activeTabId: string;
                  tabs: Array<{ id: string; type: string; label: string; entityId: string }>;
                }
              >;
            };
          };
        }
      ).__canvasStore.getState();
      const panel = store.focusedPanelId ? store.panels[store.focusedPanelId] : null;
      const tab = panel?.tabs.find((t) => t.id === panel.activeTabId);
      return tab ? { type: tab.type, label: tab.label, entityId: tab.entityId } : null;
    });
    expect(activeTab).toMatchObject({ type: 'sequence', label: hero.targetName });
    expect(activeTab?.entityId).toBe(hero.targetId);

    try {
      await expect
        .poll(
          () =>
            page.evaluate(
              () =>
                (
                  window as unknown as {
                    __test?: { workspaceViewer?: { getLastViewportCenterBp: () => number | null } };
                  }
                ).__test?.workspaceViewer?.getLastViewportCenterBp() ?? null
            ),
          {
            timeout: 60000,
            message: `viewer must scroll to the binding site (~${hero.bindingStart}-${hero.bindingEnd}), not the default view`,
          }
        )
        .toBeGreaterThanOrEqual(hero.bindingStart - 250);
    } catch (error) {
      const state = await page.evaluate(() => {
        const container = document.querySelector<HTMLElement>(
          '[data-testid="sequence-scroll-container"]'
        );
        const viewer = (
          window as unknown as {
            __test?: {
              workspaceViewer?: {
                getLastViewportCenterBp: () => number | null;
                getLastViewportRange: () => unknown;
                getSequenceLength: () => number;
                getLastSequenceNavigation: () => unknown;
              };
            };
          }
        ).__test?.workspaceViewer;
        return {
          scrollTop: container?.scrollTop,
          scrollHeight: container?.scrollHeight,
          clientHeight: container?.clientHeight,
          center: viewer?.getLastViewportCenterBp(),
          range: viewer?.getLastViewportRange(),
          sequenceLength: viewer?.getSequenceLength(),
          navigation: viewer?.getLastSequenceNavigation(),
        };
      });
      throw new Error(
        `${String(error)}; viewer state: ${JSON.stringify(state)}; scroll events: ${JSON.stringify(scrollEvents.slice(-20))}`
      );
    }
    const center = await page.evaluate(() =>
      (
        window as unknown as {
          __test: { workspaceViewer: { getLastViewportCenterBp: () => number | null } };
        }
      ).__test.workspaceViewer.getLastViewportCenterBp()
    );
    expect(center, 'viewport center must land within the binding region').toBeLessThanOrEqual(
      hero.bindingEnd + 250
    );

    expect(failures).toEqual([]);
  });
});
