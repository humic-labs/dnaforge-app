import { expect, test } from './scenario-fixtures';

test('@evidence structured agent questions stay inline and remain answerable', async ({
  desktopPage,
  applyScenario,
}) => {
  const conversationId = 'structured-question-browser';
  await applyScenario({
    canvas: {
      tabs: [{ type: 'chat', entityId: conversationId, label: 'Agent question' }],
      activeTabIndex: 0,
    },
    chat: {
      conversationId,
      provider: 'openai',
      model: 'gpt-5-codex',
      isLoading: true,
      messages: [
        {
          id: 'structured-question-user',
          role: 'user',
          content: 'Ask for the remaining assembly choices.',
          createdAt: 1,
        },
      ],
    },
    agentUserInput: {
      requestId: 'structured-question-request',
      conversationId,
      provider: 'codex-sdk',
      questions: [
        {
          id: 'method',
          header: 'Assembly',
          prompt: 'Which assembly method should I use?',
          options: [
            { id: 'gibson', label: 'Gibson', description: 'Join overlapping fragments.' },
            {
              id: 'golden-gate',
              label: 'Golden Gate',
              description: 'Use Type IIS restriction assembly.',
            },
          ],
          multiSelect: false,
          allowFreeText: false,
          defaultOptionIds: ['gibson'],
        },
        {
          id: 'checks',
          header: 'Validation',
          prompt: 'Which checks should I include?',
          options: [
            { id: 'sequence', label: 'Sequence', description: 'Check the final bases.' },
            { id: 'topology', label: 'Topology', description: 'Check circularity.' },
          ],
          multiSelect: true,
          allowFreeText: false,
        },
        {
          id: 'notes',
          header: 'Notes',
          prompt: 'Add constraints',
          options: [],
          multiSelect: false,
          allowFreeText: true,
        },
      ],
    },
  });

  const card = desktopPage.getByRole('region', { name: 'Agent question' });
  await expect(card).toBeVisible();
  await expect(card.getByRole('radio', { name: /Gibson/u })).toBeChecked();
  await card.getByRole('checkbox', { name: /Sequence/u }).check();
  await card.getByRole('checkbox', { name: /Topology/u }).check();
  await card.getByRole('textbox', { name: 'Add constraints' }).fill('Avoid internal BsaI sites.');
  await expect(desktopPage.getByRole('alertdialog')).toHaveCount(0);
  await expect(desktopPage.getByTestId('ai-input')).toBeEditable();
  await card.getByTestId('agent-question-submit').click();
  await expect(card).toHaveCount(0);
});

test('@evidence agent confirmation stays inside chat and does not block the composer', async ({
  desktopPage,
  applyScenario,
}) => {
  const conversationId = 'inline-confirm-browser';
  await applyScenario({
    canvas: {
      tabs: [{ type: 'chat', entityId: conversationId, label: 'Inline approval' }],
      activeTabIndex: 0,
    },
    chat: {
      conversationId,
      messages: [
        {
          id: 'inline-confirm-user',
          role: 'user',
          content: 'Remove generated build output.',
          createdAt: 1,
        },
      ],
    },
    agentConfirmation: {
      requestId: 'inline-confirm-request',
      conversationId,
      toolName: 'Bash',
      operation: 'Run shell command',
      resolvedPath: '/workspace',
      command: 'rm -rf build',
      risk: 'destructive',
      riskSummary: 'This command can delete files or directories.',
    },
  });

  const chatScroll = desktopPage.getByTestId('chat-messages-scroll');
  const approval = desktopPage.getByTestId('agent-confirm-inline');
  await expect(approval).toBeVisible();
  await expect(chatScroll).toContainText('rm -rf build');
  await expect(desktopPage.getByRole('alertdialog')).toHaveCount(0);
  await expect(desktopPage.getByTestId('destructive-confirm-dialog')).toHaveCount(0);
  expect(await approval.evaluate((element) => getComputedStyle(element).position)).not.toBe(
    'fixed'
  );

  const composer = desktopPage.getByTestId('ai-input');
  await expect(composer).toBeEnabled();
  await composer.fill('The chat remains usable while approval is pending.');
  await expect(composer).toHaveValue('The chat remains usable while approval is pending.');

  await desktopPage.getByTestId('agent-confirm-deny').click();
  await expect(approval).toHaveCount(0);
});

test('@evidence a pending approval stays in its own chat after a conversation switch', async ({
  desktopPage,
  applyScenario,
}) => {
  const visibleConversationId = 'conversation-after-retarget';
  await applyScenario({
    canvas: {
      tabs: [{ type: 'chat', entityId: visibleConversationId, label: 'Current chat' }],
      activeTabIndex: 0,
    },
    chat: {
      conversationId: visibleConversationId,
      messages: [
        {
          id: 'retargeted-chat-message',
          role: 'user',
          content: 'This is the newly selected conversation.',
          createdAt: 1,
        },
      ],
    },
    agentConfirmation: {
      requestId: 'approval-from-previous-conversation',
      conversationId: 'conversation-before-retarget',
      toolName: 'Bash',
      operation: 'Run shell command',
      resolvedPath: '/workspace',
      command: 'rm -rf build',
      risk: 'destructive',
      riskSummary: 'This command can delete files or directories.',
    },
  });

  await expect(desktopPage.getByTestId('agent-confirm-inline')).toHaveCount(0);
  await expect(desktopPage.getByTestId('ai-history-waiting-dot')).toBeVisible();
  await expect(
    desktopPage.getByText('Agent request denied because its chat was closed.')
  ).toHaveCount(0);
  await expect(desktopPage.getByTestId('ai-input')).toBeEditable();
});

test('@evidence pending approval survives switching away from its still-open chat', async ({
  desktopPage,
  applyScenario,
}) => {
  const conversationId = 'approval-survives-tab-focus';
  await applyScenario({
    canvas: {
      tabs: [
        { type: 'chat', entityId: conversationId, label: 'Approval chat' },
        { type: 'file', entityId: '/workspace/notes.txt', label: 'Notes' },
      ],
      activeTabIndex: 0,
    },
    files: { '/workspace/notes.txt': 'Reference notes' },
    chat: { conversationId, messages: [] },
    agentConfirmation: {
      requestId: 'approval-survives-tab-focus-request',
      conversationId,
      toolName: 'Bash',
      operation: 'Run shell command',
      resolvedPath: '/workspace',
      command: 'rm -rf build',
      risk: 'destructive',
      riskSummary: 'This command can delete files or directories.',
    },
  });

  await expect(desktopPage.getByTestId('agent-confirm-inline')).toBeVisible();
  await desktopPage.getByRole('tab', { name: 'Notes' }).click();
  await expect(desktopPage.getByTestId('agent-confirm-inline')).toHaveCount(0);
  await expect(
    desktopPage.getByText('Agent request denied because its chat was closed.')
  ).toHaveCount(0);

  await desktopPage.getByRole('tab', { name: 'Approval chat' }).click();
  await expect(desktopPage.getByTestId('agent-confirm-inline')).toBeVisible();
  await expect(desktopPage.getByTestId('agent-confirm-allow')).toBeEnabled();
  await expect(desktopPage.getByTestId('agent-confirm-deny')).toBeEnabled();
});
