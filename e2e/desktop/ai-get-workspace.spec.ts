import { test, expect } from './helpers/canvas-tool-fixtures';

const scenarios = [
  { name: 'AI can describe empty workspace', documents: [] },
  { name: 'AI can describe workspace with one tab', documents: ['plasmid'] },
  {
    name: 'AI can describe workspace with multiple tabs in one panel',
    documents: ['one', 'two', 'three'],
  },
  { name: 'AI can describe multi-panel workspace', documents: ['left', 'right'], split: true },
  {
    name: 'get_workspace returns correct activeTabId',
    documents: ['first', 'second'],
    select: 'first',
  },
  {
    name: 'get_workspace shows correct focusedPanelId',
    documents: ['main', 'other'],
    split: true,
    select: 'other',
  },
  { name: 'get_workspace includes tab type information', documents: ['sequence'], page: true },
];

test.describe('AI Canvas Tools - get_workspace', () => {
  for (const scenario of scenarios) {
    test(scenario.name, async ({ desktopPage, canvas, openDocument, canvasTurn }) => {
      for (const name of scenario.documents) await openDocument(name);
      if (scenario.page) {
        await canvasTurn('open_tab', 'Open my notes', {
          type: 'page',
          entityId: 'notes.md',
          label: 'My Notes',
        });
        await expect(canvas.getTabByLabel('My Notes')).toHaveAttribute('data-tab-type', 'page');
      }
      if (scenario.split) {
        await canvas.getTabByLabel(scenario.documents[1]).click({ button: 'right' });
        await desktopPage.getByText('Split Right', { exact: true }).click();
      }
      await expect(canvas.allTabs).toHaveCount(
        scenario.documents.length + Number(Boolean(scenario.page))
      );
      if (scenario.documents.length > 1) {
        const documentPanes = canvas.panels.filter({
          has: desktopPage.locator('[data-tab-type="sequence"]'),
        });
        await expect(documentPanes).toHaveCount(scenario.split ? 2 : 1);
      }

      const output = await canvasTurn(
        'get_workspace',
        'Describe the open tabs and focused pane.',
        {},
        scenario.select
          ? async () => {
              await canvas.getTabByLabel(scenario.select!).click();
            }
          : undefined
      );
      const panels = await canvas.panels.evaluateAll((elements) =>
        elements.map((panel) => {
          const tabs = [...panel.querySelectorAll<HTMLElement>('[role="tab"][data-tab-id]')];
          return {
            id: panel.getAttribute('data-testid')!.slice('panel-'.length),
            focused: panel.getAttribute('data-panel-focused') === 'true',
            activeTabId:
              tabs.find((tab) => tab.getAttribute('aria-selected') === 'true')?.dataset.tabId ??
              null,
            tabs: tabs.map(({ dataset }) => ({
              id: dataset.tabId,
              label: dataset.tabLabel,
              type: dataset.tabType,
            })),
          };
        })
      );
      const focused = panels.find((panel) => panel.focused);
      expect(focused).toBeDefined();
      if (scenario.select) {
        const selected = await canvas.getTabByLabel(scenario.select).getAttribute('data-tab-id');
        expect(focused!.activeTabId).toBe(selected);
      }
      const expectedPanes = panels.map(({ id, activeTabId, tabs }) =>
        expect.objectContaining({
          id,
          activeTabId,
          tabs: tabs.map((tab) => expect.objectContaining(tab)),
        })
      );
      expect(output).toMatchObject({
        focusedPanelId: focused!.id,
        panels: expect.arrayContaining(expectedPanes),
      });
      expect(output).toHaveProperty('panels.length', panels.length);
    });
  }
});
