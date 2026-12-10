// @electron-lane linux

import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test as base, expect } from './electron-fixtures';
import { createTestWorkspace, type TestWorkspace } from './fixtures/git-workspace';
import { createElectronMcpStdioTransport } from './helpers/mcp-stdio-launch';

const test = base.extend<{ workspace: TestWorkspace }>({
  // eslint-disable-next-line no-empty-pattern
  workspace: async ({}, use) => {
    const workspace = createTestWorkspace({ name: 'agent-file-editing' });
    writeFileSync(join(workspace.dir, 'Shared draft.py'), 'alpha\r\nbeta');
    writeFileSync(
      join(workspace.dir, 'Shared values.csv'),
      '\uFEFFsample,condition,notes\r\nA1,control,"α, β"\r\nA2,treated,"line one\nline two"\r\n'
    );
    writeFileSync(
      join(workspace.dir, 'Shared values.tsv'),
      'sample\tcondition\tnotes\nA1\tcontrol\tα, β\nA2\ttreated\t"line one\nline two"\n'
    );
    workspace.git('add .');
    workspace.git('commit -m "Native file editing workflow fixtures"');
    await use(workspace);
    workspace.cleanup();
  },
});

type Draft = {
  revision: string;
  ready: boolean;
  dirty: boolean;
  text?: string;
  table?: { cells: Array<Array<{ value: string }>>; columnLabels: string[] };
};

test('text/code edits share the human draft, undo, captured save and disk conflict refusal', async ({
  page,
  workspace,
}) => {
  test.setTimeout(120_000);
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  const fileName = 'Shared draft.py';
  const path = join(workspace.dir, fileName);
  if (!(await page.getByRole('tree', { name: 'Project files' }).isVisible()))
    await page.getByTestId('files-button').click();
  const entry = page.locator(`[data-testid="file-tree-item"][data-entry-name="${fileName}"]`);
  await expect(entry).toBeVisible();
  await entry.dblclick();
  const editor = page.getByTestId('code-editor-content');
  await expect(editor).toBeVisible();
  const client = new Client({ name: 'e2e3215-file-editor-proof', version: '1.0.0' });
  await client.connect(await createElectronMcpStdioTransport(page));
  async function call<T>(name: string, args: Record<string, unknown>): Promise<T> {
    const result = await client.callTool({ name, arguments: args });
    expect(result.isError, JSON.stringify(result)).not.toBe(true);
    return (result.structuredContent as { result: T }).result;
  }
  const target = async () => {
    const state = await call<{
      focusedPanelId: string;
      panels: Array<{ id: string; activeTabId: string }>;
    }>('app_views', { operation: { kind: 'inspect' } });
    return state.panels.find((panel) => panel.id === state.focusedPanelId)!.activeTabId;
  };
  try {
    let tabId = await target();
    const inspect = () => call<Draft>('file_document', { tabId, operation: { kind: 'inspect' } });
    await expect.poll(async () => (await inspect()).ready).toBe(true);
    let state = await inspect();
    await editor.click();
    await editor.press('ControlOrMeta+End');
    await editor.pressSequentially(' human');
    const stale = await client.callTool({
      name: 'file_document',
      arguments: {
        tabId,
        expectedRevision: state.revision,
        operation: { kind: 'replace-text', from: 0, to: 5, text: 'stale' },
      },
    });
    expect(stale.isError).toBe(true);
    expect(JSON.stringify(stale)).toContain('STALE_FILE_DRAFT');
    state = await inspect();
    const change = async (operation: Record<string, unknown>) => {
      state = await call<Draft>('file_document', {
        tabId,
        expectedRevision: state.revision,
        operation,
      });
      return state;
    };
    expect(state.text).toBe('alpha\nbeta human');
    await change({ kind: 'replace-text', from: 0, to: 5, text: 'agent α' });
    await expect(editor).toContainText('agent α');
    await change({ kind: 'undo' });
    expect(state.text).toBe('alpha\nbeta human');
    await change({ kind: 'redo' });
    await change({ kind: 'save' });
    expect(state.dirty).toBe(false);
    expect(readFileSync(path, 'utf8')).toBe('agent α\r\nbeta human');
    await change({ kind: 'replace-text', from: 0, to: 0, text: 'discard this ' });
    await change({ kind: 'discard' });
    expect(state.text).toBe('agent α\nbeta human');
    expect(state.dirty).toBe(false);
    await editor.click();
    await editor.press('ControlOrMeta+End');
    await editor.pressSequentially(' closed');
    await page.getByTestId(`tab-close-${tabId}`).click();
    await page.getByRole('dialog').getByRole('button', { name: 'Save', exact: true }).click();
    await expect(page.getByTestId(`tab-close-${tabId}`)).toHaveCount(0);
    expect(readFileSync(path, 'utf8')).toBe('agent α\r\nbeta human closed');
    await entry.dblclick();
    await expect(editor).toBeVisible();
    tabId = await target();
    state = await inspect();
    expect(state.text).toBe('agent α\nbeta human closed');
    writeFileSync(path, 'external accepted\r\nbytes');
    await change({ kind: 'replace-text', from: 0, to: 0, text: 'unsaved ' });
    const conflict = await client.callTool({
      name: 'file_document',
      arguments: { tabId, expectedRevision: state.revision, operation: { kind: 'save' } },
    });
    expect(conflict.isError).toBe(true);
    expect(JSON.stringify(conflict)).toContain('FILE_CHANGED');
    expect(readFileSync(path, 'utf8')).toBe('external accepted\r\nbytes');
    state = await inspect();
    expect(state.dirty).toBe(true);
    expect(state.text).toContain('unsaved agent α');
    await change({ kind: 'discard' });
    expect(errors).toEqual([]);
  } finally {
    await client.close();
  }
});

test('CSV and TSV share native cell/header edits, undo and exact save/reopen values', async ({
  page,
  workspace,
}) => {
  test.setTimeout(120_000);
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  const files = [
    {
      name: 'Shared values.csv',
      text: '\uFEFFsample,condition,notes\r\nA1,control,"α, β"\r\nA2,treated,"line one\nline two"\r\n',
      saved:
        '\uFEFFreviewed_sample,condition,notes\r\nA1,human,"agent, note"\r\nA2,treated,"line one\nline two"\r\n',
    },
    {
      name: 'Shared values.tsv',
      text: 'sample\tcondition\tnotes\nA1\tcontrol\tα, β\nA2\ttreated\t"line one\nline two"\n',
      saved:
        'reviewed_sample\tcondition\tnotes\nA1\thuman\tagent, note\nA2\ttreated\t"line one\nline two"\n',
    },
  ];
  if (!(await page.getByRole('tree', { name: 'Project files' }).isVisible()))
    await page.getByTestId('files-button').click();
  const client = new Client({ name: 'e2e3215-table-file-proof', version: '1.0.0' });
  await client.connect(await createElectronMcpStdioTransport(page));
  async function call<T>(name: string, args: Record<string, unknown>): Promise<T> {
    const result = await client.callTool({ name, arguments: args });
    expect(result.isError, JSON.stringify(result)).not.toBe(true);
    return (result.structuredContent as { result: T }).result;
  }
  try {
    for (const file of files) {
      const entry = page.locator(`[data-testid="file-tree-item"][data-entry-name="${file.name}"]`);
      await expect(entry).toBeVisible();
      await entry.dblclick();
      await expect(page.getByTestId('tabular-file-viewer')).toBeVisible();
      const canvas = await call<{
        focusedPanelId: string;
        panels: Array<{ id: string; activeTabId: string }>;
      }>('app_views', { operation: { kind: 'inspect' } });
      let tabId = canvas.panels.find((panel) => panel.id === canvas.focusedPanelId)!.activeTabId;
      const inspect = () => call<Draft>('file_document', { tabId, operation: { kind: 'inspect' } });
      let state = await inspect();
      const change = async (operation: Record<string, unknown>) => {
        state = await call<Draft>('file_document', {
          tabId,
          expectedRevision: state.revision,
          operation,
        });
      };
      await page.getByTestId('table-grid').getByText('control', { exact: true }).dblclick();
      const input = page.getByRole('textbox');
      await input.fill('human');
      await input.press('Enter');
      state = await inspect();
      await change({
        kind: 'table',
        command: { kind: 'set-cell', row: 0, column: 2, value: 'agent, note' },
      });
      await change({ kind: 'undo' });
      expect(state.table!.cells[0][1].value).toBe('human');
      expect(state.table!.cells[0][2].value).toBe('α, β');
      await change({ kind: 'redo' });
      await change({
        kind: 'table',
        command: { kind: 'set-column-label', column: 0, label: 'reviewed_sample' },
      });
      await change({ kind: 'undo' });
      expect(state.table!.columnLabels[0]).toBe('sample');
      await change({ kind: 'redo' });
      await change({ kind: 'save' });
      expect(state.dirty).toBe(false);
      expect(readFileSync(join(workspace.dir, file.name), 'utf8')).toBe(file.saved);
      await call('app_views', { operation: { kind: 'close', tabId } });
      await entry.dblclick();
      await expect(page.getByTestId('tabular-file-viewer')).toBeVisible();
      const reopened = await call<{
        focusedPanelId: string;
        panels: Array<{ id: string; activeTabId: string }>;
      }>('app_views', { operation: { kind: 'inspect' } });
      tabId = reopened.panels.find((panel) => panel.id === reopened.focusedPanelId)!.activeTabId;
      state = await inspect();
      expect(state.table!.columnLabels[0]).toBe('reviewed_sample');
      expect(state.table!.cells[0][2].value).toBe('agent, note');
      expect(state.table!.cells[1][2].value).toBe('line one\nline two');
      await expect(
        page.getByTestId('table-grid').getByText('agent, note', { exact: true })
      ).toBeVisible();
      await call('app_views', { operation: { kind: 'close', tabId } });
    }
    expect(errors).toEqual([]);
  } finally {
    await client.close();
  }
});
