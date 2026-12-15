// @electron-lane linux

import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test as base, expect } from './electron-fixtures';
import { createTestWorkspace, type TestWorkspace } from './fixtures/git-workspace';
import { createElectronMcpStdioTransport } from './helpers/mcp-stdio-launch';

const fileName = 'Recover this.txt';
const bytes = 'Native recovery α\r\nExact second line\r\n';
const test = base.extend<{ workspace: TestWorkspace }>({
  // eslint-disable-next-line no-empty-pattern
  workspace: async ({}, use) => {
    const workspace = createTestWorkspace({ name: 'agent-file-lifecycle' });
    writeFileSync(join(workspace.dir, fileName), bytes);
    writeFileSync(join(workspace.dir, 'Unrelated.txt'), 'Leave this unchanged');
    workspace.git('add .');
    workspace.git('commit -m "Individual file lifecycle fixtures"');
    await use(workspace);
    workspace.cleanup();
  },
});

test('human Trash, agent restore and confirmed permanent deletion share exact native entries', async ({
  page,
  workspace,
}) => {
  test.setTimeout(180_000);
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  const path = join(workspace.dir, fileName);
  if (!(await page.getByRole('tree', { name: 'Project files' }).isVisible()))
    await page.getByTestId('files-button').click();
  const file = page.locator(`[data-testid="file-tree-item"][data-entry-name="${fileName}"]`);
  await expect(file).toBeVisible();
  await file.click({ button: 'right' });
  await page.getByRole('menuitem', { name: /^Delete/ }).click();
  await expect.poll(() => existsSync(path)).toBe(false);
  await expect(file).toHaveCount(0);
  await page.getByTestId('file-trash-open').click();
  const trash = page.getByRole('dialog', { name: 'File Trash', exact: true });
  await expect(trash.getByTestId('file-trash-entry').filter({ hasText: fileName })).toBeVisible();
  const entryId = await trash
    .getByTestId('file-trash-entry')
    .filter({ hasText: fileName })
    .getAttribute('data-trash-entry-id');
  await trash.getByRole('button', { name: `Delete ${fileName} permanently`, exact: true }).click();
  const confirmation = page.getByRole('alertdialog', { name: 'Delete permanently', exact: true });
  await expect(confirmation).toBeVisible();
  await page.keyboard.press('Enter');
  await expect(confirmation).toHaveCount(0);
  await expect(trash.getByTestId('file-trash-entry').filter({ hasText: fileName })).toBeVisible();
  await trash.getByRole('button', { name: 'Close', exact: true }).click();
  const client = new Client({ name: 'e2e3215-file-lifecycle-proof', version: '1.0.0' });
  await client.connect(await createElectronMcpStdioTransport(page));
  type Entry = { id: string; originalPath: string; revision: string };
  async function call<T>(operation: Record<string, unknown>): Promise<T> {
    const result = await client.callTool({ name: 'workspace_files', arguments: { operation } });
    expect(result.isError, JSON.stringify(result)).not.toBe(true);
    return (result.structuredContent as { result: T }).result;
  }
  try {
    let entries = await call<{ entries: Entry[] }>({ kind: 'list-trash', project: workspace.dir });
    let entry = entries.entries.find((entry) => entry.id === entryId)!;
    expect(entry.originalPath).toBe(fileName);
    await call({
      kind: 'restore',
      project: workspace.dir,
      entryId: entry.id,
      expectedRevision: entry.revision,
    });
    expect(readFileSync(path, 'utf8')).toBe(bytes);
    await expect(file).toBeVisible();
    await file.dblclick();
    const editor = page.getByTestId('code-editor-content');
    await expect(editor).toContainText('Native recovery α');
    const canvasResponse = await client.callTool({
      name: 'app_views',
      arguments: { operation: { kind: 'inspect' } },
    });
    const canvas = (
      canvasResponse.structuredContent as {
        result: { focusedPanelId: string; panels: Array<{ id: string; activeTabId: string }> };
      }
    ).result;
    const tabId = canvas.panels.find((panel) => panel.id === canvas.focusedPanelId)!.activeTabId;
    await editor.click();
    await editor.press('ControlOrMeta+End');
    await editor.pressSequentially('human draft');
    const source = await call<{ revision: string }>({ kind: 'inspect', path });
    const blocked = await client.callTool({
      name: 'workspace_files',
      arguments: { operation: { kind: 'trash', path, expectedRevision: source.revision } },
    });
    expect(blocked.isError).toBe(true);
    expect(JSON.stringify(blocked)).toContain('DIRTY_FILE_DRAFT');
    expect(readFileSync(path, 'utf8')).toBe(bytes);
    const inspectedDraft = await client.callTool({
      name: 'file_document',
      arguments: { tabId, operation: { kind: 'inspect' } },
    });
    const revision = (inspectedDraft.structuredContent as { result: { revision: string } }).result
      .revision;
    const discarded = await client.callTool({
      name: 'file_document',
      arguments: { tabId, expectedRevision: revision, operation: { kind: 'discard' } },
    });
    expect(discarded.isError).not.toBe(true);
    const closed = await client.callTool({
      name: 'app_views',
      arguments: { operation: { kind: 'close', tabId } },
    });
    expect(closed.isError).not.toBe(true);
    const fresh = await call<{ revision: string }>({ kind: 'inspect', path });
    await call({ kind: 'trash', path, expectedRevision: fresh.revision });
    entries = await call<{ entries: Entry[] }>({ kind: 'list-trash', project: workspace.dir });
    entry = entries.entries.find((entry) => entry.originalPath === fileName)!;
    const pending = client.callTool({
      name: 'workspace_files',
      arguments: {
        operation: {
          kind: 'delete-permanently',
          project: workspace.dir,
          entryId: entry.id,
          expectedRevision: entry.revision,
        },
      },
    });
    await expect(
      page.getByRole('alertdialog', { name: 'Delete permanently', exact: true })
    ).toBeVisible();
    await page.getByTestId('confirm-dialog-confirm').click();
    const purged = await pending;
    expect(purged.isError, JSON.stringify(purged)).not.toBe(true);
    expect(
      existsSync(join(workspace.dir, '.git', 'dnaforge-file-trash', entry.id, 'payload'))
    ).toBe(false);
    expect(
      (await call<{ entries: Entry[] }>({ kind: 'list-trash', project: workspace.dir })).entries
    ).toEqual([]);
    expect(readFileSync(join(workspace.dir, 'Unrelated.txt'), 'utf8')).toBe('Leave this unchanged');
    expect(errors).toEqual([]);
  } finally {
    await client.close();
  }
});
