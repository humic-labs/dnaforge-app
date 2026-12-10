// @electron-lane linux

import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { JSONContent } from '@tiptap/core';
import { test as base, expect } from './electron-fixtures';
import { createTestWorkspace, type TestWorkspace } from './fixtures/git-workspace';
import { createElectronMcpStdioTransport } from './helpers/mcp-stdio-launch';
import {
  notebookPayloadPathsFromMarkdown,
  parseNotebookMarkdown,
} from '../../apps/desktop/src/db/notebook-markdown-codec';

const test = base.extend<{ workspace: TestWorkspace }>({
  // eslint-disable-next-line no-empty-pattern
  workspace: async ({}, use) => {
    const workspace = createTestWorkspace({ name: 'closed-notebook-draft' });
    await use(workspace);
    workspace.cleanup();
  },
});

interface Result {
  pageId: string;
  revision: string;
  dirty: boolean;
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

test('a closed notebook draft remains editable after reload while the client is starting', async ({
  page,
  workspace,
}) => {
  test.setTimeout(90_000);
  const client = new Client({ name: 'e2e4216-closed-notebook-draft', version: '1.0.0' });
  await client.connect(await createElectronMcpStdioTransport(page));
  const call = async (args: Record<string, unknown>): Promise<Result> => {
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
