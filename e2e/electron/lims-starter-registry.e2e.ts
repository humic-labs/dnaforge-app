// @electron-lane linux
import { expect, test } from './electron-fixtures';
import { collectLimsRuntimeFailures } from './lims-shared';

test.describe('LIMS starter registry — organism/strain/genome graph', () => {
  test.slow();
  test('the "+" menu Starter-registry action seeds + visualizes the organism→strain→genome graph', async ({
    page,
  }) => {
    const failures = collectLimsRuntimeFailures(page);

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
    await page.locator('[data-testid="lims-dev-scenario-picker"]').selectOption('starter-registry');

    await expect
      .poll(
        () =>
          page.evaluate(() =>
            (
              window as unknown as {
                electronAPI: {
                  lims: { queryEntities: (i: Record<string, unknown>) => Promise<unknown[]> };
                };
              }
            ).electronAPI.lims
              .queryEntities({ kind: 'strain', limit: 50 })
              .then((r) => r.length)
          ),
        {
          timeout: 20000,
          message: 'clicking the Starter-registry menu item must seed strain entities',
        }
      )
      .toBeGreaterThanOrEqual(6);

    await page.locator('[data-testid="lims-registry-compact-search"]').fill('MG1655');
    await expect(
      page.locator('[data-testid="lims-registry-compact-row-starter-strain-ecoli-mg1655"]')
    ).toBeVisible({ timeout: 20000 });

    await page.locator('[data-testid="lims-registry-compact-search"]').fill('S288C');
    await page
      .locator('[data-testid="lims-registry-compact-row-starter-strain-scerevisiae-s288c"]')
      .click({ timeout: 20000 });
    const preview = page.locator('[data-testid="lims-registry-preview"]');
    await expect(preview).toBeVisible({ timeout: 20000 });
    await expect(
      page.locator('[data-testid="lims-registry-link-preview-starter-genome-scerevisiae-s288c"]')
    ).toBeVisible({ timeout: 20000 });
    await expect(
      page.locator('[data-testid="lims-registry-link-preview-starter-strain-scerevisiae-by4741"]')
    ).toBeVisible();
    await expect(preview).toContainText('has genome');
    await expect(preview).toContainText('derives from');
    await expect(preview).not.toContainText('strain of');

    await page.locator('[data-testid="lims-registry-collapse"]').click();
    await page.locator('[data-testid="lims-registry-compact-search"]').fill('chromosome IV');
    await page
      .locator('[data-testid="lims-registry-compact-open-starter-chr-scerevisiae-iv"]')
      .click({ timeout: 20000 });
    await expect(page.locator('[data-testid="sequence-loaded"]')).toBeVisible({ timeout: 90000 });
    const activeTab = await page.evaluate(() => {
      const store = (
        window as unknown as {
          __canvasStore: {
            getState: () => {
              focusedPanelId: string | null;
              panels: Record<
                string,
                { activeTabId: string; tabs: Array<{ id: string; type: string; entityId: string }> }
              >;
            };
          };
        }
      ).__canvasStore.getState();
      const panel = store.focusedPanelId ? store.panels[store.focusedPanelId] : null;
      const tab = panel?.tabs.find((t) => t.id === panel.activeTabId);
      return tab ? { type: tab.type, entityId: tab.entityId } : null;
    });
    expect(activeTab?.type).toBe('sequence');
    expect(
      activeTab?.entityId,
      'the chromosome opens under a stable catalog identity'
    ).toBeTruthy();

    expect(failures).toEqual([]);
  });

  test('opens a Benchling S288C chromosome from the registry with varied annotation colors', async ({
    page,
  }) => {
    const failures = collectLimsRuntimeFailures(page);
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
    await page.locator('[data-testid="lims-dev-scenario-picker"]').selectOption('starter-registry');

    await expect
      .poll(
        () =>
          page.evaluate(() =>
            (
              window as unknown as {
                electronAPI: { lims: { queryEntities: (i: unknown) => Promise<unknown[]> } };
              }
            ).electronAPI.lims
              .queryEntities({ kind: 'chromosome', limit: 50 })
              .then((rows) => rows.length)
          ),
        { timeout: 30000, message: 'starter seed must register the S288C chromosomes' }
      )
      .toBeGreaterThanOrEqual(16);

    await page.locator('[data-testid="lims-registry-compact-search"]').fill('chromosome I');
    await page
      .locator('[data-testid="lims-registry-compact-open-starter-chr-scerevisiae-i"]')
      .click({ timeout: 20000 });
    await expect(page.locator('[data-testid="sequence-loaded"]')).toBeVisible({ timeout: 90000 });

    const documentId = await page.evaluate(() => {
      const store = (
        window as unknown as {
          __canvasStore: {
            getState: () => {
              focusedPanelId: string | null;
              panels: Record<
                string,
                { activeTabId: string; tabs: Array<{ id: string; entityId: string }> }
              >;
            };
          };
        }
      ).__canvasStore.getState();
      const panel = store.focusedPanelId ? store.panels[store.focusedPanelId] : null;
      return panel?.tabs.find((t) => t.id === panel.activeTabId)?.entityId ?? null;
    });
    expect(documentId, 'an S288C chromosome I sequence tab is active').toBeTruthy();

    const report = await page.evaluate((activeDocumentId) => {
      const store = (
        window as unknown as {
          __test: { getSequenceStore: () => { getSequence: (documentId: string) => unknown } };
        }
      ).__test.getSequenceStore();
      const seq = store.getSequence(activeDocumentId) as {
        annotations: Array<{ type: string; color?: string }>;
      };
      const colors = new Set<string>();
      const types = new Set<string>();
      for (const a of seq.annotations) {
        if (a.color) colors.add(a.color);
        types.add(a.type);
      }
      return { count: seq.annotations.length, distinctColors: colors.size, types: [...types] };
    }, documentId as string);

    expect(report.count, 'chromosome annotations loaded').toBeGreaterThan(50);
    expect(
      report.distinctColors,
      `Benchling chromosome opened from the registry must color with variety — got ${report.distinctColors} colors (types: ${report.types.join(', ')})`
    ).toBeGreaterThanOrEqual(4);
    expect(report.types, 'CDS recovered from Benchling labels').toContain('CDS');
    expect(failures).toEqual([]);
  });
});
