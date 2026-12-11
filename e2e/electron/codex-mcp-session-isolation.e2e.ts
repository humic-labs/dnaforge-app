// @electron-lane macos-gpu
import { writeFileSync } from 'node:fs';
import { createCapabilityCodexFixture } from './fixtures/agent-capability-codex';
import { expect, test } from './electron-fixtures';
import type { InstalledMainTestGlobals } from '../../apps/desktop/src/main/test-bridge';

const marker = 'E2E3215_TOOL_SESSION';
const answer = 'A nucleotide is a building block of DNA or RNA.';
const foreignNames = ['personal.server', 'quoted"name', 'dnaforge'];

test.describe('Codex app tool-session isolation', () => {
  let fixture: ReturnType<typeof createCapabilityCodexFixture>;
  let originalPath: string | undefined;
  let originalCodexHome: string | undefined;

  test.beforeAll(() => {
    fixture = createCapabilityCodexFixture({
      responses: [{ includes: marker, answer }],
      mcpServerNames: foreignNames,
    });
    originalPath = process.env.DNAFORGE_CODEX_PATH;
    originalCodexHome = process.env.CODEX_HOME;
    process.env.DNAFORGE_CODEX_PATH = fixture.executablePath;
    process.env.CODEX_HOME = fixture.codexHomeDirectory;
  });

  test.afterAll(() => {
    if (originalPath === undefined) delete process.env.DNAFORGE_CODEX_PATH;
    else process.env.DNAFORGE_CODEX_PATH = originalPath;
    if (originalCodexHome === undefined) delete process.env.CODEX_HOME;
    else process.env.CODEX_HOME = originalCodexHome;
    fixture.cleanup();
  });

  test('a real app chat sends only its declared tool configuration to the controlled CLI', async ({
    noWorkspacePage: page,
    noWorkspaceElectronApp: electronApp,
  }, testInfo) => {
    await expect
      .poll(
        () =>
          electronApp.evaluate(
            () =>
              (
                globalThis as unknown as InstalledMainTestGlobals
              ).__waypointTest.getSidecarSessionState().state
          ),
        { timeout: 45_000, message: 'The native compute session must be ready before chat.' }
      )
      .toBe('ready');
    await page.getByTestId('ai-tools-button').click();
    await expect(page.getByTestId('chat-composer')).toBeVisible();
    await expect(
      page.getByRole('button', { name: 'Run with: Codex CLI', exact: true })
    ).toBeVisible();
    const input = page.getByRole('textbox', { name: 'Ask AI anything...', exact: true });
    await input.fill(`[${marker}] Briefly explain what a nucleotide is.`);
    await input.press('Enter');
    await expect(page.getByTestId('assistant-message')).toContainText(answer, { timeout: 60_000 });
    await expect(page.getByTestId('ai-error')).toHaveCount(0);
    await expect(page.getByTestId('ai-stop-button')).toHaveCount(0);

    const chatInvocations = () =>
      fixture.readInvocations().filter((entry) => {
        const settings = entry.config as {
          mcp_servers?: { dnaforge?: { enabled?: boolean } };
        } | null;
        return settings?.mcp_servers?.dnaforge?.enabled === true;
      });
    await expect.poll(() => chatInvocations().length).toBe(1);
    const invocation = chatInvocations()[0];
    const config = invocation.config as {
      features: Record<string, boolean>;
      mcp_servers: Record<string, { enabled?: boolean; required?: boolean }>;
    };
    expect(config).toMatchObject({
      features: { plugins: false, apps: false },
      mcp_servers: {
        'personal.server': { enabled: false },
        'quoted"name': { enabled: false },
        dnaforge: { enabled: true, required: true },
      },
    });
    expect(invocation.startupArgs?.slice(0, 5)).toEqual([
      '-c',
      'features.plugins=false',
      '-c',
      'features.apps=false',
      'app-server',
    ]);
    await expect
      .poll(
        () =>
          page.evaluate(
            (content) =>
              window.electronAPI.db.select<Array<{ id: string; content: string }>>(
                "SELECT id, content FROM messages WHERE role = 'assistant' AND content = ?",
                [content]
              ),
            answer
          ),
        { timeout: 10_000 }
      )
      .toHaveLength(1);
    await page.reload({ waitUntil: 'domcontentloaded' });
    await expect(page.getByTestId('ai-tools-button')).toBeVisible({ timeout: 20_000 });
    if (!(await page.getByTestId('chat-composer').isVisible())) {
      await page.getByTestId('ai-tools-button').click();
    }
    await expect(page.getByTestId('assistant-message')).toContainText(answer);
    await expect(page.getByTestId('ai-error')).toHaveCount(0);
    const observed = {
      evidence: 'Real Electron dispatch, controlled CLI; no live-model claim',
      features: config.features,
      serverPolicy: Object.fromEntries(
        Object.entries(config.mcp_servers).map(([name, value]) => [
          name,
          { enabled: value.enabled, required: value.required },
        ])
      ),
      startupArguments: invocation.startupArgs?.slice(0, 5),
      assistantTextAfterReload: await page.getByTestId('assistant-message').innerText(),
    };
    const artifact = testInfo.outputPath('codex-mcp-isolation-state.json');
    writeFileSync(artifact, JSON.stringify(observed, null, 2) + '\n');
    await testInfo.attach('codex-mcp-isolation-state', {
      path: artifact,
      contentType: 'application/json',
    });
  });
});
