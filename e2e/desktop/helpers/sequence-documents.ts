import type { Page } from '@playwright/test';
import type { Tab } from '../../../apps/desktop/src/features/canvas/types';
import { PUC19_GENBANK } from './sequence-fixtures';

export async function readSingleSequenceDocumentId(page: Page): Promise<string> {
  return page.evaluate(() => {
    const tabs = Object.values(window.__test!.getCanvasStore().panels)
      .flatMap((panel) => panel.tabs)
      .filter((tab) => tab.type === 'sequence');
    if (tabs.length !== 1 || !tabs[0].sequenceDocument) {
      throw new Error('Expected exactly one registered sequence fixture');
    }
    return tabs[0].entityId;
  });
}

export async function seedSequenceDocument(page: Page, sourcePath: string): Promise<string> {
  return page.evaluate(
    async ({ sourcePath, content }) => {
      const bridge = window as unknown as {
        __E2E_INJECTED_FILES?: Record<string, string>;
        __workspaceStore: {
          getState(): { folders: { path: string; pinned?: boolean }[] };
        };
        __e2eTestUtils: { openFile(path: string): Promise<string | null> };
        __canvasStore: {
          getState(): {
            panels: Record<string, { tabs: Tab[] }>;
            focusedPanelId: string | null;
            closeTab(panelId: string, tabId: string): void;
            focusPanel(panelId: string): void;
          };
        };
      };
      const folders = bridge.__workspaceStore.getState().folders.filter((folder) => !folder.pinned);
      const ownsPath = () =>
        folders.some(
          (folder) => sourcePath === folder.path || sourcePath.startsWith(`${folder.path}/`)
        );
      if (!ownsPath() && sourcePath.startsWith('/workspace/') && folders.length === 1) {
        sourcePath = `${folders[0].path.replace(/\/$/u, '')}${sourcePath.slice('/workspace'.length)}`;
      }
      if (!ownsPath()) throw new Error('Sequence fixture requires an unambiguous mounted project.');
      bridge.__E2E_INJECTED_FILES = {
        ...bridge.__E2E_INJECTED_FILES,
        [sourcePath]: content,
      };
      const focusedPanelId = bridge.__canvasStore.getState().focusedPanelId;
      const tabId = await bridge.__e2eTestUtils.openFile(sourcePath);
      if (!tabId) throw new Error(`Could not register sequence fixture: ${sourcePath}`);
      const state = bridge.__canvasStore.getState();
      for (const [panelId, panel] of Object.entries(state.panels)) {
        const tab = panel.tabs.find((candidate) => candidate.id === tabId);
        if (!tab) continue;
        if (tab.type !== 'sequence' || !tab.sequenceDocument) {
          throw new Error('Sequence fixture did not acquire a document reference');
        }
        state.closeTab(panelId, tabId);
        if (focusedPanelId) state.focusPanel(focusedPanelId);
        return tab.entityId;
      }
      throw new Error('Sequence fixture tab was not found');
    },
    { sourcePath, content: PUC19_GENBANK }
  );
}
