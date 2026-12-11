import { test, expect } from './scenario-fixtures';
import { encodeAgentActivityMessage } from '../../apps/desktop/src/features/ai/agent-activity-message';
import type { AppScenario } from '../../apps/desktop/src/test/scenarios/types';

const CONVERSATION_ID = 'e2e-2305-thread-copy';
const COMPLETE_PROMPT =
  'Explain every assembly junction in `vector.gb`, include the complete overlap rationale, and preserve this full prompt when the compact title cannot fit.';
const TEXT_ATTACHMENT_CONTENT = 'ATTACHED_TEXT_CONTENT_MUST_NOT_COPY';
const FILE_ONLY_CONTENT = 'ATTACHED_FILE_ONLY_CONTENT_MUST_NOT_COPY';
const BASE_TIME = Date.parse('2026-08-18T02:42:00.000Z');

function retainedWorkspaceEnvelope(): unknown {
  const semanticResult = {
    workspace: 'Alpha',
    files: ['vector.gb', 'insert.fa'],
  };
  return {
    content: [
      {
        type: 'text',
        text: JSON.stringify({
          jobId: 'job-internal-2305',
          ok: true,
          pool: 'cpu_fast',
          result: {
            audit_id: 'audit-internal-2305',
            ok: true,
            result: semanticResult,
          },
          status: 'completed',
          toolName: 'get_workspace',
        }),
      },
    ],
    _meta: {
      'com.dnaforge/job': {
        jobId: 'job-internal-2305',
        toolName: 'get_workspace',
        status: 'completed',
        pool: 'cpu_fast',
      },
    },
    structured_content: {
      audit_id: 'audit-internal-2305',
      ok: true,
      result: semanticResult,
    },
  };
}

function toolActivity(
  status: 'requested' | 'completed',
  sequence: number,
  fields: { input?: unknown; output?: unknown }
): string {
  return encodeAgentActivityMessage({
    transport: 'codex-sdk',
    sequence,
    receivedAt: `2026-08-18T02:30:0${sequence}.000Z`,
    providerEventType: status === 'requested' ? 'item.started' : 'item.completed',
    providerItemType: 'mcp_tool_call',
    providerItemId: 'provider-call-2305',
    display: {
      kind: 'tool',
      title: 'Inspect workspace',
      status,
      visibility: 'chat',
    },
    toolCalls: [
      {
        id: 'call-2305',
        name: 'get_workspace',
        mcpServer: 'dnaforge',
        status,
        ...fields,
      },
    ],
    raw: { privateDetail: 'RAW_PROVIDER_CANARY_2305' },
    versions: { sdkVersion: null, cliVersion: null },
  });
}

function threadScenario(): AppScenario {
  return {
    workspace: {
      folders: [{ path: '/workspace', name: 'workspace' }],
      selectedPath: '/workspace',
    },
    canvas: {
      tabs: [{ type: 'chat', entityId: CONVERSATION_ID, label: 'Chat' }],
      activeTabIndex: 0,
    },
    chat: {
      conversationId: CONVERSATION_ID,
      provider: 'openai',
      model: 'gpt-5.6',
      messages: [
        {
          id: 'e2e-2305-user-1',
          role: 'user',
          content: COMPLETE_PROMPT,
          createdAt: BASE_TIME,
        },
        {
          id: 'e2e-2305-thinking-1',
          role: 'assistant',
          content: 'I will inspect vector.gb and keep this **Markdown** visible.',
          createdAt: BASE_TIME + 10_000,
        },
        {
          id: 'e2e-2305-activity-requested',
          role: 'activity',
          content: toolActivity('requested', 1, {
            input: { designId: 'design-2305', authorization: 'CANARY_VALUE_7F3A' },
          }),
          createdAt: BASE_TIME + 20_000,
        },
        {
          id: 'e2e-2305-activity-completed',
          role: 'activity',
          content: toolActivity('completed', 2, {
            output: retainedWorkspaceEnvelope(),
          }),
          createdAt: BASE_TIME + 30_000,
        },
        {
          id: 'e2e-2305-tool-row',
          role: 'tool',
          toolName: 'get_workspace',
          toolCallId: 'call-2305',
          content: JSON.stringify({
            input: { designId: 'design-2305', authorization: 'CANARY_VALUE_7F3A' },
            output: retainedWorkspaceEnvelope(),
            isError: false,
          }),
          createdAt: BASE_TIME + 30_000,
        },
        {
          id: 'e2e-2305-assistant-1',
          role: 'assistant',
          content: 'The first inspection is complete.',
          createdAt: BASE_TIME + 40_000,
        },
        {
          id: 'e2e-2305-user-2',
          role: 'user',
          content: 'Now give me the final checklist in `report.md`.',
          createdAt: BASE_TIME + 60_000,
        },
        {
          id: 'e2e-2305-assistant-2',
          role: 'assistant',
          content: '- Validate both junctions\n- Sequence the final construct\n- Save report.md',
          createdAt: BASE_TIME + 120_000,
        },
        {
          id: 'e2e-2508-user-with-file',
          role: 'user',
          content: `Compare the final answer to the control.\n\nAttached files:\n--- File: private-notes.txt ---\n${TEXT_ATTACHMENT_CONTENT}`,
          createdAt: BASE_TIME + 180_000,
        },
        {
          id: 'e2e-2508-assistant-with-file',
          role: 'assistant',
          content: 'The comparison is complete.',
          createdAt: BASE_TIME + 240_000,
        },
        {
          id: 'e2e-2508-user-file-only',
          role: 'user',
          content: `Please analyze the following file:\n\n--- File: secret-sequence.gb ---\n${FILE_ONLY_CONTENT}`,
          createdAt: BASE_TIME + 300_000,
        },
        {
          id: 'e2e-2508-assistant-file-only',
          role: 'assistant',
          content: 'The attachment-only answer remains visible.',
          createdAt: BASE_TIME + 360_000,
        },
      ],
    },
  };
}

test.describe('/Ask AI thread export @evidence', () => {
  test.use({ timezoneId: 'America/Los_Angeles' });

  test('isolates hover targets and copies readable or detailed Markdown by gesture', async ({
    desktopPage,
    applyScenario,
    context,
  }) => {
    await context.grantPermissions(['clipboard-write', 'clipboard-read']);
    await applyScenario(threadScenario());

    const prompt = desktopPage.getByTestId('ai-active-conversation-prompt');
    const historyButton = desktopPage.getByTestId('ai-history-button');
    const historyPanel = desktopPage.getByTestId('ai-history-panel');

    await expect(prompt).toHaveAttribute('aria-expanded', 'false');
    await expect(prompt).toHaveText('New Chat');
    await prompt.hover();
    await expect(prompt).toHaveAttribute('aria-expanded', 'true');
    await expect(prompt).toHaveText(COMPLETE_PROMPT);
    await expect(historyPanel).toHaveCount(0);

    await prompt.focus();
    await expect(prompt).toHaveText(COMPLETE_PROMPT);
    await expect(historyPanel).toHaveCount(0);

    await historyButton.hover();
    await expect(historyPanel).toBeVisible();
    await historyPanel.hover();
    await expect(historyPanel).toBeVisible();
    await desktopPage.getByTestId('user-message').first().hover();
    await expect(historyPanel).toHaveCount(0);

    await historyButton.focus();
    await expect(historyPanel).toBeVisible();
    await desktopPage.getByTestId('ai-history-search').focus();
    await expect(historyPanel).toBeVisible();
    await desktopPage.getByTestId('ai-input').focus();
    await expect(historyPanel).toHaveCount(0);

    const copySurface = desktopPage.getByTestId('copy-thread-surface');
    const copyButton = copySurface.getByTestId('copy-thread-button');
    const messageViewport = desktopPage.getByTestId('chat-messages-scroll');
    await expect(copySurface).toHaveAttribute('data-layout', 'thread-toolbar');
    await expect(copyButton).toHaveAccessibleName('Copy transcript');
    await expect(copyButton).not.toContainText('Copy');

    const [surfaceBox, buttonBox, viewportBox] = await Promise.all([
      copySurface.boundingBox(),
      copyButton.boundingBox(),
      messageViewport.boundingBox(),
    ]);
    if (!surfaceBox || !buttonBox || !viewportBox) {
      throw new Error('Chat copy layout boxes are unavailable');
    }
    expect(buttonBox.y - surfaceBox.y).toBeGreaterThanOrEqual(8);
    expect(
      surfaceBox.x + surfaceBox.width - (buttonBox.x + buttonBox.width)
    ).toBeGreaterThanOrEqual(12);
    expect(surfaceBox.y + surfaceBox.height).toBeLessThanOrEqual(viewportBox.y + 1);

    await copyButton.hover();
    const copyTooltip = desktopPage.getByRole('tooltip');
    await expect(copyTooltip).toHaveText('Copy transcript Right-click to copy with metadata');
    await expect(copyTooltip).toHaveAttribute('data-tooltip-variant', 'info');
    await expect(copyTooltip).toHaveClass(/border-border-hover/);
    await expect(copyTooltip).toHaveClass(/bg-bg-subtle\/95/);
    const tooltipBox = await copyTooltip.boundingBox();
    const pageViewport = desktopPage.viewportSize();
    if (!tooltipBox || !pageViewport) throw new Error('Copy transcript tooltip has no layout box');
    expect(tooltipBox.x).toBeGreaterThanOrEqual(0);
    expect(tooltipBox.x + tooltipBox.width).toBeLessThanOrEqual(pageViewport.width);
    expect(tooltipBox.y + tooltipBox.height).toBeLessThanOrEqual(viewportBox.y + 1);

    await copyButton.click();
    await expect(desktopPage.getByTestId('copy-thread-surface').getByRole('status')).toHaveText(
      'Transcript copied!'
    );
    const readableMarkdown = await desktopPage.evaluate(() => navigator.clipboard.readText());

    expect(readableMarkdown).toContain(`# New Chat`);
    expect(readableMarkdown).toContain('## Prompt — 2026-08-17 19:42 PDT');
    expect(readableMarkdown).toContain('## Response — 2026-08-17 19:42 PDT');
    expect(readableMarkdown).toContain(COMPLETE_PROMPT);
    expect(readableMarkdown).toContain('The first inspection is complete.');
    expect(readableMarkdown).toContain('Now give me the final checklist in `report.md`.');
    expect(readableMarkdown).toContain(
      '- Validate both junctions\n- Sequence the final construct\n- Save report.md'
    );
    expect(readableMarkdown).toContain('Compare the final answer to the control.');
    expect(readableMarkdown).toContain('The comparison is complete.');
    expect(readableMarkdown).toContain('## Prompt — 2026-08-17 19:47 PDT\n\n_(empty message)_');
    expect(readableMarkdown).toContain('The attachment-only answer remains visible.');
    expect(readableMarkdown).not.toMatch(/### Thinking|### Tool:|### Entities and files/);
    expect(readableMarkdown).not.toMatch(
      /I will inspect vector\.gb|\*\*Arguments|"workspace": "Alpha"|private-notes\.txt|secret-sequence\.gb|ATTACHED_TEXT_CONTENT_MUST_NOT_COPY|ATTACHED_FILE_ONLY_CONTENT_MUST_NOT_COPY|Attached files:|Please analyze the following file:/
    );

    await copyButton.click({ button: 'right' });
    await expect(desktopPage.getByTestId('copy-thread-surface').getByRole('status')).toHaveText(
      'Transcript with metadata copied!'
    );
    await expect(desktopPage.getByRole('menu')).toHaveCount(0);
    const detailedMarkdown = await desktopPage.evaluate(() => navigator.clipboard.readText());

    expect(detailedMarkdown).toContain(
      '### Thinking\n\nI will inspect vector.gb and keep this **Markdown** visible.'
    );
    expect(detailedMarkdown.match(/^### Tool: get_workspace$/gm)).toHaveLength(1);
    expect(detailedMarkdown).toContain(
      '**Arguments:** designId=design-2305, authorization="[redacted]"'
    );
    expect(detailedMarkdown).not.toContain('"designId": "design-2305"');
    expect(detailedMarkdown).toContain('"workspace": "Alpha"');
    expect(detailedMarkdown.match(/"workspace": "Alpha"/g)).toHaveLength(1);
    expect(detailedMarkdown).toContain('### Entities and files\n\n- vector.gb');
    expect(detailedMarkdown).toContain('### Entities and files\n\n- report.md');
    expect(detailedMarkdown).toContain('private-notes.txt');
    expect(detailedMarkdown).toContain(TEXT_ATTACHMENT_CONTENT);
    expect(detailedMarkdown).toContain('secret-sequence.gb');
    expect(detailedMarkdown).toContain(FILE_ONLY_CONTENT);
    expect(detailedMarkdown.indexOf('### Thinking')).toBeLessThan(
      detailedMarkdown.indexOf('### Tool')
    );
    expect(detailedMarkdown.indexOf('### Tool')).toBeLessThan(
      detailedMarkdown.indexOf('The first inspection is complete.')
    );
    expect(detailedMarkdown).not.toMatch(
      /Conversation ID|Exported:|App version|Workspace:|Surface:|Provider:|Model:|Call ID|MCP server|\*\*Status:\*\*/
    );
    expect(detailedMarkdown).not.toContain('RAW_PROVIDER_CANARY_2305');
    expect(detailedMarkdown).not.toContain('CANARY_VALUE_7F3A');
    expect(detailedMarkdown).not.toMatch(
      /structured_content|job-internal-2305|audit-internal-2305|cpu_fast|com\.dnaforge\/job/
    );
    expect(detailedMarkdown).not.toContain('"_meta":');
    expect(detailedMarkdown).not.toContain('"status": "completed"');
    expect(detailedMarkdown).not.toContain('"toolName": "get_workspace"');
  });

  test('keeps Copy transcript in normal flow at the minimum scoped inline-chat size', async ({
    desktopPage,
    applyScenario,
    context,
  }) => {
    await context.grantPermissions(['clipboard-write', 'clipboard-read']);
    await applyScenario(threadScenario());

    await desktopPage.evaluate(
      ({ conversationId, workspacePath }) => {
        (
          window as unknown as {
            __chatStore: {
              getState: () => {
                setAskAiInlineChat: (value: {
                  conversationId: string;
                  workspacePath: string;
                }) => void;
              };
            };
          }
        ).__chatStore
          .getState()
          .setAskAiInlineChat({ conversationId, workspacePath });
      },
      { conversationId: CONVERSATION_ID, workspacePath: '/workspace' }
    );

    const inline = desktopPage.getByTestId('ask-ai-inline-chat');
    const resizeHandle = inline.getByTestId('ask-ai-inline-resize');
    const copySurface = inline.getByTestId('copy-thread-surface');
    const messageViewport = inline.getByTestId('chat-messages-scroll');

    await expect(inline).toBeVisible();
    await expect(copySurface).toHaveAttribute('data-layout', 'thread-toolbar');
    await expect(copySurface.getByTestId('copy-thread-button')).toHaveAccessibleName(
      'Copy transcript'
    );
    await expect(copySurface.getByTestId('copy-thread-button')).not.toContainText('Copy');

    const handleBox = await resizeHandle.boundingBox();
    if (!handleBox) throw new Error('Inline-chat resize handle has no layout box');
    await desktopPage.mouse.move(
      handleBox.x + handleBox.width / 2,
      handleBox.y + handleBox.height / 2
    );
    await desktopPage.mouse.down();
    await desktopPage.mouse.move(handleBox.x - 600, handleBox.y - 600, { steps: 8 });
    await desktopPage.mouse.up();

    await expect
      .poll(async () => {
        const box = await inline.boundingBox();
        return box
          ? { width: Math.round(box.width), height: Math.round(box.height) }
          : { width: 0, height: 0 };
      })
      .toEqual({ width: 720, height: 420 });

    const [inlineBox, surfaceBox, viewportBox] = await Promise.all([
      inline.boundingBox(),
      copySurface.boundingBox(),
      messageViewport.boundingBox(),
    ]);
    if (!inlineBox || !surfaceBox || !viewportBox) {
      throw new Error('Minimum-size inline-chat layout boxes are unavailable');
    }

    expect(surfaceBox.x).toBeGreaterThanOrEqual(inlineBox.x);
    expect(surfaceBox.x + surfaceBox.width).toBeLessThanOrEqual(inlineBox.x + inlineBox.width + 1);
    expect(surfaceBox.y + surfaceBox.height).toBeLessThanOrEqual(viewportBox.y + 1);

    await copySurface.getByTestId('copy-thread-button').click();
    await expect(copySurface.getByRole('status')).toHaveText('Transcript copied!');
    const markdown = await desktopPage.evaluate(() => navigator.clipboard.readText());
    expect(markdown).toContain(COMPLETE_PROMPT);
    expect(markdown).toContain('## Response — 2026-08-17 19:44 PDT');

    await desktopPage.evaluate(() => {
      Object.defineProperty(navigator, 'clipboard', {
        configurable: true,
        value: undefined,
      });
    });
    await copySurface.getByTestId('copy-thread-button').click();
    const copyError = copySurface.getByRole('alert');
    await expect(copyError).toHaveText(
      'Could not copy. Check clipboard permission, then try again.'
    );
    const [errorBox, failedViewportBox] = await Promise.all([
      copyError.boundingBox(),
      messageViewport.boundingBox(),
    ]);
    if (!errorBox || !failedViewportBox) {
      throw new Error('Failed-copy layout boxes are unavailable');
    }
    expect(errorBox.y + errorBox.height).toBeLessThanOrEqual(failedViewportBox.y + 1);
  });
});
