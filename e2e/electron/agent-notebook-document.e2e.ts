// @electron-lane linux

import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test as base, expect } from './electron-fixtures';
import { createTestWorkspace, type TestWorkspace } from './fixtures/git-workspace';
import { createElectronMcpStdioTransport } from './helpers/mcp-stdio-launch';
import {
  notebookPayloadPathsFromMarkdown,
  parseNotebookMarkdown,
} from '../../apps/desktop/src/db/notebook-markdown-codec';
import type { JSONContent } from '@tiptap/core';

const title = 'Closed native notebook';
const test = base.extend<{ workspace: TestWorkspace }>({
  // eslint-disable-next-line no-empty-pattern
  workspace: async ({}, use) => {
    const workspace = createTestWorkspace({ name: 'agent-notebook-document' });
    await use(workspace);
    workspace.cleanup();
  },
});
interface Result {
  pageId: string;
  revision: string;
  dirty: boolean;
  tableId?: string;
  blocks?: Array<{ index: number; block: JSONContent }>;
  path: string;
}
function readPackage(path: string) {
  const markdown = readFileSync(join(path, `${path.split(/[\\/]/).pop()}.md`), 'utf8');
  return parseNotebookMarkdown({
    markdown,
    payloads: new Map(
      notebookPayloadPathsFromMarkdown(markdown).map((member) => [
        member,
        readFileSync(join(path, member), 'utf8'),
      ])
    ),
  });
}

test('a closed rich notebook shares native history, saving, recovery and rename with its later human view', async ({
  page,
  workspace,
}) => {
  test.setTimeout(150_000);
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  const client = new Client({ name: 'e2e3215-native-notebook-proof', version: '1.0.0' });
  await client.connect(await createElectronMcpStdioTransport(page));
  const call = async (args: Record<string, unknown>): Promise<Result> => {
    const response = await client.callTool({ name: 'notebook_document', arguments: args });
    expect(response.isError, JSON.stringify(response)).not.toBe(true);
    return (response.structuredContent as { result: Result }).result;
  };
  try {
    let notebook = await call({
      operation: { kind: 'create', title, destinationProject: workspace.dir },
    });
    const pageId = notebook.pageId;
    await expect(page.getByTestId(`tab-content-container-${pageId}`)).toHaveCount(0);
    notebook = await call({ pageId, operation: { kind: 'inspect' } });
    const originalRich: JSONContent[] = [
      {
        type: 'paragraph',
        content: [{ type: 'text', text: 'Native rich text', marks: [{ type: 'bold' }] }],
      },
      { type: 'rawMarkdown', attrs: { source: ':::future\npreserve exact source\n:::' } },
      {
        type: 'embed',
        attrs: {
          type: 'future-native-widget',
          version: 4,
          refId: 'future-widget',
          data: { retain: { value: [1, 2, 3] } },
        },
      },
    ];
    notebook = await call({
      pageId,
      expectedRevision: notebook.revision,
      operation: { kind: 'splice-blocks', index: 0, deleteCount: 1, blocks: originalRich },
    });
    notebook = await call({
      pageId,
      expectedRevision: notebook.revision,
      operation: { kind: 'insert-table', index: 1, rows: 3, columns: 2 },
    });
    const tableId = notebook.tableId;
    expect(tableId).toBeTruthy();
    notebook = await call({
      pageId,
      expectedRevision: notebook.revision,
      operation: {
        kind: 'table',
        tableId,
        command: { kind: 'set-cell', row: 0, column: 0, value: 'Agent sample' },
      },
    });
    notebook = await call({
      pageId,
      expectedRevision: notebook.revision,
      operation: {
        kind: 'table',
        tableId,
        command: { kind: 'set-cell', row: 0, column: 1, value: '=2+3' },
      },
    });
    notebook = await call({
      pageId,
      expectedRevision: notebook.revision,
      operation: { kind: 'save' },
    });
    expect(notebook.dirty).toBe(false);
    const packagePath = notebook.path,
      attachment = join(packagePath, 'assets', 'keep.bin');
    writeFileSync(attachment, Buffer.from([0, 255, 13, 10, 1]));
    const firstDisk = readPackage(packagePath);
    expect(firstDisk.content.content?.at(-1)?.attrs?.data).toEqual({
      retain: { value: [1, 2, 3] },
    });
    await expect(page.getByTestId(`tab-content-container-${pageId}`)).toHaveCount(0);
    const opened = await client.callTool({
      name: 'open_tab',
      arguments: { type: 'page', entityId: pageId, label: title },
    });
    expect(opened.isError, JSON.stringify(opened)).not.toBe(true);
    const container = page.getByTestId(`tab-content-container-${pageId}`),
      editor = container.locator('.ProseMirror[contenteditable="true"]');
    await expect(editor).toBeVisible();
    const grid = container.getByTestId('table-grid');
    await expect(grid.locator('[data-cell-position="0,1"]')).toContainText('5');
    await editor.locator('p').first().click();
    await page.keyboard.press('Home');
    await page.keyboard.type('Human ');
    notebook = await call({ pageId, operation: { kind: 'inspect' } });
    expect(notebook.blocks?.[0].block.content?.some((node) => node.text?.includes('Human'))).toBe(
      true
    );
    const humanRevision = notebook.revision;
    notebook = await call({
      pageId,
      expectedRevision: notebook.revision,
      operation: { kind: 'undo' },
    });
    await expect(editor.locator('p').first()).not.toContainText('Human');
    notebook = await call({
      pageId,
      expectedRevision: notebook.revision,
      operation: { kind: 'redo' },
    });
    await expect(editor.locator('p').first()).toContainText('Human');
    const stale = await client.callTool({
      name: 'notebook_document',
      arguments: { pageId, expectedRevision: humanRevision, operation: { kind: 'save' } },
    });
    expect(stale.isError).toBe(true);
    expect(JSON.stringify(stale)).toContain('STALE_NOTEBOOK');
    await page.keyboard.press('ControlOrMeta+s');
    await expect
      .poll(async () => {
        const value = await page.evaluate(
          (id) =>
            window.electronAPI.notebook.execute({
              documentId: id,
              operation: { kind: 'inspect-copy' },
            }),
          pageId
        );
        return value.dirty;
      })
      .toBe(false);
    const saved = readPackage(packagePath);
    expect(saved.content.content?.[0].content?.some((node) => node.text?.includes('Human'))).toBe(
      true
    );
    expect(readFileSync(attachment)).toEqual(Buffer.from([0, 255, 13, 10, 1]));
    notebook = await call({ pageId, operation: { kind: 'inspect' } });
    notebook = await call({
      pageId,
      expectedRevision: notebook.revision,
      operation: { kind: 'rename', title: 'Renamed native notebook' },
    });
    expect(notebook.path).toBe(join(workspace.dir, 'Renamed native notebook'));
    expect(readPackage(notebook.path).title).toBe('Renamed native notebook');
    expect(readFileSync(join(notebook.path, 'assets', 'keep.bin'))).toEqual(
      Buffer.from([0, 255, 13, 10, 1])
    );
    await page.reload();
    await expect(page.getByTestId('files-button')).toBeVisible();
    if ((await page.getByTestId('files-sidebar').getAttribute('aria-hidden')) === 'true')
      await page.getByTestId('files-button').click();
    await page.getByRole('treeitem', { name: 'Renamed native notebook', exact: true }).dblclick();
    await expect(
      page
        .getByTestId(`tab-content-container-${pageId}`)
        .locator('.ProseMirror[contenteditable="true"]')
    ).toBeVisible();
    await expect(
      page
        .getByTestId(`tab-content-container-${pageId}`)
        .getByTestId('table-grid')
        .locator('[data-cell-position="0,1"]')
    ).toContainText('5');
    expect(readPackage(notebook.path).content).toEqual(saved.content);
    expect(errors).toEqual([]);
  } finally {
    await client.close();
  }
});

test('a closed retained notebook draft is listed and survives a renderer reload before explicit native save', async ({
  page,
  workspace,
}) => {
  test.setTimeout(90_000);
  const client = new Client({ name: 'e2e3215-native-notebook-recovery-proof', version: '1.0.0' });
  await client.connect(await createElectronMcpStdioTransport(page));
  const call = async (args: Record<string, unknown>) => {
    const response = await client.callTool({ name: 'notebook_document', arguments: args });
    expect(response.isError, JSON.stringify(response)).not.toBe(true);
    return (response.structuredContent as { result: Result }).result;
  };
  try {
    let notebook = await call({
      operation: {
        kind: 'create',
        title: 'Retained closed notebook',
        destinationProject: workspace.dir,
      },
    });
    const pageId = notebook.pageId;
    const original = readPackage(notebook.path).content;
    await expect(page.getByTestId(`tab-content-container-${pageId}`)).toHaveCount(0);
    notebook = await call({ pageId, operation: { kind: 'inspect' } });
    notebook = await call({
      pageId,
      expectedRevision: notebook.revision,
      operation: {
        kind: 'splice-blocks',
        index: 0,
        deleteCount: 1,
        blocks: [{ type: 'paragraph', content: [{ type: 'text', text: 'Retained agent draft' }] }],
      },
    });
    expect(readPackage(notebook.path).content).toEqual(original);
    const captured = await page.evaluate(
      async ({ pageId, revision }) => {
        const capture = await window.electronAPI.notebook.execute({
          documentId: pageId,
          expectedRevision: revision,
          operation: { kind: 'capture-save' },
        });
        if (!capture.saveCaptureId) throw new Error('The native save capture was not retained.');
        const newer = await window.electronAPI.notebook.execute({
          documentId: pageId,
          expectedRevision: capture.revision,
          operation: {
            kind: 'splice-blocks',
            index: 0,
            deleteCount: 1,
            blocks: [
              { type: 'paragraph', content: [{ type: 'text', text: 'Newer retained draft' }] },
            ],
          },
        });
        const receipt = await window.electronAPI.notebook.execute({
          documentId: pageId,
          operation: { kind: 'await-save', saveCaptureId: capture.saveCaptureId },
        });
        return {
          capturedRevision: capture.revision,
          newerRevision: newer.revision,
          receipt: {
            revision: receipt.revision,
            persistedRevision: receipt.persistedRevision,
            dirty: receipt.dirty,
            saving: receipt.saving,
          },
        };
      },
      { pageId, revision: notebook.revision }
    );
    expect(captured.receipt).toEqual({
      revision: captured.newerRevision,
      persistedRevision: captured.capturedRevision,
      dirty: true,
      saving: false,
    });
    expect(readPackage(notebook.path).content.content?.[0].content?.[0].text).toBe(
      'Retained agent draft'
    );
    const listing = await client.callTool({
      name: 'file_document',
      arguments: { operation: { kind: 'list-dirty', limit: 50 } },
    });
    expect(listing.isError, JSON.stringify(listing)).not.toBe(true);
    const documents = (
      listing.structuredContent as {
        result: { documents: Array<{ documentId: string; kind: string }> };
      }
    ).result.documents;
    expect(documents).toContainEqual(
      expect.objectContaining({ documentId: pageId, kind: 'notebook' })
    );
    await page.reload();
    await expect(page.getByTestId('files-button')).toBeVisible();
    notebook = await call({ pageId, operation: { kind: 'inspect' } });
    expect(notebook.dirty).toBe(true);
    expect(notebook.blocks?.[0].block.content?.[0].text).toBe('Newer retained draft');
    await page.reload();
    const inspected = await client.callTool({
      name: 'notebook_document',
      arguments: { pageId, operation: { kind: 'inspect' } },
    });
    await expect(page.getByTestId('files-button')).toBeVisible();
    await test.info().attach('post-reload-inspect', {
      body: Buffer.from(JSON.stringify(inspected)),
      contentType: 'application/json',
    });
    await test.info().attach('closed-draft-after-reload', {
      body: await page.screenshot(),
      contentType: 'image/png',
    });
    expect(inspected.isError, JSON.stringify(inspected)).not.toBe(true);
    notebook = (inspected.structuredContent as { result: Result }).result;
    expect(notebook.dirty).toBe(true);
    expect(notebook.blocks?.[0].block.content?.[0].text).toBe('Newer retained draft');
    notebook = await call({
      pageId,
      expectedRevision: notebook.revision,
      operation: { kind: 'save' },
    });
    expect(notebook.dirty).toBe(false);
    expect(readPackage(notebook.path).content.content?.[0].content?.[0].text).toBe(
      'Newer retained draft'
    );
    await expect(page.getByTestId(`tab-content-container-${pageId}`)).toHaveCount(0);
  } finally {
    await client.close();
  }
});
