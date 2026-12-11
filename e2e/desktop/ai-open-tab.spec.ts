import type { AppDevTestWindow } from '../../apps/desktop/src/test/app-dev-bridge';
import { test, expect, sendAIMessage, sendAIMessageAndWait } from './fixtures';
import { expandAIPanel, waitForAtLeastAssistantMessages } from './helpers/ai-test-helpers';
import { seedSequenceDocument } from './helpers/sequence-documents';

test.describe('AI Canvas Tools - open_tab', () => {
  test.beforeEach(async ({ canvas }) => {
    await canvas.assertCleanState();
  });

  test('AI can open a sequence file in canvas', async ({ desktopPage, mockLLM, canvas }) => {
    const documentId = await seedSequenceDocument(desktopPage, '/workspace/test/plasmid.gb');
    mockLLM.setNextToolTurn(
      'open_tab',
      {
        type: 'sequence',
        entityId: documentId,
        label: 'Test Plasmid',
      },
      'I opened the plasmid file for you.'
    );

    await expandAIPanel(desktopPage);
    await sendAIMessageAndWait(desktopPage, 'Open the plasmid file', 1);

    await expect(canvas.allTabs).toHaveCount(1, { timeout: 5000 });
    await expect(canvas.getTabByLabel('plasmid')).toBeVisible();
  });

  test('AI can open file in split panel with vertical direction', async ({
    desktopPage,
    mockLLM,
    canvas,
  }) => {
    const firstId = await seedSequenceDocument(desktopPage, '/workspace/first.gb');
    const secondId = await seedSequenceDocument(desktopPage, '/workspace/second.gb');
    mockLLM.setNextToolTurn(
      'open_tab',
      { type: 'sequence', entityId: firstId, label: 'First File' },
      'Opened first file.'
    );

    await expandAIPanel(desktopPage);
    await sendAIMessageAndWait(desktopPage, 'Open first file', 1);
    await expect(canvas.allTabs).toHaveCount(1, { timeout: 5000 });
    await mockLLM.waitForIdle();

    const initialPanelCount = await canvas.getPanelCount();

    mockLLM.setNextToolTurn(
      'open_tab',
      { type: 'sequence', entityId: secondId, label: 'Second File', split: true },
      'Opened second file in a split panel.'
    );

    await sendAIMessageAndWait(desktopPage, 'Open second file in a split', 2);

    await expect(canvas.panels).toHaveCount(initialPanelCount, { timeout: 5000 });

    await expect(canvas.getTabByLabel('first')).toBeVisible();
    await expect(canvas.getTabByLabel('second')).toBeVisible();
  });

  test('AI can open page type tab', async ({ desktopPage, mockLLM, canvas }) => {
    mockLLM.setNextToolTurn(
      'open_tab',
      { type: 'page', entityId: 'notes/readme.md', label: 'README' },
      'Opened README page.'
    );

    await expandAIPanel(desktopPage);
    await sendAIMessageAndWait(desktopPage, 'Open readme', 1);

    await expect(canvas.allTabs).toHaveCount(1, { timeout: 5000 });
    await expect(canvas.getTabByLabel('README')).toBeVisible();
  });

  test('AI can open file type tab', async ({ desktopPage, mockLLM, canvas }) => {
    mockLLM.setNextToolTurn(
      'open_tab',
      { type: 'file', entityId: 'data/results.csv', label: 'Results CSV' },
      'Opened results file.'
    );

    await expandAIPanel(desktopPage);
    await sendAIMessageAndWait(desktopPage, 'Open results file', 1);

    await expect(canvas.allTabs).toHaveCount(1, { timeout: 5000 });
    await expect(canvas.getTabByLabel('Results CSV')).toBeVisible();
  });

  test('AI can open design type tab', async ({ desktopPage, mockLLM, canvas }) => {
    mockLLM.setNextToolTurn(
      'open_tab',
      { type: 'design', entityId: 'designs/assembly1', label: 'Assembly Design' },
      'Opened assembly design.'
    );

    await expandAIPanel(desktopPage);
    await sendAIMessageAndWait(desktopPage, 'Open assembly design', 1);

    await expect(canvas.allTabs).toHaveCount(1, { timeout: 5000 });
    await expect(canvas.getTabByLabel('Assembly Design')).toBeVisible();
  });

  test('AI can open structure type tab', async ({ desktopPage, mockLLM, canvas }) => {
    mockLLM.setNextToolTurn(
      'open_tab',
      { type: 'structure', entityId: 'browser-structure.pdb', label: 'Protein Structure' },
      'Opened protein structure.'
    );

    await expandAIPanel(desktopPage);
    await sendAIMessageAndWait(desktopPage, 'Open protein structure', 1);

    await expect(canvas.allTabs).toHaveCount(1, { timeout: 5000 });
    await expect(canvas.getTabByLabel('Protein Structure')).toBeVisible();
  });

  test('AI reuses existing tab when opening same file', async ({
    desktopPage,
    mockLLM,
    canvas,
  }) => {
    const documentId = await seedSequenceDocument(desktopPage, '/workspace/plasmid.gb');
    mockLLM.setNextToolTurn(
      'open_tab',
      { type: 'sequence', entityId: documentId, label: 'Plasmid' },
      'Opened plasmid.'
    );

    await expandAIPanel(desktopPage);
    await sendAIMessageAndWait(desktopPage, 'Open plasmid', 1);
    await expect(canvas.allTabs).toHaveCount(1, { timeout: 5000 });

    mockLLM.setNextToolTurn(
      'open_tab',
      { type: 'sequence', entityId: documentId, label: 'Plasmid' },
      'Focused on the existing plasmid tab.'
    );

    await sendAIMessageAndWait(desktopPage, 'Open plasmid again', 2);

    await expect(canvas.allTabs).toHaveCount(1, { timeout: 5000 });
  });

  test('AI can open multiple tabs sequentially', async ({ desktopPage, mockLLM, canvas }) => {
    const documentsToOpen: string[] = [];
    for (let i = 1; i <= 4; i++) {
      documentsToOpen.push(await seedSequenceDocument(desktopPage, `/workspace/file${i}.gb`));
    }

    await expandAIPanel(desktopPage);

    for (let i = 0; i < documentsToOpen.length; i++) {
      if (i > 0) await mockLLM.waitForIdle();
      mockLLM.setNextToolTurn(
        'open_tab',
        { type: 'sequence', entityId: documentsToOpen[i], label: `File ${i + 1}` },
        `Opened file ${i + 1}.`
      );

      await sendAIMessage(desktopPage, `Open file ${i + 1}`);
      await waitForAtLeastAssistantMessages(desktopPage, i + 1);
    }

    await expect(canvas.allTabs).toHaveCount(4, { timeout: 5000 });
  });

  test('split=true falls back to focused panel when no panel focused', async ({
    desktopPage,
    mockLLM,
    canvas,
  }) => {
    const documentId = await seedSequenceDocument(desktopPage, '/workspace/fallback.gb');
    await desktopPage.evaluate(() => {
      const canvasStore = (window as unknown as AppDevTestWindow).__canvasStore;
      if (canvasStore) {
        canvasStore.setState({ focusedPanelId: null });
      }
    });

    mockLLM.setNextToolTurn(
      'open_tab',
      { type: 'sequence', entityId: documentId, label: 'Fallback Tab', split: true },
      'Opened tab (fallback to focused panel).'
    );

    await expandAIPanel(desktopPage);
    await sendAIMessageAndWait(desktopPage, 'Open with split', 1);

    await expect(canvas.allTabs).toHaveCount(1, { timeout: 5000 });
    await expect(canvas.getTabByLabel('fallback')).toBeVisible();
  });
});
