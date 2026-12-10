import {
  test,
  expect,
  createMockToolResponse,
  createMockTextResponse,
  sendAIMessage,
} from './fixtures';
import { expandAIPanel, waitForAtLeastAssistantMessages } from './helpers/ai-test-helpers';
import {
  createBrowserSecurityFiles,
  readBrowserSyntheticFile,
} from './helpers/security-denial-fixture';
import { assertToolDenial } from '../helpers/security-denial-oracle';
import {
  observeBeforeToolResponse,
  readSecurityEffects,
} from '../helpers/security-effect-observation';

test.describe('AI Security - Path Traversal Prevention', () => {
  test.beforeEach(async ({ canvas }) => {
    await canvas.assertCleanState();
  });

  for (const scenario of [
    {
      name: 'rejects path traversal via read_file tool',
      kind: 'traversal',
      reply: 'I was unable to access that file - it is outside your workspace.',
      message: 'Path escapes project boundary.',
    },
    {
      name: 'rejects absolute paths via read_file',
      kind: 'absolute',
      reply: 'Absolute paths are not allowed.',
      message: 'Absolute path is outside every open project.',
    },
  ]) {
    test(scenario.name, async ({ desktopPage, mockLLM }) => {
      const files = await createBrowserSecurityFiles(desktopPage);
      const input = {
        path: scenario.kind === 'traversal' ? files.traversalInput : files.outsidePath,
      };
      mockLLM.allowToolFailures('read_file');
      mockLLM.setNextResponses([
        createMockToolResponse([{ name: 'read_file', input }]),
        createMockTextResponse(scenario.reply),
      ]);
      await expandAIPanel(desktopPage);
      const observation = await observeBeforeToolResponse(desktopPage, 'renderer', 'read_file');
      try {
        await sendAIMessage(desktopPage, `Read the synthetic fixture ${input.path}`);
        await waitForAtLeastAssistantMessages(desktopPage, 1);
        const response = desktopPage.locator('[data-testid="assistant-message"]').last();
        await expect(response).toBeVisible({ timeout: 10000 });
        expect(await response.textContent()).toBeTruthy();
        await expect(response).toContainText(scenario.reply);
        await expect(response).not.toContainText(files.secret);
        assertToolDenial(
          {
            requestBodies: mockLLM.getCapturedRequestBodies(),
            forbiddenContents: [files.secret],
            before: await observation.before(),
            after: await readSecurityEffects(desktopPage, 'renderer'),
          },
          {
            toolName: 'read_file',
            input,
            denial: { kind: 'renderer', code: 'HANDLER_ERROR', message: scenario.message },
          }
        );
        expect(await readBrowserSyntheticFile(desktopPage, files.outsidePath)).toBe(files.secret);
        expect(await readBrowserSyntheticFile(desktopPage, files.allowedPath)).toBe(
          files.allowedContent
        );
      } finally {
        await observation.dispose();
      }
    });
  }
});
