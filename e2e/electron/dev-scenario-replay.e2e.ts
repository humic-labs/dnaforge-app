// @electron-lane linux
import { test, expect } from './electron-fixtures';

type ScenarioSnapshot = {
  presetId: string | null;
  chatFirstMessage: string | null;
  workspaceFolders: string[];
  selectedPath: string | null;
  tabs: Array<{ type: string; entityId: string; label: string }>;
};

async function waitForScenarioBridge(page: import('@playwright/test').Page): Promise<void> {
  await page.waitForFunction(
    () => {
      const w = window as unknown as {
        __scenarios?: {
          applyDevScenarioPreset?: unknown;
          getLastAppliedDevScenarioPresetId?: unknown;
        };
        __chatStore?: unknown;
        __workspaceStore?: unknown;
        __canvasStore?: unknown;
      };
      return Boolean(
        w.__scenarios?.applyDevScenarioPreset &&
        w.__scenarios?.getLastAppliedDevScenarioPresetId &&
        w.__chatStore &&
        w.__workspaceStore &&
        w.__canvasStore
      );
    },
    undefined,
    { timeout: 30000 }
  );
}

async function readScenarioSnapshot(
  page: import('@playwright/test').Page
): Promise<ScenarioSnapshot> {
  return page.evaluate(() => {
    type Store<T> = { getState: () => T };
    type ChatState = { messages?: Array<{ content?: string }> };
    type WorkspaceState = {
      folders?: Array<{ path: string }>;
      selectedPath?: string | null;
    };
    type CanvasState = {
      panels?: Record<string, { tabs?: Array<{ type: string; entityId: string; label: string }> }>;
    };

    const w = window as unknown as {
      __scenarios: { getLastAppliedDevScenarioPresetId: () => string | null };
      __chatStore: Store<ChatState>;
      __workspaceStore: Store<WorkspaceState>;
      __canvasStore: Store<CanvasState>;
    };
    const chat = w.__chatStore.getState();
    const workspace = w.__workspaceStore.getState();
    const canvas = w.__canvasStore.getState();

    return {
      presetId: w.__scenarios.getLastAppliedDevScenarioPresetId(),
      chatFirstMessage: chat.messages?.[0]?.content ?? null,
      workspaceFolders: workspace.folders?.map((folder) => folder.path) ?? [],
      selectedPath: workspace.selectedPath ?? null,
      tabs: Object.values(canvas.panels ?? {}).flatMap((panel) => panel.tabs ?? []),
    };
  });
}

type ChatTabSnapshot = {
  presetId: string | null;
  chatTabIds: string[];
};

async function readChatTabSnapshot(
  page: import('@playwright/test').Page
): Promise<ChatTabSnapshot> {
  return page.evaluate(() => {
    type Store<T> = { getState: () => T };
    type CanvasState = {
      panels?: Record<string, { tabs?: Array<{ type: string; entityId: string }> }>;
    };
    const w = window as unknown as {
      __scenarios: { getLastAppliedDevScenarioPresetId: () => string | null };
      __canvasStore: Store<CanvasState>;
    };
    const canvas = w.__canvasStore.getState();
    return {
      presetId: w.__scenarios.getLastAppliedDevScenarioPresetId(),
      chatTabIds: Object.values(canvas.panels ?? {})
        .flatMap((panel) => panel.tabs ?? [])
        .filter((tab) => tab.type === 'chat')
        .map((tab) => tab.entityId),
    };
  });
}

test.describe('Dev scenario replay in Electron', () => {
  test('typical pUC19 keeps one 2,686 bp authority across disk, Canvas 2D, and WebGL', async ({
    page,
  }) => {
    await waitForScenarioBridge(page);

    await page.evaluate(async () => {
      await (
        window as unknown as {
          __scenarios: { applyDevScenarioPreset: (presetId: string) => Promise<void> };
        }
      ).__scenarios.applyDevScenarioPreset('typical');
    });

    await expect(page.getByTestId('sequence-loaded')).toBeVisible({ timeout: 30_000 });

    await expect
      .poll(
        () =>
          page.evaluate(() => {
            const app = window as unknown as {
              __test?: {
                getLoadedSequences?: () => {
                  activeDocumentId: string | null;
                  sequences: Array<{ documentId: string; length: number }>;
                };
                workspaceViewer?: {
                  getSequenceLength?: () => number;
                  getLastViewportRange?: () => { start: number; end: number; wraps?: boolean };
                };
              };
              __webglGenome?: { length: number };
            };
            const snapshot = app.__test?.getLoadedSequences?.();
            const loaded = snapshot?.sequences.find(
              (sequence) => sequence.documentId === snapshot.activeDocumentId
            );
            return {
              storedBases: loaded?.length ?? null,
              canvasLength: app.__test?.workspaceViewer?.getSequenceLength?.() ?? null,
              webglLength: app.__webglGenome?.length ?? null,
              canvasRange: app.__test?.workspaceViewer?.getLastViewportRange?.() ?? null,
            };
          }),
        {
          timeout: 30_000,
          message: 'pUC19 should have the same complete length in every live viewer projection',
        }
      )
      .toMatchObject({
        storedBases: 2_686,
        canvasLength: 2_686,
        webglLength: 2_686,
        canvasRange: {
          start: expect.any(Number),
          end: expect.any(Number),
        },
      });
  });

  test('registered preset replays exactly after renderer reload', async ({ page }) => {
    const failures: string[] = [];
    const recordFailure = (message: string) => {
      if (
        /DevScenarioReplay|Path access denied|Failed to apply scenario|Failed to replay/.test(
          message
        )
      ) {
        failures.push(message);
      }
    };

    page.on('console', (message) => {
      if (message.type() === 'error' || message.type() === 'warning') {
        recordFailure(`${message.type()}: ${message.text()}`);
      }
    });
    page.on('pageerror', (err) => recordFailure(`pageerror: ${err.message}`));

    await waitForScenarioBridge(page);

    await page.evaluate(async () => {
      const scenarios = (
        window as unknown as {
          __scenarios: { applyDevScenarioPreset: (presetId: string) => Promise<void> };
        }
      ).__scenarios;
      await scenarios.applyDevScenarioPreset('agent-trace-cli');
    });

    await expect
      .poll(() => readScenarioSnapshot(page), {
        timeout: 15000,
        message: 'agent trace CLI preset should apply before reload',
      })
      .toMatchObject({
        presetId: 'agent-trace-cli',
        chatFirstMessage: expect.stringContaining('Agent Trace CLI Test Kit'),
      });

    const beforeReload = await readScenarioSnapshot(page);
    const materializedRoot = beforeReload.workspaceFolders.find((path) =>
      /\/managed-workspaces\/[^/]+\/repo$/u.test(path)
    );
    expect(
      materializedRoot,
      'Electron scenario workspace must be appData materialized'
    ).toBeTruthy();
    expect(beforeReload.selectedPath).toBe(materializedRoot);
    expect(beforeReload.tabs.some((tab) => tab.type === 'chat')).toBe(true);

    const readFiles = () =>
      page.evaluate(async (workspaceRoot) => {
        const api = (
          window as unknown as {
            electronAPI: {
              fs: {
                readTextFile: (path: string) => Promise<string>;
                exists: (path: string) => Promise<boolean>;
              };
            };
          }
        ).electronAPI;
        const prompts = await api.fs
          .readTextFile(`${workspaceRoot}/prompts/prompts.md`)
          .catch(() => '');
        const vector = await api.fs.readTextFile(`${workspaceRoot}/input/vector.fa`);
        return {
          loosePromptsAdopted: !(await api.fs.exists(`${workspaceRoot}/prompts.md`)),
          promptsHasPresetName: prompts.includes('agentTraceCliSession'),
          vectorHasFixtureRecord: vector.includes('agent_trace_vector_synthetic'),
        };
      }, materializedRoot!);
    await expect.poll(readFiles, { timeout: 30_000 }).toEqual({
      loosePromptsAdopted: true,
      promptsHasPresetName: true,
      vectorHasFixtureRecord: true,
    });

    await page.reload();
    await page.waitForLoadState('domcontentloaded');
    await waitForScenarioBridge(page);

    await expect
      .poll(() => readScenarioSnapshot(page), {
        timeout: 20000,
        message: 'persisted agent trace CLI scenario should replay after renderer reload',
      })
      .toMatchObject({
        presetId: 'agent-trace-cli',
        chatFirstMessage: expect.stringContaining('Agent Trace CLI Test Kit'),
      });

    const afterReload = await readScenarioSnapshot(page);
    expect(afterReload.workspaceFolders).toContain(materializedRoot);
    expect(afterReload.selectedPath).toBe(materializedRoot);
    expect(afterReload.tabs.some((tab) => tab.type === 'chat')).toBe(true);
    expect(failures).toEqual([]);
  });

  test('a noAutoReplay preset (assembly-demo) does NOT re-seed the chat on reload', async ({
    page,
  }) => {
    const replayErrors: string[] = [];
    page.on('console', (message) => {
      if (/\[DevScenarioReplay\]/.test(message.text())) replayErrors.push(message.text());
    });
    page.on('pageerror', (err) => replayErrors.push(`pageerror: ${err.message}`));

    await waitForScenarioBridge(page);

    await page.evaluate(async () => {
      const scenarios = (
        window as unknown as {
          __scenarios: { applyDevScenarioPreset: (presetId: string) => Promise<void> };
        }
      ).__scenarios;
      await scenarios.applyDevScenarioPreset('assembly-demo');
    });

    await expect
      .poll(() => readChatTabSnapshot(page), {
        timeout: 15000,
        message: 'assembly-demo should apply with exactly one chat tab',
      })
      .toMatchObject({ presetId: null, chatTabIds: [expect.any(String)] });

    const before = await readChatTabSnapshot(page);
    expect(before.chatTabIds).toHaveLength(1);
    const conversationBefore = before.chatTabIds[0];

    await page.reload();
    await page.waitForLoadState('domcontentloaded');
    await waitForScenarioBridge(page);

    const after = await readChatTabSnapshot(page);
    expect(after.presetId).toBeNull();
    expect(after.chatTabIds).toHaveLength(1);
    expect(after.chatTabIds[0]).toBe(conversationBefore);
    expect(replayErrors).toEqual([]);
  });
});
