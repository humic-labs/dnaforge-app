// @electron-lane linux
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseGenBankFull } from '@waypoint/sequence-utils';
import {
  resolveMigratedFixtureSequence,
  sequenceFixtureTreeItem,
} from './helpers/workspace-file-tree-readiness';
import { test as base, expect } from './electron-fixtures';
import { createTestWorkspace, type TestWorkspace } from './fixtures/git-workspace';
import {
  installOpenDialogQueue,
  restoreOpenDialog,
} from './custom-reference-import/native-open-dialog';

const test = base.extend<{ workspace: TestWorkspace }>({
  // eslint-disable-next-line no-empty-pattern
  workspace: async ({}, use) => {
    const workspace = createTestWorkspace({ name: 'alignment-save-request-ownership' });
    const sequence = parseGenBankFull(readFileSync(workspace.gbFile, 'utf8')).sequence;
    writeFileSync(join(workspace.dir, 'matching-clone.fasta'), `>matching-clone\n${sequence}\n`);
    workspace.git('add .');
    workspace.git('commit -m "Add matching alignment input"');
    try {
      await use(workspace);
    } finally {
      workspace.cleanup();
    }
  },
});

type SavedHistory = {
  type: string;
  sessions: Array<{ id: string; name: string; tracks: unknown[] }>;
};
type SaveBoundary = {
  armedPath: string | null;
  held: boolean;
  released: boolean;
  readsWhileHeld: number;
  delivered: boolean;
  activeWrites: number;
  release: () => void;
  originals: Map<string, (...args: unknown[]) => Promise<unknown>>;
  writes: Array<{ path: string; history: SavedHistory; whileHeld: boolean }>;
};

test('a newer session name survives a delayed native save hash and application reload', async ({
  page,
  electronApp,
  workspace,
}, testInfo) => {
  test.setTimeout(180_000);
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  const clonePath = resolveMigratedFixtureSequence(
    workspace.dir,
    join(workspace.dir, 'matching-clone.fasta')
  );
  await installOpenDialogQueue(electronApp, [[clonePath]]);
  await electronApp.evaluate(({ ipcMain }) => {
    type Handler = (...args: unknown[]) => Promise<unknown>;
    const handlers = (ipcMain as unknown as { _invokeHandlers: Map<string, Handler> })
      ._invokeHandlers;
    const originals = new Map<string, Handler>();
    for (const channel of [
      'fs:readTextFile',
      'fs:writeTextFile',
      'fs:publishSequenceAlignmentHistory',
    ]) {
      const handler = handlers.get(channel);
      if (!handler) throw new Error(`Missing production IPC handler: ${channel}`);
      originals.set(channel, handler);
    }
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const state: SaveBoundary = {
      originals,
      armedPath: null,
      held: false,
      released: false,
      delivered: false,
      readsWhileHeld: 0,
      activeWrites: 0,
      writes: [],
      release: () => {
        state.released = true;
        release();
      },
    };
    (globalThis as unknown as { alignmentSaveBoundary: SaveBoundary }).alignmentSaveBoundary =
      state;
    ipcMain.removeHandler('fs:readTextFile');
    ipcMain.handle('fs:readTextFile', async (...args) => {
      const content = await originals.get('fs:readTextFile')!(...args);
      if (args[1] === state.armedPath && !state.released) {
        if (!state.held) {
          state.held = true;
          await gate;
          state.delivered = true;
        } else {
          state.readsWhileHeld += 1;
        }
      }
      return content;
    });
    for (const channel of ['fs:writeTextFile', 'fs:publishSequenceAlignmentHistory']) {
      ipcMain.removeHandler(channel);
      ipcMain.handle(channel, async (...args) => {
        const content =
          channel === 'fs:writeTextFile' ? args[2] : (args[1] as { content: string }).content;
        let history: SavedHistory | null = null;
        try {
          const parsed = typeof content === 'string' ? JSON.parse(content) : null;
          if (parsed?.type === 'alignment-history') history = parsed;
        } catch {}
        if (history) state.activeWrites += 1;
        try {
          const result = await originals.get(channel)!(...args);
          if (history)
            state.writes.push({
              path: channel === 'fs:writeTextFile' ? (args[1] as string) : (result as string),
              history,
              whileHeld: state.held && !state.released,
            });
          return result;
        } finally {
          if (history) state.activeWrites -= 1;
        }
      });
    }
  });
  const boundary = () =>
    electronApp.evaluate(() => {
      const state = (globalThis as unknown as { alignmentSaveBoundary: SaveBoundary })
        .alignmentSaveBoundary;
      return {
        held: state.held,
        delivered: state.delivered,
        readsWhileHeld: state.readsWhileHeld,
        activeWrites: state.activeWrites,
        writes: state.writes,
      };
    });
  const session = () =>
    page.evaluate(() => {
      const store = (
        window as unknown as {
          __storeRefs: {
            verificationStore: {
              getState(): {
                verificationState: Record<
                  string,
                  {
                    sessions: Array<{
                      id: string;
                      name: string;
                      tracks: unknown[];
                      alignmentOperation?: { status: string };
                    }>;
                  }
                >;
                referenceSourcePaths: Record<string, string>;
              };
            };
          };
        }
      ).__storeRefs.verificationStore.getState();
      const entry = Object.entries(store.verificationState).find(
        ([, value]) => value.sessions.length > 0
      );
      if (!entry) return null;
      const [documentId, reference] = entry;
      return {
        documentId,
        referencePath: store.referenceSourcePaths[documentId],
        ...reference.sessions[0],
      };
    });
  try {
    await sequenceFixtureTreeItem(page, workspace.dir, workspace.gbFile).dblclick();
    await expect(page.getByTestId('sequence-loaded')).toBeVisible();
    await page.getByTestId('toolbar-alignments').click();
    await page.getByRole('button', { name: 'New Alignment', exact: true }).click();
    await page.getByLabel(/Session name/).fill('Original alignment session');
    await page.getByRole('button', { name: 'Create & Align', exact: true }).click();
    await expect.poll(session, { timeout: 90_000 }).toMatchObject({
      name: 'Original alignment session',
      alignmentOperation: { status: 'succeeded' },
      tracks: [expect.anything()],
    });
    const original = await session();
    if (!original) throw new Error('The real alignment did not create a session');
    await expect
      .poll(async () => {
        const state = await boundary();
        const last = state.writes.at(-1);
        return (
          state.activeWrites === 0 &&
          last?.history.sessions.some(
            (item) =>
              item.id === original.id && item.name === original.name && item.tracks.length === 1
          )
        );
      })
      .toBe(true);
    await electronApp.evaluate((_, path) => {
      (
        globalThis as unknown as { alignmentSaveBoundary: SaveBoundary }
      ).alignmentSaveBoundary.armedPath = path;
    }, original.referencePath);
    const row = page.getByTestId(`alignment-session-${original.id}`);
    const rename = async (name: string) => {
      await row.getByTitle('Double-click to rename', { exact: true }).dblclick();
      await row.getByRole('textbox').fill(name);
      await row.getByRole('textbox').press('Enter');
      await expect(row.getByTitle('Double-click to rename', { exact: true })).toHaveText(name);
    };
    await rename('Earlier saved name');
    await expect.poll(async () => (await boundary()).held).toBe(true);
    await rename('Latest saved name');
    await testInfo.attach('newer-name-while-native-hash-held', {
      body: await page.screenshot(),
      contentType: 'image/png',
    });
    await page.evaluate(
      () =>
        new Promise<void>((resolve) => {
          requestAnimationFrame(() =>
            requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
          );
        })
    );
    const held = await boundary();
    expect(held.readsWhileHeld).toBe(0);
    expect(held.writes.filter((write) => write.whileHeld)).toEqual([]);
    await electronApp.evaluate(() => {
      (
        globalThis as unknown as { alignmentSaveBoundary: SaveBoundary }
      ).alignmentSaveBoundary.release();
    });
    await expect
      .poll(async () => {
        const state = await boundary();
        const last = state.writes.at(-1);
        return (
          state.delivered &&
          state.activeWrites === 0 &&
          last?.history.sessions.some(
            (item) =>
              item.id === original.id &&
              item.name === 'Latest saved name' &&
              item.tracks.length === 1
          )
        );
      })
      .toBe(true);
    const completed = await boundary();
    const path = completed.writes.at(-1)!.path;
    const persisted = JSON.parse(readFileSync(path, 'utf8')) as SavedHistory;
    expect(persisted.sessions).toContainEqual(
      expect.objectContaining({ id: original.id, name: 'Latest saved name' })
    );
    expect(persisted.sessions.find((item) => item.id === original.id)?.tracks).toHaveLength(1);
    await testInfo.attach('persisted-alignment-before-reload', {
      body: JSON.stringify({ path, persisted, boundary: completed }, null, 2),
      contentType: 'application/json',
    });
    await page.reload();
    await expect(page.getByTestId('sequence-loaded')).toBeVisible({ timeout: 30_000 });
    const alignmentToggle = page.getByTestId('toolbar-alignments');
    await expect(alignmentToggle).toHaveAttribute('data-active', /^(true|false)$/);
    const restoredPanelActive = await alignmentToggle.getAttribute('data-active');
    await testInfo.attach('alignment-panel-state-before-reload-interaction', {
      body: JSON.stringify({ restoredPanelActive, expectedSessionId: original.id }),
      contentType: 'application/json',
    });
    if (restoredPanelActive === 'false') {
      await alignmentToggle.click();
    }
    await expect(alignmentToggle).toHaveAttribute('data-active', 'true');
    await expect(page.getByTestId('alignment-drop-target')).toBeVisible();
    await expect(page.getByTestId(`alignment-session-${original.id}`)).toContainText(
      'Latest saved name'
    );
    await expect
      .poll(session)
      .toMatchObject({ id: original.id, name: 'Latest saved name', tracks: [expect.anything()] });
    expect(JSON.parse(readFileSync(path, 'utf8')).sessions).toEqual(persisted.sessions);
    expect(errors).toEqual([]);
    await testInfo.attach('saved-and-reloaded-alignment-history', {
      body: JSON.stringify(
        {
          documentId: original.documentId,
          referencePath: original.referencePath,
          path,
          persisted,
          boundary: completed,
        },
        null,
        2
      ),
      contentType: 'application/json',
    });
    await testInfo.attach('reloaded-alignment-session', {
      body: await page.screenshot(),
      contentType: 'image/png',
    });
  } finally {
    await electronApp.evaluate(({ ipcMain }) => {
      const state = (globalThis as unknown as { alignmentSaveBoundary?: SaveBoundary })
        .alignmentSaveBoundary;
      if (!state) return;
      state.release();
      for (const [channel, original] of state.originals) {
        ipcMain.removeHandler(channel);
        ipcMain.handle(channel, original);
      }
      delete (globalThis as unknown as { alignmentSaveBoundary?: SaveBoundary })
        .alignmentSaveBoundary;
    });
    await restoreOpenDialog(electronApp);
  }
});
