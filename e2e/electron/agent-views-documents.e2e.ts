// @electron-lane linux

import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { gunzipSync } from 'node:zlib';
import { collectPageErrors, test, expect } from './electron-fixtures';
import { notebookStructureUiProfile } from './notebook-structure-profile.cjs';
import { ELECTRON_APPLICATION_ROOT } from './helpers/electron-application-paths';
import { fixturePath } from './fixtures/git-workspace';
import {
  installOpenDialogQueue,
  restoreOpenDialog,
} from './custom-reference-import/native-open-dialog';
import { createElectronMcpStdioTransport } from './helpers/mcp-stdio-launch';
import { parseTrackViewDocument } from '../../apps/desktop/src/shared/track-view';
import {
  notebookPayloadPathsFromMarkdown,
  parseNotebookMarkdown,
} from '../../apps/desktop/src/db/notebook-markdown-codec';
import { dirname } from 'node:path';
import { sequenceFixtureTreeItem } from './helpers/workspace-file-tree-readiness';
import { declareStandaloneCoordinateFiles } from './helpers/standalone-coordinate-fixture';

test.use({ sidecarOwnership: 'electron' });

test('the general views interface saves, duplicates and reopens a human reference view', async ({
  page,
  electronApp,
  workspace,
}) => {
  test.setTimeout(180_000);
  const errors = collectPageErrors(page);
  const source = join(workspace.dir, 'reference-source');
  mkdirSync(source);
  const fixture = fixturePath('puc19IndexedDir');
  const fasta = join(source, 'pUC19.fa');
  copyFileSync(join(fixture, 'pUC19.fa'), fasta);
  writeFileSync(
    join(source, 'pUC19.gff3'),
    gunzipSync(readFileSync(join(fixture, 'pUC19.gff3.gz')))
  );
  const sourceBytes = readFileSync(fasta);
  await installOpenDialogQueue(electronApp, [[fasta]]);
  try {
    await page.getByTestId('reference-picker-open').click();
    await page.getByTestId('reference-import-custom').click();
    await page
      .getByRole('dialog', { name: 'Add reference' })
      .getByTestId('reference-import-browse')
      .click();
    await expect(page.getByTestId('indexed-genome-tab')).toHaveAttribute(
      'data-coordinate-ready',
      'true',
      { timeout: 120_000 }
    );
  } finally {
    await restoreOpenDialog(electronApp);
  }
  const client = new Client({ name: 'e2e3215-general-view-proof', version: '1.0.0' });
  await client.connect(await createElectronMcpStdioTransport(page));
  async function call<T = Record<string, unknown>>(
    name: string,
    args: Record<string, unknown>
  ): Promise<T> {
    const response = await client.callTool({ name, arguments: args });
    expect(response.isError, JSON.stringify(response)).not.toBe(true);
    expect(response.structuredContent).toMatchObject({ ok: true });
    return (response.structuredContent as { result: T }).result;
  }
  try {
    const current = await call<{ tabId: string; chrom: string }>(
      'inspect_indexed_current_view',
      {}
    );
    const inspect = () =>
      call<{ revision: string; document: Record<string, unknown> }>('app_views', {
        operation: { kind: 'inspect', tabId: current.tabId },
      });
    let state = await inspect();
    const path = join(workspace.dir, 'Agent genes.dnaforge-track-view.json');
    const saved = await call<{ viewId: string }>('app_views', {
      operation: {
        kind: 'save',
        tabId: current.tabId,
        name: 'Agent genes',
        destinationProject: workspace.dir,
        path: 'Agent genes.dnaforge-track-view.json',
        expectedRevision: state.revision,
      },
    });
    const first = parseTrackViewDocument(readFileSync(path, 'utf8'));
    expect(first.id).toBe(saved.viewId);
    expect(first.name).toBe('Agent genes');
    expect(first.reference.name).toContain('pUC19');
    state = await inspect();
    await call('set_indexed_current_view', { chrom: current.chrom, start0: 300, end0: 900 });
    const stale = await client.callTool({
      name: 'app_views',
      arguments: {
        operation: {
          kind: 'save',
          tabId: current.tabId,
          name: 'Stale overwrite',
          expectedRevision: state.revision,
        },
      },
    });
    expect(stale.isError).toBe(true);
    expect(parseTrackViewDocument(readFileSync(path, 'utf8'))).toEqual(first);
    state = await inspect();
    await call('app_views', {
      operation: {
        kind: 'save',
        tabId: current.tabId,
        name: 'Agent genes',
        expectedRevision: state.revision,
      },
    });
    const revised = parseTrackViewDocument(readFileSync(path, 'utf8'));
    expect(revised.viewport).toMatchObject({ start0: 300, end0: 900 });
    state = await inspect();
    await call('app_views', {
      operation: {
        kind: 'rename',
        tabId: current.tabId,
        name: 'Reviewed genes',
        expectedRevision: state.revision,
      },
    });
    state = await inspect();
    const copy = await call<{ viewId: string; path: string }>('app_views', {
      operation: {
        kind: 'duplicate',
        tabId: current.tabId,
        name: 'Independent genes',
        destinationProject: workspace.dir,
        expectedRevision: state.revision,
      },
    });
    expect(copy.viewId).not.toBe(saved.viewId);
    expect(parseTrackViewDocument(readFileSync(copy.path, 'utf8'))).toMatchObject({
      name: 'Independent genes',
      viewport: revised.viewport,
      reference: revised.reference,
      annotation: revised.annotation,
      dataTracks: revised.dataTracks,
      bamTracks: revised.bamTracks,
    });
    expect(parseTrackViewDocument(readFileSync(path, 'utf8')).name).toBe('Reviewed genes');
    const listing = await call<{ views: Array<{ viewId: string }> }>('app_views', {
      operation: { kind: 'list' },
    });
    expect(listing.views.map((view) => view.viewId)).toEqual(
      expect.arrayContaining([saved.viewId, copy.viewId])
    );
    const copyTab = await call<{ tabId: string }>('app_views', {
      operation: { kind: 'open', viewId: copy.viewId },
    });
    await call('app_views', { operation: { kind: 'close', tabId: copyTab.tabId } });
    await call('app_views', { operation: { kind: 'close', tabId: current.tabId } });
    const reopened = await call<{ tabId: string }>('app_views', {
      operation: { kind: 'open', viewId: saved.viewId },
    });
    const restored = await call<{ document: Record<string, unknown> }>('app_views', {
      operation: { kind: 'inspect', tabId: reopened.tabId },
    });
    expect(restored.document).toMatchObject({
      viewport: revised.viewport,
      reference: revised.reference,
      annotation: revised.annotation,
      dataTracks: revised.dataTracks,
      bamTracks: revised.bamTracks,
      name: 'Reviewed genes',
    });
    await expect(page.getByRole('tab', { name: 'Reviewed genes' })).toBeVisible();
    expect(readFileSync(fasta).equals(sourceBytes)).toBe(true);
    expect(errors).toEqual([]);
  } finally {
    await client.close();
  }
});

const STRUCTURE_FILE = 'Native structure.pdb';
const structureTest = test.extend({
  workspace: async ({ workspace }, use) => {
    copyFileSync(fixturePath('structure1bnaPdb'), join(workspace.dir, STRUCTURE_FILE));
    workspace.git(`add -- "${STRUCTURE_FILE}"`);
    workspace.git('commit -m "Add the native structure source"');
    declareStandaloneCoordinateFiles(workspace, [STRUCTURE_FILE]);
    await use(workspace);
  },
});

structureTest(
  'one notebook insertion path preserves human text, native entities, files and tables after reopen',
  async ({ page, workspace }, testInfo) => {
    test.setTimeout(180_000);
    const structureUiProfile = notebookStructureUiProfile(ELECTRON_APPLICATION_ROOT);
    const errors = collectPageErrors(page);
    const lightMode = page.getByRole('button', { name: 'Switch to light mode', exact: true });
    if (await lightMode.isVisible()) await lightMode.click();
    await sequenceFixtureTreeItem(page, workspace.dir, workspace.gbFile).dblclick();
    await expect(page.getByTestId('sequence-viewer-container')).toBeVisible();
    const imagePath = join(workspace.dir, 'Figure.png');
    const png = await page.evaluate(() => {
      const canvas = document.createElement('canvas');
      canvas.width = 2;
      canvas.height = 2;
      const context = canvas.getContext('2d')!;
      context.fillStyle = '#22aa44';
      context.fillRect(0, 0, 2, 2);
      return canvas.toDataURL('image/png').split(',')[1];
    });
    writeFileSync(imagePath, Buffer.from(png, 'base64'));
    const structurePath = join(workspace.dir, STRUCTURE_FILE);
    const structureBytes = readFileSync(structurePath);
    const client = new Client({ name: 'e2e3215-general-notebook-proof', version: '1.0.0' });
    await client.connect(await createElectronMcpStdioTransport(page));
    async function call<T = Record<string, unknown>>(
      name: string,
      args: Record<string, unknown>
    ): Promise<T> {
      const response = await client.callTool({ name, arguments: args });
      expect(response.isError, JSON.stringify(response)).not.toBe(true);
      expect(response.structuredContent).toMatchObject({ ok: true });
      return (response.structuredContent as { result: T }).result;
    }
    const residueCount = new Set(
      structureBytes
        .toString('utf8')
        .split('\n')
        .filter((line) => line.startsWith('ATOM  '))
        .map((line) => line.slice(21, 27))
    ).size;
    try {
      const sourcePage = await call<{ pageId: string }>('notebook_document', {
        operation: {
          kind: 'create',
          title: 'Source observations',
          destinationProject: workspace.dir,
        },
      });
      const primer = await call<{ primerId: string }>('create_primer', {
        name: 'Notebook primer',
        artifactPath: 'Notebook primer.primer.json',
        oligo: { vendor: 'idt', notation: 'ACGTACGTACGTACGTACGT' },
      });
      const created = await call<{ pageId: string }>('notebook_document', {
        operation: {
          kind: 'create',
          title: 'Scientific notebook',
          destinationProject: workspace.dir,
        },
      });
      const pageId = created.pageId;
      await expect(page.getByTestId(`tab-content-container-${pageId}`)).toHaveCount(0);
      const opened = await client.callTool({
        name: 'open_tab',
        arguments: { type: 'page', entityId: pageId, label: 'Scientific notebook' },
      });
      expect(opened.isError, JSON.stringify(opened)).not.toBe(true);
      const notebook = page.locator(`[data-page-id="${pageId}"]:visible`);
      const editor = notebook.locator('.ProseMirror[contenteditable="true"]');
      const checkStructure = async () => {
        await expect(editor.locator('[data-structure-agent-host]')).toBeVisible();
        await expect(notebook.getByTestId('notebook-editor-body')).toHaveCSS(
          'background-color',
          'rgb(255, 255, 255)'
        );
        await expect(editor.locator('[data-molecular-view-viewport]')).toHaveCSS(
          'background-color',
          'rgb(255, 255, 255)'
        );
        if (structureUiProfile === 'collapsible') {
          await expect(
            editor.getByRole('button', { name: /^(Show|Hide) sequence$/ })
          ).toBeVisible();
          const showSequence = editor.getByRole('button', { name: 'Show sequence', exact: true });
          if (await showSequence.isVisible()) await showSequence.click();
        } else {
          await expect(editor.getByTestId('structure-sequence-viewer')).toBeVisible();
        }
        await expect(
          editor
            .getByTestId('structure-sequence-viewer')
            .locator('[data-coordinate-status="modeled"]')
        ).toHaveCount(residueCount);
      };
      await expect(editor).toBeVisible();
      await editor.fill('Keep the human observations');
      type State = {
        revision: string;
        blockCount: number;
        blocks: Array<{ index: number; block: Record<string, unknown> }>;
      };
      const inspect = () =>
        call<State>('notebook_document', { pageId, operation: { kind: 'inspect', limit: 50 } });
      const structureRefIds = (blocks: State['blocks']) =>
        blocks.flatMap(({ block }) => {
          const attrs = block.attrs as { type?: unknown; refId?: unknown } | undefined;
          return attrs?.type === 'structure3d' && typeof attrs.refId === 'string'
            ? [attrs.refId]
            : [];
        });
      let state = await inspect();
      const entitySearch = await call<{ items: Array<{ entityId: string }> }>('notebook_document', {
        pageId,
        operation: { kind: 'search', type: 'sequence', query: 'pUC19' },
      });
      expect(entitySearch.items).toHaveLength(1);
      const insert = async (source: Record<string, unknown>) => {
        state = await inspect();
        return call('notebook_document', {
          pageId,
          expectedRevision: state.revision,
          operation: { kind: 'insert', index: state.blockCount, source },
        });
      };
      await insert({ kind: 'entity', type: 'sequence', entityId: entitySearch.items[0].entityId });
      const primers = await call<{ items: Array<{ entityId: string }> }>('notebook_document', {
        pageId,
        operation: { kind: 'search', type: 'primer', query: 'Notebook primer' },
      });
      expect(primers.items.map((item) => item.entityId)).toEqual([primer.primerId]);
      await insert({ kind: 'entity', type: 'primer', entityId: primer.primerId });
      await insert({ kind: 'entity', type: 'page', entityId: sourcePage.pageId });
      const file = await call<{ revision: string }>('workspace_files', {
        operation: { kind: 'inspect', path: imagePath },
      });
      state = await inspect();
      const before = JSON.stringify(state.blocks);
      const refused = await client.callTool({
        name: 'notebook_document',
        arguments: {
          pageId,
          expectedRevision: state.revision,
          operation: {
            kind: 'insert',
            index: state.blockCount,
            source: { kind: 'file', path: imagePath, expectedRevision: 'stale-source' },
          },
        },
      });
      expect(refused.isError).toBe(true);
      expect(JSON.stringify((await inspect()).blocks)).toBe(before);
      const outsidePath = testInfo.outputPath('Outside.png');
      copyFileSync(imagePath, outsidePath);
      const outside = await client.callTool({
        name: 'notebook_document',
        arguments: {
          pageId,
          expectedRevision: state.revision,
          operation: {
            kind: 'insert',
            index: state.blockCount,
            source: { kind: 'file', path: outsidePath, expectedRevision: file.revision },
          },
        },
      });
      expect(outside.isError).toBe(true);
      expect(JSON.stringify(outside)).toContain(
        'Choose an ordinary source file inside the notebook project.'
      );
      expect(JSON.stringify((await inspect()).blocks)).toBe(before);
      await insert({ kind: 'file', path: imagePath, expectedRevision: file.revision });
      state = await inspect();
      await call('notebook_document', {
        pageId,
        expectedRevision: state.revision,
        operation: { kind: 'undo' },
      });
      expect(JSON.stringify((await inspect()).blocks)).not.toContain('Figure.png');
      state = await inspect();
      await call('notebook_document', {
        pageId,
        expectedRevision: state.revision,
        operation: { kind: 'redo' },
      });
      expect(JSON.stringify((await inspect()).blocks)).toContain('Figure.png');
      const structure = await call<{ revision: string }>('workspace_files', {
        operation: { kind: 'inspect', path: structurePath },
      });
      await insert({ kind: 'file', path: structurePath, expectedRevision: structure.revision });
      const insertedStructures = structureRefIds((await inspect()).blocks);
      expect(insertedStructures).toHaveLength(1);
      await checkStructure();
      // The rendered structure embed rewrites its own block about a second after it appears.
      // Let the notebook revision stay unchanged for two seconds before editing again. Remove
      // this wait once the embed stops changing the revision, so this test covers that race.
      let settled = '';
      let unchanged = 0;
      await expect
        .poll(
          async () => {
            const { revision } = await inspect();
            unchanged = revision === settled ? unchanged + 1 : 0;
            settled = revision;
            return unchanged;
          },
          { intervals: [500], timeout: 20_000 }
        )
        .toBeGreaterThanOrEqual(4);
      const tableIndex = (await inspect()).blockCount;
      await insert({ kind: 'table', rows: 3, columns: 2 });
      const tableBlock = (await inspect()).blocks.find(({ index }) => index === tableIndex)?.block;
      const table = { tableId: (tableBlock?.attrs as { refId?: unknown } | undefined)?.refId };
      expect(tableBlock?.type).toBe('embed');
      expect(table.tableId).toEqual(expect.any(String));
      state = await inspect();
      await call('notebook_document', {
        pageId,
        expectedRevision: state.revision,
        operation: { kind: 'save' },
      });
      await expect(editor).toContainText('Keep the human observations');
      await expect(editor.getByRole('img', { name: 'Embedded image', exact: true })).toHaveCount(1);
      await expect(
        editor.getByRole('img', { name: 'Embedded image', exact: true })
      ).toHaveJSProperty('naturalWidth', 2);
      const path = join(workspace.dir, 'Scientific notebook', 'Scientific notebook.md');
      const markdown = readFileSync(path, 'utf8');
      const payloads = new Map(
        notebookPayloadPathsFromMarkdown(markdown).map((filePath) => [
          filePath,
          readFileSync(join(dirname(path), filePath), 'utf8'),
        ])
      );
      const durable = parseNotebookMarkdown({ markdown, payloads });
      const content = JSON.stringify(durable.content);
      expect(content).toContain('Keep the human observations');
      expect(content).toContain(entitySearch.items[0].entityId);
      expect(content).toContain(primer.primerId);
      expect(content).toContain(sourcePage.pageId);
      expect(content).toContain('Figure.png');
      expect(content).toContain('Native structure.pdb');
      expect(
        durable.content.content?.find((block) => block.attrs?.refId === table.tableId)
      ).toMatchObject({ attrs: { data: { rows: 3, cols: 2 } } });
      const canvas = await call<{
        panels: Array<{ tabs: Array<{ id: string; entityId: string }> }>;
      }>('app_views', { operation: { kind: 'inspect' } });
      const tabId = canvas.panels
        .flatMap((panel) => panel.tabs)
        .find((tab) => tab.entityId === pageId)!.id;
      await call('app_views', { operation: { kind: 'close', tabId } });
      await page.getByRole('treeitem', { name: 'Scientific notebook', exact: true }).dblclick();
      await expect(editor).toContainText('Keep the human observations');
      await expect(editor.getByRole('img', { name: 'Embedded image', exact: true })).toHaveCount(1);
      await expect(
        editor.getByRole('img', { name: 'Embedded image', exact: true })
      ).toHaveJSProperty('naturalWidth', 2);
      const reopened = JSON.stringify((await inspect()).blocks);
      expect(reopened).toContain(entitySearch.items[0].entityId);
      expect(reopened).toContain(primer.primerId);
      expect(reopened).toContain(sourcePage.pageId);
      expect(structureRefIds(JSON.parse(reopened))).toEqual(insertedStructures);
      await checkStructure();
      await editor.getByText('Source observations', { exact: true }).click();
      await expect
        .poll(async () => {
          const navigated = await call<{
            panels: Array<{ activeTabId: string; tabs: Array<{ id: string; entityId: string }> }>;
          }>('app_views', { operation: { kind: 'inspect' } });
          return navigated.panels.some((panel) =>
            panel.tabs.some(
              (tab) => tab.id === panel.activeTabId && tab.entityId === sourcePage.pageId
            )
          );
        })
        .toBe(true);
      expect(readFileSync(structurePath).equals(structureBytes)).toBe(true);
      expect(errors).toEqual([]);
    } finally {
      await client.close();
    }
  }
);
