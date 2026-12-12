// @electron-lane linux
import { createHash } from 'node:crypto';
import { readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import type { ElectronApplication, Page } from '@playwright/test';
import { parseGenBankFull } from '@waypoint/sequence-utils';
import { test as base, expect, fileTreeItemByName } from './electron-fixtures';
import { createTestWorkspace, type TestWorkspace } from './fixtures/git-workspace';
import { declareStandaloneGenBank } from './fixtures/standalone-genbank';
import { TextEditorTab } from '../page-objects/components/TextEditorTab';

const test = base.extend<{ workspace: TestWorkspace }>({
  // eslint-disable-next-line no-empty-pattern
  workspace: async ({}, use) => {
    const ws = createTestWorkspace({ name: 'recovery-gaps' });
    writeFileSync(join(ws.dir, 'notes.txt'), 'Saved line one.\n', 'utf-8');
    writeFileSync(
      join(ws.dir, 'samples.csv'),
      'sample,condition\nA1,control\nA2,treated\n',
      'utf-8'
    );
    declareStandaloneGenBank(ws, basename(ws.gbFile));
    ws.git('add notes.txt samples.csv .forge/catalog.json');
    ws.git('commit -m "Add recovery fixtures"');
    await use(ws);
    ws.cleanup();
  },
});

function run<T>(app: ElectronApplication, source: string): Promise<T> {
  return app.evaluate(
    ({ BrowserWindow }, script) =>
      Promise.race([
        BrowserWindow.getAllWindows()[0].webContents.executeJavaScript(script),
        new Promise((_resolve, reject) =>
          setTimeout(() => reject(new Error('Renderer did not answer')), 5000)
        ),
      ]),
    source
  ) as Promise<T>;
}

const textOf = (app: ElectronApplication) =>
  run<string>(app, 'document.body.textContent').catch(() => '');

async function clickButton(app: ElectronApplication, label: string): Promise<void> {
  const rect = await run<{ x: number; y: number } | null>(
    app,
    `(() => {
      const b = [...document.querySelectorAll('button')].find((el) => el.textContent.trim() === ${JSON.stringify(label)});
      if (!b) return null;
      const r = b.getBoundingClientRect();
      return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
    })()`
  );
  if (!rect) throw new Error(`Button not found: ${label}`);
  await app.evaluate(({ BrowserWindow }, point) => {
    const contents = BrowserWindow.getAllWindows()[0].webContents;
    const zoom = contents.getZoomFactor();
    const x = Math.round(point.x * zoom);
    const y = Math.round(point.y * zoom);
    contents.sendInputEvent({ type: 'mouseMove', x, y });
    contents.sendInputEvent({ type: 'mouseDown', x, y, button: 'left', clickCount: 1 });
    contents.sendInputEvent({ type: 'mouseUp', x, y, button: 'left', clickCount: 1 });
  }, rect);
}

async function retainedDraft(
  app: ElectronApplication,
  store: 'file-document-drafts' | 'notebook-working-copies',
  key: string
): Promise<Record<string, unknown> | undefined> {
  const userData = await app.evaluate(({ app: electronApp }) => electronApp.getPath('userData'));
  const file = join(userData, store, `${createHash('sha256').update(key).digest('hex')}.json`);
  try {
    const record = JSON.parse(readFileSync(file, 'utf-8')) as Record<string, unknown>;
    return record.dirty === true ? record : undefined;
  } catch {
    return undefined;
  }
}

const tabState = (app: ElectronApplication, label: string) =>
  run<{ open: boolean; dirty: boolean }>(
    app,
    `(() => { const tab = Object.values(window.__test.getCanvasStore().panels).flatMap((panel) => panel.tabs).find((candidate) => candidate.label === ${JSON.stringify(label)}); return { open: Boolean(tab && document.querySelector('[data-testid="tab-label-' + tab.id + '"]')), dirty: Boolean(tab && document.querySelector('[data-testid="tab-dirty-' + tab.id + '"]')) }; })()`
  ).catch(() => ({ open: false, dirty: false }));

async function crashAndReload(app: ElectronApplication): Promise<void> {
  await app.evaluate(({ BrowserWindow }) => {
    const contents = BrowserWindow.getAllWindows()[0].webContents;
    const g = globalThis as unknown as { __rendererGone?: boolean };
    g.__rendererGone = false;
    contents.once('render-process-gone', () => {
      g.__rendererGone = true;
    });
    process.kill(contents.getOSProcessId(), 'SIGKILL');
  });
  await expect
    .poll(() =>
      app.evaluate(() => (globalThis as unknown as { __rendererGone?: boolean }).__rendererGone)
    )
    .toBe(true);
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].webContents.reload());
}

async function answerDialogs(app: ElectronApplication, answers: number[]): Promise<void> {
  await app.evaluate(({ dialog }, queue) => {
    const g = globalThis as unknown as Record<string, unknown>;
    g.__gapDialogs = [];
    dialog.showMessageBox = (async (...args: unknown[]) => {
      const options = args.at(-1) as Electron.MessageBoxOptions;
      (g.__gapDialogs as unknown[]).push({
        message: options.message,
        buttons: options.buttons,
      });
      return { response: queue.shift() ?? 0, checkboxChecked: false };
    }) as typeof dialog.showMessageBox;
    process.env.WAYPOINT_TEST = '0';
  }, answers);
}

const dialogsShown = (app: ElectronApplication) =>
  app.evaluate(
    () =>
      (globalThis as unknown as { __gapDialogs?: Array<{ message: string; buttons: string[] }> })
        .__gapDialogs ?? []
  );

async function restoreTestMode(app: ElectronApplication): Promise<void> {
  await app
    .evaluate(() => {
      process.env.WAYPOINT_TEST = '1';
    })
    .catch(() => undefined);
}

async function appIsBack(app: ElectronApplication): Promise<void> {
  await expect
    .poll(
      () =>
        run<{ shellReady: boolean }>(app, 'window.electronAPI.startup.getState()').catch(() => ({
          shellReady: false,
        })),
      { timeout: 60_000 }
    )
    .toMatchObject({ shellReady: true });
}

test('an unsaved text edit survives a renderer crash', async ({ electronApp, page, workspace }) => {
  await fileTreeItemByName(page, 'notes.txt').dblclick();
  const editor = new TextEditorTab(page);
  await editor.waitForLoad();
  await editor.setContent('Saved line one.\nUnsaved line two.');
  await editor.expectModified();
  await expect
    .poll(() =>
      retainedDraft(
        electronApp,
        'file-document-drafts',
        realpathSync(join(workspace.dir, 'notes.txt'))
      )
    )
    .toMatchObject({ content: 'Saved line one.\nUnsaved line two.' });

  await crashAndReload(electronApp);
  await expect
    .poll(() => tabState(electronApp, 'notes.txt'), { timeout: 60_000 })
    .toEqual({ open: true, dirty: true });
  await expect
    .poll(() => run<string>(electronApp, `document.querySelector('.cm-content')?.innerText ?? ''`))
    .toContain('Unsaved line two.');
  expect(readFileSync(join(workspace.dir, 'notes.txt'), 'utf-8')).toBe('Saved line one.\n');
});

test('an unsaved table edit survives a renderer crash', async ({
  electronApp,
  page,
  workspace,
}) => {
  await fileTreeItemByName(page, 'samples.csv').dblclick();
  const grid = page.getByTestId('table-grid');
  await expect(grid).toBeVisible({ timeout: 15_000 });
  await grid.getByTestId('table-column-label-0').dblclick();
  const labelEditor = grid.getByTestId('table-column-label-input-0');
  await labelEditor.fill('sample_id');
  await labelEditor.press('Enter');
  await expect(page.locator('[data-tab-dirty="true"]')).toBeVisible();
  await expect
    .poll(() =>
      retainedDraft(
        electronApp,
        'file-document-drafts',
        realpathSync(join(workspace.dir, 'samples.csv'))
      )
    )
    .toMatchObject({
      content: 'sample_id,condition\nA1,control\nA2,treated\n',
      headerRowValues: ['sample_id', 'condition'],
    });

  await crashAndReload(electronApp);
  await expect
    .poll(() => tabState(electronApp, 'samples.csv'), { timeout: 60_000 })
    .toEqual({ open: true, dirty: true });
  await expect
    .poll(() =>
      run<string>(
        electronApp,
        `document.querySelector('[data-testid="table-column-labels-row"]')?.textContent ?? ''`
      )
    )
    .toContain('sample_id');
  expect(readFileSync(join(workspace.dir, 'samples.csv'), 'utf-8')).toContain('sample,condition');
});

test('notebook typing from just before a crash is offered back', async ({ electronApp, page }) => {
  const pageId = await page.evaluate(async () => {
    const bridge = window.__test!;
    const id = await bridge.getPageStore().createPage('Crash notes');
    bridge.getCanvasStore().openInFocusedPanel('page', id, 'Crash notes');
    return id;
  });
  await page.waitForSelector('.ProseMirror', { timeout: 30_000 });
  await page.locator('.ProseMirror').click();
  await page.keyboard.type('Typed right before the crash');
  await expect
    .poll(() => retainedDraft(electronApp, 'notebook-working-copies', pageId), { intervals: [50] })
    .toMatchObject({
      title: 'Crash notes',
      content: {
        type: 'doc',
        content: [
          { type: 'paragraph', content: [{ type: 'text', text: 'Typed right before the crash' }] },
        ],
      },
    });
  await crashAndReload(electronApp);

  await expect
    .poll(() => tabState(electronApp, 'Crash notes'), { timeout: 60_000 })
    .toMatchObject({ open: true });
  await expect
    .poll(() =>
      run<string>(electronApp, `document.querySelector('.ProseMirror')?.textContent ?? ''`)
    )
    .toContain('Typed right before the crash');
});

test('a hung window offers Reload Window, which brings the app back', async ({
  electronApp,
  page,
}) => {
  test.skip(
    true,
    "known issue: harness — E2E-6192. Chromium's hang monitor sometimes never raises the unresponsive dialog without input on Linux Xvfb."
  );
  test.setTimeout(180_000);
  await expect
    .poll(() => page.evaluate(() => window.electronAPI.startup.getState()))
    .toMatchObject({ shellReady: true });
  await answerDialogs(electronApp, [1]);
  try {
    void electronApp
      .evaluate(({ BrowserWindow }) => {
        void BrowserWindow.getAllWindows()[0]
          .webContents.executeJavaScript(
            '{ const end = Date.now() + 120000; while (Date.now() < end) {} }'
          )
          .catch(() => undefined);
      })
      .catch(() => undefined);
    const diagnostics = setInterval(() => {
      void electronApp
        .evaluate(({ BrowserWindow }) => {
          const c = BrowserWindow.getAllWindows()[0].webContents;
          return {
            loading: c.isLoading(),
            loadingMainFrame: c.isLoadingMainFrame(),
            crashed: c.isCrashed(),
            visible: BrowserWindow.getAllWindows()[0].isVisible(),
          };
        })
        .then((state) => console.log('[hang-diagnostics]', JSON.stringify(state)))
        .catch(() => undefined);
    }, 10_000);
    try {
      await expect
        .poll(() => dialogsShown(electronApp), { timeout: 90_000 })
        .toEqual([{ message: "DNAForge isn't responding.", buttons: ['Wait', 'Reload Window'] }]);
    } finally {
      clearInterval(diagnostics);
    }
    await appIsBack(electronApp);
  } finally {
    await restoreTestMode(electronApp);
  }
});

test('a failed page load offers Try Again, which brings the app back', async ({
  electronApp,
  page,
}) => {
  await expect
    .poll(() => page.evaluate(() => window.electronAPI.startup.getState()))
    .toMatchObject({ shellReady: true });
  await answerDialogs(electronApp, [0]);
  try {
    await electronApp.evaluate(({ BrowserWindow }) => {
      void BrowserWindow.getAllWindows()[0]
        .loadURL('http://127.0.0.1:9/')
        .catch(() => undefined);
    });
    await expect
      .poll(() => dialogsShown(electronApp), { timeout: 30_000 })
      .toEqual([
        { message: "The DNAForge window couldn't load.", buttons: ['Try Again', 'Quit DNAForge'] },
      ]);
    await appIsBack(electronApp);
  } finally {
    await restoreTestMode(electronApp);
  }
});

async function editSequence(page: Page, workspace: TestWorkspace): Promise<string> {
  await fileTreeItemByName(page, workspace.gbFile.split(/[\\/]/).at(-1)!).dblclick();
  await expect(page.getByTestId('sequence-viewer-container')).toBeVisible();
  const documentId = (await page.evaluate(
    (path) => window.__test!.resolveSequenceDocumentIdForSource(path),
    workspace.gbFile
  ))!;
  await page.waitForFunction(
    (id) => Boolean(window.__test!.getSequenceStore().drafts[id]),
    documentId
  );
  const edited = await page.evaluate((id) => {
    const store = window.__test!.getSequenceStore();
    store.dispatchEdit(id, { type: 'SET_CURSOR', position: 0 });
    store.dispatchEdit(id, { type: 'INSERT', text: 'GATTACA' });
    return window.__test!.getSequenceStore().sequences[id].sequence;
  }, documentId);
  expect(edited.toUpperCase().startsWith('GATTACA')).toBe(true);
  return edited;
}

async function clickReloadMenu(app: ElectronApplication): Promise<void> {
  await app.evaluate(({ Menu }) => {
    const find = (items: Electron.MenuItem[]): Electron.MenuItem | undefined => {
      for (const item of items) {
        if (item.label === 'Reload') return item;
        const inner = item.submenu ? find(item.submenu.items) : undefined;
        if (inner) return inner;
      }
      return undefined;
    };
    find(Menu.getApplicationMenu()!.items)!.click();
  });
}

test('Save and Reload from the Reload menu writes the edit first', async ({
  electronApp,
  page,
  workspace,
}) => {
  const edited = await editSequence(page, workspace);
  await answerDialogs(electronApp, [2]);
  try {
    await clickReloadMenu(electronApp);
    await expect
      .poll(
        () => parseGenBankFull(readFileSync(workspace.gbFile, 'utf-8')).sequence.toUpperCase(),
        {
          timeout: 60_000,
        }
      )
      .toBe(edited.toUpperCase());
    expect((await dialogsShown(electronApp))[0]?.buttons).toEqual([
      'Cancel',
      'Reload Without Saving',
      'Save and Reload',
    ]);
    await appIsBack(electronApp);
  } finally {
    await restoreTestMode(electronApp);
  }
});

test('Reload Without Saving drops the recovery copies', async ({
  electronApp,
  page,
  workspace,
}) => {
  await fileTreeItemByName(page, 'notes.txt').dblclick();
  const editor = new TextEditorTab(page);
  await editor.waitForLoad();
  await editor.setContent('Throw this away.');
  const notes = realpathSync(join(workspace.dir, 'notes.txt'));
  const draft = () => retainedDraft(electronApp, 'file-document-drafts', notes);
  await expect.poll(draft).toMatchObject({ content: 'Throw this away.' });
  await run(electronApp, 'window.__beforeReloadWithoutSaving = true');
  await answerDialogs(electronApp, [1]);
  try {
    await clickReloadMenu(electronApp);
    const beforeReload = () =>
      run<boolean>(electronApp, 'window.__beforeReloadWithoutSaving === true').catch(() => true);
    await expect.poll(beforeReload).toBe(false);
    await appIsBack(electronApp);
    expect(await draft()).toBeUndefined();
    await expect.poll(() => textOf(electronApp)).not.toContain('notes.txt has unsaved changes');
    expect(readFileSync(join(workspace.dir, 'notes.txt'), 'utf-8')).toBe('Saved line one.\n');
  } finally {
    await restoreTestMode(electronApp);
  }
});

function newDraftCopyCount(app: ElectronApplication): Promise<number> {
  return run<number>(
    app,
    `new Promise((resolve) => { const o = indexedDB.open('dnaforge-unsaved-drafts'); o.onsuccess = () => { const db = o.result; if (!db.objectStoreNames.contains('drafts')) return resolve(0); const g = db.transaction('drafts').objectStore('drafts').getAllKeys(); g.onsuccess = () => resolve(g.result.filter((k) => String(k).startsWith('new:')).length); }; o.onerror = () => resolve(0); })`
  ).catch(() => 0);
}

test('a new protein form lost in a crash can be reopened with its fields', async ({
  electronApp,
  page,
  workspace,
}) => {
  await page.evaluate((root) => {
    window
      .__test!.getCanvasStore()
      .openInFocusedPanel('protein', 'protein-draft:e2e', 'Untitled Protein', {
        artifactDocument: {
          kind: 'protein',
          persistence: 'draft',
          workspaceRoot: root,
          destinationPath: root,
        },
      });
  }, workspace.dir);
  const creationTab = page.getByTestId('protein-creation-tab');
  await creationTab.getByTestId('protein-draft-name').fill('Crash protein');
  await creationTab.getByTestId('protein-draft-sequence').fill('MPEPTIDE');
  await expect.poll(() => newDraftCopyCount(electronApp)).toBe(1);

  await crashAndReload(electronApp);
  await expect
    .poll(() => textOf(electronApp), { timeout: 60_000 })
    .toContain('Unsaved new protein "Crash protein" from a window that closed unexpectedly');
  await clickButton(electronApp, 'Reopen');
  await expect
    .poll(() =>
      run<string[]>(
        electronApp,
        `['protein-draft-name', 'protein-draft-sequence'].map((id) => document.querySelector('[data-testid="' + id + '"]')?.value ?? null)`
      )
    )
    .toEqual(['Crash protein', 'MPEPTIDE']);
});

test('a new primer form lost in a crash can be reopened with its fields', async ({
  electronApp,
  page,
  workspace,
}) => {
  await page.evaluate((root) => {
    window
      .__test!.getCanvasStore()
      .openInFocusedPanel('primer', 'primer-draft:e2e', 'Untitled Primer', {
        artifactDocument: {
          kind: 'primer',
          persistence: 'draft',
          workspaceRoot: root,
          destinationPath: root,
          orderType: 'dna',
        },
      });
  }, workspace.dir);
  const creationTab = page.getByTestId('primer-creation-tab');
  await expect(creationTab).toBeVisible();
  await creationTab.getByTestId('primer-name-input').fill('Crash primer');
  await creationTab.getByTestId('primer-standalone-sequence-editor').click();
  await page.keyboard.type('ACGTACGTACGT');
  await expect.poll(() => newDraftCopyCount(electronApp)).toBe(1);
  await expect
    .poll(() =>
      run<string>(
        electronApp,
        `new Promise((resolve) => { const o = indexedDB.open('dnaforge-unsaved-drafts'); o.onsuccess = () => { const g = o.result.transaction('drafts').objectStore('drafts').getAll(); g.onsuccess = () => resolve(JSON.stringify(g.result.find((e) => e.key.startsWith('new:'))?.payload.fields ?? {})); }; })`
      ).catch(() => '')
    )
    .toContain('"sequence":"ACGTACGTACGT"');

  await crashAndReload(electronApp);
  await expect
    .poll(() => textOf(electronApp), { timeout: 60_000 })
    .toContain('from a window that closed unexpectedly');
  await clickButton(electronApp, 'Reopen');
  await expect
    .poll(() =>
      run<{ name: string | null; text: string }>(
        electronApp,
        `({ name: document.querySelector('[data-testid="primer-name-input"]')?.value ?? null, text: document.querySelector('[data-testid="primer-standalone-sequence-editor"]')?.textContent ?? '' })`
      )
    )
    .toMatchObject({ name: 'Crash primer' });
  expect(
    await run<string>(
      electronApp,
      `document.querySelector('[data-testid="primer-standalone-sequence-editor"]')?.textContent ?? ''`
    )
  ).toMatch(/A\s*C\s*G\s*T/u);
});
