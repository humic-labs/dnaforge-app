// @electron-lane linux
import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test, expect } from './electron-fixtures';
import { createEmptyTestWorkspace } from './fixtures/empty-git-workspace';

const filename = 'status-ownership.txt';

const statusTest = test.extend<{ statusProjects: { a: string; b: string } }>({
  statusProjects: async ({ browserName: _browserName }, use) => {
    const a = createEmptyTestWorkspace({ name: 'status-owner-a' });
    const b = createEmptyTestWorkspace({ name: 'status-owner-b' });
    try {
      await use({ a: a.dir, b: b.dir });
    } finally {
      a.cleanup();
      b.cleanup();
    }
  },
});

statusTest(
  'switching project tabs ignores an older completed native Git status',
  async ({ isolatedElectronApp, statusProjects: projects }, testInfo) => {
    const page = await isolatedElectronApp.firstWindow();
    const errors: string[] = [];
    page.on('pageerror', (error) => errors.push(error.message));
    const git = (root: string, args: string[]) =>
      execFileSync('git', args, { cwd: root, encoding: 'utf8' });
    writeFileSync(join(projects.a, filename), 'committed A\n');
    git(projects.a, ['add', '--', filename]);
    git(projects.a, [
      '-c',
      'user.name=DNAForge test',
      '-c',
      'user.email=test@example.invalid',
      'commit',
      '-m',
      'Status fixture',
    ]);
    writeFileSync(join(projects.a, filename), 'modified A\n');
    writeFileSync(join(projects.b, filename), 'untracked B\n');
    expect(git(projects.a, ['status', '--porcelain', '--', filename])).toContain(` M ${filename}`);
    expect(git(projects.b, ['status', '--porcelain', '--', filename])).toContain(`?? ${filename}`);
    await page.evaluate(({ a, b }) => {
      const store = window.__workspaceStore.getState();
      store.addFolder(a, 'Status owner A');
      store.addFolder(b, 'Status owner B');
    }, projects);
    const filesButton = page.getByTestId('files-button');
    if (!(await filesButton.evaluate((button) => button.classList.contains('text-accent')))) {
      await filesButton.click();
    }
    await expect(page.getByTestId('files-sidebar')).toHaveAttribute('aria-hidden', 'false');
    const fileRow = (root: string) =>
      page
        .locator('[data-testid="file-tree-item"]')
        .filter({
          has: page.locator('span', { hasText: filename }),
        })
        .and(page.locator(`[data-entry-path=${JSON.stringify(join(root, filename))}]`));
    await expect(fileRow(projects.a)).toBeVisible();
    await fileRow(projects.a).dblclick();
    const active = page.locator('[role="tab"][aria-selected="true"][data-tab-id]');
    const tabA = await active.getAttribute('data-testid');
    expect(tabA).toBeTruthy();
    await fileRow(projects.b).dblclick();
    await expect(active).not.toHaveAttribute('data-testid', tabA!);
    const tabB = await active.getAttribute('data-testid');
    expect(tabB).toBeTruthy();
    const labelB = page.getByTestId(tabB!).locator('[data-testid^="tab-label-"]');
    await testInfo.attach('native-status-before-race', {
      body: JSON.stringify({
        nativeA: git(projects.a, ['status', '--porcelain', '--', filename]),
        nativeB: git(projects.b, ['status', '--porcelain', '--', filename]),
        renderer: await page.evaluate(async ({ a, b }) => {
          const inspect = async (root: string) => {
            try {
              return {
                root,
                repository: await window.electronAPI.shell.execute(
                  'git',
                  ['rev-parse', '--git-dir'],
                  root
                ),
                status: await window.electronAPI.shell.execute(
                  'git',
                  ['status', '--porcelain', '--untracked-files=all'],
                  root
                ),
              };
            } catch (error) {
              return { root, error: String(error) };
            }
          };
          return {
            folders: window.__workspaceStore.getState().folders,
            projects: await Promise.all([inspect(a), inspect(b)]),
          };
        }, projects),
      }),
      contentType: 'application/json',
    });
    await expect(labelB).toHaveClass(/text-green-600/);

    await isolatedElectronApp.evaluate(({ ipcMain }, root) => {
      type Handler = (...args: unknown[]) => Promise<unknown>;
      const handlers = (ipcMain as unknown as { _invokeHandlers: Map<string, Handler> })
        ._invokeHandlers;
      const original = handlers.get('shell:execute');
      if (!original) throw new Error('Missing production shell command handler');
      let release!: () => void;
      const gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      const state = { held: 0, completed: 0, released: false, release, original };
      (globalThis as unknown as { gitOwnership: typeof state }).gitOwnership = state;
      ipcMain.removeHandler('shell:execute');
      ipcMain.handle('shell:execute', async (...args) => {
        const result = await original(...args);
        if (
          args[1] === 'git' &&
          Array.isArray(args[2]) &&
          args[2][0] === 'status' &&
          args[3] === root &&
          !state.released
        ) {
          state.held += 1;
          await gate;
          state.completed += 1;
        }
        return result;
      });
    }, projects.a);
    try {
      await page.getByTestId(tabA!).click();
      await expect(page.getByTestId(tabA!)).toHaveAttribute('aria-selected', 'true');
      await expect
        .poll(() =>
          isolatedElectronApp.evaluate(
            () => (globalThis as unknown as { gitOwnership: { held: number } }).gitOwnership.held
          )
        )
        .toBeGreaterThan(0);
      await page.getByTestId(tabB!).click();
      await expect(page.getByTestId(tabB!)).toHaveAttribute('aria-selected', 'true');
      await expect(labelB).toHaveClass(/text-green-600/);
      await testInfo.attach('new-project-before-old-result', {
        body: await page.screenshot(),
        contentType: 'image/png',
      });
      const held = await isolatedElectronApp.evaluate(() => {
        const state = (
          globalThis as unknown as {
            gitOwnership: { held: number; released: boolean; release(): void };
          }
        ).gitOwnership;
        state.released = true;
        state.release();
        return state.held;
      });
      await expect
        .poll(() =>
          isolatedElectronApp.evaluate(
            () =>
              (globalThis as unknown as { gitOwnership: { completed: number } }).gitOwnership
                .completed
          )
        )
        .toBe(held);
      const classes = await labelB.evaluate(async (element) => {
        const frames: string[] = [];
        for (let index = 0; index < 3; index += 1) {
          await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
          frames.push(element.className);
        }
        return frames;
      });
      expect(classes.every((value) => value.includes('text-green-600'))).toBe(true);
      await expect(labelB).toHaveClass(/text-green-600/);
      await expect(labelB).not.toHaveClass(/text-yellow-600/);
      expect(git(projects.b, ['status', '--porcelain', '--', filename])).toContain(
        `?? ${filename}`
      );
      expect(errors).toEqual([]);
      await testInfo.attach('project-status-ownership', {
        body: JSON.stringify({
          projects,
          tabA,
          tabB,
          held,
          classes,
          nativeA: git(projects.a, ['status', '--porcelain', '--', filename]),
          nativeB: git(projects.b, ['status', '--porcelain', '--', filename]),
          errors,
        }),
        contentType: 'application/json',
      });
      await testInfo.attach('current-project-after-old-result', {
        body: await page.screenshot(),
        contentType: 'image/png',
      });
    } finally {
      await isolatedElectronApp.evaluate(({ ipcMain }) => {
        const state = (
          globalThis as unknown as {
            gitOwnership: { release(): void; original: (...args: unknown[]) => Promise<unknown> };
          }
        ).gitOwnership;
        state.release();
        ipcMain.removeHandler('shell:execute');
        ipcMain.handle('shell:execute', state.original);
      });
    }
  }
);
