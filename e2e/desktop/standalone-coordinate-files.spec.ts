import { ensureWorkspaceSelected, expect, test } from './base-fixtures';

test.describe('standalone coordinate files', () => {
  test('routes a tree double-click to one interactive structure tab, never raw text', async ({
    desktopPage,
  }) => {
    await ensureWorkspaceSelected(desktopPage);

    const file = desktopPage.locator(
      '[data-testid="file-tree-item"][data-entry-name="browser-structure.pdb"]'
    );
    await expect(file).toBeVisible({ timeout: 15_000 });
    const visibleName = file.locator('span[title="browser-structure.pdb"]:not(.sr-only)');
    await expect(visibleName).toHaveText('browser-structure');
    await expect(visibleName).not.toContainText('.pdb');
    await expect(file.locator('span.sr-only')).toHaveText('browser-structure.pdb');
    await expect(file.locator('span.sr-only')).toHaveAttribute('aria-hidden', 'true');
    await expect(file.locator('[data-file-type-icon="structure"]')).toBeVisible();

    await file.dblclick();

    const activeTab = desktopPage.locator('[role="tab"][aria-selected="true"]');
    await expect(activeTab).toHaveAttribute('data-tab-type', 'structure', { timeout: 15_000 });
    await expect(activeTab).toHaveAttribute('data-tab-label', 'browser-structure.pdb');
    await expect(desktopPage.getByTestId('structure-3d-panel')).toBeVisible({ timeout: 15_000 });
    await expect(desktopPage.getByText('Structure not found', { exact: false })).toHaveCount(0);
    await expect(desktopPage.locator('[data-testid="text-editor"], .cm-editor')).toHaveCount(0);

    const initialState = await desktopPage.evaluate(() => {
      const bridge = (
        window as unknown as {
          __test: {
            getCanvasStore: () => {
              panels: Record<
                string,
                {
                  tabs: Array<{
                    type: string;
                    entityId: string;
                    initialStructureAttrs?: {
                      structureArtifactRef?: { format?: string };
                      structureViewIdentity?: { bindingId?: string | null };
                    };
                  }>;
                }
              >;
            };
          };
        }
      ).__test;
      const tabs = Object.values(bridge.getCanvasStore().panels).flatMap((panel) => panel.tabs);
      return tabs.filter((tab) => tab.type === 'structure');
    });
    expect(initialState).toHaveLength(1);
    expect(initialState[0]?.initialStructureAttrs).toMatchObject({
      structureArtifactRef: { format: 'pdb' },
      structureViewIdentity: { bindingId: null },
    });

    await file.dblclick();
    await expect
      .poll(async () =>
        desktopPage.evaluate(() => {
          const store = (
            window as unknown as {
              __test: {
                getCanvasStore: () => {
                  panels: Record<string, { tabs: Array<{ type: string }> }>;
                };
              };
            }
          ).__test.getCanvasStore();
          return Object.values(store.panels)
            .flatMap((panel) => panel.tabs)
            .filter((tab) => tab.type === 'structure').length;
        })
      )
      .toBe(1);
  });
});
