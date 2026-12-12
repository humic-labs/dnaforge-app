import type { AppDevTestWindow } from '../../apps/desktop/src/test/app-dev-bridge';
import { test, expect } from './helpers/canvas-tool-fixtures';
import { seedSequenceDocument } from './helpers/sequence-documents';

test.describe('AI Canvas Tools - open_tab', () => {
  test('AI can open a sequence file in canvas', async ({ openDocument, canvas }) => {
    await openDocument('plasmid');
    await expect(canvas.getTabsByType('sequence')).toHaveCount(1);
  });

  test('legacy split requests reuse the content pane beside chat', async ({
    openDocument,
    canvas,
  }) => {
    await openDocument('first');
    const initialPanelCount = await canvas.getPanelCount();
    await openDocument('second', true);
    await expect(canvas.panels).toHaveCount(initialPanelCount);
    const contentPane = canvas.panels.filter({ has: canvas.getTabByLabel('first') });
    await expect(contentPane.locator('[data-tab-label="second"]')).toBeVisible();
    await expect(canvas.allTabs).toHaveCount(2);
  });

  for (const input of [
    { type: 'page', entityId: 'notes/readme.md', label: 'README' },
    { type: 'file', entityId: 'data/results.csv', label: 'Results CSV' },
    { type: 'design', entityId: 'designs/assembly1', label: 'Assembly Design' },
    { type: 'structure', entityId: 'browser-structure.pdb', label: 'Protein Structure' },
  ]) {
    test(`AI can open ${input.type} type tab`, async ({ canvasTurn, canvas }) => {
      const result = await canvasTurn('open_tab', `Open ${input.label}`, input);
      await expect(canvas.allTabs).toHaveCount(1);
      const rendered = canvas.getTabByLabel(input.label);
      await expect(rendered).toBeVisible();
      expect(result).toMatchObject({ tabId: await rendered.getAttribute('data-tab-id') });
    });
  }

  test('AI reuses existing tab when opening same file', async ({
    desktopPage,
    canvasTurn,
    canvas,
  }) => {
    const entityId = await seedSequenceDocument(desktopPage, '/workspace/plasmid.gb');
    const input = { type: 'sequence', entityId, label: 'Plasmid' };
    const first = await canvasTurn('open_tab', 'Open plasmid', input);
    const tab = canvas.getTabByLabel('plasmid');
    await expect(tab).toBeVisible();
    const tabId = await tab.getAttribute('data-tab-id');
    expect(first).toMatchObject({ tabId });
    expect(await canvasTurn('open_tab', 'Open plasmid again', input)).toMatchObject({ tabId });
    await expect(canvas.allTabs).toHaveCount(1);
  });

  test('AI can open multiple tabs sequentially', async ({ openDocument, canvas }) => {
    for (const name of ['file1', 'file2', 'file3', 'file4']) await openDocument(name);
    await expect(canvas.allTabs).toHaveCount(4);
  });

  test('split=true falls back to focused panel when no panel focused', async ({
    desktopPage,
    canvasTurn,
    canvas,
  }) => {
    const entityId = await seedSequenceDocument(desktopPage, '/workspace/fallback.gb');
    const result = await canvasTurn(
      'open_tab',
      'Open with split',
      {
        type: 'sequence',
        entityId,
        label: 'Fallback Tab',
        split: true,
      },
      async () => {
        await desktopPage.evaluate(() => {
          (window as unknown as AppDevTestWindow).__canvasStore!.setState({ focusedPanelId: null });
        });
      }
    );
    await expect(canvas.allTabs).toHaveCount(1);
    const tab = canvas.getTabByLabel('fallback');
    await expect(tab).toBeVisible();
    expect(result).toMatchObject({ tabId: await tab.getAttribute('data-tab-id') });
  });
});
