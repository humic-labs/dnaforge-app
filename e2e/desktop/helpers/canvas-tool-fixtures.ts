import { test as base, expect, sendAIMessage } from '../fixtures';
import { extractToolTraffic } from '../../helpers/tool-failure-gate';
import { API_TIMEOUT, expandAIPanel } from './ai-test-helpers';
import { seedSequenceDocument } from './sequence-documents';

type CanvasTurn = (
  tool: 'open_tab' | 'close_tab' | 'get_workspace',
  prompt: string,
  input?: Record<string, unknown>,
  beforeTool?: () => Promise<void>
) => Promise<unknown>;

export const test = base.extend<{
  canvasTurn: CanvasTurn;
  openDocument: (name: string, split?: boolean) => Promise<void>;
}>({
  canvasTurn: async ({ desktopPage, canvas, mockLLM }, use) => {
    await canvas.assertCleanState();
    await expandAIPanel(desktopPage);
    let turn = 0;
    await use(async (tool, prompt, input = {}, beforeTool) => {
      const completed = `Completed turn ${++turn}.`;
      const priorCalls = new Set(
        extractToolTraffic(mockLLM.getCapturedRequestBodies()).calls.map(({ id }) => id)
      );
      mockLLM.setNextToolTurn(tool, input, completed);
      if (beforeTool) {
        await desktopPage.route(
          '**/v1/messages*',
          async (route) => {
            await beforeTool();
            await route.fallback();
          },
          { times: 1 }
        );
      }
      await sendAIMessage(desktopPage, prompt);
      await expect(desktopPage.getByTestId('assistant-message').last()).toContainText(completed, {
        timeout: API_TIMEOUT,
      });
      const { calls, results } = extractToolTraffic(mockLLM.getCapturedRequestBodies());
      const call = calls.find(({ id, name }) => name === tool && !priorCalls.has(id));
      expect(call, `provider received the current ${tool} call`).toBeDefined();
      const result = results.find(({ toolUseId }) => toolUseId === call!.id);
      expect(result).toMatchObject({ isError: false });
      const output: unknown = JSON.parse(result!.content);
      expect(output).toMatchObject({ ok: true });
      return output;
    });
  },
  openDocument: async ({ desktopPage, canvas, canvasTurn }, use) => {
    await use(async (name, split) => {
      const entityId = await seedSequenceDocument(desktopPage, `/workspace/${name}.gb`);
      const output = await canvasTurn('open_tab', `Open ${name}`, {
        type: 'sequence',
        entityId,
        label: name,
        ...(split && { split }),
      });
      const tab = canvas.getTabByLabel(name);
      await expect(tab).toBeVisible();
      expect(output).toMatchObject({ tabId: await tab.getAttribute('data-tab-id') });
    });
  },
});

export { expect };
