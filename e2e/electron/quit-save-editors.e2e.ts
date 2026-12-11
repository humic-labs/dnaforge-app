// @electron-lane linux
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import type { ElectronApplication, Page } from '@playwright/test';
import { parseGenBankFull } from '@waypoint/sequence-utils';
import { notebookPackagePaths } from '../../apps/desktop/src/db/notebook-package';
import { primerArtifactPathInDir } from '../../apps/desktop/src/shared/primers/primer-artifact';
import {
  parseSequencePackageDocument,
  sequencePackagePaths,
} from '../../apps/desktop/src/db/sequence-package';
import { TextEditorTab } from '../page-objects/components/TextEditorTab';
import {
  expect,
  fileTreeItemByName,
  openSequenceDocument,
  test as base,
} from './electron-fixtures';
import { createTestWorkspace, type TestWorkspace } from './fixtures/git-workspace';
import { openRootAddPicker } from './helpers/explorer-add-picker';
import { mountedScenarioFolder } from './helpers/mounted-scenario-folder';
import { openProtocol, protocolPath, seedProtocolEditor } from './helpers/protocol-editor-fixture';
import {
  expectCleanRelaunch,
  expectNewDraftRecoverable,
  holdWorkspaceWrite,
  saveOnQuit,
} from './helpers/quit-and-relaunch';
import {
  applyImport,
  ensureOriginalProjectForRegistryFixture,
  expandLimsRegistry,
  openImportWizard,
  openLimsRegistry,
  proceedPastDestination,
} from './lims-shared';
import { ELECTRON_APPLICATION_ROOT } from './helpers/electron-application-paths';
import { seedQuitTableNotebook, tablePanelJourney } from './helpers/quit-table-panels';
import { trackQuitOwner } from './helpers/quit-track-view';

const marker = 'Edit saved during application quit';
const protocol = 'Reference protocol';
const rawBases = 'ACGTTGGCAATCCGTAAAGTCCTAAGGCTACC';
const rawFile = 'Imported bases.seq';
const test = base.extend<{ workspace: TestWorkspace }>({
  // eslint-disable-next-line no-empty-pattern
  workspace: async ({}, use) => {
    const workspace = createTestWorkspace({ name: 'save-on-quit' });
    try {
      writeFileSync(join(workspace.dir, 'notes.txt'), 'Before editing');
      writeFileSync(join(workspace.dir, 'background.txt'), 'Clean foreground document');
      writeFileSync(join(workspace.dir, 'samples.csv'), 'name,value\nexample,2\n');
      seedProtocolEditor(workspace.dir, protocol);
      seedQuitTableNotebook(workspace.dir);
      writeFileSync(join(workspace.dir, rawFile), rawBases + '\n');
      await use(workspace);
    } finally {
      workspace.cleanup();
    }
  },
});

type Context = { page: Page; electronApp: ElectronApplication; workspace: TestWorkspace };
type Journey = (
  context: Context
) => Promise<{ root?: string; reopen: (page: Page) => Promise<void> }>;
const openItem = (page: Page, name: string) =>
  page.getByRole('treeitem', { name, exact: true }).last().dblclick();
const bytes = (path: string) => readFileSync(path, 'utf8');
const readJson = (path: string) => JSON.parse(bytes(path));

async function createFromExplorer(page: Page, root: string, category: string) {
  const picker = await openRootAddPicker(page, root);
  await picker.getByRole('menuitem', { name: category, exact: true }).click();
  await page
    .getByRole('menu', { name: `${category} actions`, exact: true })
    .getByRole('menuitem', { name: 'Create', exact: true })
    .click();
}

const text: Journey = async ({ page, workspace }) => {
  await fileTreeItemByName(page, 'notes.txt').dblclick();
  const editor = new TextEditorTab(page);
  await editor.setContent(marker);
  await editor.expectModified();
  await fileTreeItemByName(page, 'background.txt').dblclick();
  await expect(page.locator('[data-testid="text-editor"]:visible .cm-content')).toHaveText(
    'Clean foreground document'
  );
  expect(bytes(join(workspace.dir, 'notes.txt'))).toBe('Before editing');
  return {
    reopen: async (next) => {
      expect(bytes(join(workspace.dir, 'notes.txt'))).toBe(marker);
      await fileTreeItemByName(next, 'notes.txt').dblclick();
      await expect(next.locator('[data-testid="text-editor"]:visible .cm-content')).toHaveText(
        marker
      );
    },
  };
};

const table: Journey = async ({ page, workspace }) => {
  const open = (p: Page) => fileTreeItemByName(p, 'samples.csv').dblclick();
  await open(page);
  await page.getByTestId('table-column-label-0').dblclick();
  const input = page.getByTestId('table-column-label-input-0');
  await input.fill('sample_id');
  await input.press('Enter');
  expect(bytes(join(workspace.dir, 'samples.csv'))).toMatch(/^name,value/);
  return {
    reopen: async (next) => {
      expect(bytes(join(workspace.dir, 'samples.csv'))).toMatch(/^sample_id,value\r?\nexample,2/);
      await open(next);
      await expect(next.getByTestId('table-column-label-0')).toHaveText('sample_id');
    },
  };
};

const scientificDocument: Journey = async ({ page, workspace }) => {
  const document = await openProtocol(page, protocol);
  await document.getByLabel('Document title').fill(marker);
  const path = join(workspace.dir, protocolPath(protocol));
  expect(readJson(path).title).toBe(protocol);
  return {
    reopen: async (next) => {
      expect(readJson(path).title).toBe(marker);
      await expect((await openProtocol(next, protocol)).getByLabel('Document title')).toHaveValue(
        marker
      );
    },
  };
};

const notebook: Journey = async ({ page, workspace, electronApp }) => {
  const name = 'Quit notebook';
  await createFromExplorer(page, workspace.dir, 'Notebook Entry');
  await page.getByTestId('file-tree-rename-input').fill(name);
  await page.getByTestId('file-tree-rename-input').press('Enter');
  const body = (p: Page) =>
    p.getByTestId('notebook-editor-body').locator('[contenteditable="true"]');
  await expect(body(page)).toBeVisible();
  await holdWorkspaceWrite(electronApp, workspace.dir);
  await body(page).fill(marker);
  const { markdownPath } = notebookPackagePaths(join(workspace.dir, name));
  expect(bytes(markdownPath)).not.toContain(marker);
  return {
    reopen: async (next) => {
      expect(bytes(markdownPath)).toContain(marker);
      await openItem(next, name);
      await expect(body(next)).toHaveText(marker);
    },
  };
};

const sequence: Journey = async ({ page, workspace }) => {
  const { documentId } = await openSequenceDocument(page, workspace.gbFile);
  const saved = parseGenBankFull(bytes(workspace.gbFile)).sequence;
  await page.getByTestId('sequence-edit-button').click();
  await page
    .getByTestId('sequence-viewer-container')
    .locator('canvas')
    .first()
    .click({ position: { x: 100, y: 50 }, force: true });
  await page.evaluate(
    (id) => window.__test!.getSequenceStore().dispatchEdit(id, { type: 'SET_CURSOR', position: 0 }),
    documentId
  );
  await page.keyboard.type('T');
  const edited = 'T' + saved;
  await expect
    .poll(() =>
      page.evaluate((id) => window.__test!.getSequenceStore().sequences[id].sequence, documentId)
    )
    .toBe(edited);
  expect(parseGenBankFull(bytes(workspace.gbFile)).sequence).toBe(saved);
  return {
    reopen: async (next) => {
      expect(parseGenBankFull(bytes(workspace.gbFile)).sequence).toBe(edited);
      await openSequenceDocument(next, workspace.gbFile);
      await expect
        .poll(() =>
          next.evaluate(
            (id) => window.__test!.getSequenceStore().sequences[id]?.sequence,
            documentId
          )
        )
        .toBe(edited);
    },
  };
};

function primer(existing: boolean): Journey {
  return async ({ page, workspace }) => {
    const name = 'Quit primer';
    const bases = 'ACGTTGCAAGTCCTGATCGA';
    const path = primerArtifactPathInDir(workspace.dir, name);
    await createFromExplorer(page, workspace.dir, 'DNA oligos');
    await page.getByTestId('primer-tm-model-inline').click();
    await page.getByTestId('primer-tm-model-inline-option-local').click();
    await page.getByTestId('primer-name-input').fill(name);
    await page.getByTestId('primer-sequence-input').fill(bases);
    if (!existing) {
      await page.getByTestId('entity-schema-field-vendor').fill('Reopen test supplier');
      await page.getByTestId('entity-schema-field-purification').fill('Reopen test grade');
      const drawer = page.getByTestId('primer-toolbar-metadata');
      await expect(drawer).toHaveAttribute('aria-pressed', 'true');
      await drawer.click();
      await expect(drawer).toHaveAttribute('aria-pressed', 'false');
      await expect(page.getByTestId('entity-schema-field-vendor')).toBeHidden();
    }
    await expectNewDraftRecoverable(page);
    if (existing) {
      await page.getByRole('button', { name: 'Save Primer' }).click();
      await fileTreeItemByName(page, basename(path)).dblclick();
      await page.getByRole('button', { name: 'Edit Notes', exact: true }).click();
      await page.getByRole('textbox', { name: 'Notes', exact: true }).fill(marker);
      expect(readJson(path).entity.fields.notes).not.toBe(marker);
    }
    return {
      reopen: async (next) => {
        expect(readJson(path)).toMatchObject({ name, sequence: { bases } });
        await fileTreeItemByName(next, basename(path)).dblclick();
        await expect(next.getByTestId('primer-sequence-input')).toHaveValue(bases);
        if (!existing) {
          expect(readJson(path).entity.fields).toMatchObject({
            vendor: 'Reopen test supplier',
            purification: 'Reopen test grade',
          });
          const drawer = next.getByTestId('primer-toolbar-metadata');
          if ((await drawer.getAttribute('aria-pressed')) === 'false') await drawer.click();
          await expect(next.getByRole('button', { name: 'Edit Vendor', exact: true })).toHaveText(
            'Reopen test supplier'
          );
          await expect(
            next.getByRole('button', { name: 'Edit Purification', exact: true })
          ).toHaveText('Reopen test grade');
        }
        if (existing) {
          expect(readJson(path).entity.fields.notes).toBe(marker);
          await expect(next.getByRole('button', { name: 'Edit Notes', exact: true })).toHaveText(
            marker
          );
        }
      },
    };
  };
}

function protein(existing: boolean): Journey {
  return async ({ page, workspace }) => {
    const name = 'Quit protein';
    const initial = 'MPEPTIDE';
    const edited = existing ? initial + 'AC' : initial;
    await createFromExplorer(page, workspace.dir, 'Proteins');
    await page.getByTestId('protein-draft-name').fill(name);
    await page.getByTestId('protein-draft-sequence').fill(initial);
    await expectNewDraftRecoverable(page);
    if (existing) {
      await page.getByTestId('protein-draft-save').click();
      await page.getByTestId('protein-edit-sequence').click();
      await page.getByRole('textbox', { name: 'Amino-acid sequence' }).fill(edited);
    }
    return {
      reopen: async (next) => {
        const rows = await next.evaluate(
          (name) => window.electronAPI.lims.queryEntities({ kind: 'protein', nameLike: name }),
          name
        );
        expect(rows).toHaveLength(1);
        const artifact = rows[0].fields.artifact as { relativePath: string };
        expect(
          readJson(join(workspace.dir, artifact.relativePath)).fields.sequence.aminoAcids
        ).toBe(edited);
        await fileTreeItemByName(next, basename(artifact.relativePath)).dblclick();
        await next.getByTestId('protein-edit-sequence').click();
        await expect(next.getByRole('textbox', { name: 'Amino-acid sequence' })).toHaveValue(
          edited
        );
      },
    };
  };
}

const record: Journey = async ({ page }) => {
  const name = 'Quit record';
  await ensureOriginalProjectForRegistryFixture(page);
  await openLimsRegistry(page);
  await openImportWizard(page, 'strain');
  await page.getByTestId('lims-import-drop-input').setInputFiles({
    name: 'records.csv',
    mimeType: 'text/csv',
    buffer: Buffer.from(`Name,Genotype\n${name},original\n`),
  });
  await proceedPastDestination(page);
  await applyImport(page);
  await expect(page.getByText('1 entities, 0 links, 0 skipped')).toBeVisible();
  const [entity] = await page.evaluate(
    (name) => window.electronAPI.lims.queryEntities({ kind: 'strain', nameLike: name }),
    name
  );
  const artifact = entity.fields.artifact as { relativePath: string };
  const [project] = await page.evaluate(
    (id) =>
      window.electronAPI.db.select<Array<{ path: string }>>(
        'SELECT path FROM workspaces WHERE id=?',
        [id]
      ),
    entity.workspaceId
  );
  const path = join(project.path, artifact.relativePath);
  await page.reload();
  await expect(page.getByTestId('files-button')).toBeVisible();
  const open = async (p: Page) => {
    await openLimsRegistry(p);
    await expandLimsRegistry(p);
    await p.getByTestId('lims-registry-search').fill(name);
    const row = p.getByTestId(`lims-registry-row-${entity.id}`);
    await row.click();
    await row.getByRole('button', { name: `Open ${name}`, exact: true }).click();
    return p.getByTestId('entity-record-tab');
  };
  const editor = await open(page);
  await editor.getByRole('button', { name: 'Edit Canonical genotype', exact: true }).click();
  await editor.getByRole('textbox', { name: 'Canonical genotype', exact: true }).fill(marker);
  expect(readJson(path).fields.genotypeCanonical).toBe('original');
  return {
    root: project.path,
    reopen: async (next) => {
      expect(readJson(path).fields.genotypeCanonical).toBe(marker);
      const editor = await open(next);
      await expect(editor).toHaveAttribute('data-entity-id', entity.id);
      await expect(
        editor.getByRole('button', { name: 'Edit Canonical genotype', exact: true })
      ).toHaveText(marker);
    },
  };
};

async function renameDesign(page: Page, name = marker) {
  await page.getByTestId('design-rename-button').click();
  await page.getByTestId('design-name-input').fill(name);
  await page.getByTestId('design-name-input').press('Enter');
}

const design: Journey = async ({ page, workspace }) => {
  const picker = await openRootAddPicker(page, workspace.dir);
  await picker.getByRole('menuitem', { name: 'Assembly', exact: true }).click();
  await page
    .getByRole('menu', { name: 'Assembly actions', exact: true })
    .getByRole('menuitem', { name: 'Blank assembly', exact: true })
    .click();
  await renameDesign(page);
  const id = await page.evaluate(() => window.__test!.getDesignStore().activeDesignId);
  if (!id) throw new Error('No assembly draft is active');
  return {
    reopen: async (next) => {
      const rows = await next.evaluate(
        (id) =>
          window.electronAPI.db.select<Array<{ path: string }>>(
            "SELECT path FROM catalog_entity_files WHERE entity_id = ? AND status = 'current'",
            [id]
          ),
        id
      );
      expect(rows).toHaveLength(1);
      expect(readJson(rows[0].path)).toMatchObject({ id, design: { id, name: marker } });
      await fileTreeItemByName(next, basename(rows[0].path)).dblclick();
      await expect(next.getByTestId('design-rename-button')).toBeVisible();
      await next.getByTestId('design-rename-button').click();
      await expect(next.getByTestId('design-name-input')).toHaveValue(marker);
    },
  };
};

const embeddedDesign: Journey = async ({ page, electronApp }) => {
  await page.waitForFunction(() => Boolean(window.__scenarios?.applyDevScenarioPreset));
  await page.evaluate(() =>
    window.__scenarios.applyDevScenarioPreset('real-assembly-gibson-pcr-pcr-spacer-finalization')
  );
  const root = (await mountedScenarioFolder(page, 'real-fixtures')).path;
  await page.getByTestId('finalize-accepted-assembly').click();
  await expect(page.getByTestId('sequence-loaded')).toBeVisible();
  const ref = await page.evaluate(() => {
    const canvas = window.__test!.getCanvasStore();
    const panel = canvas.panels[canvas.focusedPanelId];
    const tab = panel.tabs.find((tab) => tab.id === panel.activeTabId);
    if (tab?.sequenceDocument?.kind !== 'managed-sequence')
      throw new Error('Missing finalized sequence');
    return tab.sequenceDocument;
  });
  const { metaPath } = sequencePackagePaths(ref.packageRoot);
  const product = parseSequencePackageDocument(bytes(metaPath)).product;
  const { productPath } = sequencePackagePaths(ref.packageRoot, { productFile: product.file });
  const open = async (p: Page) => {
    await p.getByTestId('toolbar-metadata').click();
    await p.getByTestId('metadata-edit-assembly').click();
    await expect(p.getByTestId('assembly-return-to-sequence')).toBeVisible();
  };
  await open(page);
  const member = parseSequencePackageDocument(bytes(metaPath)).members.find(
    (m) => m.role === 'assembly-working-copy'
  );
  if (!member) throw new Error('No package working copy exists');
  const path = join(ref.packageRoot, member.path);
  await holdWorkspaceWrite(electronApp, root);
  await renameDesign(page);
  expect(readJson(path).design.name).not.toBe(marker);
  return {
    root,
    reopen: async (next) => {
      expect(readJson(path).design).toMatchObject({ constructId: ref.packageId, name: marker });
      await openSequenceDocument(next, productPath);
      await open(next);
      await next.getByTestId('design-rename-button').click();
      await expect(next.getByTestId('design-name-input')).toHaveValue(marker);
    },
  };
};

const journeys: ReadonlyArray<[string, string, Journey]> = [
  ['text', 'TextViewerTab.tsx', text],
  ['table', 'TabularFileViewerTab.tsx', table],
  ['table', 'TablePanel.tsx (notebook-inline)', tablePanelJourney('notebook-inline')],
  ['table', 'TablePanel.tsx (rich-file)', tablePanelJourney('rich-file')],
  ['scientific-document', 'ScientificDocumentTab.tsx', scientificDocument],
  ['record', 'EntityRecordTab.tsx', record],
  ['page', 'useNotebookCloseRequests.ts', notebook],
  ['design', 'useDesignSaveOwner.ts', design],
  ['sequence', 'SequenceTab.tsx', sequence],
  ['sequence', 'useEmbeddedAssemblyWorkingCopyOwner.ts', embeddedDesign],
  ['primer', 'PrimerCreationTab.tsx', primer(true)],
  ['primer', 'PrimerCreationForm.tsx', primer(false)],
  ['protein', 'ProteinSequenceTab.tsx', protein(true)],
  ['protein', 'ProteinCreationTab.tsx', protein(false)],
];

test('every editable document owner has an application quit and reopen journey', () => {
  const { TAB_DOCUMENT_OWNER_MODULES, TAB_DOCUMENT_LIFECYCLES } = require(
    join(ELECTRON_APPLICATION_ROOT, 'apps/desktop/src/shared/tab-kind.ts')
  ) as typeof import('../../apps/desktop/src/shared/tab-kind');
  const editable = Object.entries(TAB_DOCUMENT_LIFECYCLES)
    .filter(([, lifecycle]) => lifecycle === 'editable')
    .map(([kind]) => kind);
  expect([...new Set(journeys.map(([kind]) => kind))].sort()).toEqual(editable.sort());
  const owners = Object.entries(TAB_DOCUMENT_OWNER_MODULES).flatMap(([kind, paths]) =>
    paths.map((path) => {
      const owner = basename(path);
      return [kind, owner === 'TrackViewActions.tsx' ? 'track-view-session.ts' : owner].join('/');
    })
  );
  const exercised = new Set([
    ...journeys.map(([kind, owner]) => [kind, owner.split(' (')[0]].join('/')),
    trackQuitOwner.join('/'),
  ]);
  expect([...exercised].sort()).toEqual([...new Set([...owners, 'table/TablePanel.tsx'])].sort());
});

for (const [kind, variant, prepare] of journeys) {
  test(`Save and Close reopens ${kind} edits from ${variant}`, async ({
    electronApp,
    page,
    workspace,
    relaunchElectron,
  }) => {
    test.setTimeout(240_000);
    const { reopen, root } = await prepare({ electronApp, page, workspace });
    await saveOnQuit(electronApp, page);
    const next = await relaunchElectron(root);
    await reopen(next);
    await expectCleanRelaunch(next);
  });
}

test('a second assembly edit survives its first file publication and Save and Close', async ({
  page,
  electronApp,
  workspace,
  relaunchElectron,
}) => {
  const first = 'First assembly revision';
  const latest = 'Assembly edited during publication';
  const picker = await openRootAddPicker(page, workspace.dir);
  await picker.getByRole('menuitem', { name: 'Assembly', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Blank assembly', exact: true }).click();
  await renameDesign(page, first);
  const id = await page.evaluate(() => window.__test!.getDesignStore().activeDesignId);
  expect(id).toBeTruthy();

  type Probe = { path?: string; release(): void };
  type Main = typeof globalThis & { assemblyWrite: Probe };
  await electronApp.evaluate(({ ipcMain }, root) => {
    type Handler = (...args: unknown[]) => Promise<unknown>;
    const handlers = (ipcMain as unknown as { _invokeHandlers: Map<string, Handler> })
      ._invokeHandlers;
    const channel = 'fs:writeTextFile';
    const original = handlers.get(channel);
    if (!original) throw new Error('Native file writer is unavailable');
    let resume!: () => void;
    const pending = new Promise<void>((resolve) => {
      resume = resolve;
    });
    const probe = ((globalThis as Main).assemblyWrite = {
      path: undefined as string | undefined,
      release: () => {
        handlers.set(channel, original);
        resume();
      },
    });
    handlers.set(channel, async (...args) => {
      const result = await original(...args);
      const path = args[1];
      if (
        !probe.path &&
        typeof path === 'string' &&
        path.startsWith(root + '/') &&
        path.endsWith('.wpdesign.json')
      ) {
        probe.path = path;
        await pending;
      }
      return result;
    });
  }, workspace.dir);
  await page.keyboard.press(process.platform === 'darwin' ? 'Meta+s' : 'Control+s');
  let path: string;
  try {
    await expect
      .poll(() => electronApp.evaluate(() => (globalThis as Main).assemblyWrite.path))
      .toBeTruthy();
    path = await electronApp.evaluate(() => (globalThis as Main).assemblyWrite.path!);
    expect(readJson(path)).toMatchObject({ id, design: { id, name: first } });
    await renameDesign(page, latest);
    await page.getByTestId('design-rename-button').click();
    await expect(page.getByTestId('design-name-input')).toHaveValue(latest);
    await page.getByTestId('design-name-input').press('Escape');
    expect(readJson(path).design.name).toBe(first);
  } finally {
    await electronApp.evaluate(() => (globalThis as Main).assemblyWrite.release());
  }
  await fileTreeItemByName(page, 'notes.txt').dblclick();
  await new TextEditorTab(page).setContent(marker);
  await saveOnQuit(electronApp, page);
  const next = await relaunchElectron(workspace.dir);
  expect(bytes(join(workspace.dir, 'notes.txt'))).toBe(marker);
  const rows = await next.evaluate(
    (id) =>
      window.electronAPI.db.select<Array<{ path: string }>>(
        "SELECT path FROM catalog_entity_files WHERE entity_id = ? AND status = 'current'",
        [id]
      ),
    id
  );
  expect(rows).toHaveLength(1);
  expect(readJson(rows[0].path)).toMatchObject({ id, design: { id, name: latest } });
  await fileTreeItemByName(next, basename(rows[0].path)).dblclick();
  await next.getByTestId('design-rename-button').click();
  await expect(next.getByTestId('design-name-input')).toHaveValue(latest);
  await expectCleanRelaunch(next);
});

test('cancelling the copy destination keeps a raw sequence edit for Save and Close', async ({
  page,
  electronApp,
  workspace,
  relaunchElectron,
}) => {
  test.setTimeout(240_000);
  const raw = join(workspace.dir, rawFile);
  const destination = join(workspace.dir, 'Saved copy.v2');
  const product = join(destination, 'Saved copy.v2.gb');
  await fileTreeItemByName(page, rawFile).dblclick();
  const editor = page.getByTestId('sequence-edit-button');
  await expect(editor).toBeVisible();
  const documentId = await page.evaluate(() => {
    const state = window.__test!.getCanvasStore();
    const panel = state.panels[state.focusedPanelId];
    const tab = panel.tabs.find((t) => t.id === panel.activeTabId);
    if (tab?.type !== 'sequence' || tab.readOnly)
      throw new Error('The raw file did not open as an editable sequence');
    return tab.entityId;
  });
  const bound = await page.evaluate(
    (id) =>
      window.electronAPI.db.select<Array<{ path: string }>>(
        "SELECT path FROM catalog_entity_files WHERE entity_id=? AND status='current'",
        [id]
      ),
    documentId
  );
  expect(bound.map((row) => row.path)).toContain(raw);
  const currentBases = () =>
    page.evaluate((id) => window.__test!.getSequenceStore().sequences[id]?.sequence, documentId);
  await expect.poll(currentBases).toBe(rawBases);
  await editor.click();
  await page
    .getByTestId('sequence-viewer-container')
    .locator('canvas')
    .first()
    .click({ position: { x: 100, y: 50 }, force: true });
  await page.evaluate(
    (id) => window.__test!.getSequenceStore().dispatchEdit(id, { type: 'SET_CURSOR', position: 0 }),
    documentId
  );
  await page.keyboard.type('T');
  const edited = 'T' + rawBases;
  await expect.poll(currentBases).toBe(edited);
  expect(bytes(raw)).toBe(rawBases + '\n');

  type CancelProbe = {
    destinations: string[];
    buttons: string[][];
    restored: boolean;
    pickerWaitMs: number;
  };
  type Main = typeof globalThis & { cancelledRawQuit: CancelProbe };
  const handle = await electronApp.browserWindow(page);
  const windowId = await handle.evaluate((win) => win.id);
  await handle.dispose();
  await electronApp.evaluate(
    ({ app, dialog, BrowserWindow }, { path, windowId }) => {
      const win = BrowserWindow.fromId(windowId);
      if (!win) throw new Error('The sequence document window has closed');
      const probe: CancelProbe = {
        destinations: [],
        buttons: [],
        restored: false,
        pickerWaitMs: 0,
      };
      (globalThis as Main).cancelledRawQuit = probe;
      const messageDialog = dialog.showMessageBox;
      const saveDialog = dialog.showSaveDialog;
      const show = win.show.bind(win);
      dialog.showSaveDialog = new Proxy(saveDialog, {
        apply(_target, _receiver, args) {
          probe.destinations.push(args.at(-1).title);
          if (probe.destinations.length === 1) {
            const started = performance.now();
            return new Promise((resolve) =>
              setTimeout(() => {
                probe.pickerWaitMs = performance.now() - started;
                win.show = () => {
                  show();
                  win.show = show;
                  probe.restored = true;
                };
                resolve({ canceled: true, filePath: '' });
              }, 65000)
            );
          }
          dialog.showSaveDialog = saveDialog;
          return Promise.resolve({ canceled: false, filePath: path });
        },
      });
      dialog.showMessageBox = new Proxy(messageDialog, {
        apply(_target, _receiver, args) {
          const { buttons, cancelId } = args.at(-1);
          probe.buttons.push(buttons);
          const save = buttons.indexOf('Save and Close');
          return Promise.resolve({ response: save >= 0 ? save : cancelId, checkboxChecked: false });
        },
      });
      process.env.WAYPOINT_TEST = '0';
      app.quit();
    },
    { path: destination, windowId }
  );
  const observeQuit = () => electronApp.evaluate(() => (globalThis as Main).cancelledRawQuit);
  await expect.poll(async () => (await observeQuit()).restored, { timeout: 90000 }).toBe(true);
  const cancelled = await observeQuit();
  expect(cancelled.buttons).toEqual([['Cancel', 'Close Without Saving', 'Save and Close']]);
  expect(cancelled.destinations).toEqual(['Save Edited Sequence Package']);
  expect(cancelled.pickerWaitMs).toBeGreaterThan(60_000);
  await test.info().attach('native-save-as-cancellation', {
    body: Buffer.from(JSON.stringify(cancelled)),
    contentType: 'application/json',
  });
  await expect.poll(currentBases).toBe(edited);
  expect(page.isClosed()).toBe(false);
  expect(bytes(raw)).toBe(rawBases + '\n');
  expect(existsSync(destination)).toBe(false);
  await saveOnQuit(electronApp, page);
  const next = await relaunchElectron(workspace.dir);
  expect(bytes(raw)).toBe(rawBases + '\n');
  expect(parseGenBankFull(bytes(product)).sequence).toBe(edited);
  const reopened = await openSequenceDocument(next, product);
  await expect
    .poll(() =>
      next.evaluate(
        (id) => window.__test!.getSequenceStore().sequences[id]?.sequence,
        reopened.documentId
      )
    )
    .toBe(edited);
  await expectCleanRelaunch(next);
});
