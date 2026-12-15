// @electron-lane linux

import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import type { JSONContent } from '@tiptap/core';
import type { Page } from '@playwright/test';
import type { TrackViewCommandResult } from '@waypoint/domain-services';
import { test as base, expect } from './electron-fixtures';
import { createTestWorkspace, type TestWorkspace } from './fixtures/git-workspace';
import { createElectronMcpStdioTransport } from './helpers/mcp-stdio-launch';
import { serializeNotebookMarkdown } from '../../apps/desktop/src/db/notebook-markdown-codec';
import {
  buildNotebookPackageMetadata,
  notebookPackagePaths,
  serializeNotebookPackageMetadata,
} from '../../apps/desktop/src/db/notebook-package';

const projectName = 'Pownall Figure 4N — Evo2 regulatory pilot';
const legacyTitle = 'Evo2 legacy workspace references';
const relativeFile = 'analyses/evo2-klf17/selection.json';
const relativeDirectory = 'analyses/evo2-klf17';
const relativeView = 'views/Evo2 at klf17 — Nanog peaks vs controls.dnaforge-track-view.json';
const resources = [
  { label: 'Original pilot selection', path: relativeFile },
  { label: 'Original saved track view', path: relativeView },
  { label: 'Original pilot directory', path: relativeDirectory },
];
const href = (path: string) =>
  `dnaforge-chat://workspace/${encodeURIComponent(projectName)}/${path.split('/').map(encodeURIComponent).join('/')}`;

function legacyFixture(workspace: TestWorkspace) {
  const root = join(workspace.dir, legacyTitle);
  const markdownFileName = `${legacyTitle}.md`;
  const serialized = serializeNotebookMarkdown({
    identity: { id: 'e2e4992-legacy-opaque-links', title: legacyTitle, formatVersion: 2 },
    content: {
      type: 'doc',
      content: [
        ...[
          ...resources,
          { label: 'Historical missing evidence', path: 'analyses/missing.json' },
        ].map(({ label, path }) => ({
          type: 'paragraph',
          content: [
            {
              type: 'mention',
              attrs: { entityType: 'reference', referenceUri: href(path), label },
            },
          ],
        })),
        { type: 'paragraph' },
      ],
    },
  });
  mkdirSync(join(root, '.forge'), { recursive: true });
  writeFileSync(
    join(root, '.forge/notebook.json'),
    serializeNotebookPackageMetadata(
      buildNotebookPackageMetadata({
        id: 'e2e4992-legacy-opaque-links',
        title: legacyTitle,
        markdownFileName,
      })
    )
  );
  writeFileSync(join(root, markdownFileName), serialized.markdown);
  for (const payload of serialized.payloads) {
    const path = join(root, payload.relativePath);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, payload.content);
  }
}

const test = base.extend<{ workspace: TestWorkspace }>({
  workspace: async ({ browserName: _browserName }, use) => {
    const workspace = createTestWorkspace({ name: 'e2e4992-resource-authority' });
    legacyFixture(workspace);
    try {
      await use(workspace);
    } finally {
      workspace.cleanup();
    }
  },
});
test.use({ sidecarOwnership: 'electron' });

interface Project {
  projectId: string;
  name: string;
  path: string;
  revision: string;
  mounted: boolean;
}
interface Notebook {
  pageId: string;
  revision: string;
  path: string;
  blocks?: Array<{ block: JSONContent }>;
}

async function connect(page: Page) {
  const client = new Client({ name: 'e2e4992-project-authority-proof', version: '1.0.0' });
  await client.connect(
    await createElectronMcpStdioTransport(page, { sessionAuthority: 'snapshot' })
  );
  return client;
}
async function call<T>(client: Client, name: string, args: Record<string, unknown>): Promise<T> {
  const response = await client.callTool({ name, arguments: args });
  expect(response.isError, JSON.stringify(response)).not.toBe(true);
  expect(response.structuredContent, JSON.stringify(response)).toMatchObject({ ok: true });
  return (response.structuredContent as { result: T }).result;
}
async function project(client: Client, projectId?: string) {
  return (
    await call<{ projects: Project[] }>(client, 'workspace_projects', {
      operation: { kind: 'list' },
    })
  ).projects.find((item) =>
    projectId ? item.projectId === projectId : item.name === projectName
  )!;
}
async function capture(page: Page, name: string, state: unknown) {
  await test.info().attach(name, { body: await page.screenshot(), contentType: 'image/png' });
  await test.info().attach(`${name}-state`, {
    body: Buffer.from(JSON.stringify(state, null, 2)),
    contentType: 'application/json',
  });
}

test('the same native agent grant survives adding and hiding a registered project', async ({
  page,
  workspace,
}) => {
  test.setTimeout(150_000);
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  const client = await connect(page);
  try {
    await call(client, 'get_workspace', {});
    await capture(page, 'before-project-attachment', {
      roots: await page.evaluate(() => window.__test!.getWorkspaceRootPaths()),
    });
    await page.evaluate(async (name) => {
      const created = await window.electronAPI.workspace.createEmptyWorkspace({ name });
      const opened = await window.__test!.openProjectSourceForTest(
        { kind: 'local-folder', path: created.rootPath, name },
        { inPlace: true, makeCurrent: true, telemetrySource: 'e2e' }
      );
      if (!opened) throw new Error('Human project loader did not attach the new native project.');
    }, projectName);
    const afterAdd = await client.callTool({ name: 'get_workspace', arguments: {} });
    await capture(page, 'same-grant-after-project-attachment', afterAdd);
    expect(afterAdd.isError, JSON.stringify(afterAdd)).not.toBe(true);
    let created = await project(client);
    const notebook = await call<Notebook>(client, 'notebook_document', {
      operation: {
        kind: 'create',
        title: 'Hidden project native notebook',
        destinationProject: created.path,
      },
    });
    created = await project(client);
    await call(client, 'workspace_projects', {
      operation: {
        kind: 'close',
        projectId: created.projectId,
        expectedRevision: created.revision,
      },
    });
    await expect
      .poll(() =>
        page.evaluate((root) => window.__test!.getWorkspaceRootPaths().includes(root), created.path)
      )
      .toBe(false);
    const hidden = await call<Notebook>(client, 'notebook_document', {
      pageId: notebook.pageId,
      operation: { kind: 'inspect' },
    });
    expect(hidden.pageId).toBe(notebook.pageId);
    await call(client, 'get_workspace', {});
    await capture(page, 'same-grant-reads-undisplayed-project', {
      created,
      hidden,
      roots: await page.evaluate(() => window.__test!.getWorkspaceRootPaths()),
    });
    expect(readFileSync(workspace.gbFile).byteLength).toBeGreaterThan(0);
    expect(errors).toEqual([]);
  } finally {
    await client.close();
  }
});

test('saved workspace links recover and newly authored links open exact hidden project resources', async ({
  electronApp,
  page,
  workspace,
}) => {
  test.setTimeout(300_000);
  const errors: string[] = [],
    failedRequests: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  page.on('response', (response) => {
    if (response.status() >= 400 && /\/external\/|\/genome\/|\/tiles\//u.test(response.url()))
      failedRequests.push(`${response.status()} ${response.url()}`);
  });
  const setup = await connect(page);
  let target: Project;
  try {
    await call(setup, 'workspace_projects', { operation: { kind: 'create', name: projectName } });
  } finally {
    await setup.close();
  }
  const client = await connect(page);
  try {
    target = await project(client);
    mkdirSync(join(target.path, relativeDirectory), { recursive: true });
    mkdirSync(join(target.path, 'views'));
    writeFileSync(join(target.path, relativeFile), '{"selection":"klf17","proof":"E2E-4992"}\n');
    const fasta = join(target.path, 'Synthetic reference.fa'),
      signal = join(target.path, 'Measured signal.bw');
    writeFileSync(fasta, `>chr1\n${'ACGT'.repeat(250)}\n>chr2\n${'AGCT'.repeat(500)}\n`);
    copyFileSync(resolve('e2e/electron/fixtures/agent-track-view-signal.bw'), signal);
    const imported = await page.evaluate(
      (sourcePath) =>
        window.electronAPI.referenceAssets.importLocal({
          operationId: 'e2e4992-reference',
          themeMode: 'light',
          sourcePath,
        }),
      fasta
    );
    expect(imported.status).toBe('ready');
    if (imported.status !== 'ready') throw new Error('Synthetic reference import failed.');
    const view = await call<TrackViewCommandResult>(client, 'track_views', {
      operation: 'create',
      project: target.path,
      referenceId: imported.entry.id,
      requestId: 'e2e4992-view',
      name: 'Evo2 at klf17 — Nanog peaks vs controls',
      path: relativeView,
      viewport: { chrom: 'chr2', start0: 0, end0: 100 },
      tracks: [
        {
          source: { kind: 'path', path: signal },
          format: 'bigwig',
          label: 'Measured signal',
          color: '#d97706',
          heightPx: 120,
          range: { min: 0, max: 12 },
        },
      ],
    });
    const found = await call<{ results: Array<{ entityId: string }> }>(client, 'search_workspace', {
      query: legacyTitle,
      types: ['notebook'],
      project: workspace.dir,
    });
    expect(found.results).toHaveLength(1);
    const legacyId = found.results[0].entityId;
    const legacyPath = join(workspace.dir, legacyTitle, `${legacyTitle}.md`);
    const originalBytes = readFileSync(legacyPath);
    await call(client, 'open_tab', { type: 'page', entityId: legacyId, label: legacyTitle });
    const editor = page
      .getByTestId(`tab-content-container-${legacyId}`)
      .locator('.ProseMirror[contenteditable="true"]');
    await expect(editor).toBeVisible();
    await expect(editor.getByTestId('mention-chip')).toHaveCount(4);
    for (const item of resources)
      await expect(
        editor.getByTestId('mention-chip').filter({ hasText: item.label })
      ).not.toHaveAttribute('aria-busy', 'true');
    await capture(page, 'legacy-original-workspace-links', {
      target,
      view,
      legacyId,
      uris: resources.map((item) => href(item.path)),
    });
    for (const item of resources)
      await expect(
        editor.getByTestId('mention-chip').filter({ hasText: item.label })
      ).not.toHaveAttribute('aria-disabled', 'true');
    await expect(
      editor.getByTestId('mention-chip').filter({ hasText: 'Historical missing evidence' })
    ).toHaveAttribute('aria-disabled', 'true');
    expect(readFileSync(legacyPath)).toEqual(originalBytes);
    await editor.locator('p').last().click();
    await page.keyboard.press('End');
    await page.keyboard.press('Enter');
    await page.keyboard.type('Unrelated human edit preserves historical evidence.');
    await page.keyboard.press(process.platform === 'darwin' ? 'Meta+s' : 'Control+s');
    await expect
      .poll(() => readFileSync(legacyPath, 'utf8'))
      .toContain('Unrelated human edit preserves historical evidence.');
    const migrated = await call<Notebook>(client, 'notebook_document', {
      pageId: legacyId,
      operation: { kind: 'inspect' },
    });
    const migratedNodes = migrated.blocks?.flatMap(({ block }) => block.content ?? []) ?? [];
    for (const item of resources) {
      const mention = migratedNodes.find((node) => node.attrs?.label === item.label);
      expect(mention).toMatchObject({
        type: 'mention',
        attrs: {
          entityType: 'project-resource',
          resourceReference: { projectId: target.projectId },
        },
      });
    }
    expect(
      migratedNodes.find((node) => node.attrs?.label === 'Historical missing evidence')
    ).toMatchObject({
      attrs: { entityType: 'reference', referenceUri: href('analyses/missing.json') },
    });
    const notebook = await call<Notebook>(client, 'notebook_document', {
      operation: {
        kind: 'create',
        title: 'New portable workspace references',
        destinationProject: workspace.dir,
      },
    });
    const blocks = resources.map(({ label, path }) => ({
      type: 'paragraph',
      content: [
        { type: 'text', text: label, marks: [{ type: 'link', attrs: { href: href(path) } }] },
      ],
    }));
    const edited = await call<Notebook>(client, 'notebook_document', {
      pageId: notebook.pageId,
      expectedRevision: notebook.revision,
      operation: { kind: 'splice-blocks', index: 0, deleteCount: 1, blocks },
    });
    await call(client, 'notebook_document', {
      pageId: notebook.pageId,
      expectedRevision: edited.revision,
      operation: { kind: 'save' },
    });
    target = await project(client);
    await call(client, 'workspace_projects', {
      operation: {
        kind: 'rename',
        projectId: target.projectId,
        expectedRevision: target.revision,
        name: 'Renamed Evo2 regulatory pilot',
      },
    });
    target = await project(client, target.projectId);
    expect(target.name).toBe('Renamed Evo2 regulatory pilot');
    await call(client, 'workspace_projects', {
      operation: { kind: 'close', projectId: target.projectId, expectedRevision: target.revision },
    });
    await expect
      .poll(() =>
        page.evaluate((root) => window.__test!.getWorkspaceRootPaths().includes(root), target.path)
      )
      .toBe(false);
    const inspected = await call<TrackViewCommandResult>(client, 'track_views', {
      operation: 'inspect',
      project: target.path,
      path: view.path,
    });
    expect(inspected.documentId).toBe(view.documentId);
    await call(client, 'open_tab', { type: 'page', entityId: legacyId, label: legacyTitle });
    const restoredLegacy = page
      .getByTestId(`tab-content-container-${legacyId}`)
      .locator('.ProseMirror[contenteditable="true"]');
    for (const item of resources) {
      const chip = restoredLegacy.getByTestId('mention-chip').filter({ hasText: item.label });
      await expect(chip).not.toHaveAttribute('aria-busy', 'true');
      await expect(chip).not.toHaveAttribute('aria-disabled', 'true');
    }
    await capture(page, 'legacy-links-retain-owning-project-after-rename', { target, migrated });
    await restoredLegacy
      .getByTestId('mention-chip')
      .filter({ hasText: 'Original saved track view' })
      .click();
    await expect(page.getByTestId('indexed-genome-tab')).toHaveAttribute(
      'data-coordinate-ready',
      'true',
      { timeout: 60_000 }
    );
    await expect(page.getByRole('checkbox', { name: 'Show Measured signal' })).toBeChecked();
    target = await project(client, target.projectId);
    await call(client, 'workspace_projects', {
      operation: { kind: 'close', projectId: target.projectId, expectedRevision: target.revision },
    });
    await expect
      .poll(() =>
        page.evaluate((root) => window.__test!.getWorkspaceRootPaths().includes(root), target.path)
      )
      .toBe(false);
    await call(client, 'open_tab', {
      type: 'page',
      entityId: notebook.pageId,
      label: 'New portable workspace references',
    });
    const newEditor = page
      .getByTestId(`tab-content-container-${notebook.pageId}`)
      .locator('.ProseMirror[contenteditable="true"]');
    for (const item of resources) {
      await expect(
        newEditor.getByTestId('mention-chip').filter({ hasText: item.label })
      ).not.toHaveAttribute('aria-busy', 'true');
      await expect(
        newEditor.getByTestId('mention-chip').filter({ hasText: item.label })
      ).not.toHaveAttribute('aria-disabled', 'true');
    }
    await newEditor
      .getByTestId('mention-chip')
      .filter({ hasText: 'Original saved track view' })
      .click();
    await expect(page.getByTestId('indexed-genome-tab')).toHaveAttribute(
      'data-coordinate-ready',
      'true',
      { timeout: 60_000 }
    );
    await expect(page.getByRole('checkbox', { name: 'Show Measured signal' })).toBeChecked();
    await expect
      .poll(
        () =>
          page.evaluate((trackId) => {
            const renderer = (
              window as unknown as {
                __webglRenderer?: {
                  getTrackDiagnostics(id: string): { mode?: string; barCount?: number } | null;
                };
              }
            ).__webglRenderer;
            const presented = renderer?.getTrackDiagnostics(trackId);
            return presented?.mode === 'signal' ? (presented.barCount ?? 0) : 0;
          }, view.tracks![0].trackId),
        { timeout: 60_000 }
      )
      .toBeGreaterThan(0);
    await call(client, 'open_tab', { type: 'page', entityId: notebook.pageId });
    await newEditor
      .getByTestId('mention-chip')
      .filter({ hasText: 'Original pilot selection' })
      .click();
    await expect
      .poll(() =>
        page.evaluate(
          (path) =>
            Object.values(window.__test!.getCanvasStore().panels).some((panel) =>
              panel.tabs.some((tab) => tab.entityId === path)
            ),
          join(target.path, relativeFile)
        )
      )
      .toBe(true);
    await call(client, 'open_tab', { type: 'page', entityId: notebook.pageId });
    await newEditor
      .getByTestId('mention-chip')
      .filter({ hasText: 'Original pilot directory' })
      .click();
    await expect
      .poll(() =>
        page.evaluate(
          () =>
            (
              window as unknown as {
                __workspaceStore: { getState(): { selectedPath: string | null } };
              }
            ).__workspaceStore.getState().selectedPath
        )
      )
      .toBe(join(target.path, relativeDirectory));
    await capture(page, 'opened-exact-registered-project-resources', {
      target,
      view,
      notebook,
      failedRequests,
      errors,
    });
    const copiedLinks = Array.from(
      readFileSync(notebookPackagePaths(notebook.path).markdownPath, 'utf8').matchAll(
        /\[([^\]]+)\]\((dnaforge-chat:\/\/project-resource\/[^)\s]+)\)/gu
      ),
      (match) => ({ label: match[1], href: match[2] })
    );
    expect(copiedLinks).toHaveLength(3);
    const conversationId = 'e2e4992-copied-notebook-chat';
    const assistantId = 'e2e4992-copied-notebook-assistant';
    const chatTitle = 'Copied notebook resource links';
    const answer = [
      'Copied canonical notebook evidence',
      ...copiedLinks.map((link) => `[${link.label}](${link.href})`),
    ].join('\n\n');
    const referenceRowsBefore = await page.evaluate(() =>
      window.electronAPI.db.select<Array<{ id: string }>>(
        'SELECT id FROM entity_references ORDER BY id',
        []
      )
    );
    await page.evaluate(
      async ({ conversationId, assistantId, chatTitle, answer, workspacePath }) => {
        const app = window as unknown as {
          __chatStore: { getState(): { loadConversations(): Promise<void> } };
          __test: { openChatTab(): void };
        };
        const now = Date.now();
        await window.electronAPI.db.execute(
          'INSERT INTO conversations (id,title,workspace_path,created_at,updated_at) VALUES(?,?,?,?,?)',
          [conversationId, chatTitle, workspacePath, now, now]
        );
        await window.electronAPI.db.execute(
          "INSERT INTO messages(id,conversation_id,turn_id,role,content,tool_name,tool_call_id,created_at) VALUES(?,?,NULL,'user',?,NULL,NULL,?),(?,?,NULL,'assistant',?,NULL,NULL,?)",
          [
            `${assistantId}-user`,
            conversationId,
            'Show the copied saved evidence.',
            now,
            assistantId,
            conversationId,
            answer,
            now + 1,
          ]
        );
        await app.__chatStore.getState().loadConversations();
        app.__test.openChatTab();
      },
      { conversationId, assistantId, chatTitle, answer, workspacePath: target.path }
    );
    await page.getByTestId('ai-history-button').click();
    await page
      .getByRole('button', { name: `Open conversation: ${chatTitle}`, exact: true })
      .click();
    const assistant = page
      .getByTestId('assistant-message')
      .filter({ hasText: 'Copied canonical notebook evidence' });
    await expect(assistant).toBeVisible();
    const chatChips = assistant.locator('[data-testid^="inline-project-resource-chip-"]');
    await expect(chatChips).toHaveCount(3);
    for (let index = 0; index < copiedLinks.length; index++) {
      await expect(chatChips.nth(index)).not.toHaveAttribute('aria-busy', 'true');
      await expect(chatChips.nth(index)).not.toHaveAttribute('aria-disabled', 'true');
    }
    expect(
      await page.evaluate(() =>
        window.electronAPI.db.select<Array<{ id: string }>>(
          'SELECT id FROM entity_references ORDER BY id',
          []
        )
      )
    ).toEqual(referenceRowsBefore);
    target = await project(client, target.projectId);
    await call(client, 'workspace_projects', {
      operation: { kind: 'close', projectId: target.projectId, expectedRevision: target.revision },
    });
    await expect
      .poll(() =>
        page.evaluate((path) => window.__test!.getWorkspaceRootPaths().includes(path), target.path)
      )
      .toBe(false);
    await capture(page, 'copied-notebook-links-in-native-chat', {
      conversationId,
      answer,
      copiedLinks,
      target,
    });
    const viewChip = chatChips.nth(
      copiedLinks.findIndex((link) => link.label === 'Original saved track view')
    );
    await viewChip.click();
    await expect(page.getByTestId('indexed-genome-tab')).toHaveAttribute(
      'data-coordinate-ready',
      'true',
      { timeout: 60_000 }
    );
    await expect
      .poll(() =>
        page.evaluate(
          (entityId) =>
            Object.values(window.__test!.getCanvasStore().panels).some((panel) =>
              panel.tabs.some((tab) => tab.id === panel.activeTabId && tab.entityId === entityId)
            ),
          view.documentId!
        )
      )
      .toBe(true);
    await expect(page.getByRole('checkbox', { name: 'Show Measured signal' })).toBeChecked();
    await expect
      .poll(
        () =>
          page.evaluate((trackId) => {
            const renderer = (
              window as unknown as {
                __webglRenderer?: {
                  getTrackDiagnostics(id: string): { mode?: string; barCount?: number } | null;
                };
              }
            ).__webglRenderer;
            const presented = renderer?.getTrackDiagnostics(trackId);
            return presented?.mode === 'signal' ? (presented.barCount ?? 0) : 0;
          }, view.tracks![0].trackId),
        { timeout: 60_000 }
      )
      .toBeGreaterThan(0);
    const fileChip = chatChips.nth(
      copiedLinks.findIndex((link) => link.label === 'Original pilot selection')
    );
    const chat = page.getByTestId('full-chat-view').filter({ has: assistant });
    const nativeWindow = await electronApp.browserWindow(page);
    const previousSize = await nativeWindow.evaluate((window) => window.getSize());
    await nativeWindow.evaluate((window) => window.setSize(820, 800));
    const historyToggle = page.getByTestId('ai-history-button').filter({ visible: true });
    const wasPinned = (await chat.getAttribute('data-history-pinned')) === 'true';
    if (!wasPinned) await historyToggle.click();
    await expect(chat).toHaveAttribute('data-history-pinned', 'true');
    await expect
      .poll(() =>
        chat
          .getByTestId('chat-transcript-rail')
          .evaluate((rail) => rail.getBoundingClientRect().width)
      )
      .toBeLessThan(480);
    await fileChip.scrollIntoViewIfNeeded();
    const measureFileChip = () =>
      fileChip.evaluate((chip) => {
        const transcript = chip.closest('[data-testid="chat-messages-scroll"]');
        if (!transcript) throw new Error('Copied file chip is outside the chat transcript');
        const { x, y } = chip.getBoundingClientRect();
        return { x, y, overflow: transcript.scrollWidth - transcript.clientWidth };
      });
    const beforeHover = await measureFileChip();
    await fileChip.hover();
    await expect(fileChip).toHaveAttribute('aria-describedby', /^entity-reference-detail-/);
    const detailId = await fileChip.getAttribute('aria-describedby');
    await expect(page.getByRole('tooltip').and(page.locator(`[id="${detailId}"]`))).toBeVisible();
    const afterHover = await measureFileChip();
    expect(afterHover.overflow).toBeLessThanOrEqual(beforeHover.overflow);
    expect(Math.abs(afterHover.x - beforeHover.x)).toBeLessThanOrEqual(1);
    expect(Math.abs(afterHover.y - beforeHover.y)).toBeLessThanOrEqual(1);
    await capture(page, 'copied-file-chip-hover-in-narrow-pinned-chat', {
      beforeHover,
      afterHover,
    });
    await fileChip.click();
    await expect
      .poll(() =>
        page.evaluate(
          (path) =>
            Object.values(window.__test!.getCanvasStore().panels).some((panel) =>
              panel.tabs.some((tab) => tab.id === panel.activeTabId && tab.entityId === path)
            ),
          join(target.path, relativeFile)
        )
      )
      .toBe(true);
    if (!wasPinned) await historyToggle.click();
    await nativeWindow.evaluate(
      (window, [width, height]) => window.setSize(width, height),
      previousSize
    );
    const directoryResetPath = join(target.path, 'analyses');
    expect(directoryResetPath).not.toBe(join(target.path, relativeDirectory));
    if (!(await page.getByTestId('files-sidebar').isVisible()))
      await page.getByTestId('files-button').click();
    await expect(page.getByTestId('files-sidebar')).toBeVisible();
    await page
      .locator(
        `[data-testid="file-tree-item"][data-entry-path=${JSON.stringify(directoryResetPath)}]`
      )
      .click();
    await expect
      .poll(() =>
        page.evaluate(
          () =>
            (
              window as unknown as {
                __workspaceStore: { getState(): { selectedPath: string | null } };
              }
            ).__workspaceStore.getState().selectedPath
        )
      )
      .toBe(directoryResetPath);
    await chatChips
      .nth(copiedLinks.findIndex((link) => link.label === 'Original pilot directory'))
      .click();
    await expect
      .poll(() =>
        page.evaluate(
          () =>
            (
              window as unknown as {
                __workspaceStore: { getState(): { selectedPath: string | null } };
              }
            ).__workspaceStore.getState().selectedPath
        )
      )
      .toBe(join(target.path, relativeDirectory));
    const persistedChat = await page.evaluate(
      async (messageId) => ({
        messages: await window.electronAPI.db.select<Array<{ content: string }>>(
          'SELECT content FROM messages WHERE id=?',
          [messageId]
        ),
        references: await window.electronAPI.db.select<Array<{ reference_id: string }>>(
          'SELECT reference_id FROM message_references WHERE message_id=?',
          [messageId]
        ),
      }),
      assistantId
    );
    expect(persistedChat).toEqual({ messages: [{ content: answer }], references: [] });
    await capture(page, 'native-chat-opens-copied-exact-project-resources', {
      conversationId,
      persistedChat,
      target,
      view,
      failedRequests,
      errors,
    });
    expect(errors).toEqual([]);
    expect(failedRequests).toEqual([]);
  } finally {
    await client.close();
  }
});
