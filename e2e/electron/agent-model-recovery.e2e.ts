// @electron-lane macos-gpu
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from './electron-fixtures';
import { createCapabilityCodexFixture } from './fixtures/agent-capability-codex';
import { createCapabilityClaudeFixture } from './fixtures/agent-capability-claude';
import { createCapabilityGrokFixture } from './fixtures/agent-capability-grok';
import { refreshRendererAccountCatalog } from './helpers/renderer-account-catalog';
import {
  installOpenDialogQueue,
  restoreOpenDialog,
} from './custom-reference-import/native-open-dialog';

const ANSWER = 'ACCOUNT_COMPATIBLE_RECOVERY_COMPLETED';
test.describe('account model admission and retained context', () => {
  let codex: ReturnType<typeof createCapabilityCodexFixture>;
  let claude: ReturnType<typeof createCapabilityClaudeFixture>;
  let grok: ReturnType<typeof createCapabilityGrokFixture>;
  let original: Record<string, string | undefined>;
  test.beforeAll(() => {
    codex = createCapabilityCodexFixture({ commandAnswer: ANSWER });
    claude = createCapabilityClaudeFixture();
    grok = createCapabilityGrokFixture();
    const fixtures = {
      DNAFORGE_CODEX_PATH: codex.executablePath,
      CODEX_HOME: codex.codexHomeDirectory,
      DNAFORGE_CLAUDE_CODE_PATH: claude.executablePath,
      CLAUDE_CONFIG_DIR: claude.configDirectory,
      DNAFORGE_GROK_PATH: grok.executablePath,
      GROK_HOME: grok.homeDirectory,
    };
    original = Object.fromEntries(Object.keys(fixtures).map((key) => [key, process.env[key]]));
    Object.assign(process.env, fixtures);
  });
  test.afterAll(() => {
    for (const [key, value] of Object.entries(original)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    codex.cleanup();
    claude.cleanup();
    grok.cleanup();
  });
  test.beforeEach(async ({ page }) => {
    codex.resetRecords();
    codex.setModelState('complete');
    await expect
      .poll(() => page.evaluate(() => window.electronAPI.config.getSidecarStatus()), {
        timeout: 60_000,
        message: 'the app-owned sidecar never became ready',
      })
      .toBe('ready');
  });

  test('keeps a denied draft and file, then explicitly retries with an advertised model', async ({
    page,
    electronApp,
    workspace,
  }, testInfo) => {
    test.setTimeout(180_000);
    await page.getByTestId('ai-tools-button').click();
    await expect(page.getByTestId('full-chat-view')).toBeVisible();
    await page.getByTestId('model-selector-button').click();
    const route = page.getByTestId('chat-assistant-route-option-codex-cli');
    await expect(route).not.toContainText(/checking|needs login|install cli/i, { timeout: 30_000 });
    await route.click();
    const picker = page.getByTestId('chat-cli-model-select');
    await expect(picker).toContainText('GPT-6 Astra', { timeout: 30_000 });
    await picker.click();
    await page.getByTestId('chat-cli-model-select-option-__custom_cli_model__').click();
    const custom = page.getByTestId('chat-cli-model-custom-input');
    await custom.fill('gpt-not-in-this-account');
    await custom.press('Enter');
    const attachmentPath = join(workspace.dir, 'model-recovery-note.txt');
    writeFileSync(attachmentPath, 'Deterministic attachment retained during model admission.\n');
    await installOpenDialogQueue(electronApp, [[attachmentPath]]);
    await page.getByRole('button', { name: 'Attach file', exact: true }).click();
    await restoreOpenDialog(electronApp);
    await expect(page.getByTestId('chat-composer')).toContainText('model-recovery-note.txt');
    const prompt = 'Explain my attached note in this workspace.';
    await page.getByTestId('ai-input').fill(prompt);
    await page.getByTestId('ai-input').press('Enter');
    await expect(page.getByTestId('ai-error')).toContainText('Choose an available model');
    await expect(page.getByTestId('ai-input')).toHaveValue(prompt);
    await expect(page.getByTestId('chat-composer')).toContainText('model-recovery-note.txt');
    expect(
      codex.readInvocations().filter((row) => !row.prompt.startsWith('Name this conversation'))
    ).toHaveLength(0);
    await page.getByTestId('chat-cli-model-custom-input-picker-button').click();
    await picker.click();
    await page.getByTestId('chat-cli-model-select-option-gpt-5.5').click();
    await page.getByTestId('ai-input').press('Enter');
    await expect(page.getByTestId('assistant-message').last()).toContainText(ANSWER, {
      timeout: 60_000,
    });
    await expect(page.getByTestId('ai-error')).toBeHidden();
    await expect(page.getByTestId('message-attachments')).toContainText('model-recovery-note.txt');
    const invocations = codex
      .readInvocations()
      .filter((row) => !row.prompt.startsWith('Name this conversation'));
    expect(invocations).toHaveLength(1);
    expect(invocations[0]).toMatchObject({ model: 'gpt-5.5' });
    expect(invocations[0]!.prompt).toContain(prompt);
    expect(invocations[0]!.prompt).toContain('Deterministic attachment retained');
    await page.screenshot({ path: testInfo.outputPath('retained-model-recovery.png') });
    await testInfo.attach('retained-model-recovery', {
      path: testInfo.outputPath('retained-model-recovery.png'),
      contentType: 'image/png',
    });
  });

  test('fresh empty account catalog denies the provider boundary with one actionable error', async ({
    page,
  }) => {
    test.setTimeout(180_000);
    await page.getByTestId('ai-tools-button').click();
    await page.getByTestId('model-selector-button').click();
    const route = page.getByTestId('chat-assistant-route-option-codex-cli');
    await expect(route).not.toContainText(/checking|needs login|install cli/i, { timeout: 30_000 });
    await route.click();
    await expect(page.getByTestId('chat-cli-model-select')).toContainText('GPT-6 Astra', {
      timeout: 30_000,
    });
    await refreshRendererAccountCatalog(page);
    codex.setModelState('empty');
    await page
      .getByTestId('ai-input')
      .fill('Preserve this accepted request after account discovery changes.');
    await page.getByTestId('ai-input').press('Enter');
    await expect(page.getByTestId('ai-error')).toContainText('Models are unavailable', {
      timeout: 30_000,
    });
    await expect(page.getByTestId('ai-error')).toHaveCount(1);
    await expect(page.getByTestId('user-message')).toContainText('Preserve this accepted request');
    expect(
      codex.readInvocations().filter((row) => !row.prompt.startsWith('Name this conversation'))
    ).toHaveLength(0);
    const retryDiscovery = page.getByTestId('chat-cli-model-discovery-error');
    const modelPicker = page.getByTestId('chat-cli-model-select');
    if (await modelPicker.isVisible()) {
      await modelPicker.click();
      await page.getByTestId('chat-cli-model-select-option-__refresh_cli_models__').click();
    }
    await expect(retryDiscovery).toBeVisible();
    codex.setModelState('complete');
    await retryDiscovery.click();
    await expect(page.getByTestId('chat-cli-model-select')).toContainText('GPT-6 Astra');
    await page.getByTestId('ai-input').fill('Please retry my previous request.');
    await page.getByTestId('ai-input').press('Enter');
    await expect(page.getByTestId('assistant-message').last()).toContainText(ANSWER, {
      timeout: 60_000,
    });
    const retry = codex
      .readInvocations()
      .filter((row) => !row.prompt.startsWith('Name this conversation'));
    expect(retry).toHaveLength(1);
    expect(retry[0]!.prompt).toContain(
      'Preserve this accepted request after account discovery changes.'
    );
  });
  test('Stop retains partial text and joins one content-free terminal to the exact persisted turn', async ({
    page,
  }) => {
    test.setTimeout(180_000);
    await page.getByTestId('ai-tools-button').click();
    await page.getByTestId('model-selector-button').click();
    const route = page.getByTestId('chat-assistant-route-option-codex-cli');
    await expect(route).not.toContainText(/checking|needs login|install cli/i, { timeout: 30_000 });
    await route.click();
    await expect(page.getByTestId('chat-cli-model-select')).toContainText('GPT-6 Astra', {
      timeout: 30_000,
    });
    codex.setModelState('stream-until-stop');
    await page.getByTestId('ai-input').fill('Show partial response, then pause.');
    await page.getByTestId('ai-input').press('Enter');
    await expect(page.getByTestId('full-chat-view')).toContainText(
      'Partial response retained before Stop.',
      { timeout: 30_000 }
    );
    await expect(page.getByTestId('full-chat-view')).toContainText(
      'Some models are not supported with a ChatGPT account.'
    );
    const schemaVersion = await page.evaluate(async () => {
      const health = await window.electronAPI.db.health();
      if (!health.ok || !health.connection) throw new Error('Database connection is unavailable.');
      return health.connection.schemaVersion;
    });
    const separatesUnconfirmedStop = schemaVersion >= 48;
    await page.getByTestId('ai-stop-button').click();
    await expect(page.getByTestId('full-chat-view')).toContainText(
      separatesUnconfirmedStop
        ? 'Stop was requested. The assistant did not confirm it.'
        : '[Stopped. Send a follow-up to resume.]',
      { timeout: 30_000 }
    );
    const partialAnswer =
      'Partial response retained before Stop. Some models are not supported with a ChatGPT account.';
    const chat = page.getByTestId('full-chat-view');
    const retainedAnswer = chat.getByText(partialAnswer, { exact: true });
    if (!(await retainedAnswer.isVisible())) {
      const process = chat.getByTestId('agent-trace-group-toggle');
      await expect(process).toHaveAttribute('aria-expanded', 'false');
      await process.click();
      await expect(process).toHaveAttribute('aria-expanded', 'true');
    }
    await expect(retainedAnswer).toBeVisible();
    const terminal = await page.evaluate(async () => {
      const turns = await window.electronAPI.db.select<Array<{ id: string; status: string }>>(
        'SELECT id, status FROM chat_turns ORDER BY started_at DESC LIMIT 1'
      );
      const outbox = await window.electronAPI.db.select<Array<{ properties_json: string }>>(
        "SELECT properties_json FROM analytics_event_outbox WHERE event_name = 'ai_turn_finished'"
      );
      const sessions = await window.electronAPI.db.select<Array<{ status: string }>>(
        'SELECT status FROM agent_sessions WHERE turn_id = ? AND completed_at IS NOT NULL',
        [turns[0].id]
      );
      const answers = await window.electronAPI.db.select<Array<{ content: string }>>(
        "SELECT content FROM messages WHERE turn_id = ? AND role = 'assistant'",
        [turns[0].id]
      );
      return {
        turn: turns[0],
        answers: answers.map((row) => row.content),
        sessions,
        receipts: outbox
          .map((row) => JSON.parse(row.properties_json))
          .filter((row) => row.action_id === turns[0]?.id),
      };
    });
    expect(terminal.turn?.status).toBe('stopped');
    expect(terminal.answers).toContain(partialAnswer);
    expect(terminal.receipts).toHaveLength(1);
    expect(terminal.sessions).toEqual([
      { status: separatesUnconfirmedStop ? 'stop_unconfirmed' : 'stop_requested' },
    ]);
    expect(terminal.receipts[0]).toMatchObject({
      action_id: terminal.turn.id,
      initiated_by: 'user',
      stage: 'provider_stream',
      effect_state: 'none',
      ...(separatesUnconfirmedStop
        ? {
            outcome: 'interrupted',
            value_delivered: false,
            qualification_basis: 'none',
            reason_code: 'stop_unconfirmed',
            failure_class: 'interruption',
          }
        : {
            outcome: 'stopped',
            value_delivered: true,
            qualification_basis: 'partial_response_before_stop',
            reason_code: 'user_stop_acknowledged',
            failure_class: 'none',
          }),
    });
    expect(JSON.stringify(terminal.receipts)).not.toContain('Partial response retained');
    expect(
      codex.readInvocations().filter((row) => !row.prompt.startsWith('Name this conversation'))
    ).toHaveLength(1);
  });
});
