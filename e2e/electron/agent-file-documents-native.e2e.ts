// @electron-lane linux

import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test as base, expect, finishElectronBrowserTrace } from './electron-fixtures';
import { createTestWorkspace, type TestWorkspace } from './fixtures/git-workspace';
import { createElectronMcpStdioTransport } from './helpers/mcp-stdio-launch';
import {
  interceptDialog,
  restoreDialog,
  getDialogResponseCount,
  getDialogCallCount,
} from './helpers/dialog-intercept';

const codeName = 'Closed native owner.py';
const tableName = 'Closed native owner.csv';
const exactCodeName = 'Exact native edit.py';
const test = base.extend<{ workspace: TestWorkspace }>({
  // eslint-disable-next-line no-empty-pattern
  workspace: async ({}, use) => {
    const workspace = createTestWorkspace({ name: 'agent-file-documents-native' });
    writeFileSync(join(workspace.dir, codeName), '\uFEFFalpha\r\nbeta');
    writeFileSync(join(workspace.dir, tableName), '\uFEFFsample,value\r\nA1,"two\nlines"\r\n');
    writeFileSync(join(workspace.dir, exactCodeName), '\uFEFFprint("agent draft")\r\n');
    workspace.git('add .');
    workspace.git('commit -m "Closed native document fixtures"');
    await use(workspace);
    workspace.cleanup();
  },
});

test('Save and Close includes a closed agent draft without opening a hidden editor', async ({
  electronApp,
  page,
  workspace,
}) => {
  test.setTimeout(120_000);
  const path = join(workspace.dir, codeName),
    original = readFileSync(path, 'utf8');
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  const client = new Client({ name: 'e2e3215-native-dirty-quit-proof', version: '1.0.0' });
  await client.connect(await createElectronMcpStdioTransport(page));
  async function call(args: Record<string, unknown>): Promise<Document> {
    const response = await client.callTool({ name: 'file_document', arguments: args });
    expect(response.isError, JSON.stringify(response)).not.toBe(true);
    return (response.structuredContent as { result: Document }).result;
  }
  async function dirty() {
    return electronApp.evaluate(() => {
      const bridge = (
        globalThis as unknown as {
          __waypointTest?: {
            getDirtyState(): { hasDirtyWork: boolean; dirtyFilePaths?: string[] };
          };
        }
      ).__waypointTest;
      if (!bridge) throw new Error('The main dirty-state bridge is unavailable.');
      return bridge.getDirtyState();
    });
  }
  const ackEvidencePath = test.info().outputPath('save-all-ack-evidence.json');
  let restoreSaveBoundary = false;
  try {
    let document = await call({ target: { path }, operation: { kind: 'inspect' } });
    document = await call({
      target: { documentId: document.documentId },
      expectedRevision: document.revision,
      operation: { kind: 'replace-text', from: 1, to: 6, text: 'agent' },
    });
    const listing = await client.callTool({
      name: 'file_document',
      arguments: { operation: { kind: 'list-dirty', limit: 1 } },
    });
    expect(listing.isError, JSON.stringify(listing)).not.toBe(true);
    const metadata = (
      listing.structuredContent as {
        result: {
          documents: Array<{
            documentId: string;
            revision: string;
            kind: string;
            recovery: boolean;
          }>;
          nextCursor: string | null;
        };
      }
    ).result;
    expect(metadata.documents).toHaveLength(1);
    expect(metadata.documents[0]).toMatchObject({
      documentId: document.documentId,
      revision: document.revision,
      kind: 'text',
      recovery: false,
    });
    expect(metadata.documents[0]).not.toHaveProperty('content');
    await expect.poll(async () => (await dirty()).dirtyFilePaths).toContain(document.path);
    expect((await dirty()).hasDirtyWork).toBe(true);
    await expect(page.getByTestId('code-editor-content')).toHaveCount(0);
    await expect(page.getByTestId('tabular-file-viewer')).toHaveCount(0);
    expect(readFileSync(path, 'utf8')).toBe(original);
    await interceptDialog(electronApp, 0);
    await electronApp.evaluate(() => {
      process.env.WAYPOINT_TEST = '0';
    });
    const window = await electronApp.browserWindow(page);
    await window.evaluate((win) => win.close());
    await expect.poll(() => getDialogResponseCount(electronApp)).toBe(1);
    expect(page.isClosed()).toBe(false);
    expect(
      (await call({ target: { documentId: document.documentId }, operation: { kind: 'inspect' } }))
        .dirty
    ).toBe(true);
    expect(readFileSync(path, 'utf8')).toBe(original);
    await restoreDialog(electronApp);
    await interceptDialog(electronApp, 2);
    const senderId = await window.evaluate((win) => win.webContents.id);
    await page.evaluate(() => {
      const probe = { requestId: '', unsubscribe: () => {} };
      probe.unsubscribe = window.electronAPI.on('app:saveAll', (requestId: string) => {
        probe.requestId = requestId;
      });
      (window as unknown as { saveAllRequestProbe: typeof probe }).saveAllRequestProbe = probe;
    });
    await electronApp.evaluate(async ({ ipcMain }, evidencePath) => {
      const { writeFileSync } = process.getBuiltinModule('node:fs');
      type Handler = (event: Electron.IpcMainInvokeEvent, ...args: unknown[]) => unknown;
      const handlers = (ipcMain as unknown as { _invokeHandlers: Map<string, Handler> })
        ._invokeHandlers;
      const channel = 'fs:settleDirtyDocuments';
      const original = handlers.get(channel);
      if (!original) throw new Error('Native dirty document settlement handler unavailable');
      let release!: () => void;
      const gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      const probe = {
        entered: false,
        completed: false,
        senderId: -1,
        acknowledgements: [] as Array<{ requestId: string; senderId: number }>,
        baselineListeners: ipcMain.listenerCount('app:saveAllDone') + 1,
        release,
        restore: () => {
          release();
          handlers.set(channel, original);
          ipcMain.removeListener('app:saveAllDone', observeAck);
        },
      };
      const observeAck = (event: Electron.IpcMainEvent, requestId: string): void => {
        probe.acknowledgements.push({ requestId, senderId: event.sender.id });
        writeFileSync(
          evidencePath,
          JSON.stringify({
            nativeSaveSenderId: probe.senderId,
            nativeSaveCompleted: probe.completed,
            acknowledgements: probe.acknowledgements,
          })
        );
      };
      ipcMain.on('app:saveAllDone', observeAck);
      handlers.set(channel, async (event, ...args) => {
        const hold = (args[0] as { action?: string })?.action === 'save' && !probe.entered;
        if (hold) {
          probe.entered = true;
          probe.senderId = event.sender.id;
          await gate;
        }
        const result = await original(event, ...args);
        if (hold) probe.completed = true;
        return result;
      });
      (globalThis as unknown as { saveAllAckProbe: typeof probe }).saveAllAckProbe = probe;
    }, ackEvidencePath);
    restoreSaveBoundary = true;
    const closed = electronApp.waitForEvent('close');
    await window.evaluate((win) => win.close());
    await expect
      .poll(() =>
        electronApp.evaluate(
          () =>
            (globalThis as unknown as { saveAllAckProbe: { entered: boolean } }).saveAllAckProbe
              .entered
        )
      )
      .toBe(true);
    const requestId = await page.evaluate(
      () =>
        (window as unknown as { saveAllRequestProbe: { requestId: string } }).saveAllRequestProbe
          .requestId
    );
    expect(requestId).toMatch(/^[0-9a-f-]{36}$/i);
    const staleRequestId = `retired-${requestId}`;
    await page.evaluate((staleId) => window.electronAPI.app.saveAllDone(staleId), staleRequestId);
    await expect
      .poll(() =>
        electronApp.evaluate(
          () =>
            (globalThis as unknown as { saveAllAckProbe: { acknowledgements: unknown[] } })
              .saveAllAckProbe.acknowledgements.length
        )
      )
      .toBe(1);
    const pending = await electronApp.evaluate(({ ipcMain }) => {
      const probe = (
        globalThis as unknown as {
          saveAllAckProbe: {
            senderId: number;
            completed: boolean;
            acknowledgements: Array<{ requestId: string; senderId: number }>;
            baselineListeners: number;
          };
        }
      ).saveAllAckProbe;
      return {
        senderId: probe.senderId,
        completed: probe.completed,
        acknowledgements: probe.acknowledgements,
        activeRequestListeners: ipcMain.listenerCount('app:saveAllDone') - probe.baselineListeners,
      };
    });
    expect(pending).toEqual({
      senderId,
      completed: false,
      acknowledgements: [{ requestId: staleRequestId, senderId }],
      activeRequestListeners: 1,
    });
    expect(page.isClosed()).toBe(false);
    expect(readFileSync(path, 'utf8')).toBe(original);
    expect((await dirty()).hasDirtyWork).toBe(true);
    expect(await getDialogCallCount(electronApp)).toBe(1);
    await test.info().attach('pending-native-save-rejects-stale-ack', {
      body: JSON.stringify({ activeRequestId: requestId, ...pending }, null, 2),
      contentType: 'application/json',
    });
    await test.info().attach('last-live-window-before-save-and-close', {
      body: await page.screenshot({ type: 'png' }),
      contentType: 'image/png',
    });
    await finishElectronBrowserTrace(electronApp, true);
    await electronApp.evaluate(() =>
      (globalThis as unknown as { saveAllAckProbe: { release(): void } }).saveAllAckProbe.release()
    );
    await closed;
    const evidence = JSON.parse(readFileSync(ackEvidencePath, 'utf8'));
    expect(evidence).toEqual({
      nativeSaveSenderId: senderId,
      nativeSaveCompleted: true,
      acknowledgements: [
        { requestId: staleRequestId, senderId },
        { requestId, senderId },
      ],
    });
    await test.info().attach('native-save-acknowledgement-before-close', {
      body: JSON.stringify(evidence, null, 2),
      contentType: 'application/json',
    });
    expect(readFileSync(path, 'utf8')).toBe('\uFEFFagent\r\nbeta');
    expect(errors).toEqual([]);
  } finally {
    await client.close();
    if (!page.isClosed()) {
      if (restoreSaveBoundary) {
        await electronApp.evaluate(() =>
          (
            globalThis as unknown as { saveAllAckProbe: { restore(): void } }
          ).saveAllAckProbe.restore()
        );
      }
      await electronApp.evaluate(() => {
        process.env.WAYPOINT_TEST = '1';
      });
      await restoreDialog(electronApp);
    }
  }
});

type Document = {
  documentId: string;
  path: string;
  revision: string;
  dirty: boolean;
  text?: string;
  table?: { cells: Array<Array<{ value: string }>> };
};

test('an agent replaces exact words in a closed file and shares undo, saved bytes and reopening', async ({
  page,
  workspace,
}) => {
  test.setTimeout(120_000);
  const name = exactCodeName;
  const path = join(workspace.dir, name);
  const original = '\uFEFFprint("agent draft")\r\n';
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  const client = new Client({ name: 'e2e3215-exact-native-edit', version: '1.0.0' });
  await client.connect(await createElectronMcpStdioTransport(page));
  async function call(args: Record<string, unknown>): Promise<Document> {
    const response = await client.callTool({ name: 'file_document', arguments: args });
    expect(response.isError, JSON.stringify(response)).not.toBe(true);
    return (response.structuredContent as { result: Document }).result;
  }
  try {
    const initial = await call({ target: { path }, operation: { kind: 'inspect' } });
    const target = { documentId: initial.documentId };
    for (const [oldText, code] of [
      ['missing text', 'TEXT_NOT_FOUND'],
      ['a', 'TEXT_MATCH_AMBIGUOUS'],
    ]) {
      const refused = await client.callTool({
        name: 'file_document',
        arguments: {
          target,
          expectedRevision: initial.revision,
          operation: { kind: 'replace-string', oldText, newText: 'refused' },
        },
      });
      expect(refused.isError).toBe(true);
      expect(JSON.stringify(refused)).toContain(code);
      expect(JSON.stringify(refused)).not.toContain('OUTCOME_UNRESOLVED');
      expect(await call({ target, operation: { kind: 'inspect' } })).toMatchObject({
        revision: initial.revision,
        text: initial.text,
        dirty: false,
        canUndo: false,
      });
      expect(readFileSync(path, 'utf8')).toBe(original);
    }
    const edited = await call({
      target,
      expectedRevision: initial.revision,
      operation: { kind: 'replace-string', oldText: 'agent draft', newText: 'agent durable' },
    });
    expect(edited.text).toBe('\uFEFFprint("agent durable")\n');
    expect(edited.dirty).toBe(true);
    expect(readFileSync(path, 'utf8')).toBe(original);
    const undone = await call({
      target,
      expectedRevision: edited.revision,
      operation: { kind: 'undo' },
    });
    expect(undone).toMatchObject({ text: initial.text, canUndo: false, dirty: false });
    const redone = await call({
      target,
      expectedRevision: undone.revision,
      operation: { kind: 'redo' },
    });
    expect(redone.text).toBe(edited.text);
    const stale = await client.callTool({
      name: 'file_document',
      arguments: {
        target,
        expectedRevision: initial.revision,
        operation: { kind: 'replace-string', oldText: 'agent durable', newText: 'stale' },
      },
    });
    expect(stale.isError).toBe(true);
    expect(JSON.stringify(stale)).toContain('STALE_FILE_DRAFT');
    const saved = await call({
      target,
      expectedRevision: redone.revision,
      operation: { kind: 'save' },
    });
    expect(saved.dirty).toBe(false);
    expect(readFileSync(path, 'utf8')).toBe('\uFEFFprint("agent durable")\r\n');
    await expect(page.getByTestId('code-editor-content')).toHaveCount(0);
    if (!(await page.getByRole('tree', { name: 'Project files' }).isVisible()))
      await page.getByTestId('files-button').click();
    await page.locator(`[data-testid="file-tree-item"][data-entry-name="${name}"]`).dblclick();
    await expect(page.getByTestId('code-editor-content')).toContainText('print("agent durable")');
    expect(await call({ target, operation: { kind: 'inspect' } })).toMatchObject({
      documentId: initial.documentId,
      text: edited.text,
      dirty: false,
    });
    expect(errors).toEqual([]);
  } finally {
    await client.close();
  }
});

test('invalid text ranges report a confirmed no-effect refusal before a valid native save', async ({
  page,
  workspace,
}) => {
  test.setTimeout(120_000);
  const path = join(workspace.dir, codeName),
    original = readFileSync(path, 'utf8');
  const client = new Client({ name: 'e2e3215-native-range-refusal', version: '1.0.0' });
  await client.connect(await createElectronMcpStdioTransport(page));
  async function call(args: Record<string, unknown>): Promise<Document> {
    const response = await client.callTool({ name: 'file_document', arguments: args });
    expect(response.isError, JSON.stringify(response)).not.toBe(true);
    return (response.structuredContent as { result: Document }).result;
  }
  try {
    const before = await call({ target: { path }, operation: { kind: 'inspect' } });
    expect(before.text).toBe('\uFEFFalpha\nbeta');
    const target = { documentId: before.documentId };
    const refused = await client.callTool({
      name: 'file_document',
      arguments: {
        target,
        expectedRevision: before.revision,
        operation: { kind: 'replace-text', from: 0, to: before.text!.length + 1, text: 'refused' },
      },
    });
    expect(refused.isError).toBe(true);
    expect(JSON.stringify(refused)).toContain('INVALID_TEXT_RANGE');
    expect(JSON.stringify(refused)).not.toContain('OUTCOME_UNRESOLVED');
    const unchanged = await call({ target, operation: { kind: 'inspect' } });
    expect(unchanged).toMatchObject({ revision: before.revision, text: before.text, dirty: false });
    expect(readFileSync(path, 'utf8')).toBe(original);
    await expect(page.getByTestId('code-editor-content')).toHaveCount(0);
    const edited = await call({
      target,
      expectedRevision: before.revision,
      operation: { kind: 'replace-text', from: 1, to: 6, text: 'agent' },
    });
    const saved = await call({
      target,
      expectedRevision: edited.revision,
      operation: { kind: 'save' },
    });
    expect(saved.dirty).toBe(false);
    expect(readFileSync(path, 'utf8')).toBe('\uFEFFagent\r\nbeta');
  } finally {
    await client.close();
  }
});

test('closed files use native identity and history before sharing later human edits and Save/Close', async ({
  page,
  workspace,
}) => {
  test.setTimeout(120_000);
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  const client = new Client({ name: 'e2e3215-native-file-owner-proof', version: '1.0.0' });
  await client.connect(await createElectronMcpStdioTransport(page));
  async function call(args: Record<string, unknown>): Promise<Document> {
    const response = await client.callTool({ name: 'file_document', arguments: args });
    expect(response.isError, JSON.stringify(response)).not.toBe(true);
    return (response.structuredContent as { result: Document }).result;
  }
  try {
    await expect(page.getByTestId('code-editor-content')).toHaveCount(0);
    await expect(page.getByTestId('tabular-file-viewer')).toHaveCount(0);
    let code = await call({
      target: { path: join(workspace.dir, codeName) },
      operation: { kind: 'inspect' },
    });
    const codeId = code.documentId;
    const codeTarget = { documentId: codeId };
    code = await call({
      target: codeTarget,
      expectedRevision: code.revision,
      operation: { kind: 'replace-text', from: 1, to: 6, text: 'agent' },
    });
    code = await call({
      target: codeTarget,
      expectedRevision: code.revision,
      operation: { kind: 'undo' },
    });
    expect(code.text).toBe('\uFEFFalpha\nbeta');
    code = await call({
      target: codeTarget,
      expectedRevision: code.revision,
      operation: { kind: 'redo' },
    });
    code = await call({
      target: codeTarget,
      expectedRevision: code.revision,
      requestId: 'save-closed-code',
      operation: { kind: 'save' },
    });
    expect(code.dirty).toBe(false);
    expect(readFileSync(join(workspace.dir, codeName), 'utf8')).toBe('\uFEFFagent\r\nbeta');
    let table = await call({
      target: { path: join(workspace.dir, tableName) },
      operation: { kind: 'inspect' },
    });
    table = await call({
      target: { documentId: table.documentId },
      expectedRevision: table.revision,
      operation: {
        kind: 'table',
        command: { kind: 'set-cell', row: 0, column: 1, value: 'agent,"value"\nnext' },
      },
    });
    table = await call({
      target: { documentId: table.documentId },
      expectedRevision: table.revision,
      operation: { kind: 'save' },
    });
    expect(table.dirty).toBe(false);
    expect(readFileSync(join(workspace.dir, tableName), 'utf8')).toBe(
      '\uFEFFsample,value\r\nA1,"agent,""value""\nnext"\r\n'
    );
    await expect(page.getByTestId('code-editor-content')).toHaveCount(0);
    await expect(page.getByTestId('tabular-file-viewer')).toHaveCount(0);
    if (!(await page.getByRole('tree', { name: 'Project files' }).isVisible()))
      await page.getByTestId('files-button').click();
    await page.locator(`[data-testid="file-tree-item"][data-entry-name="${codeName}"]`).dblclick();
    const editor = page.getByTestId('code-editor-content');
    await expect(editor).toContainText('agent');
    code = await call({ target: codeTarget, operation: { kind: 'inspect' } });
    const staleRevision = code.revision;
    await editor.click();
    await editor.press('ControlOrMeta+End');
    await editor.pressSequentially(' human');
    const refused = await client.callTool({
      name: 'file_document',
      arguments: {
        target: codeTarget,
        expectedRevision: staleRevision,
        operation: { kind: 'replace-text', from: 0, to: 0, text: 'stale' },
      },
    });
    expect(refused.isError).toBe(true);
    expect(JSON.stringify(refused)).toContain('STALE_FILE_DRAFT');
    code = await call({ target: codeTarget, operation: { kind: 'inspect' } });
    expect(code.documentId).toBe(codeId);
    expect(code.text).toBe('\uFEFFagent\nbeta human');
    const views = await client.callTool({
      name: 'app_views',
      arguments: { operation: { kind: 'inspect' } },
    });
    expect(views.isError, JSON.stringify(views)).not.toBe(true);
    const canvas = (
      views.structuredContent as {
        result: { focusedPanelId: string; panels: Array<{ id: string; activeTabId: string }> };
      }
    ).result;
    const tabId = canvas.panels.find((panel) => panel.id === canvas.focusedPanelId)!.activeTabId;
    await page.getByTestId(`tab-close-${tabId}`).click();
    await page.getByRole('dialog').getByRole('button', { name: 'Save', exact: true }).click();
    await expect(page.getByTestId(`tab-close-${tabId}`)).toHaveCount(0);
    expect(readFileSync(join(workspace.dir, codeName), 'utf8')).toBe('\uFEFFagent\r\nbeta human');
    code = await call({ target: codeTarget, operation: { kind: 'inspect' } });
    expect(code.dirty).toBe(false);
    expect(code.documentId).toBe(codeId);
    expect(errors).toEqual([]);
  } finally {
    await client.close();
  }
});
