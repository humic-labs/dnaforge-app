// @electron-lane linux

import { createMcpTestClient } from './helpers/mcp-client-lifecycle';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from './electron-fixtures';
import { createDevMcpStdioTransport } from './helpers/mcp-stdio-launch';
import { listAllTools } from './helpers/mcp-tool-list';

test.use({ sidecarOwnership: 'electron' });
const inheritedReferenceRoot = process.env.DNAFORGE_REFERENCE_ASSET_ROOT;
const inheritedShellStartupDirectory = process.env.ZDOTDIR;
let referenceRoot: string;
test.beforeAll(() => {
  referenceRoot = mkdtempSync(join(tmpdir(), 'e2e3347-mcp-reference-cache-'));
  process.env.DNAFORGE_REFERENCE_ASSET_ROOT = referenceRoot;
  process.env.ZDOTDIR = referenceRoot;
});
test.afterAll(() => {
  if (inheritedReferenceRoot === undefined) delete process.env.DNAFORGE_REFERENCE_ASSET_ROOT;
  else process.env.DNAFORGE_REFERENCE_ASSET_ROOT = inheritedReferenceRoot;
  if (inheritedShellStartupDirectory === undefined) delete process.env.ZDOTDIR;
  else process.env.ZDOTDIR = inheritedShellStartupDirectory;
  if (referenceRoot) rmSync(referenceRoot, { recursive: true, force: true });
});

test('MCP opens the first terminal, independent app tabs, subtabs and splits with native ownership', async ({
  noWorkspacePage: page,
  noWorkspaceElectronApp: app,
}) => {
  test.setTimeout(120_000);
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await expect
    .poll(
      () =>
        app.evaluate(
          () =>
            (
              globalThis as unknown as {
                __waypointTest: { getSidecarSessionState(): { state: string } };
              }
            ).__waypointTest.getSidecarSessionState().state
        ),
      { timeout: 45_000 }
    )
    .toBe('ready');
  const apiUrl = await page.evaluate(() => window.electronAPI.config.getApiUrl());
  const sessionToken = await app.evaluate(
    () =>
      (
        globalThis as typeof globalThis & {
          __waypointTest?: { getSidecarSessionState(): { token: string } };
        }
      ).__waypointTest?.getSidecarSessionState().token
  );
  if (!apiUrl || !sessionToken) throw new Error('The disposable MCP connection is unavailable.');
  const client = createMcpTestClient({ name: 'e2e3347-terminal-opening', version: '1' });
  const narrow = createMcpTestClient({ name: 'e2e3347-terminal-read-only', version: '1' });
  await client.connect(
    createDevMcpStdioTransport({
      apiUrl,
      sessionToken,
      agentIdentity: 'e2e3347-terminal-opening',
      capabilities: ['modify-tabs'],
    })
  );
  try {
    const catalog = await listAllTools(client);
    expect(catalog.tools.find((tool) => tool.name === 'open_terminal')?.outputSchema).toBeDefined();
    const open = async (args: Record<string, unknown>) => {
      const result = await client.callTool({ name: 'open_terminal', arguments: args });
      expect(result.isError, JSON.stringify(result)).not.toBe(true);
      const envelope = result.structuredContent as {
        ok: boolean;
        result: {
          ok: boolean;
          sessionId: string;
          viewId: string;
          groupId: string;
          tabId: string;
        };
      };
      expect(envelope.ok).toBe(true);
      const opened = envelope.result;
      expect(opened.sessionId).toMatch(/^[0-9a-f-]{36}$/);
      expect(opened.ok).toBe(true);
      return opened;
    };
    const first = await open({ mode: 'tab' });
    const child = await open({ mode: 'subtab', parentSessionId: first.sessionId });
    const split = await open({ mode: 'split', parentSessionId: child.sessionId });
    expect(child.viewId).toBe(first.viewId);
    expect(child.groupId).not.toBe(first.groupId);
    expect(split.groupId).toBe(child.groupId);
    expect(split.viewId).toBe(first.viewId);
    const before = await page.evaluate(() => window.electronAPI.terminal!.list());
    expect(before).toHaveLength(3);
    const other = await open({ mode: 'tab' });
    expect(other.viewId).not.toBe(first.viewId);
    await page.getByTestId(`tab-${first.tabId}`).click();
    await page.locator(`[data-terminal-tab-id="${split.sessionId}"]`).getByRole('tab').click();
    const pane = page.locator(`[data-terminal-id="${split.sessionId}"]`);
    await expect
      .poll(
        async () =>
          (await page.evaluate(() => window.electronAPI.terminal!.list())).find(
            (session) => session.id === split.sessionId
          )?.integration
      )
      .toBe(true);
    await pane.locator('textarea').focus();
    await page.keyboard.type("printf 'MCP_TERMINAL_%s\\n' 'READY'");
    await page.keyboard.press('Enter');
    await expect
      .poll(() =>
        pane.evaluate((element) => {
          const read = (element as HTMLElement & { __terminalReadViewport?: () => string })
            .__terminalReadViewport;
          if (!read) throw new Error('The rendered terminal viewport probe is unavailable.');
          return read();
        })
      )
      .toContain('MCP_TERMINAL_READY');
    await expect(page.locator(`[data-terminal-id="${child.sessionId}"]`)).toBeVisible();

    const refusedParent = await client.callTool({
      name: 'open_terminal',
      arguments: {
        mode: 'split',
        parentSessionId: '00000000-0000-4000-8000-000000000047',
      },
    });
    expect(refusedParent.isError).toBe(true);
    await narrow.connect(
      createDevMcpStdioTransport({
        apiUrl,
        sessionToken,
        agentIdentity: 'e2e3347-terminal-read-only',
        capabilities: ['read-workspace'],
      })
    );
    const refusedScope = await narrow.callTool({
      name: 'open_terminal',
      arguments: { mode: 'tab' },
    });
    expect(refusedScope.isError).toBe(true);
    const after = await page.evaluate(() => window.electronAPI.terminal!.list());
    expect(after).toHaveLength(4);
    for (const session of before)
      expect(after.find((entry) => entry.id === session.id)?.pid).toBe(session.pid);
    const groups = await page.evaluate(
      () => JSON.parse(localStorage.getItem('dnaforge.terminal.layout.v1')!).groups
    );
    expect(groups.find((group: { id: string }) => group.id === child.groupId)).toMatchObject({
      viewId: first.viewId,
      sessions: [child.sessionId, split.sessionId],
    });
    expect(errors).toEqual([]);
  } finally {
    await narrow.close();
    await client.close();
  }
});
