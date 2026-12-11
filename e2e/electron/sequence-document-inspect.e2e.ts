// @electron-lane linux

import { pngAttachment } from '../helpers/test-attachments';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { join } from 'node:path';
import { readFileSync, renameSync, writeFileSync } from 'node:fs';
import { test as base, expect } from './electron-fixtures';
import { createTestWorkspace, type TestWorkspace } from './fixtures/git-workspace';
import { createElectronMcpStdioTransport } from './helpers/mcp-stdio-launch';
import { resolveMigratedFixtureSequence } from './helpers/workspace-file-tree-readiness';

const test = base.extend<{ workspace: TestWorkspace }>({
  // eslint-disable-next-line no-empty-pattern
  workspace: async ({}, use) => {
    const workspace = createTestWorkspace({ name: 'e2e-4217-inspect' });
    const path = join(workspace.dir, 'E2E4217Seq.gb');
    const bytes = readFileSync(workspace.gbFile, 'utf8').replaceAll('pUC19', 'E2E4217Seq');
    renameSync(workspace.gbFile, path);
    writeFileSync(path, bytes);
    workspace.git('add -A');
    workspace.git('commit -m "E2E-4217 inspect fixture"');
    const prepared = { ...workspace, gbFile: path, files: [path] };
    try {
      await use(prepared);
    } finally {
      prepared.cleanup();
    }
  },
});

test.use({ sidecarOwnership: 'electron' });

type SearchEntry = {
  entityId: string;
  name: string;
  workspaceRoot: string;
};
type SearchPage = { results: SearchEntry[]; nextCursor: string | null };
type Canvas = {
  focusedPanelId: string;
  panels: Array<{
    id: string;
    activeTabId: string | null;
    tabs: Array<{ id: string; entityId: string }>;
  }>;
};

test('workspace search sequence inspect returns schema-valid bases', async ({
  page,
  workspace,
}) => {
  test.setTimeout(180_000);
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  const client = new Client({ name: 'e2e4217-sequence-document-inspect', version: '1.0.0' });
  await client.connect(await createElectronMcpStdioTransport(page));
  const call = async <T>(name: string, input: Record<string, unknown>): Promise<T> => {
    const response = await client.callTool({ name, arguments: input });
    await test.info().attach(`${name}-response`, {
      body: Buffer.from(JSON.stringify(response)),
      contentType: 'application/json',
    });
    expect(response.isError, JSON.stringify(response)).not.toBe(true);
    expect(response.structuredContent).toMatchObject({ ok: true });
    return (response.structuredContent as { result: T }).result;
  };
  try {
    const query = 'E2E4217Seq';
    let matches: SearchEntry[] = [];
    await expect
      .poll(async () => {
        matches = (await call<SearchPage>('search_workspace', { query, types: ['sequence'] }))
          .results;
        return matches.length;
      })
      .toBe(1);
    const entry = matches.find((item) => item.workspaceRoot === workspace.dir);
    expect(entry?.entityId).toBeTruthy();

    await page.getByTestId('search-button').click();
    const input = page.getByPlaceholder('Search pages, sequences, primers...');
    await expect(input).toBeVisible();
    await input.fill(query);
    const button = page.getByRole('region', { name: 'Sequences' }).getByRole('button', {
      name: `Open ${entry?.name} (Sequence)`,
      exact: true,
    });
    await expect(button).toBeVisible();
    await button.click();
    await expect(page.getByTestId('sequence-viewer-container')).toBeVisible();
    await test.info().attach('opened-sequence', pngAttachment(await page.screenshot()));

    const canvas = await call<Canvas>('app_views', { operation: { kind: 'inspect' } });
    const active = canvas.panels.find((panel) => panel.id === canvas.focusedPanelId);
    expect(active?.tabs.find((tab) => tab.id === active.activeTabId)?.entityId).toBe(
      entry?.entityId
    );

    const inspection = await call<{ bases: { text: string } }>('sequence_document', {
      documentId: entry?.entityId,
      operation: { kind: 'inspect' },
    });
    expect(inspection.bases.text.length).toBeGreaterThan(100);
    expect(
      readFileSync(resolveMigratedFixtureSequence(workspace.dir, workspace.gbFile), 'utf8')
    ).toContain(query);
    expect(errors).toEqual([]);
  } finally {
    await client.close();
  }
});
