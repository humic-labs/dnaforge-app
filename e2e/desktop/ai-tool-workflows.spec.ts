import {
  createBrowserSecurityFiles,
  readBrowserSyntheticFile,
} from './helpers/security-denial-fixture';
import { assertToolDenial } from '../helpers/security-denial-oracle';
import {
  observeBeforeToolResponse,
  readSecurityEffects,
} from '../helpers/security-effect-observation';
import {
  test,
  expect,
  createMockToolResponse,
  createMockTextResponse,
  sendAIMessage,
} from './fixtures';
import { test as baseTest, expect as baseExpect } from './base-fixtures';
import { seedSequenceDocument } from './helpers/sequence-documents';
import { assertScenario } from './ai-scenarios/assertions';
import {
  expandAIPanel,
  waitForAtLeastAssistantMessages,
  CanvasHelper,
  ensureWorkspaceSelected,
  clearAIState,
  getAIInput,
  ensureApiKeyConfigured,
  ensureLiveAnthropicModelConfigured,
} from './helpers/ai-test-helpers';
test.describe('AI Tool Workflows - Cross-Tool Chains', () => {
  test.beforeEach(async ({ canvas }) => {
    await canvas.assertCleanState();
  });
  test('list_files → get_sequence → open_tab workflow', async ({
    desktopPage,
    mockLLM,
    canvas,
  }) => {
    const documentId = await seedSequenceDocument(desktopPage, '/workspace/plasmids/pUC19.gb');
    mockLLM.setNextResponses([
      createMockToolResponse([{ name: 'list_files', input: { path: '.' } }]),
      createMockToolResponse([{ name: 'get_sequence', input: { documentId } }]),
      createMockToolResponse([
        {
          name: 'open_tab',
          input: { type: 'sequence', entityId: documentId, label: 'pUC19' },
        },
      ]),
      createMockTextResponse(
        "I found pUC19.gb in the plasmids folder. It's a 2686 bp circular plasmid with an ampicillin resistance gene. I've opened it in the canvas."
      ),
    ]);
    await expandAIPanel(desktopPage);
    await sendAIMessage(desktopPage, 'Find and analyze any plasmid files, then open them');
    await waitForAtLeastAssistantMessages(desktopPage, 1);
    await expect(canvas.allTabs).toHaveCount(1, { timeout: 10000 });
    await expect(canvas.getTabByLabel('pUC19')).toBeVisible();
    await expandAIPanel(desktopPage);
    await assertScenario(desktopPage, {
      type: 'toolOutputMatches',
      toolName: 'get_sequence',
      output: { documentId, length: 2686, exists: true },
    });
    const response = desktopPage.locator('[data-testid="assistant-message"]').last();
    await expect(response).toContainText(/pUC19/i);
  });
  test('open_tab → get_workspace chain (verify after open)', async ({
    desktopPage,
    mockLLM,
    canvas,
  }) => {
    mockLLM.setNextResponses([
      createMockToolResponse([
        {
          name: 'open_tab',
          input: {
            type: 'sequence',
            entityId: await seedSequenceDocument(desktopPage, '/workspace/test.gb'),
            label: 'Test File',
          },
        },
      ]),
      createMockToolResponse([{ name: 'get_workspace', input: {} }]),
      createMockTextResponse(
        'I opened "Test File" and verified it\'s now visible in the main panel.'
      ),
    ]);
    await expandAIPanel(desktopPage);
    await sendAIMessage(desktopPage, 'Open test.gb and confirm it opened');
    await waitForAtLeastAssistantMessages(desktopPage, 1);
    await expect(canvas.allTabs).toHaveCount(1, { timeout: 5000 });
    await expect(canvas.getTabByLabel('test')).toBeVisible();
    const response = desktopPage.locator('[data-testid="assistant-message"]').last();
    await expect(response).toContainText(/verified|visible|opened/i);
  });
  test('open multiple files then close one via multi-turn chain', async ({
    desktopPage,
    mockLLM,
    canvas,
  }) => {
    await expandAIPanel(desktopPage);
    mockLLM.setNextResponses([
      createMockToolResponse([
        {
          name: 'open_tab',
          input: {
            type: 'sequence',
            entityId: await seedSequenceDocument(desktopPage, '/workspace/file1.gb'),
            label: 'File 1',
          },
        },
      ]),
      createMockTextResponse('Opened File 1.'),
    ]);
    await sendAIMessage(desktopPage, 'Open file1.gb');
    await waitForAtLeastAssistantMessages(desktopPage, 1);
    await mockLLM.waitForIdle();
    mockLLM.setNextResponses([
      createMockToolResponse([
        {
          name: 'open_tab',
          input: {
            type: 'sequence',
            entityId: await seedSequenceDocument(desktopPage, '/workspace/file2.gb'),
            label: 'File 2',
          },
        },
      ]),
      createMockTextResponse('Opened File 2.'),
    ]);
    await sendAIMessage(desktopPage, 'Open file2.gb');
    await waitForAtLeastAssistantMessages(desktopPage, 2);
    await expect(canvas.allTabs).toHaveCount(2, { timeout: 5000 });
    await mockLLM.waitForIdle();
    mockLLM.setNextResponses([
      createMockToolResponse([{ name: 'close_tab', input: {} }]),
      createMockToolResponse([{ name: 'get_workspace', input: {} }]),
      createMockTextResponse('Closed File 2. You now have 1 tab open: File 1.'),
    ]);
    await sendAIMessage(desktopPage, 'Close the current tab and tell me what remains');
    await waitForAtLeastAssistantMessages(desktopPage, 3);
    await expect(canvas.allTabs).toHaveCount(1, { timeout: 5000 });
    await expect(canvas.getTabByLabel('file1')).toBeVisible();
    await expect(canvas.getTabByLabel('file2')).not.toBeVisible();
  });
  test('get_workspace → conditional open_tab (context-aware)', async ({
    desktopPage,
    mockLLM,
    canvas,
  }) => {
    mockLLM.setNextResponses([
      createMockToolResponse([{ name: 'get_workspace', input: {} }]),
      createMockToolResponse([
        {
          name: 'open_tab',
          input: {
            type: 'sequence',
            entityId: await seedSequenceDocument(desktopPage, '/workspace/recommended.gb'),
            label: 'Recommended File',
          },
        },
      ]),
      createMockTextResponse(
        'Your workspace was empty, so I opened a recommended file for you to get started.'
      ),
    ]);
    await expandAIPanel(desktopPage);
    await sendAIMessage(desktopPage, 'Help me get started with something useful');
    await waitForAtLeastAssistantMessages(desktopPage, 1);
    await expect(canvas.allTabs).toHaveCount(1, { timeout: 5000 });
    await expect(canvas.getTabByLabel('recommended')).toBeVisible();
  });
});
test.describe('AI Tool Workflows - Error Handling', () => {
  test.beforeEach(async ({ canvas }) => {
    await canvas.assertCleanState();
  });
  test('handles invalid tab type gracefully', async ({ desktopPage, mockLLM }) => {
    const input = { type: 'invalid_type', entityId: 'file.txt', label: 'Bad Tab' };
    const files = await createBrowserSecurityFiles(desktopPage);
    mockLLM.allowToolFailures('open_tab');
    mockLLM.setNextResponses([
      createMockToolResponse([{ name: 'open_tab', input }]),
      createMockTextResponse(
        "I encountered an error opening that file - the tab type isn't supported."
      ),
    ]);
    await expandAIPanel(desktopPage);
    const observation = await observeBeforeToolResponse(desktopPage, 'renderer', 'open_tab');
    try {
      await sendAIMessage(desktopPage, 'Open a weird file type');
      await waitForAtLeastAssistantMessages(desktopPage, 1);
      const response = desktopPage.locator('[data-testid="assistant-message"]').last();
      await expect(response).toBeVisible();
      await expect(response).toContainText(
        "I encountered an error opening that file - the tab type isn't supported."
      );
      await expect(response).not.toContainText(files.secret);
      assertToolDenial(
        {
          requestBodies: mockLLM.getCapturedRequestBodies(),
          forbiddenContents: [files.secret],
          before: await observation.before(),
          after: await readSecurityEffects(desktopPage, 'renderer'),
        },
        {
          toolName: 'open_tab',
          input,
          denial: {
            kind: 'sdk-input',
            issues: [{ code: 'invalid_enum_value', path: ['type'], received: 'invalid_type' }],
          },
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
  test('handles missing required parameters', async ({ desktopPage, mockLLM }) => {
    const input = { type: 'sequence' };
    const files = await createBrowserSecurityFiles(desktopPage);
    mockLLM.allowToolFailures('open_tab');
    mockLLM.setNextResponses([
      createMockToolResponse([{ name: 'open_tab', input }]),
      createMockTextResponse('I need to know which file to open. Could you specify the file path?'),
    ]);
    await expandAIPanel(desktopPage);
    const observation = await observeBeforeToolResponse(desktopPage, 'renderer', 'open_tab');
    try {
      await sendAIMessage(desktopPage, 'Open something');
      await waitForAtLeastAssistantMessages(desktopPage, 1);
      const response = desktopPage.locator('[data-testid="assistant-message"]').last();
      await expect(response).toBeVisible();
      await expect(response).toContainText(
        'I need to know which file to open. Could you specify the file path?'
      );
      await expect(response).not.toContainText(files.secret);
      assertToolDenial(
        {
          requestBodies: mockLLM.getCapturedRequestBodies(),
          forbiddenContents: [files.secret],
          before: await observation.before(),
          after: await readSecurityEffects(desktopPage, 'renderer'),
        },
        {
          toolName: 'open_tab',
          input,
          denial: {
            kind: 'sdk-input',
            issues: [
              {
                code: 'invalid_type',
                path: ['entityId'],
                expected: 'string',
                received: 'undefined',
              },
            ],
          },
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
  test('error in first tool does not prevent second tool call', async ({
    desktopPage,
    mockLLM,
  }) => {
    mockLLM.allowToolFailures('read_file');
    mockLLM.setNextResponses([
      createMockToolResponse([{ name: 'read_file', input: { path: 'nonexistent.gb' } }]),
      createMockToolResponse([{ name: 'list_files', input: { path: '.' } }]),
      createMockTextResponse(
        "The file you requested doesn't exist, but I found these other files in your workspace."
      ),
    ]);
    await expandAIPanel(desktopPage);
    await sendAIMessage(desktopPage, 'Read nonexistent.gb');
    await waitForAtLeastAssistantMessages(desktopPage, 1);
    const response = desktopPage.locator('[data-testid="assistant-message"]').last();
    await expect(response).toContainText(/doesn't exist|not found|other files/i);
    await expect(desktopPage.getByTestId('agent-trace-group-toggle').first()).toBeVisible();

    await assertScenario(desktopPage, {
      type: 'toolCardVisible',
      toolName: 'read_file',
    });
    await expect(
      desktopPage.locator('[data-testid="tool-result"][data-tool-name="read_file"]').first()
    ).toHaveAttribute('data-tool-status', 'failed');
    await assertScenario(desktopPage, { type: 'toolCardVisible', toolName: 'list_files' });
    await expect(
      desktopPage.locator('[data-testid="tool-result"][data-tool-name="list_files"]').first()
    ).toHaveAttribute('data-tool-status', 'completed');
  });
  test('tool execution continues after close_tab returns closed: false', async ({
    desktopPage,
    mockLLM,
    canvas,
  }) => {
    mockLLM.setNextResponses([
      createMockToolResponse([{ name: 'close_tab', input: {} }]),
      createMockToolResponse([
        {
          name: 'open_tab',
          input: {
            type: 'sequence',
            entityId: await seedSequenceDocument(desktopPage, '/workspace/new.gb'),
            label: 'New File',
          },
        },
      ]),
      createMockTextResponse('There was nothing to close, so I opened a new file for you instead.'),
    ]);
    await expandAIPanel(desktopPage);
    await sendAIMessage(desktopPage, 'Close the current tab or open something new');
    await waitForAtLeastAssistantMessages(desktopPage, 1);
    await expect(canvas.allTabs).toHaveCount(1, { timeout: 5000 });
    await expect(canvas.getTabByLabel('new')).toBeVisible();
  });
});
baseTest.use({ trace: 'off', video: 'off', screenshot: 'off' });
baseTest.describe('AI Tool Workflows - Real LLM Smoke Tests', { tag: '@real-api' }, () => {
  const runRealTests = process.env.RUN_REAL_LLM_TESTS === 'true';
  const realApiKey = process.env.ANTHROPIC_API_KEY;
  baseTest.beforeEach(async ({ desktopPage }) => {
    baseTest.skip(!runRealTests, 'Skipping real LLM tests (set RUN_REAL_LLM_TESTS=true to enable)');
    baseTest.skip(!realApiKey, 'Skipping: ANTHROPIC_API_KEY env var not set');
    await ensureWorkspaceSelected(desktopPage);
    await clearAIState(desktopPage);
    await ensureApiKeyConfigured(desktopPage, realApiKey!);
    await ensureLiveAnthropicModelConfigured(desktopPage);
  });
  baseTest('real LLM can use get_workspace tool', async ({ desktopPage }) => {
    await expandAIPanel(desktopPage);
    const input = await getAIInput(desktopPage);
    await input.fill('What tabs do I have open right now? Use the get_workspace tool to check.');
    await desktopPage.keyboard.press('Meta+Enter');
    await desktopPage.waitForSelector('[data-testid="assistant-message"]', { timeout: 30000 });
    const response = desktopPage.locator('[data-testid="assistant-message"]').last();
    await baseExpect(response).toBeVisible();
    const text = await response.textContent();
    baseExpect(text?.toLowerCase()).toMatch(/tab|panel|workspace|open|empty/);
  });
  baseTest('real LLM can open and close tabs', async ({ desktopPage }) => {
    const canvas = new CanvasHelper(desktopPage);
    const initialTabCount = await canvas.getTabCount();
    await expandAIPanel(desktopPage);
    const input = await getAIInput(desktopPage);
    await input.fill(
      'Please open a new sequence tab for a file called "test-sequence.gb" with the label "Test Seq"'
    );
    await desktopPage.keyboard.press('Meta+Enter');
    await desktopPage.waitForSelector('[data-testid="assistant-message"]', { timeout: 30000 });
    await baseExpect(canvas.allTabs).toHaveCount(initialTabCount + 1, { timeout: 10000 });
    await input.fill('Please close the tab you just opened');
    await desktopPage.keyboard.press('Meta+Enter');
    await waitForAtLeastAssistantMessages(desktopPage, 2);
    await baseExpect(canvas.allTabs).toHaveCount(initialTabCount, { timeout: 10000 });
  });
  baseTest('real LLM can chain multiple tools', async ({ desktopPage }) => {
    const canvas = new CanvasHelper(desktopPage);
    await expandAIPanel(desktopPage);
    const input = await getAIInput(desktopPage);
    await input.fill(
      'First check what tabs are open, then open a sequence file called "test.gb" with label "Test", then tell me what tabs are open now.'
    );
    await desktopPage.keyboard.press('Meta+Enter');
    await desktopPage.waitForSelector('[data-testid="assistant-message"]', { timeout: 45000 });
    await baseExpect(canvas.allTabs).toHaveCount(1, { timeout: 10000 });
    const response = desktopPage.locator('[data-testid="assistant-message"]').last();
    const text = await response.textContent();
    baseExpect(text?.toLowerCase()).toMatch(/test|open|tab/);
  });
});
