// @electron-lane linux

import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { join } from 'node:path';
import { readFileSync, renameSync, writeFileSync } from 'node:fs';
import { test as base, expect } from './electron-fixtures';
import { createTestWorkspace, type TestWorkspace } from './fixtures/git-workspace';
import { createElectronMcpStdioTransport } from './helpers/mcp-stdio-launch';
import { resolveMigratedFixtureSequence } from './helpers/workspace-file-tree-readiness';

type SearchFixture = TestWorkspace & { secondary: TestWorkspace };

const test = base.extend<{ workspace: SearchFixture }>({
  // eslint-disable-next-line no-empty-pattern
  workspace: async ({}, use) => {
    const primary = createTestWorkspace({ name: 'agent-search-primary' });
    const secondary = createTestWorkspace({ name: 'agent-search-secondary' });
    const prepare = (workspace: TestWorkspace) => {
      const path = join(workspace.dir, 'SearchDup3215.gb');
      const bytes = readFileSync(workspace.gbFile, 'utf8').replaceAll('pUC19', 'SearchDup3215');
      renameSync(workspace.gbFile, path);
      writeFileSync(path, bytes);
      workspace.git('add -A');
      workspace.git('commit -m "Duplicate-name native search fixture"');
      return { ...workspace, gbFile: path, files: [path] };
    };
    const first = prepare(primary);
    const second = prepare(secondary);
    try {
      await use({ ...first, secondary: second });
    } finally {
      secondary.cleanup();
      primary.cleanup();
    }
  },
});

test.use({ sidecarOwnership: 'electron' });

type SearchEntry = {
  entityId: string;
  entityType: string;
  name: string;
  workspaceRoot: string;
  workspaceName: string;
};
type SearchPage = { results: SearchEntry[]; nextCursor: string | null };
type Project = { projectId: string; path: string; name: string; revision: string; state: string };
type Canvas = {
  focusedPanelId: string;
  panels: Array<{
    id: string;
    activeTabId: string | null;
    tabs: Array<{ id: string; entityId: string }>;
  }>;
};

test('human and agent workspace search share exact paged identities across project lifecycles', async ({
  page,
  workspace,
}) => {
  test.setTimeout(180_000);
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  async function callTool(name: string, input: Record<string, unknown>) {
    const client = new Client({ name: 'e2e3215-workspace-search-proof', version: '1.0.0' });
    try {
      await client.connect(await createElectronMcpStdioTransport(page));
      return await client.callTool({ name, arguments: input });
    } finally {
      await client.close();
    }
  }
  async function call<T>(name: string, input: Record<string, unknown>): Promise<T> {
    const response = await callTool(name, input);
    expect(response.isError, JSON.stringify(response)).not.toBe(true);
    expect(response.structuredContent).toMatchObject({ ok: true });
    return (response.structuredContent as { result: T }).result;
  }
  const query = 'SearchDup3215';
  const search = (input: Record<string, unknown> = {}) =>
    call<SearchPage>('search_workspace', { query, types: ['sequence'], ...input });
  const projects = () =>
    call<{ projects: Project[] }>('workspace_projects', {
      operation: { kind: 'list' },
    });
  await call('workspace_projects', {
    operation: {
      kind: 'import',
      source: {
        kind: 'local-folder',
        path: workspace.secondary.dir,
        name: 'Agent search secondary',
      },
    },
  });
  let secondProject = (await projects()).projects.find(
    (project) => project.name === 'Agent search secondary'
  )!;
  expect(secondProject).toBeTruthy();
  let matches: SearchEntry[] = [];
  await expect
    .poll(async () => {
      matches = (await search()).results;
      return matches.length;
    })
    .toBe(2);
  const primary = matches.find((entry) => entry.workspaceRoot === workspace.dir)!;
  const secondary = matches.find((entry) => entry.workspaceRoot === secondProject.path)!;
  expect(primary.entityId).not.toBe(secondary.entityId);
  expect(new Set(matches.map((entry) => entry.name)).size).toBe(1);

  const first = await search({ limit: 1 });
  expect(first.results).toHaveLength(1);
  expect(first.nextCursor).toBeTruthy();
  const second = await search({ limit: 1, cursor: first.nextCursor });
  expect(second.results).toHaveLength(1);
  expect(second.nextCursor).toBeNull();
  expect(new Set([...first.results, ...second.results].map((entry) => entry.entityId))).toEqual(
    new Set(matches.map((entry) => entry.entityId))
  );
  const scoped = await search({ project: secondProject.path });
  expect(scoped.results).toEqual([secondary]);

  await page.getByTestId('search-button').click();
  const input = page.getByPlaceholder('Search pages, sequences, primers...');
  await expect(input).toBeVisible();
  await input.fill(query);
  const buttons = page.getByRole('region', { name: 'Sequences' }).getByRole('button', {
    name: `Open ${secondary.name} (Sequence)`,
    exact: true,
  });
  await expect(buttons).toHaveCount(2);
  await buttons.filter({ hasText: secondary.workspaceName }).click();
  await expect(page.getByTestId('sequence-viewer-container')).toBeVisible();
  let canvas = await call<Canvas>('app_views', { operation: { kind: 'inspect' } });
  let active = canvas.panels.find((panel) => panel.id === canvas.focusedPanelId)!;
  expect(active.tabs.find((tab) => tab.id === active.activeTabId)?.entityId).toBe(
    secondary.entityId
  );

  await call('open_tab', { type: 'sequence', entityId: primary.entityId });
  canvas = await call<Canvas>('app_views', { operation: { kind: 'inspect' } });
  active = canvas.panels.find((panel) => panel.id === canvas.focusedPanelId)!;
  expect(active.tabs.find((tab) => tab.id === active.activeTabId)?.entityId).toBe(primary.entityId);
  const inspection = await call<{ bases: { text: string } }>('sequence_document', {
    documentId: primary.entityId,
    operation: { kind: 'inspect' },
  });
  expect(inspection.bases.text.length).toBeGreaterThan(100);
  for (const panel of canvas.panels)
    for (const tab of panel.tabs.filter((tab) =>
      [primary.entityId, secondary.entityId].includes(tab.entityId)
    ))
      await call('app_views', { operation: { kind: 'close', tabId: tab.id } });

  secondProject = (await projects()).projects.find(
    (project) => project.projectId === secondProject.projectId
  )!;
  await call('workspace_projects', {
    operation: {
      kind: 'archive',
      projectId: secondProject.projectId,
      expectedRevision: secondProject.revision,
    },
  });
  expect((await search()).results.map((entry) => entry.entityId)).toEqual([primary.entityId]);
  secondProject = (await projects()).projects.find(
    (project) => project.projectId === secondProject.projectId
  )!;
  expect(secondProject.state).toBe('archived');
  await call('workspace_projects', {
    operation: {
      kind: 'restore',
      projectId: secondProject.projectId,
      expectedRevision: secondProject.revision,
    },
  });
  await call('workspace_projects', {
    operation: { kind: 'open', projectId: secondProject.projectId },
  });
  await expect.poll(async () => (await search()).results.length).toBe(2);
  secondProject = (await projects()).projects.find(
    (project) => project.projectId === secondProject.projectId
  )!;
  const trashRefusal = await callTool('workspace_projects', {
    operation: {
      kind: 'trash',
      projectId: secondProject.projectId,
      expectedRevision: secondProject.revision,
    },
  });
  expect(trashRefusal.isError, JSON.stringify(trashRefusal)).toBe(true);
  expect(JSON.stringify(trashRefusal)).toContain('SAVED_ENTITY_CONTENT');
  expect(new Set((await search()).results.map((entry) => entry.entityId))).toEqual(
    new Set([primary.entityId, secondary.entityId])
  );
  expect(
    (await projects()).projects.find((project) => project.projectId === secondProject.projectId)
      ?.state
  ).toBe('active');
  expect(
    readFileSync(resolveMigratedFixtureSequence(workspace.dir, workspace.gbFile), 'utf8')
  ).toContain('SearchDup3215');
  expect(errors).toEqual([]);
  await expect(page.getByTestId('canvas-missing-file-tab')).toHaveCount(0);
  await expect(page.getByTestId('canvas-error-file-tab')).toHaveCount(0);
});
