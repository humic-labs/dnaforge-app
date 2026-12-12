import { test as base, expect } from './base-fixtures';
import { setupAITest, setupMockLLM, CanvasHelper, type MockLLM } from './helpers/ai-test-helpers';
import { checkToolFailures } from '../helpers/tool-failure-gate';
import {
  readToolFailureRecords,
  recordToolRequestBody,
  resetToolFailureRecords,
} from '../helpers/tool-failure-records';

type AITestFixtures = {
  toolFailureGate: void;

  aiSetup: void;

  mockLLM: MockLLM;

  canvas: CanvasHelper;
};

export const test = base.extend<AITestFixtures>({
  toolFailureGate: [
    async ({ desktopPage }, use, testInfo) => {
      resetToolFailureRecords();
      desktopPage.on('request', (request) => {
        const url = new URL(request.url());
        if (url.hostname !== 'api.anthropic.com' || !url.pathname.endsWith('/v1/messages')) return;
        const body = request.postData();
        recordToolRequestBody(body ?? '');
      });

      await use();

      if (testInfo.status !== testInfo.expectedStatus) return;

      const { requestBodies, allowed } = readToolFailureRecords();
      if (requestBodies.length === 0) return;

      const message = checkToolFailures({ requestBodies, allowed, level: 'L2' });
      if (message) throw new Error(message);
    },
    { auto: true },
  ],

  aiSetup: [
    async ({ desktopPage }, use) => {
      await setupAITest(desktopPage);
      await use();
    },
    { auto: true },
  ],

  mockLLM: async ({ desktopPage }, use) => {
    const mock = await setupMockLLM(desktopPage);
    await use(mock);
    const unscripted = mock.takeUnscriptedRequests();
    if (unscripted.length > 0) {
      throw new Error(
        `The app sent ${unscripted.length} Anthropic request(s) this test did not script:\n` +
          unscripted.map((request) => `  ${request}`).join('\n') +
          '\nScript a reply for each one with mockLLM.setNextResponses().'
      );
    }
  },

  canvas: async ({ desktopPage }, use) => {
    await use(new CanvasHelper(desktopPage));
  },
});

export { expect };

export { allowToolFailures } from '../helpers/tool-failure-records';

export {
  sendAIMessage,
  sendAIMessageAndWait,
  getAIInput,
  expandAIPanel,
  approvePendingToolMutation,
  createMockToolResponse,
  createMockTextResponse,
  createMockChunkedTextResponse,
  waitForAssistantMessages,
  waitForAtLeastAssistantMessages,
  ensureHistorySidebarOpen,
  FAST_TIMEOUT,
  NORMAL_TIMEOUT,
  API_TIMEOUT,
  MOCK_STREAMING_DELAY_MS,
  assertSequenceTabLoaded,
  seedReference,
  getReferencesFromDB,
  KNOWN_UUIDS,
} from './helpers/ai-test-helpers';
