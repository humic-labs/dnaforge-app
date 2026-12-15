// @electron-lane linux

import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { copyFileSync } from 'node:fs';
import { join } from 'node:path';
import { test as base, expect, fileTreeItemByName } from './electron-fixtures';
import { createTestWorkspace, fixturePath, type TestWorkspace } from './fixtures/git-workspace';
import { createElectronMcpStdioTransport } from './helpers/mcp-stdio-launch';

const fileName = 'Agent annotation tracks.gb';
const test = base.extend<{ workspace: TestWorkspace }>({
  // eslint-disable-next-line no-empty-pattern
  workspace: async ({}, use) => {
    const workspace = createTestWorkspace({ name: 'agent-annotation-tracks' });
    copyFileSync(fixturePath('mg1655Complete'), join(workspace.dir, fileName));
    workspace.git('add .');
    workspace.git('commit -m "Annotation track workflow fixture"');
    await use(workspace);
    workspace.cleanup();
  },
});

type TrackState = {
  revision: string;
  assembly: { accession: string } | null;
  tracks: Array<{ label: string; binding: { id: string; visible: boolean } }>;
};

test('human and agent annotation-track edits share revisions and survive reopening', async ({
  page,
}) => {
  test.setTimeout(180_000);
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  page.on('response', (response) => {
    if (response.url().includes('/mcp/') && response.status() >= 400)
      errors.push(`${response.status()} ${response.url()}`);
  });
  if (!(await page.getByRole('tree', { name: 'Project files' }).isVisible()))
    await page.getByTestId('files-button').click();
  const file = fileTreeItemByName(page, fileName);
  await expect(file).toBeVisible();
  await file.dblclick();
  await expect(page.getByTestId('sequence-viewer-container')).toBeVisible({ timeout: 60_000 });
  const client = new Client({ name: 'e2e3215-editing-lifecycle-proof', version: '1.0.0' });
  await client.connect(await createElectronMcpStdioTransport(page));
  async function call<T>(operation: Record<string, unknown>): Promise<T> {
    const response = await client.callTool({ name: 'app_views', arguments: { operation } });
    expect(response.isError, JSON.stringify(response)).not.toBe(true);
    expect(response.structuredContent).toMatchObject({ ok: true });
    return (response.structuredContent as { result: T }).result;
  }
  const target = async () => {
    const canvas = await call<{
      focusedPanelId: string;
      panels: Array<{ id: string; activeTabId: string; tabs: Array<{ id: string; type: string }> }>;
    }>({ kind: 'inspect' });
    const panel = canvas.panels.find((panel) => panel.id === canvas.focusedPanelId);
    const tab = panel?.tabs.find((tab) => tab.id === panel.activeTabId);
    expect(tab?.type).toBe('sequence');
    return tab!.id;
  };
  try {
    let tabId = await target();
    const inspect = () => call<TrackState>({ kind: 'inspect-tracks', tabId });
    await expect.poll(async () => (await inspect()).assembly?.accession).toBe('NC_000913.3');
    await page.getByTestId('annotation-tracks-toggle').click();
    await page.getByRole('button', { name: 'Use default tracks', exact: true }).click();
    let state = await inspect();
    const promoter = state.tracks.find((track) => track.binding.id === 'promoters');
    expect(promoter).toBeDefined();
    const toggle = page.getByRole('checkbox', { name: `Show ${promoter!.label}`, exact: true });
    await expect(toggle).toBeChecked();
    await page.keyboard.press('Escape');
    state = await call<TrackState>({
      kind: 'configure-tracks',
      tabId,
      expectedRevision: state.revision,
      command: { kind: 'set-visibility', trackId: 'promoters', visible: false },
    });
    await page.getByTestId('annotation-tracks-toggle').click();
    await expect(toggle).not.toBeChecked();
    await toggle.check();
    await page.keyboard.press('Escape');
    const stale = await client.callTool({
      name: 'app_views',
      arguments: {
        operation: {
          kind: 'configure-tracks',
          tabId,
          expectedRevision: state.revision,
          command: { kind: 'set-visibility', trackId: 'promoters', visible: false },
        },
      },
    });
    expect(stale.isError).toBe(true);
    expect(JSON.stringify(stale)).toContain('STALE_VIEW');
    await page.getByTestId('annotation-tracks-toggle').click();
    await expect(toggle).toBeChecked();
    await page.keyboard.press('Escape');
    state = await inspect();
    await call({
      kind: 'configure-tracks',
      tabId,
      expectedRevision: state.revision,
      command: { kind: 'set-visibility', trackId: 'promoters', visible: false },
    });
    await call({ kind: 'close', tabId });
    await file.dblclick();
    await expect(page.getByTestId('sequence-viewer-container')).toBeVisible({ timeout: 60_000 });
    tabId = await target();
    await expect
      .poll(
        async () =>
          (await inspect()).tracks.find((track) => track.binding.id === 'promoters')?.binding
            .visible
      )
      .toBe(false);
    await page.getByTestId('annotation-tracks-toggle').click();
    await expect(
      page.getByRole('checkbox', { name: `Show ${promoter!.label}`, exact: true })
    ).not.toBeChecked();
    expect(errors).toEqual([]);
  } finally {
    await client.close();
  }
});
