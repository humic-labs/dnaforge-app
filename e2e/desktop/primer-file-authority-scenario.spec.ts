import { test, expect } from './base-fixtures';
import type { DesktopTestWindow } from '../helpers/desktop-test-window';

test.describe('primer file authority DevPanel scenario', () => {
  test('@evidence loads the pUC19 proof workspace through the visible DevPanel entry', async ({
    desktopPage,
  }) => {
    await desktopPage.getByTestId('dev-scenarios-button').click();

    const preset = desktopPage.getByTestId('devpanel-primer-file-authority');
    await expect(preset).toBeVisible();
    await expect(preset).toContainText('primerFileAuthorityWorkspace');
    await expect(preset).toContainText('fresh Git workspace');
    await preset.click();
    await desktopPage.keyboard.press('Escape');

    await expect(desktopPage.getByTestId('sequence-viewer-container')).toBeVisible({
      timeout: 10_000,
    });
    await expect(desktopPage.getByTestId('toolbar-primers')).toBeVisible();

    const state = await desktopPage.evaluate(() => {
      const workspace = (window as unknown as DesktopTestWindow).__workspaceStore.getState();
      const canvas = (window as unknown as DesktopTestWindow).__canvasStore.getState();
      const tabs = Object.values(canvas.panels as Record<string, { tabs: any[] }>).flatMap(
        (panel) => panel.tabs
      );
      return {
        folders: workspace.folders.map((folder: { path: string }) => folder.path),
        selectedPath: workspace.selectedPath,
        documentIds: tabs.map((tab: { entityId: string }) => tab.entityId),
      };
    });

    expect(state.folders).toEqual(
      expect.arrayContaining(['/mock/test/workspace/primer-file-authority'])
    );
    expect(state.selectedPath).toBe('/mock/test/workspace/primer-file-authority/pUC19.gb');
    expect(state.documentIds).toEqual(['fixture:sequence:primer-file-authority-puc19']);
  });
});
