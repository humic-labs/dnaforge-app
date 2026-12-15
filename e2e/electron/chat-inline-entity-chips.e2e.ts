// @electron-lane linux
import { waitForAgentCallerReady } from './helpers/agent-caller-ready';
import { copyFileSync, existsSync, mkdirSync, rmSync, writeFileSync } from 'fs';
import { basename, dirname, extname, join, relative } from 'path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';

import {
  ELECTRON_E2E_API_PORT,
  fileTreeItemByName,
  test,
  expect,
  type ElectronTestFixtures,
} from './electron-fixtures';
import { assertCanvasHasContentEventually } from '../helpers/canvas-pixel-assertions';
import {
  CONVERSATION_TITLE_REQUEST_MARKER,
  approveExpectedToolMutations,
  createTextSSE,
  createToolCallSSE,
  getCapturedToolRequests,
  sendWhenReady,
  setupCapturingToolLLM,
} from './helpers/ai-tool-call-mock';
import { createElectronMcpStdioTransport } from './helpers/mcp-stdio-launch';
import { createTestWorkspace, type TestWorkspace } from './fixtures/git-workspace';
import { resolveMigratedFixtureSequence } from './helpers/workspace-file-tree-readiness';
import { declareStandaloneCoordinateFiles } from './helpers/standalone-coordinate-fixture';
import { sequencePackageFixtureDocument } from '../../apps/desktop/src/test/scenarios/sequence-package-fixture';
import { showStructureSequence } from './helpers/structure-viewer-controls';
import { prepareEntityReferenceRow } from '../../apps/desktop/src/shared/entity-reference-ipc';

type ElectronPage = ElectronTestFixtures['page'];

const structureWorkspaceTest = test.extend<{ workspace: TestWorkspace }>({
  // eslint-disable-next-line no-empty-pattern
  workspace: async ({}, use) => {
    const workspace = createTestWorkspace({
      name: 'e2e2302-structure',
      fixture: 'structure1fs0Pdb',
    });
    try {
      declareStandaloneCoordinateFiles(workspace, [basename(workspace.gbFile)]);
      await use(workspace);
    } finally {
      workspace.cleanup();
    }
  },
});

interface WorkspaceStateForTest {
  folders: Array<{ name: string; path: string; pinned?: boolean }>;
  selectedPath: string | null;
}

async function openPersistedChat(page: ElectronPage): Promise<string> {
  await waitForAgentCallerReady(page);
  return page.evaluate(async () => {
    const app = window as unknown as {
      __chatStore: {
        getState: () => { newConversation: (workspacePath: string | null) => Promise<string> };
      };
      __workspaceStore: { getState: () => WorkspaceStateForTest };
      __test: { getCanvasStore: () => { openChatTab: (conversationId: string) => unknown } };
    };
    const workspacePath =
      app.__workspaceStore.getState().folders.find((folder) => !folder.pinned)?.path ?? null;
    const conversationId = await app.__chatStore.getState().newConversation(workspacePath);
    app.__test.getCanvasStore().openChatTab(conversationId);
    return conversationId;
  });
}

async function readWorkspaceRootName(page: ElectronPage, rootPath: string): Promise<string> {
  return page.evaluate((path) => {
    const folders = (
      window as unknown as { __workspaceStore: { getState: () => WorkspaceStateForTest } }
    ).__workspaceStore.getState().folders;
    const root = folders.find((folder) => folder.path === path);
    if (!root) throw new Error(`Workspace root is not mounted: ${path}`);
    return root.name;
  }, rootPath);
}

async function waitForCatalogedSequenceDocumentId(
  page: ElectronPage,
  filePath: string
): Promise<string> {
  await expect
    .poll(
      () =>
        page.evaluate((path) => window.__test!.resolveSequenceDocumentIdForSource(path), filePath),
      {
        message: `waiting for workspace catalog to index ${filePath}`,
        timeout: 20_000,
      }
    )
    .not.toBeNull();
  const documentId = await page.evaluate(
    (path) => window.__test!.resolveSequenceDocumentIdForSource(path),
    filePath
  );
  if (!documentId) throw new Error(`Workspace catalog lost the indexed document: ${filePath}`);
  return documentId;
}

async function replaceMountedWorkspace(
  page: ElectronPage,
  oldPath: string,
  newPath: string,
  name: string
): Promise<void> {
  const mountedOriginalPath = await page.evaluate(async (path) => {
    await window.__test!.mountFolderInPlace(path);
    return window.__test!.getWorkspaceRootPaths().includes(path);
  }, newPath);
  expect(mountedOriginalPath).toBe(true);
  await page.evaluate(
    async ({ oldPath: previousPath, newPath: replacementPath, rootName }) => {
      await (
        window as unknown as {
          __test: {
            setCompatibilityWorkspacePathForTest: (path: string) => Promise<void>;
          };
        }
      ).__test.setCompatibilityWorkspacePathForTest(replacementPath);

      await new Promise<void>((resolve) =>
        window.requestAnimationFrame(() => window.requestAnimationFrame(() => resolve()))
      );
      const store = (
        window as unknown as {
          __workspaceStore: {
            getState: () => {
              folders: Array<{ path: string; name: string }>;
              addFolder: (path: string, name?: string) => void;
              removeFolder: (path: string) => void;
            };
          };
        }
      ).__workspaceStore;
      const mountedReplacement = store
        .getState()
        .folders.find((folder) => folder.path === replacementPath);
      if (mountedReplacement && mountedReplacement.name !== rootName) {
        store.getState().removeFolder(replacementPath);
      }
      if (!store.getState().folders.some((folder) => folder.path === replacementPath)) {
        store.getState().addFolder(replacementPath, rootName);
      }
      store.getState().removeFolder(previousPath);
    },
    { oldPath, newPath, rootName: name }
  );
}

async function waitForTurnToSettle(page: ElectronPage, conversationId: string): Promise<void> {
  await expect
    .poll(
      () =>
        page.evaluate((id) => {
          const state = (
            window as unknown as {
              __chatStore: {
                getState: () => {
                  _convStates: Map<string, { isLoading: boolean; isStreaming: boolean }>;
                };
              };
            }
          ).__chatStore
            .getState()
            ._convStates.get(id);
          return state ? state.isLoading || state.isStreaming : true;
        }, conversationId),
      { timeout: 30_000 }
    )
    .toBe(false);
}

async function openHistory(page: ElectronPage): Promise<void> {
  const panel = page.getByTestId('ai-history-panel');
  if (await panel.isVisible()) return;
  await page.getByTestId('ai-history-button').click({ force: true });
  await expect(panel).toBeVisible();
}

async function switchConversation(
  page: ElectronPage,
  conversationId: string,
  title: string
): Promise<void> {
  await openHistory(page);
  const conversation = page.locator(
    `[data-testid="conversation-item"][data-conversation-id="${conversationId}"]`
  );
  await expect(conversation).toBeVisible();
  await expect(conversation).toContainText(title);
  await conversation.click({ force: true });
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          (
            window as unknown as {
              __chatStore: { getState: () => { currentConversationId: string | null } };
            }
          ).__chatStore.getState().currentConversationId
      )
    )
    .toBe(conversationId);
}

async function closeSequenceTab(page: ElectronPage, path: string): Promise<void> {
  await page.evaluate((entityId) => {
    type CanvasTab = { id: string; type: string; entityId: string };
    type CanvasPanel = { id: string; tabs: CanvasTab[] };
    const canvas = (
      window as unknown as {
        __canvasStore: {
          getState: () => {
            panels: Record<string, CanvasPanel>;
            closeTab: (panelId: string, tabId: string) => void;
          };
        };
      }
    ).__canvasStore.getState();
    for (const panel of Object.values(canvas.panels)) {
      const tab = panel.tabs.find(
        (candidate) => candidate.type === 'sequence' && candidate.entityId === entityId
      );
      if (tab) {
        canvas.closeTab(panel.id, tab.id);
        return;
      }
    }
    throw new Error(`No sequence tab to close: ${entityId}`);
  }, path);
}

interface ConvertedSequencePackage {
  root: string;
  name: string;
  product: string;
}

async function convertedSequencePackage(
  workspace: TestWorkspace
): Promise<ConvertedSequencePackage> {
  await expect
    .poll(
      () => {
        try {
          const product = resolveMigratedFixtureSequence(workspace.dir, workspace.gbFile);
          const root = dirname(product);
          return root !== workspace.dir && existsSync(join(root, '.forge', 'plasmid.json'))
            ? product
            : null;
        } catch {
          return null;
        }
      },
      {
        message: `waiting for ${workspace.gbFile} to become a sequence package`,
        timeout: 30_000,
      }
    )
    .not.toBeNull();
  workspace.gbFile = resolveMigratedFixtureSequence(workspace.dir, workspace.gbFile);
  const root = dirname(workspace.gbFile);
  return { root, name: relative(workspace.dir, root), product: workspace.gbFile };
}

function createReplacementPackage(
  replacementRoot: string,
  source: ConvertedSequencePackage,
  documentId: string
): ConvertedSequencePackage {
  const root = join(replacementRoot, source.name);
  const product = join(root, basename(source.product));
  mkdirSync(join(root, '.forge'), { recursive: true });
  copyFileSync(source.product, product);
  writeFileSync(
    join(root, '.forge', 'plasmid.json'),
    sequencePackageFixtureDocument({
      id: documentId,
      name: source.name,
      productFile: basename(source.product),
    })
  );
  return { root, name: source.name, product };
}

function inlineAnswer(rootName: string, fileName: string): string {
  const root = encodeURIComponent(rootName);
  const file = encodeURIComponent(fileName);
  return (
    `Open [the pUC19 sequence](dnaforge-chat://entity/sequence/${root}/${file}) ` +
    `or [show it in Explorer](dnaforge-chat://workspace/${root}/${file}).`
  );
}

async function readCapturedChatRequestCount(page: ElectronPage): Promise<number> {
  const bodies = await getCapturedToolRequests(page);

  return bodies.filter((body) => !body.includes(CONVERSATION_TITLE_REQUEST_MARKER)).length;
}

async function waitForElectronMcpBridge(page: ElectronPage): Promise<void> {
  await expect
    .poll(
      () =>
        fetch(`http://127.0.0.1:${ELECTRON_E2E_API_PORT}/health`)
          .then((response) => response.ok)
          .catch(() => false),
      { timeout: 60_000, message: 'the isolated Electron sidecar never became healthy' }
    )
    .toBe(true);
  await expect
    .poll(
      () =>
        page.evaluate(async () => {
          try {
            const getLaunch = (
              window as unknown as {
                electronAPI?: {
                  agentSdk?: { getMcpBridgeLaunchForTest?: () => Promise<unknown> };
                };
              }
            ).electronAPI?.agentSdk?.getMcpBridgeLaunchForTest;
            return getLaunch ? Boolean(await getLaunch()) : false;
          } catch {
            return false;
          }
        }),
      { timeout: 30_000, message: 'Electron main never published its authenticated MCP launch' }
    )
    .toBe(true);
}

test.describe('inline entity chips (Electron)', () => {
  test('persisted inline Folder cards match sent attachment fill and stroke after replay', async ({
    page,
    workspace,
  }) => {
    test.setTimeout(90_000);
    const errors: string[] = [];
    page.on('pageerror', (error) => errors.push(error.message));
    const folderPath = join(workspace.dir, 'Results');
    mkdirSync(folderPath, { recursive: true });
    writeFileSync(join(workspace.dir, 'Analysis.csv'), 'position,value\n1,2\n');
    const conversationId = await openPersistedChat(page);
    const rootName = await readWorkspaceRootName(page, workspace.dir);
    const assistantId = crypto.randomUUID();
    const now = Date.now();
    const content = `Review [Results](dnaforge-chat://workspace/${encodeURIComponent(rootName)}/Results).`;
    const reference = prepareEntityReferenceRow(
      {
        entityType: 'file',
        displayLabel: 'Analysis',
        locator: `git://${rootName}/Analysis.csv`,
        source: 'ai',
        workspaceScope: `folders:${JSON.stringify([workspace.dir])}`,
        workspaceRootPath: workspace.dir,
      },
      { now }
    );
    await page.evaluate(
      async ({ conversationId, assistantId, content, reference, now }) => {
        const db = window.electronAPI.db;
        await db.execute('UPDATE conversations SET title = ? WHERE id = ?', [
          'Embedded card parity',
          conversationId,
        ]);
        await db.execute(
          'INSERT INTO messages (id, conversation_id, turn_id, role, content, tool_name, tool_call_id, created_at) VALUES (?, ?, NULL, ?, ?, NULL, NULL, ?)',
          [crypto.randomUUID(), conversationId, 'user', 'Where are the results?', now]
        );
        await db.execute(
          'INSERT INTO messages (id, conversation_id, turn_id, role, content, tool_name, tool_call_id, created_at) VALUES (?, ?, NULL, ?, ?, NULL, NULL, ?)',
          [assistantId, conversationId, 'assistant', content, now + 1]
        );
        await db.createEntityReference(reference);
        await db.execute(
          'INSERT INTO message_references (message_id, reference_id, position) VALUES (?, ?, 0)',
          [assistantId, reference.id]
        );
      },
      { conversationId, assistantId, content, reference, now }
    );
    const persisted = () =>
      page.evaluate(
        (messageId) =>
          window.electronAPI.db.select<
            Array<{ content: string; referenceId: string; entityType: string; locator: string }>
          >(
            'SELECT m.content, er.id AS referenceId, er.entity_type AS entityType, er.locator FROM messages m JOIN message_references mr ON mr.message_id = m.id JOIN entity_references er ON er.id = mr.reference_id WHERE m.id = ?',
            [messageId]
          ),
        assistantId
      );
    const stored = await persisted();
    expect(stored).toEqual([
      { content, referenceId: reference.id, entityType: 'file', locator: reference.locator },
    ]);
    const assistant = page.getByTestId('assistant-message').filter({ hasText: 'Review' });
    const folder = assistant.locator(
      '[data-testid^="inline-workspace-chip-"][data-entity-type="folder"]'
    );
    const attachment = assistant
      .getByTestId('message-attachments')
      .getByTestId(`ref-chip-${reference.id}`);
    const presentation = (chip: ReturnType<ElectronPage['locator']>) =>
      chip.evaluate((element) => {
        const style = getComputedStyle(element);
        return {
          fill: style.backgroundColor,
          stroke: style.borderTopColor,
          text: style.color,
          borderWidth: style.borderTopWidth,
          borderStyle: style.borderTopStyle,
        };
      });
    for (const pass of ['saved', 'replayed']) {
      await page.reload();
      await page.waitForLoadState('domcontentloaded');
      await waitForAgentCallerReady(page);
      await page.evaluate((id) => window.__test!.getCanvasStore().openChatTab(id), conversationId);
      await expect(page.getByTestId('ai-input')).toBeEditable({ timeout: 30_000 });
      await expect(folder).toHaveCount(1);
      await expect(folder).toHaveAttribute('aria-label', 'Results, Folder');
      await expect(attachment).toBeVisible();
      await expect(attachment).toHaveAttribute('data-entity-type', 'file');
      await expect(
        folder.locator('xpath=ancestor::*[@data-testid="message-attachments"]')
      ).toHaveCount(0);
      await page.mouse.move(0, 0);
      const expected = await presentation(attachment);
      expect(expected.text).not.toBe(expected.fill);
      expect(expected.fill).not.toBe('rgba(0, 0, 0, 0)');
      expect(expected.borderWidth).toBe('0px');
      expect(expected.borderStyle).toBe('none');
      await expect.poll(() => presentation(folder)).toEqual(expected);
      await expect(assistant).not.toContainText('dnaforge-chat://');
      expect(await persisted()).toEqual(stored);
      await test.info().attach(`folder-and-attachment-${pass}`, {
        body: await assistant.screenshot(),
        contentType: 'image/png',
      });
      await test.info().attach(`card-presentation-${pass}`, {
        body: JSON.stringify({
          folder: await presentation(folder),
          attachment: expected,
          persisted: stored,
        }),
        contentType: 'application/json',
      });
    }
    await folder.click();
    const files = page.getByTestId('files-sidebar');
    await expect(files).toBeVisible();
    await expect(files.locator(`[data-entry-path=${JSON.stringify(folderPath)}]`)).toHaveAttribute(
      'aria-selected',
      'true'
    );
    expect(await persisted()).toEqual(stored);
    await expect(page.getByTestId('ai-error')).toHaveCount(0);
    expect(errors).toEqual([]);
  });

  test('@tripwire history selection restores the scenario transcript before another send', async ({
    page,
  }) => {
    test.setTimeout(90_000);
    const conversationTitle = 'Inline entity chips history';

    const conversationId = await page.evaluate(
      async ({ title }) => {
        type ConversationSlice = {
          messages: Array<{
            id: string;
            role: 'user' | 'assistant';
            content: string;
            createdAt: number;
          }>;
          turns: Record<string, never>;
          activeTurnId: string | null;
          streamingBlocks: Array<{ type: 'text'; id: string; content: string }>;
          isLoading: boolean;
          isStreaming: boolean;
          error: string | null;
        };
        type ChatTestStore = {
          getState: () => {
            currentConversationId: string | null;
            messages: ConversationSlice['messages'];
            streamingBlocks: ConversationSlice['streamingBlocks'];
            _convStates: Map<string, ConversationSlice>;
            loadConversations: () => Promise<void>;
          };
          setState: (patch: { _convStates: Map<string, ConversationSlice> }) => void;
        };
        const app = window as unknown as {
          __chatStore: ChatTestStore;
          __workspaceStore: { getState: () => WorkspaceStateForTest };
          __scenarios: { applyDevScenarioPreset: (presetId: string) => Promise<void> };
          electronAPI: {
            db: {
              execute: (sql: string, params: unknown[]) => Promise<unknown>;
            };
          };
        };
        await app.__scenarios.applyDevScenarioPreset('inline-entity-chips');
        const id = app.__chatStore.getState().currentConversationId;
        if (!id) throw new Error('DevPanel scenario did not activate its conversation.');
        const workspacePath =
          app.__workspaceStore.getState().folders.find((folder) => !folder.pinned)?.path ?? null;
        const now = Date.now();
        await app.electronAPI.db.execute(
          `INSERT OR REPLACE INTO conversations
           (id, title, workspace_path, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?)`,
          [id, title, workspacePath, now, now]
        );
        const persistedPrompt = app.__chatStore.getState().messages[0];
        if (!persistedPrompt) {
          throw new Error('DevPanel scenario did not create its user prompt.');
        }

        await app.electronAPI.db.execute(
          `INSERT OR REPLACE INTO messages
           (id, conversation_id, turn_id, role, content, tool_name, tool_call_id, created_at)
         VALUES (?, ?, NULL, ?, ?, NULL, NULL, ?)`,
          [persistedPrompt.id, id, persistedPrompt.role, persistedPrompt.content, now]
        );
        await app.__chatStore.getState().loadConversations();
        return id;
      },
      { title: conversationTitle }
    );

    await expect(page.getByTestId('user-message')).toContainText('Show pUC19 and where it lives.');
    await expect(page.locator('[data-testid^="ref-chip-"]')).toHaveText('pUC19');
    await expect(page.locator('[data-testid^="ref-chip-"]')).toHaveAttribute(
      'aria-label',
      'pUC19, Sequence'
    );
    const notebookChip = page.getByTestId('mention-chip').filter({ hasText: 'pUC19' });
    const primerChip = page.getByTestId('mention-chip').filter({ hasText: 'F2 forward' });
    const chatChip = page.locator('[data-testid^="ref-chip-"]').first();
    await expect(page.getByTestId('entity-reference-style-lab')).toHaveCount(0);
    await expect(notebookChip).toHaveText('pUC19');
    await expect(primerChip).toHaveText('F2 forward');
    await expect(notebookChip.locator('svg')).toHaveCount(1);
    await expect(primerChip.locator('svg line')).toHaveCount(1);
    await expect(primerChip.locator('svg polygon[points="12,8 21,13.5 12,13.5"]')).toHaveCount(1);
    await expect(primerChip).toHaveAttribute('aria-label', 'F2 forward, Primer');
    await expect(chatChip.locator('svg')).toHaveCount(1);
    await expect(notebookChip).not.toHaveAttribute('data-entity-reference-style');
    await expect(chatChip).not.toHaveAttribute('data-entity-reference-style');
    await notebookChip.hover();
    await expect(page.getByTestId('mention-chip-detail')).toHaveText('pUC19 · Sequence');
    await primerChip.hover();
    await expect(page.getByTestId('mention-chip-detail')).toHaveText('F2 forward · Primer');
    await expect(page.getByTestId('mention-chip-detail')).not.toContainText(
      /workspace|scope|database|unresolved/i
    );
    await chatChip.hover();
    await expect(page.locator('[data-testid^="ref-tooltip-"]').first()).toHaveText(
      'pUC19 · Sequence'
    );

    await notebookChip.press('Shift+F10');
    await expect(page.getByRole('menuitem')).toHaveText(['Open', 'Show in Explorer']);
    await page.keyboard.press('Escape');
    await chatChip.press('Shift+F10');
    await expect(page.getByRole('menuitem')).toHaveText(['Open', 'Show in Explorer']);
    await page.keyboard.press('Escape');

    await openHistory(page);
    await page.getByTestId('ai-new-conversation-button').click();
    await expect
      .poll(() =>
        page.evaluate(
          () =>
            (
              window as unknown as {
                __chatStore: { getState: () => { currentConversationId: string | null } };
              }
            ).__chatStore.getState().currentConversationId
        )
      )
      .not.toBe(conversationId);

    await openHistory(page);
    const persistedConversationRow = page.locator(
      `[data-testid="conversation-item"][data-conversation-id="${conversationId}"]`
    );
    await expect(persistedConversationRow).toBeVisible();
    await expect(persistedConversationRow).toContainText(conversationTitle);
    const persistedConversationRowBox = await persistedConversationRow.boundingBox();
    expect(persistedConversationRowBox).not.toBeNull();

    await page.mouse.click(persistedConversationRowBox!.x + 24, persistedConversationRowBox!.y + 2);
    await expect
      .poll(() =>
        page.evaluate(
          () =>
            (
              window as unknown as {
                __chatStore: { getState: () => { currentConversationId: string | null } };
              }
            ).__chatStore.getState().currentConversationId
        )
      )
      .toBe(conversationId);
    await expect
      .poll(
        () =>
          page.evaluate((expectedConversationId) => {
            const canvas = (
              window as unknown as {
                __canvasStore: {
                  getState: () => {
                    panels: Record<
                      string,
                      {
                        tabs: Array<{ type: string; entityId: string; label: string }>;
                      }
                    >;
                  };
                };
              }
            ).__canvasStore.getState();
            const chatTab = Object.values(canvas.panels)
              .flatMap((panel) => panel.tabs)
              .find(
                (candidate) =>
                  candidate.type === 'chat' && candidate.entityId === expectedConversationId
              );
            return chatTab ? { entityId: chatTab.entityId, label: chatTab.label } : null;
          }, conversationId),
        {
          message: 'the selected persisted conversation title must own its chat tab label',
        }
      )
      .toEqual({ entityId: conversationId, label: conversationTitle });
    await expect(page.getByTestId('user-message')).toContainText('Show pUC19 and where it lives.');
    await expect(page.locator('[data-testid^="ref-chip-"]')).toHaveText('pUC19');
    await expect(page.getByTestId('ai-input')).toHaveValue('');

    const projection = await page.evaluate((id) => {
      const state = (
        window as unknown as {
          __chatStore: {
            getState: () => {
              messages: Array<{ id: string }>;
              streamingBlocks: Array<{ id: string }>;
              _convStates: Map<
                string,
                {
                  messages: Array<{ id: string }>;
                  streamingBlocks: Array<{ id: string }>;
                  isStreaming: boolean;
                }
              >;
            };
          };
        }
      ).__chatStore.getState();
      const keyed = state._convStates.get(id);
      return {
        visibleMessageIds: state.messages.map((message) => message.id),
        keyedMessageIds: keyed?.messages.map((message) => message.id) ?? [],
        visibleBlockIds: state.streamingBlocks.map((block) => block.id),
        keyedBlockIds: keyed?.streamingBlocks.map((block) => block.id) ?? [],
        keyedIsStreaming: keyed?.isStreaming ?? false,
      };
    }, conversationId);
    expect(projection.visibleMessageIds).toEqual(projection.keyedMessageIds);
    expect(projection.visibleBlockIds).toEqual(projection.keyedBlockIds);
    expect(projection.keyedIsStreaming).toBe(true);
  });

  test('@tripwire DevPanel workspace replacement keeps the real MCP file-list path callable', async ({
    page,
    workspace,
  }) => {
    test.setTimeout(90_000);
    await expect(fileTreeItemByName(page, basename(workspace.gbFile))).toBeVisible({
      timeout: 20_000,
    });

    await waitForElectronMcpBridge(page);
    const companion = new Client({ name: 'e2e2302-workspace-rebind-tripwire', version: '1' });
    await companion.connect(await createElectronMcpStdioTransport(page));
    try {
      const before = await companion.callTool({ name: 'get_workspace', arguments: {} });
      expect(before.isError).not.toBe(true);

      await page.evaluate(async () => {
        const scenarios = (
          window as unknown as {
            __scenarios?: { applyDevScenarioPreset?: (id: string) => Promise<void> };
          }
        ).__scenarios;
        if (!scenarios?.applyDevScenarioPreset) {
          throw new Error('DevPanel scenario bridge is unavailable.');
        }
        await scenarios.applyDevScenarioPreset('inline-entity-chips');
      });

      const workspaceResult = await companion.callTool({ name: 'get_workspace', arguments: {} });
      expect(workspaceResult.isError).not.toBe(true);
      expect(JSON.stringify(workspaceResult)).toContain('fixture-inline-chips');
      expect(JSON.stringify(workspaceResult)).not.toContain('WRONG_WORKSPACE');

      const filesResult = await companion.callTool({
        name: 'list_files',
        arguments: { path: 'fixture-inline-chips', recursive: true },
      });
      expect(filesResult.isError, JSON.stringify(filesResult)).not.toBe(true);
      expect(filesResult.structuredContent).toMatchObject({
        result: {
          entries: expect.arrayContaining([
            expect.objectContaining({
              documentId: 'fixture-inline-puc19',
              name: 'pUC19',
              type: 'sequence-document',
            }),
          ]),
        },
      });
      const listedPaths = (
        filesResult.structuredContent as { result: { entries: Array<{ path?: string }> } }
      ).result.entries.flatMap((entry) => (entry.path ? [entry.path] : []));
      expect(
        listedPaths.filter((path) => !path.startsWith('fixture-inline-chips/')),
        JSON.stringify(listedPaths)
      ).toEqual([]);

      const scenarioChip = page.locator('[data-testid^="ref-chip-"]');
      await expect(scenarioChip).toHaveCount(1);
      await scenarioChip.click();
      await expect(page.getByTestId('sequence-loaded')).toBeVisible({ timeout: 20_000 });
      await expect
        .poll(() =>
          page.evaluate(
            () =>
              window.__test!.getSequenceStore().sequences['fixture-inline-puc19']?.sequence
                .length ?? 0
          )
        )
        .toBe(2686);
    } finally {
      await companion.close();
    }
  });

  test('@evidence persists, replays, and gives one chip Open and Reveal with no tool round trip', async ({
    page,
    workspace,
  }) => {
    test.setTimeout(150_000);

    const conversationA = await openPersistedChat(page);
    await expect(page.getByTestId('ai-input')).toBeEditable({ timeout: 20_000 });
    const rootName = await readWorkspaceRootName(page, workspace.dir);
    const sequencePackage = await convertedSequencePackage(workspace);
    const displayName = sequencePackage.name;
    await setupCapturingToolLLM(page, [
      createTextSSE(inlineAnswer(rootName, sequencePackage.name)),
    ]);

    await sendWhenReady(page, 'Show pUC19 and its exact workspace location.');
    await waitForTurnToSettle(page, conversationA);

    const assistant = page.getByTestId('assistant-message').last();
    const entityChip = assistant.locator('[data-testid^="ref-chip-"]');
    await expect(entityChip).toHaveCount(1, { timeout: 30_000 });
    await expect(entityChip).toHaveText(displayName);
    await expect(entityChip).toHaveAttribute('aria-label', `${displayName}, Sequence`);
    await expect(entityChip).not.toContainText(extname(sequencePackage.product));
    await expect(assistant.locator('[data-testid^="inline-workspace-chip-"]')).toHaveCount(0);
    await expect(assistant).not.toContainText('dnaforge-chat://');
    await expect(page.locator('[data-tool-name="create_reference"]')).toHaveCount(0);
    expect(await readCapturedChatRequestCount(page)).toBe(1);

    const chipTestId = await entityChip.getAttribute('data-testid');
    const referenceId = chipTestId?.replace('ref-chip-', '') ?? '';
    expect(referenceId).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
    );

    const persisted = await page.evaluate(
      async ({ conversationId, refId }) => {
        const db = (
          window as unknown as {
            electronAPI: {
              db: {
                select: (
                  sql: string,
                  params: unknown[]
                ) => Promise<
                  Array<{
                    referenceId: string;
                    locator: string;
                    source: string;
                    content: string;
                    toolName: string | null;
                    position: number;
                  }>
                >;
              };
            };
          }
        ).electronAPI.db;
        return db.select(
          `SELECT er.id AS referenceId,
                  er.locator,
                  er.source,
                  m.content,
                  m.tool_name AS toolName,
                  mr.position
             FROM message_references mr
             JOIN messages m ON m.id = mr.message_id
             JOIN entity_references er ON er.id = mr.reference_id
            WHERE m.conversation_id = ?
              AND m.role = 'assistant'
              AND er.id = ?`,
          [conversationId, refId]
        );
      },
      { conversationId: conversationA, refId: referenceId }
    );
    expect(persisted).toEqual([
      expect.objectContaining({
        referenceId,
        locator: `git://${rootName}/${sequencePackage.name}`,
        source: 'ai',
        toolName: null,
        position: 0,
      }),
    ]);
    expect(persisted[0].content).toContain(`dnaforge-chat://reference/${referenceId}`);
    expect(persisted[0].content).not.toContain('dnaforge-chat://workspace/');

    await openHistory(page);
    await page.getByTestId('ai-new-conversation-button').click();
    const conversationB = await page.evaluate(
      () =>
        (
          window as unknown as {
            __chatStore: { getState: () => { currentConversationId: string | null } };
          }
        ).__chatStore.getState().currentConversationId
    );
    expect(conversationB).toBeTruthy();
    expect(conversationB).not.toBe(conversationA);

    const titleA = await page.evaluate(
      (id) =>
        (
          window as unknown as {
            __chatStore: {
              getState: () => { conversations: Array<{ id: string; title: string }> };
            };
          }
        ).__chatStore
          .getState()
          .conversations.find((conversation) => conversation.id === id)?.title ?? '',
      conversationA
    );
    expect(titleA).not.toBe('');
    await switchConversation(page, conversationA, titleA);

    const replayedAssistant = page.getByTestId('assistant-message').last();
    const replayedEntityChip = replayedAssistant.getByTestId(`ref-chip-${referenceId}`);
    await expect(replayedEntityChip).toBeVisible({ timeout: 20_000 });
    await expect(replayedEntityChip).toHaveText(displayName);
    await expect(replayedAssistant.locator('[data-testid^="inline-workspace-chip-"]')).toHaveCount(
      0
    );
    await expect(replayedAssistant).not.toContainText('dnaforge-chat://');

    const filesSidebar = page.getByTestId('files-sidebar');
    if (await filesSidebar.isVisible()) await page.getByTestId('files-button').click();
    await expect(filesSidebar).toBeHidden();
    await replayedEntityChip.click({ button: 'right' });
    await expect(page.getByRole('menuitem')).toHaveText(['Open', 'Show in Explorer']);
    await page.getByRole('menuitem', { name: 'Show in Explorer' }).click();
    await expect(filesSidebar).toBeVisible();
    await expect(
      filesSidebar.locator(`[data-entry-path=${JSON.stringify(sequencePackage.root)}]`)
    ).toHaveAttribute('aria-selected', 'true');
    await expect
      .poll(() =>
        page.evaluate(
          () =>
            (
              window as unknown as {
                __workspaceStore: { getState: () => WorkspaceStateForTest };
              }
            ).__workspaceStore.getState().selectedPath
        )
      )
      .toBe(sequencePackage.root);

    const documentId = await page.evaluate(
      (path) => window.__test!.resolveSequenceDocumentIdForSource(path),
      sequencePackage.root
    );
    expect(documentId).toBeTruthy();
    await replayedEntityChip.click();
    await expect
      .poll(
        () =>
          page.evaluate((path) => {
            const canvas = (
              window as unknown as {
                __test: {
                  getCanvasStore: () => {
                    panels: Record<string, { tabs: Array<{ type: string; entityId: string }> }>;
                  };
                };
              }
            ).__test.getCanvasStore();
            return Object.values(canvas.panels).some((panel) =>
              panel.tabs.some((tab) => tab.type === 'sequence' && tab.entityId === path)
            );
          }, documentId),
        { timeout: 20_000 }
      )
      .toBe(true);
  });

  test('keeps a missing file substantive and non-interactive', async ({ page }) => {
    test.setTimeout(90_000);
    const conversationId = await openPersistedChat(page);
    const before = await page.evaluate(async () => {
      const db = (
        window as unknown as {
          electronAPI: {
            db: {
              select: <T>(sql: string, params?: unknown[]) => Promise<T>;
            };
          };
        }
      ).electronAPI.db;
      const references = await db.select<Array<{ count: number }>>(
        'SELECT COUNT(*) AS count FROM entity_references'
      );
      const joins = await db.select<Array<{ count: number }>>(
        'SELECT COUNT(*) AS count FROM message_references'
      );
      return { references: references[0]?.count ?? -1, joins: joins[0]?.count ?? -1 };
    });

    await setupCapturingToolLLM(page, [
      createToolCallSSE([{ name: 'list_files', input: { path: '.', recursive: true } }]),
      createTextSSE(
        'I could not find missing-vector-99.gb in this workspace, so I did not create a clickable reference.'
      ),
    ]);
    await sendWhenReady(
      page,
      'Return missing-vector-99.gb as one clickable reference if it exists. Do not invent it.'
    );
    await waitForTurnToSettle(page, conversationId);

    const assistant = page.getByTestId('assistant-message').last();
    await expect(assistant).toContainText('missing-vector-99.gb');
    await expect(assistant).toContainText('could not find');
    await expect(assistant.locator('[data-testid^="ref-chip-"]')).toHaveCount(0);
    await expect(assistant.locator('[data-testid^="inline-workspace-chip-"]')).toHaveCount(0);
    await expect(assistant).not.toContainText('dnaforge-chat://');
    await expect(page.locator('[data-tool-name="create_reference"]')).toHaveCount(0);
    expect(await readCapturedChatRequestCount(page)).toBe(2);

    const after = await page.evaluate(async () => {
      const db = (
        window as unknown as {
          electronAPI: {
            db: {
              select: <T>(sql: string, params?: unknown[]) => Promise<T>;
            };
          };
        }
      ).electronAPI.db;
      const references = await db.select<Array<{ count: number }>>(
        'SELECT COUNT(*) AS count FROM entity_references'
      );
      const joins = await db.select<Array<{ count: number }>>(
        'SELECT COUNT(*) AS count FROM message_references'
      );
      return { references: references[0]?.count ?? -1, joins: joins[0]?.count ?? -1 };
    });
    expect(after).toEqual(before);
  });

  test('reopens a created sequence reference from its saved unmounted origin', async ({
    page,
    workspace,
    relaunchElectron,
  }) => {
    test.setTimeout(120_000);
    const sequencePackage = await convertedSequencePackage(workspace);
    const packageName = sequencePackage.name;
    const documentId = await waitForCatalogedSequenceDocumentId(page, sequencePackage.root);

    const conversationId = await openPersistedChat(page);
    const rootName = await readWorkspaceRootName(page, workspace.dir);
    await setupCapturingToolLLM(page, [
      createToolCallSSE([
        {
          name: 'create_reference',
          input: {
            entityType: 'sequence',
            displayLabel: packageName,
            documentId,
            deepLinkParams: {},
          },
        },
      ]),
      createTextSSE('Created the durable pUC19 reference.'),
    ]);
    const approvals = approveExpectedToolMutations(page, ['create_reference']);
    await sendWhenReady(page, 'Return pUC19 as one durable clickable reference. Do not open it.');
    await approvals;
    await waitForTurnToSettle(page, conversationId);

    const chip = page.locator('[data-testid^="ref-chip-"]').last();
    await expect(chip).toHaveCount(1);
    await expect(chip).toHaveText(packageName);
    const referenceId = (await chip.getAttribute('data-testid'))?.replace('ref-chip-', '') ?? '';
    expect(referenceId).not.toBe('');
    const savedRoot = await page.evaluate(async (id) => {
      const rows = await window.electronAPI.db.select<Array<{ rootPath: string | null }>>(
        'SELECT workspace_root_path AS rootPath FROM entity_references WHERE id = ?',
        [id]
      );
      return rows[0]?.rootPath ?? null;
    }, referenceId);
    expect(savedRoot).toBe(workspace.dir);

    const replacementRoot = `${workspace.dir}-created-reference-replacement`;
    createReplacementPackage(replacementRoot, sequencePackage, 'e2e1773-replacement-puc19');
    try {
      await replaceMountedWorkspace(page, workspace.dir, replacementRoot, rootName);
      const replayedChip = page.getByTestId(`ref-chip-${referenceId}`);
      await replayedChip.click();
      await expect
        .poll(() =>
          page.evaluate((id) => {
            const canvas = window.__test!.getCanvasStore();
            return Object.values(canvas.panels).some((panel) =>
              panel.tabs.some((tab) => tab.type === 'sequence' && tab.entityId === id)
            );
          }, documentId)
        )
        .toBe(true);

      await closeSequenceTab(page, documentId);
      const title = await page.evaluate(
        (id) =>
          window.__chatStore.getState().conversations.find((conversation) => conversation.id === id)
            ?.title ?? '',
        conversationId
      );
      expect(title).not.toBe('');
      const restartedPage = await relaunchElectron(replacementRoot);
      await replaceMountedWorkspace(restartedPage, workspace.dir, replacementRoot, rootName);
      await openHistory(restartedPage);
      await restartedPage.getByTestId('ai-new-conversation-button').click();
      await switchConversation(restartedPage, conversationId, title);
      await restartedPage.getByTestId(`ref-chip-${referenceId}`).click();
      await expect
        .poll(() =>
          restartedPage.evaluate((id) => {
            const canvas = window.__test!.getCanvasStore();
            return Object.values(canvas.panels).some((panel) =>
              panel.tabs.some((tab) => tab.type === 'sequence' && tab.entityId === id)
            );
          }, documentId)
        )
        .toBe(true);
      await expect
        .poll(() =>
          restartedPage.evaluate(() =>
            Object.values(window.__test!.getSequenceStore().sequences).some(
              (sequence) => sequence.sequence.length === 2686
            )
          )
        )
        .toBe(true);
    } finally {
      rmSync(replacementRoot, { recursive: true, force: true });
    }
  });

  test('revalidates a deleted target at click time and fails closed', async ({
    page,
    workspace,
  }) => {
    test.setTimeout(90_000);
    const conversationId = await openPersistedChat(page);
    const rootName = await readWorkspaceRootName(page, workspace.dir);
    const sequencePackage = await convertedSequencePackage(workspace);
    await setupCapturingToolLLM(page, [
      createTextSSE(inlineAnswer(rootName, sequencePackage.name)),
    ]);
    await sendWhenReady(page, 'Give me a link to pUC19.');
    await waitForTurnToSettle(page, conversationId);

    const entityChip = page
      .getByTestId('assistant-message')
      .last()
      .locator('[data-testid^="ref-chip-"]');
    await expect(entityChip).toBeVisible({ timeout: 30_000 });
    rmSync(sequencePackage.root, { recursive: true, force: true });
    await entityChip.click();

    await expect(page.getByText(`Couldn’t find “pUC19” at its saved location.`)).toBeVisible();
    const sequenceTabCount = await page.evaluate(
      () =>
        Object.values(
          (
            window as unknown as {
              __test: {
                getCanvasStore: () => {
                  panels: Record<string, { tabs: Array<{ type: string }> }>;
                };
              };
            }
          ).__test.getCanvasStore().panels
        ).flatMap((panel) => panel.tabs.filter((tab) => tab.type === 'sequence')).length
    );
    expect(sequenceTabCount).toBe(0);
  });

  test('replays a legacy chip from its exact unmounted origin through History', async ({
    page,
    electronApp,
    workspace,
    relaunchElectron,
  }) => {
    test.setTimeout(120_000);
    const conversationId = await openPersistedChat(page);
    const rootName = await readWorkspaceRootName(page, workspace.dir);
    const sequencePackage = await convertedSequencePackage(workspace);
    await setupCapturingToolLLM(page, [
      createTextSSE(inlineAnswer(rootName, sequencePackage.name)),
    ]);
    await sendWhenReady(page, 'Give me a link to pUC19.');
    await waitForTurnToSettle(page, conversationId);

    const entityChip = page
      .getByTestId('assistant-message')
      .last()
      .locator('[data-testid^="ref-chip-"]');
    await expect(entityChip).toBeVisible({ timeout: 30_000 });
    const referenceId =
      (await entityChip.getAttribute('data-testid'))?.replace('ref-chip-', '') ?? '';
    expect(referenceId).not.toBe('');
    const originalDocumentId = await waitForCatalogedSequenceDocumentId(page, sequencePackage.root);

    await electronApp.evaluate(({ app }, id) => {
      const runtime = process as typeof process & { getBuiltinModule(id: string): unknown };
      const module = runtime.getBuiltinModule('module') as typeof import('node:module');
      const path = runtime.getBuiltinModule('path') as typeof import('node:path');
      const requireFromApp = module.createRequire(path.join(app.getAppPath(), 'package.json'));
      const Database = requireFromApp('better-sqlite3') as typeof import('better-sqlite3');
      const db = new Database(path.join(app.getPath('userData'), 'dnaforge.db'), {
        fileMustExist: true,
      });
      try {
        db.pragma('busy_timeout = 5000');
        const updated = db
          .prepare('UPDATE entity_references SET workspace_root_path = NULL WHERE id = ?')
          .run(id);
        if (updated.changes !== 1) throw new Error('The legacy chip reference row is missing.');
      } finally {
        db.close();
      }
    }, referenceId);

    const replacementRoot = `${workspace.dir}-replacement`;
    const replacementPackage = createReplacementPackage(
      replacementRoot,
      sequencePackage,
      'e2e2302-legacy-replacement-puc19'
    );
    try {
      await replaceMountedWorkspace(page, workspace.dir, replacementRoot, rootName);

      const replacementSequence = await page.evaluate(
        (path) => window.__test!.openFileAndGetDocument(path),
        replacementPackage.product
      );
      if (!replacementSequence) throw new Error('The replacement sequence did not open natively.');
      await expect(page.getByTestId('sequence-loaded')).toBeVisible({ timeout: 20_000 });
      await closeSequenceTab(page, replacementSequence.documentId);
      await waitForCatalogedSequenceDocumentId(page, replacementPackage.root);

      await page.reload();
      await page.waitForLoadState('domcontentloaded');
      await expect(page.getByTestId('ai-input')).toBeEditable({ timeout: 30_000 });
      await replaceMountedWorkspace(page, workspace.dir, replacementRoot, rootName);

      const title = await page.evaluate(
        (id) =>
          (
            window as unknown as {
              __chatStore: {
                getState: () => { conversations: Array<{ id: string; title: string }> };
              };
            }
          ).__chatStore
            .getState()
            .conversations.find((conversation) => conversation.id === id)?.title ?? '',
        conversationId
      );
      expect(title).not.toBe('');
      await openHistory(page);
      await page.getByTestId('ai-new-conversation-button').click();
      await switchConversation(page, conversationId, title);
      await expect
        .poll(() =>
          page.evaluate(
            (path) =>
              !(
                window as unknown as { __workspaceStore: { getState: () => WorkspaceStateForTest } }
              ).__workspaceStore
                .getState()
                .folders.some((folder) => folder.path === path),
            workspace.dir
          )
        )
        .toBe(true);

      const replayedChip = page.getByTestId(`ref-chip-${referenceId}`);
      await expect(replayedChip).toBeVisible({ timeout: 30_000 });
      await replayedChip.click();
      await expect(page.getByTestId('sequence-loaded')).toBeVisible({ timeout: 20_000 });
      await expect
        .poll(() =>
          page.evaluate((documentId) => {
            const canvas = (
              window as unknown as {
                __test: {
                  getCanvasStore: () => {
                    panels: Record<string, { tabs: Array<{ type: string; entityId: string }> }>;
                  };
                };
              }
            ).__test.getCanvasStore();
            return Object.values(canvas.panels).some((panel) =>
              panel.tabs.some((tab) => tab.type === 'sequence' && tab.entityId === documentId)
            );
          }, originalDocumentId)
        )
        .toBe(true);
      const replacementDocumentId = await waitForCatalogedSequenceDocumentId(
        page,
        replacementPackage.root
      );
      expect(replacementDocumentId).not.toBe(originalDocumentId);
      await expect
        .poll(() =>
          page.evaluate((documentId) => {
            const canvas = window.__test!.getCanvasStore();
            return Object.values(canvas.panels).some((panel) =>
              panel.tabs.some((tab) => tab.type === 'sequence' && tab.entityId === documentId)
            );
          }, replacementDocumentId)
        )
        .toBe(false);
      await expect(page.getByText(/no longer available in the current workspace/i)).toHaveCount(0);

      const backfilledRoot = await page.evaluate(async (id) => {
        const rows = await (
          window as unknown as {
            electronAPI: {
              db: {
                select: <T>(sql: string, params: unknown[]) => Promise<T>;
              };
            };
          }
        ).electronAPI.db.select<Array<{ workspaceRootPath: string | null }>>(
          `SELECT workspace_root_path AS workspaceRootPath
             FROM entity_references
            WHERE id = ?`,
          [id]
        );
        return rows[0]?.workspaceRootPath ?? null;
      }, referenceId);
      expect(backfilledRoot).toBe(workspace.dir);

      await closeSequenceTab(page, originalDocumentId);
      const restartedPage = await relaunchElectron(replacementRoot);

      await replaceMountedWorkspace(restartedPage, workspace.dir, replacementRoot, rootName);
      await openHistory(restartedPage);
      await restartedPage.getByTestId('ai-new-conversation-button').click();
      await switchConversation(restartedPage, conversationId, title);
      await expect
        .poll(() =>
          restartedPage.evaluate(
            (path) =>
              !(
                window as unknown as { __workspaceStore: { getState: () => WorkspaceStateForTest } }
              ).__workspaceStore
                .getState()
                .folders.some((folder) => folder.path === path),
            workspace.dir
          )
        )
        .toBe(true);

      const restartedChip = restartedPage.getByTestId(`ref-chip-${referenceId}`);
      await expect(restartedChip).toBeVisible({ timeout: 30_000 });
      await restartedChip.click();
      await expect
        .poll(() =>
          restartedPage.evaluate((documentId) => {
            const canvas = (
              window as unknown as {
                __test: {
                  getCanvasStore: () => {
                    panels: Record<string, { tabs: Array<{ type: string; entityId: string }> }>;
                  };
                };
              }
            ).__test.getCanvasStore();
            return Object.values(canvas.panels).some((panel) =>
              panel.tabs.some((tab) => tab.type === 'sequence' && tab.entityId === documentId)
            );
          }, originalDocumentId)
        )
        .toBe(true);
      const restartedReplacementDocumentId = await waitForCatalogedSequenceDocumentId(
        restartedPage,
        replacementPackage.root
      );
      expect(restartedReplacementDocumentId).toBe(replacementDocumentId);
      await expect
        .poll(() =>
          restartedPage.evaluate((documentId) => {
            const canvas = window.__test!.getCanvasStore();
            return Object.values(canvas.panels).some((panel) =>
              panel.tabs.some((tab) => tab.type === 'sequence' && tab.entityId === documentId)
            );
          }, restartedReplacementDocumentId)
        )
        .toBe(false);
      await expect(
        restartedPage.getByText(/no longer available in the current workspace/i)
      ).toHaveCount(0);
    } finally {
      rmSync(replacementRoot, { recursive: true, force: true });
    }
  });

  test('opens the saved origin instead of a same-named replacement workspace', async ({
    page,
    workspace,
  }) => {
    test.setTimeout(90_000);
    const conversationId = await openPersistedChat(page);
    const rootName = await readWorkspaceRootName(page, workspace.dir);
    const sequencePackage = await convertedSequencePackage(workspace);
    await setupCapturingToolLLM(page, [
      createTextSSE(inlineAnswer(rootName, sequencePackage.name)),
    ]);
    await sendWhenReady(page, 'Give me a link to pUC19.');
    await waitForTurnToSettle(page, conversationId);

    const entityChip = page
      .getByTestId('assistant-message')
      .last()
      .locator('[data-testid^="ref-chip-"]');
    await expect(entityChip).toBeVisible({ timeout: 30_000 });
    const originalDocumentId = await waitForCatalogedSequenceDocumentId(page, sequencePackage.root);

    const replacementRoot = `${workspace.dir}-replacement`;
    const replacementPackage = createReplacementPackage(
      replacementRoot,
      sequencePackage,
      'e2e2302-same-name-replacement-puc19'
    );
    try {
      await page.evaluate(
        ({ oldPath, newPath, name }) => {
          const store = (
            window as unknown as {
              __workspaceStore: {
                getState: () => {
                  removeFolder: (path: string) => void;
                  addFolder: (path: string, name?: string) => void;
                };
              };
            }
          ).__workspaceStore.getState();
          store.removeFolder(oldPath);
          store.addFolder(newPath, name);
        },
        { oldPath: workspace.dir, newPath: replacementRoot, name: rootName }
      );
      await entityChip.click();
      await expect(page.getByTestId('sequence-loaded')).toBeVisible({ timeout: 20_000 });
      const replacementDocumentId = await waitForCatalogedSequenceDocumentId(
        page,
        replacementPackage.root
      );
      expect(replacementDocumentId).not.toBe(originalDocumentId);
      await expect
        .poll(() =>
          page.evaluate((documentId) => {
            const canvas = (
              window as unknown as {
                __test: {
                  getCanvasStore: () => {
                    panels: Record<string, { tabs: Array<{ type: string; entityId: string }> }>;
                  };
                };
              }
            ).__test.getCanvasStore();
            return Object.values(canvas.panels).some((panel) =>
              panel.tabs.some((tab) => tab.type === 'sequence' && tab.entityId === documentId)
            );
          }, originalDocumentId)
        )
        .toBe(true);
      await expect
        .poll(() =>
          page.evaluate((documentId) => {
            const canvas = window.__test!.getCanvasStore();
            return Object.values(canvas.panels).some((panel) =>
              panel.tabs.some((tab) => tab.type === 'sequence' && tab.entityId === documentId)
            );
          }, replacementDocumentId)
        )
        .toBe(false);
      await expect(page.getByText(/no longer available in the current workspace/i)).toHaveCount(0);
    } finally {
      rmSync(replacementRoot, { recursive: true, force: true });
    }
  });

  test('leaves corrupt replay nodes inert while preserving the joined attachment', async ({
    page,
    workspace,
  }) => {
    test.setTimeout(120_000);
    const conversationA = await openPersistedChat(page);
    const rootName = await readWorkspaceRootName(page, workspace.dir);
    const sequencePackage = await convertedSequencePackage(workspace);
    await setupCapturingToolLLM(page, [
      createTextSSE(
        `Open [pUC19](dnaforge-chat://entity/sequence/${encodeURIComponent(rootName)}/${encodeURIComponent(sequencePackage.name)}).`
      ),
    ]);
    await sendWhenReady(page, 'Give me a durable pUC19 link.');
    await waitForTurnToSettle(page, conversationA);

    const liveChip = page
      .getByTestId('assistant-message')
      .last()
      .locator('[data-testid^="ref-chip-"]');
    await expect(liveChip).toHaveCount(1, { timeout: 30_000 });
    const referenceId =
      (await liveChip.getAttribute('data-testid'))?.replace('ref-chip-', '') ?? '';
    const rows = await page.evaluate(
      async ({ conversationId, referenceId }) => {
        const db = (
          window as unknown as {
            electronAPI: {
              db: {
                select: <T>(sql: string, params: unknown[]) => Promise<T>;
                execute: (sql: string, params: unknown[]) => Promise<unknown>;
              };
            };
          }
        ).electronAPI.db;
        const messages = await db.select<Array<{ id: string }>>(
          `SELECT m.id
             FROM messages m
             JOIN message_references mr ON mr.message_id = m.id
            WHERE m.conversation_id = ? AND mr.reference_id = ?`,
          [conversationId, referenceId]
        );
        const messageId = messages[0]?.id;
        if (!messageId) throw new Error('Persisted assistant message was not found.');
        const duplicate =
          `[pUC19](dnaforge-chat://reference/${referenceId}) and ` +
          `[pUC19 again](dnaforge-chat://reference/${referenceId})`;
        await db.execute('UPDATE messages SET content = ? WHERE id = ?', [duplicate, messageId]);
        return { messageId };
      },
      { conversationId: conversationA, referenceId }
    );
    expect(rows.messageId).toBeTruthy();

    await page.reload();
    await page.waitForLoadState('domcontentloaded');
    await page.waitForSelector('[data-testid="ai-input"]', { timeout: 30_000 });

    const replayed = page.getByTestId('assistant-message').last();
    await expect(replayed).toContainText('pUC19 again', { timeout: 30_000 });
    await expect(replayed).not.toContainText('dnaforge-chat://');
    const prose = replayed.locator('p').filter({ hasText: 'pUC19 and pUC19 again' });
    await expect(prose).toBeVisible();
    await expect(prose.locator('button, a')).toHaveCount(0);
    await expect(replayed.getByTestId('message-attachments')).toContainText('pUC19');
    await expect(replayed.getByTestId('message-attachments')).not.toContainText('.gb');
    await expect(replayed.locator('[data-testid^="ref-chip-"]')).toHaveCount(1);
  });

  test('gives one extension-free package chip distinct Open and Reveal actions', async ({
    page,
    workspace,
  }) => {
    test.setTimeout(120_000);
    const sequencePackage = await convertedSequencePackage(workspace);
    const packageName = sequencePackage.name;
    const packageRoot = sequencePackage.root;

    const conversationId = await openPersistedChat(page);
    const rootName = await readWorkspaceRootName(page, workspace.dir);
    await setupCapturingToolLLM(page, [
      createTextSSE(
        `Open [managed pUC19](dnaforge-chat://entity/sequence/${encodeURIComponent(rootName)}/${encodeURIComponent(packageName)}).`
      ),
    ]);
    await sendWhenReady(page, 'Open the managed pUC19 package.');
    await waitForTurnToSettle(page, conversationId);
    const assistant = page.getByTestId('assistant-message').last();
    const chip = assistant.locator('[data-testid^="ref-chip-"]');
    await expect(chip).toHaveCount(1);
    await expect(chip).toHaveText('pUC19');
    await expect(chip).toHaveAttribute('aria-label', 'pUC19, Sequence');
    await expect(chip).not.toContainText('.gb');
    await expect(chip.locator('svg')).toHaveCount(1);
    await expect(assistant.locator('[data-testid^="inline-workspace-chip-"]')).toHaveCount(0);

    const explorerSentinel = workspace.gbFile;
    await page.evaluate((path) => {
      (
        window as unknown as {
          __workspaceStore: {
            getState: () => WorkspaceStateForTest & { setSelectedPath: (path: string) => void };
          };
        }
      ).__workspaceStore
        .getState()
        .setSelectedPath(path);
    }, explorerSentinel);
    const paneFixture = await page.evaluate((id) => {
      const canvas = (
        window as unknown as {
          __test: {
            getCanvasStore: () => {
              panels: Record<string, { tabs: Array<{ type: string; entityId: string }> }>;
              findTab: (
                type: string,
                entityId: string
              ) => { panelId: string; tabId: string } | null;
              splitPanel: (panelId: string, direction: 'vertical') => string;
              openTab: (
                panelId: string,
                tab: { type: 'page'; entityId: string; label: string }
              ) => string;
            };
          };
        }
      ).__test.getCanvasStore();
      const chat = canvas.findTab('chat', id);
      if (!chat) throw new Error('The package fixture chat tab is not mounted.');
      const existingOther = Object.keys(canvas.panels).find((panelId) => panelId !== chat.panelId);
      const adjacentPanelId = existingOther ?? canvas.splitPanel(chat.panelId, 'vertical');
      const updatedCanvas = (
        window as unknown as {
          __test: { getCanvasStore: () => typeof canvas };
        }
      ).__test.getCanvasStore();
      updatedCanvas.openTab(adjacentPanelId, {
        type: 'page',
        entityId: 'pane-policy-sentinel',
        label: 'Pane policy sentinel',
      });
      const finalCanvas = (
        window as unknown as {
          __test: { getCanvasStore: () => typeof canvas };
        }
      ).__test.getCanvasStore();
      return {
        chatPanelId: chat.panelId,
        adjacentPanelId,
        panelCount: Object.keys(finalCanvas.panels).length,
      };
    }, conversationId);
    expect(paneFixture.panelCount).toBe(2);
    await chip.click();
    await expect
      .poll(() =>
        page.evaluate(() => {
          const canvas = window.__test!.getCanvasStore();
          return Object.values(canvas.panels).flatMap((panel) =>
            panel.tabs.filter((tab) => tab.type === 'sequence')
          ).length;
        })
      )
      .toBe(1);
    const productDocumentId = await page.evaluate(
      () =>
        Object.values(window.__test!.getCanvasStore().panels)
          .flatMap((panel) => panel.tabs)
          .find((tab) => tab.type === 'sequence')?.entityId ?? null
    );
    expect(productDocumentId).toBeTruthy();

    await expect
      .poll(() =>
        page.evaluate((documentId) => {
          const canvas = (
            window as unknown as {
              __test: {
                getCanvasStore: () => {
                  panels: Record<string, { tabs: Array<{ type: string; entityId: string }> }>;
                };
              };
            }
          ).__test.getCanvasStore();
          return Object.values(canvas.panels).some((panel) =>
            panel.tabs.some((tab) => tab.type === 'sequence' && tab.entityId === documentId)
          );
        }, productDocumentId)
      )
      .toBe(true);
    const paneOutcome = await page.evaluate(
      ({ documentId, chatPanelId }) => {
        const canvas = (
          window as unknown as {
            __test: {
              getCanvasStore: () => {
                panels: Record<
                  string,
                  {
                    activeTabId: string | null;
                    tabs: Array<{ id: string; type: string; entityId: string }>;
                  }
                >;
                focusedPanelId: string | null;
              };
            };
          }
        ).__test.getCanvasStore();
        const sequencePanelId = Object.entries(canvas.panels).find(([, panel]) =>
          panel.tabs.some((tab) => tab.type === 'sequence' && tab.entityId === documentId)
        )?.[0];
        return {
          panelCount: Object.keys(canvas.panels).length,
          focusedPanelId: canvas.focusedPanelId,
          chatPanelId,
          sequencePanelId,
        };
      },
      { documentId: productDocumentId!, chatPanelId: paneFixture.chatPanelId }
    );
    expect(paneOutcome).toEqual({
      panelCount: 2,
      focusedPanelId: paneFixture.chatPanelId,
      chatPanelId: paneFixture.chatPanelId,
      sequencePanelId: paneFixture.adjacentPanelId,
    });
    await expect
      .poll(() =>
        page.evaluate(
          () =>
            (
              window as unknown as {
                __workspaceStore: { getState: () => WorkspaceStateForTest };
              }
            ).__workspaceStore.getState().selectedPath
        )
      )
      .toBe(explorerSentinel);
    const activeSequenceTab = page.locator(
      '[role="tab"][data-tab-type="sequence"][aria-selected="true"]'
    );
    await expect(activeSequenceTab).toHaveAttribute('data-tab-type', 'sequence');
    await expect(activeSequenceTab).toHaveAttribute('data-tab-label', 'pUC19');
    await expect(activeSequenceTab).not.toHaveAttribute('data-tab-label', /\.gb$/);
    await expect
      .poll(() =>
        page.evaluate((documentId) => {
          const sequence = (
            window as unknown as {
              __test: {
                getSequenceStore: () => { sequences: Record<string, { sequence: string }> };
              };
            }
          ).__test.getSequenceStore().sequences[documentId];
          return sequence?.sequence.length ?? 0;
        }, productDocumentId)
      )
      .toBe(2686);

    await page.evaluate((id) => {
      (
        window as unknown as {
          __test: { getCanvasStore: () => { openChatTab: (id: string) => void } };
        }
      ).__test
        .getCanvasStore()
        .openChatTab(id);
    }, conversationId);
    const sequenceTabsBeforeReveal = await page.locator('[data-tab-type="sequence"]').count();
    const replayedChip = page
      .getByTestId('assistant-message')
      .last()
      .locator('[data-testid^="ref-chip-"]');
    await replayedChip.click({ button: 'right' });
    await expect(page.getByRole('menuitem')).toHaveText(['Open', 'Show in Explorer']);
    await page.getByRole('menuitem', { name: 'Show in Explorer' }).click();
    await expect
      .poll(() =>
        page.evaluate(
          () =>
            (
              window as unknown as {
                __workspaceStore: { getState: () => WorkspaceStateForTest };
              }
            ).__workspaceStore.getState().selectedPath
        )
      )
      .toBe(packageRoot);
    await expect(page.locator('[data-tab-type="sequence"]')).toHaveCount(sequenceTabsBeforeReveal);
  });

  test('@tripwire: chip opens a painted pUC19 sequence viewer', async ({
    page,
    workspace,
  }) => {
    test.setTimeout(90_000);
    const conversationId = await openPersistedChat(page);
    const rootName = await readWorkspaceRootName(page, workspace.dir);
    const sequencePackage = await convertedSequencePackage(workspace);
    await setupCapturingToolLLM(page, [
      createTextSSE(
        `Open [pUC19](dnaforge-chat://entity/sequence/${encodeURIComponent(rootName)}/${encodeURIComponent(sequencePackage.name)}).`
      ),
    ]);
    await sendWhenReady(page, 'Open pUC19.');
    await waitForTurnToSettle(page, conversationId);
    await page
      .getByTestId('assistant-message')
      .last()
      .locator('[data-testid^="ref-chip-"]')
      .click();
    await expect
      .poll(() => page.locator('[data-tab-type="sequence"]').count(), { timeout: 20_000 })
      .toBe(1);
    await page.getByTestId('sequence-wrap-mode').waitFor({ state: 'visible' });
    await assertCanvasHasContentEventually(
      page,
      'sequence-viewer-container',
      { canvasSelector: 'canvas[data-testid="sequence-canvas-main"]' },
      { timeout: 15_000 }
    );
  });
});

structureWorkspaceTest(
  'E2E-2302 opens an inline standalone structure in the canonical structure viewer',
  async ({ page, workspace }) => {
    structureWorkspaceTest.setTimeout(120_000);
    const conversationId = await openPersistedChat(page);
    const rootName = await readWorkspaceRootName(page, workspace.dir);
    const fileName = basename(workspace.gbFile);
    await setupCapturingToolLLM(page, [
      createTextSSE(
        `Open [1FS0](dnaforge-chat://entity/structure/${encodeURIComponent(rootName)}/${encodeURIComponent(fileName)}).`
      ),
    ]);
    await sendWhenReady(page, 'Open the 1FS0 structure.');
    await waitForTurnToSettle(page, conversationId);
    await page
      .getByTestId('assistant-message')
      .last()
      .locator('[data-testid^="ref-chip-"]')
      .click();

    const activeStructureTab = page.locator(
      '[role="tab"][data-tab-type="structure"][aria-selected="true"]'
    );
    await expect(activeStructureTab).toHaveCount(1);
    await expect(activeStructureTab).toHaveAttribute(
      'data-tab-label',
      basename(fileName, extname(fileName))
    );
    const panel = page.getByTestId('structure-3d-panel');
    await expect(panel.locator('.molstar-viewer-container')).toBeVisible({ timeout: 60_000 });
    const canvasOutcome = await page.evaluate((id) => {
      type Tab = {
        type: string;
        entityId: string;
        initialStructureAttrs?: { structureArtifactRef?: { artifactPath: string } };
      };
      const canvas = (
        window as unknown as {
          __test: {
            getCanvasStore: () => {
              focusedPanelId: string | null;
              panels: Record<string, { tabs: Tab[] }>;
              findTab: (
                type: string,
                entityId: string
              ) => { panelId: string; tabId: string } | null;
            };
          };
        }
      ).__test.getCanvasStore();
      const chat = canvas.findTab('chat', id);
      return {
        panelCount: Object.keys(canvas.panels).length,
        focusedPanelId: canvas.focusedPanelId,
        chatPanelId: chat?.panelId ?? null,
        artifactPaths: Object.values(canvas.panels)
          .flatMap((candidate) => candidate.tabs)
          .filter((tab) => tab.type === 'structure')
          .map((tab) => tab.initialStructureAttrs?.structureArtifactRef?.artifactPath ?? null),
      };
    }, conversationId);
    expect(canvasOutcome.panelCount).toBe(2);
    expect(canvasOutcome.focusedPanelId).toBe(canvasOutcome.chatPanelId);
    expect(canvasOutcome.artifactPaths).toContain(workspace.gbFile);
    await showStructureSequence(panel);
    await expect(panel.getByTestId('structure-chain-table')).toBeVisible({ timeout: 60_000 });
    await expect(
      panel.locator('[data-coordinate-status="modeled"][data-auth-asym-id="E"][data-position="1"]')
    ).toBeVisible({ timeout: 60_000 });
  }
);
