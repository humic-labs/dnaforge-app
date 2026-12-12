import {
  test,
  sendAIMessage,
  waitForAtLeastAssistantMessages,
  expandAIPanel,
  approvePendingToolMutation,
} from './fixtures';
import { createChatScenarios } from './ai-scenarios';
import { expectNoChatError } from './ai-scenarios/assertions';
import { seedSequenceDocument } from './helpers/sequence-documents';

test.describe('AI Scenario Replay', { tag: '@scenario' }, () => {
  test.beforeEach(async ({ canvas }) => {
    await canvas.assertCleanState();
  });

  for (const definition of createChatScenarios('discovery-only')) {
    test(definition.name, async ({ desktopPage, mockLLM }) => {
      const documentId = await seedSequenceDocument(
        desktopPage,
        '/mock/test/workspace/plasmids/pUC19.gb'
      );
      const scenario = createChatScenarios(documentId).find(
        (item) => item.name === definition.name
      )!;
      if (scenario.turns.length > 1) {
        test.setTimeout(60_000);
      }
      await expandAIPanel(desktopPage);

      for (let i = 0; i < scenario.turns.length; i++) {
        const turn = scenario.turns[i];

        mockLLM.setNextResponses(turn.mockResponses);

        const input = desktopPage.locator('[data-testid="ai-input"]');
        const isEditable = await input.isEditable({ timeout: 250 }).catch(() => false);
        if (!isEditable) {
          await expandAIPanel(desktopPage);
        }

        await sendAIMessage(desktopPage, turn.userMessage);

        if (turn.approveMutation) {
          await approvePendingToolMutation(desktopPage, turn.approveMutation);
        }

        await mockLLM.waitForIdle();

        if (!turn.skipExpandAfterTurn) {
          await expandAIPanel(desktopPage);
          await waitForAtLeastAssistantMessages(desktopPage, i + 1);
        }
      }

      await expandAIPanel(desktopPage);

      await expectNoChatError(desktopPage);
      await scenario.verify?.(desktopPage);

      await desktopPage.screenshot({
        path: `test-results/scenario-${scenario.name}.png`,
        fullPage: true,
      });
    });
  }
});
