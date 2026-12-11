// @electron-lane linux
import type { Page } from '@playwright/test';
import { writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { sequenceDisplayName } from '../../apps/desktop/src/shared/sequence-presentation';
import { test, expect, fileTreeItemByName } from './electron-fixtures';
import { extractToolTraffic } from '../helpers/tool-failure-gate';
import {
  createDiscoverToolsSSE,
  createToolCallSSE,
  createTextSSE,
  getCapturedToolRequests,
  sendWhenReady,
  setupCapturingToolLLM,
} from './helpers/ai-tool-call-mock';

async function openWorkspaceSequence(page: Page, file: string) {
  const name = basename(file);
  await fileTreeItemByName(page, name).dblclick();
  await expect(page.getByTestId('sequence-viewer-container')).toBeVisible({ timeout: 10000 });
  return name;
}

async function sendReplies(page: Page, prompt: string, ...responses: string[]) {
  await page.getByTestId('ai-tools-button').click();
  await setupCapturingToolLLM(page, responses, 'AI tool execution');
  await sendWhenReady(page, prompt);
}

async function toolResult(page: Page, name: string) {
  const traffic = extractToolTraffic(await getCapturedToolRequests(page));
  const call = traffic.calls.find((call) => call.name === name);
  expect(call, `Expected a real ${name} call`).toBeDefined();
  const result = traffic.results.find((result) => result.toolUseId === call!.id);
  expect(result, `Expected a successful ${name} response`).toMatchObject({ isError: false });
  const output = JSON.parse(result!.content);
  expect(output).toMatchObject({ ok: true });
  return output;
}

test.describe('AI tool execution', () => {
  test('text-only response renders in chat', async ({ page, workspace }) => {
    await openWorkspaceSequence(page, workspace.gbFile);
    await sendReplies(page, 'Say hello', createTextSSE('Hello from the mock LLM!'));

    await expect(page.locator('text=Hello from the mock LLM!')).toBeVisible({
      timeout: 15000,
    });
  });

  test('list_files tool returns workspace files', async ({ page, workspace }) => {
    const fileName = await openWorkspaceSequence(page, workspace.gbFile);

    await sendReplies(
      page,
      'What files are in this workspace?',
      createDiscoverToolsSSE(['list_files']),
      createToolCallSSE([{ name: 'list_files', input: { path: '.' } }]),
      createTextSSE('I found files in your workspace!')
    );

    await expect(page.locator('text=I found files in your workspace!')).toBeVisible({
      timeout: 20000,
    });

    const files = await toolResult(page, 'list_files');
    expect(files.entries).toContainEqual(
      expect.objectContaining({ type: 'sequence-document', name: sequenceDisplayName(fileName) })
    );
    const processToggle = page.getByTestId('agent-trace-group-toggle').first();
    await expect(processToggle).toBeVisible({ timeout: 5000 });
    await processToggle.click();

    const summary = page
      .getByTestId('agent-trace-group-content')
      .locator('[data-testid="tool-result-summary"]')
      .first();
    await expect(summary).toBeVisible({ timeout: 5000 });
  });

  test('read_file tool executes and text follows', async ({ page, workspace }) => {
    await openWorkspaceSequence(page, workspace.gbFile);
    const fileName = 'meeting-notes.txt';
    const content = 'Review the next project milestone.';
    writeFileSync(join(workspace.dir, fileName), content, { flag: 'wx' });

    await sendReplies(
      page,
      'Read the project notes',
      createDiscoverToolsSSE(['read_file']),
      createToolCallSSE([{ name: 'read_file', input: { path: fileName } }]),
      createTextSSE('The file read completed.')
    );

    await expect(page.getByText('The file read completed.', { exact: true })).toBeVisible({
      timeout: 20000,
    });
    expect(await toolResult(page, 'read_file')).toMatchObject({
      name: fileName,
      length: content.length,
      sequence: content,
    });
  });

  test('multi-tool chain completes end-to-end', async ({ page, workspace }) => {
    await openWorkspaceSequence(page, workspace.gbFile);
    const documentId = await page
      .locator('[role="tab"][data-tab-type="sequence"][aria-selected="true"]')
      .evaluate((el) => {
        const tab = Object.values(window.__test!.getCanvasStore().panels)
          .flatMap((panel) => panel.tabs)
          .find((tab) => tab.id === el.getAttribute('data-tab-id'));
        if (!tab?.entityId) throw new Error('The open sequence tab has no document identity');
        return tab.entityId;
      });

    await sendReplies(
      page,
      'List files and read the open document',
      createDiscoverToolsSSE(['list_files', 'get_sequence']),
      createToolCallSSE([{ name: 'list_files', input: { path: '.' } }]),
      createToolCallSSE([{ name: 'get_sequence', input: { documentId } }]),
      createTextSSE('Listed and read successfully. The plasmid has multiple features.')
    );

    await expect(page.locator('text=Listed and read successfully')).toBeVisible({
      timeout: 30000,
    });
    const listed = await toolResult(page, 'list_files');
    expect(listed.entries).toContainEqual(
      expect.objectContaining({ type: 'sequence-document', documentId })
    );
    expect(await toolResult(page, 'get_sequence')).toMatchObject({
      documentId,
      length: 2686,
      circular: true,
    });
  });

  test('open_tab tool opens a real canvas tab via the shared local dispatch path', async ({
    page,
  }) => {
    await sendReplies(
      page,
      'Open a blank design',
      createDiscoverToolsSSE(['open_tab']),
      createToolCallSSE([
        { name: 'open_tab', input: { type: 'design', entityId: 'design-1', label: 'My Design' } },
      ]),
      createTextSSE('Opened your design.')
    );

    await expect(page.locator('text=Opened your design.')).toBeVisible({ timeout: 20000 });
    await expect(
      page.locator('[role="tab"][data-tab-id]').filter({ hasText: 'My Design' })
    ).toBeVisible({ timeout: 5000 });
  });

  test('close_tab tool closes the active tab via the shared local dispatch path', async ({
    page,
    workspace,
  }) => {
    test.fixme(
      true,
      'Direct API turns run on the shared native turn runner, which omits close_tab, so the call returns unknown_tool.'
    );
    const fileName = await openWorkspaceSequence(page, workspace.gbFile);
    const tabLocator = page.locator(
      `[role="tab"][data-tab-id][data-tab-label="${sequenceDisplayName(fileName)}"]`
    );
    await expect(tabLocator).toBeVisible({ timeout: 5000 });
    await tabLocator.click();

    await sendReplies(
      page,
      'Close this tab',
      createDiscoverToolsSSE(['close_tab']),
      createToolCallSSE([{ name: 'close_tab', input: {} }]),
      createTextSSE('Closed the active tab.')
    );

    await expect(page.locator('text=Closed the active tab.')).toBeVisible({ timeout: 20000 });
    await expect(tabLocator).toHaveCount(0, { timeout: 5000 });
  });

  test('get_workspace tool reports real canvas/workspace state via the shared local dispatch path', async ({
    page,
    workspace,
  }) => {
    const fileName = await openWorkspaceSequence(page, workspace.gbFile);

    await sendReplies(
      page,
      'What do I have open?',
      createDiscoverToolsSSE(['get_workspace']),
      createToolCallSSE([{ name: 'get_workspace', input: {} }]),
      createTextSSE(`You have ${fileName} open.`)
    );

    await expect(page.locator(`text=You have ${fileName} open.`)).toBeVisible({ timeout: 20000 });
    const snapshot = await toolResult(page, 'get_workspace');
    expect(snapshot.panels.flatMap((panel: { tabs: unknown[] }) => panel.tabs)).toContainEqual(
      expect.objectContaining({ type: 'sequence', label: sequenceDisplayName(fileName) })
    );
  });
});
