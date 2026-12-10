// @electron-lane macos-gpu
import { molecularReadback } from './helpers/molecular-readback-options';
import { createHash, randomUUID } from 'node:crypto';
import {
  parseMolecularDocument,
  serializeMolecularDocument,
} from '../../apps/desktop/src/shared/molecular-document';
import { copyFileSync, existsSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { test as base, expect, fileTreeItemByName } from './electron-fixtures';
import { createTestWorkspace, type TestWorkspace } from './fixtures/git-workspace';
import { createElectronMcpStdioTransport } from './helpers/mcp-stdio-launch';
import { expectScientificMolstarDraw } from './helpers/expect-scientific-molstar-draw';
import { declareStandaloneCoordinateFiles } from './helpers/standalone-coordinate-fixture';
import { readSavedMolecularSnapshot } from './helpers/molecular-document';
import { shouldSkipWithoutRealGpu, REAL_GPU_ONLY_SKIP_REASON } from './fixtures/molstar-live-webgl';
import type { Page } from '@playwright/test';

const digest = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');
const test = base.extend<{ workspace: TestWorkspace }>({
  // eslint-disable-next-line no-empty-pattern
  workspace: async ({}, use) => {
    const workspace = createTestWorkspace({ name: 'molecular-document-authority' });
    copyFileSync(
      join(__dirname, '../../test-fixtures/molecular-data/1D3Z.cif'),
      join(workspace.dir, '1D3Z.cif')
    );
    workspace.git('add .');
    workspace.git('commit -m "Pin unchanged deposited coordinates for document ownership"');
    try {
      declareStandaloneCoordinateFiles(workspace, ['1D3Z.cif']);
      await use(workspace);
    } finally {
      workspace.cleanup();
    }
  },
});

test('MCP data and discovered document parameters survive native save, restart and notebook chip opening', async ({
  page,
  workspace,
  relaunchElectron,
}, info) => {
  test.skip(shouldSkipWithoutRealGpu(), REAL_GPU_ONLY_SKIP_REASON);
  test.setTimeout(240_000);
  const originalHash = digest(
    readFileSync(join(__dirname, '../../test-fixtures/molecular-data/1D3Z.cif'))
  );
  const receipts: unknown[] = [];
  const errors: string[] = [];
  const watch = (surface: Page) => surface.on('pageerror', (error) => errors.push(error.message));
  watch(page);
  let client: Client | undefined;
  const connect = async (surface: Page) => {
    await expect
      .poll(() => surface.evaluate(() => window.electronAPI.config.getSidecarStatus()), {
        timeout: 90_000,
      })
      .toBe('ready');
    client = new Client({ name: 'molecular-document-authority', version: '1.0.0' });
    await client.connect(await createElectronMcpStdioTransport(surface));
  };
  const call = async (
    name: string,
    args: Record<string, unknown>,
    allowFailure = false
  ): Promise<any> => {
    const response = await client!.callTool({ name, arguments: args }, undefined, {
      timeout: 90_000,
    });
    receipts.push({ name, args, response });
    const payload =
      response.structuredContent ??
      JSON.parse(response.content.find((item) => item.type === 'text')!.text);
    if (!allowFailure) {
      expect(response.isError, JSON.stringify(response)).not.toBe(true);
      expect(payload).toMatchObject({ ok: true });
    }
    return (payload as any).result ?? payload;
  };
  const readyScene = async (args: Record<string, unknown>): Promise<any> => {
    let scene: any;
    await expect
      .poll(
        async () => {
          scene = await call('mol_get_scene', args, true);
          if (scene.ok !== false) return true;
          expect(['PLUGIN_NOT_READY', 'VIEWER_NOT_FOUND']).toContain(scene.error.code);
          expect(scene.error.details).toMatchObject({ stateChanged: false });
          return false;
        },
        { timeout: 90_000, intervals: [100, 250, 500, 1000] }
      )
      .toBe(true);
    return scene;
  };
  try {
    await fileTreeItemByName(page, '1D3Z.cif').dblclick();
    await expect(page.getByTestId('structure-3d-panel').filter({ visible: true })).toHaveAttribute(
      'data-render-state',
      'loaded',
      { timeout: 90_000 }
    );
    await connect(page);
    const listing = await call('mol_list_structures', {});
    const source = listing.structures.find((item: any) => item.viewerStatus === 'active');
    expect(source).toBeDefined();
    const draft = await call('mol_get_scene', { structureViewId: source.structureViewId });
    expect(draft.documentOwner.kind).toBe('draft');
    expect(draft.documentReference).toBeFalsy();
    const first = await call('mol_save_view', {
      structureViewId: source.structureViewId,
      title: 'Document parameter contract',
      caption: 'Synthetic scalar measurements on unchanged coordinates.',
      evidence: [],
      destinationProject: workspace.dir,
    });
    expect(first.documentReference).toMatchObject({
      kind: 'molecular-document',
      documentId: draft.documentOwner.documentId,
    });
    expect(first.inlineLink).toMatch(/^dnaforge-chat:\/\/molecular-document\//);
    expect(first).not.toHaveProperty('savedViewId');
    expect(
      await call('create_reference', {
        entityType: 'molecular-document',
        displayLabel: 'Pinned document',
        selection: { kind: 'existing_reference', referenceId: first.referenceId },
      })
    ).toMatchObject({ referenceId: first.referenceId, reused: true });
    const documentReference = first.documentReference;
    const before = await readyScene({ documentReference, includeParameterSchema: true });
    const inventory = await call('mol_data', { operation: 'inspect', documentReference });
    const records = [
      {
        native_target: JSON.stringify({ label_asym_id: 'A', label_seq_id: 20 }),
        value: 0.2,
        category: 'low',
        note: 'synthetic low',
        flag: true,
      },
      {
        native_target: JSON.stringify({ label_asym_id: 'A', label_seq_id: 21 }),
        value: 0.9,
        category: 'high',
        note: 'synthetic high',
        flag: false,
      },
      {
        native_target: JSON.stringify({ label_asym_id: 'A', label_seq_id: 22 }),
        value: null,
        category: null,
        note: 'missing measurement',
        flag: null,
      },
      {
        native_target: JSON.stringify({ label_asym_id: 'A', label_seq_id: 10000 }),
        value: 0.6,
        category: 'low',
        note: 'no coordinate',
        flag: true,
      },
    ];
    const datasetId = 'synthetic-document-contract';
    const published = await call('mol_data', {
      operation: 'publish',
      documentReference,
      publication: {
        id: datasetId,
        name: 'Synthetic document contract',
        source: { label: 'Synthetic contract fixture' },
        records,
        mapping: { coordinateSha256: inventory.coordinateSha256, selectorColumn: 'native_target' },
      },
    });
    expect(published.displayChanged).toBe(false);
    expect(published.unresolved).toContainEqual(expect.objectContaining({ row: 3 }));
    const afterPublish = await call('mol_get_scene', {
      documentReference,
      includeParameterSchema: true,
    });
    expect(afterPublish.parameterSchema.sceneSha256).toBe(before.parameterSchema.sceneSha256);
    const unappliedData = await call('mol_data', {
      operation: 'inspect',
      documentReference,
      includeRecords: true,
    });
    const savedBytes = readFileSync(first.molecularDocumentPath);
    const renamedDocument = parseMolecularDocument(savedBytes.toString('utf8'));
    renamedDocument.name = 'Externally renamed document';
    try {
      writeFileSync(first.molecularDocumentPath, serializeMolecularDocument(renamedDocument));
      const blocked = await call('mol_open_tab', { documentReference }, true);
      expect(blocked).toMatchObject({ ok: false, error: { code: 'DOCUMENT_OPEN_FAILED' } });
      expect(blocked.error.message).toMatch(/unsaved edits/);
    } finally {
      writeFileSync(first.molecularDocumentPath, savedBytes);
    }
    expect(
      await call('mol_data', { operation: 'inspect', documentReference, includeRecords: true })
    ).toEqual(unappliedData);
    const numeric = {
      id: 'numeric-contract',
      name: 'Numeric',
      datasetId,
      revision: 'current',
      column: 'value',
      style: {
        kind: 'continuous',
        domain: [0, 1],
        colors: ['#1133aa', '#ee4400'],
        missingColor: '#9ca3af',
        transform: 'linear',
      },
    };
    const categorical = {
      id: 'categorical-contract',
      name: 'Category',
      datasetId,
      revision: 'current',
      column: 'category',
      style: {
        kind: 'categorical',
        colors: { low: '#1144aa', high: '#ee5500' },
        missingColor: '#9ca3af',
      },
    };
    expect(
      (await call('mol_data', { operation: 'apply', documentReference, layer: numeric }))
        .cameraChanged
    ).toBe(false);
    await call('mol_data', { operation: 'apply', documentReference, layer: categorical });
    const parameters = await call('mol_get_scene', {
      documentReference,
      includeParameterSchema: true,
      parameterLimit: 256,
    });
    const camera = parameters.parameterSchema.parameters.find(
      (parameter: any) => parameter.nodeKind === 'camera' && parameter.name === 'position'
    );
    expect(camera?.value).toEqual(expect.any(Array));
    const position = camera.value.map((value: number, index: number) =>
      index === 0 ? value + 1 : value
    );
    const parameterEdits = [{ path: camera.path, value: position }];
    const stale = await call(
      'mol_apply_scene',
      { documentReference, parameterEdits, expectedSceneSha256: '0'.repeat(64) },
      true
    );
    expect(stale).toMatchObject({
      ok: false,
      error: {
        code: 'sceneSha256' in parameters ? 'MVS_SCENE_STALE' : 'MVS_OPERATION_FAILED',
        details: { stateChanged: false },
      },
    });
    await call('mol_apply_scene', {
      documentReference,
      parameterEdits,
      expectedSceneSha256: parameters.parameterSchema.sceneSha256,
    });
    expect(
      (await call('mol_data', { operation: 'inspect', documentReference })).activeLayerId
    ).toBe(categorical.id);
    await call('mol_data', { operation: 'apply', documentReference, layer: numeric });
    await call('mol_data', { operation: 'apply', documentReference, layer: categorical });
    const saved = await call('mol_save_view', {
      documentReference,
      title: 'Document parameter contract',
      caption: 'Synthetic data with an independently edited vector parameter.',
      evidence: [],
      changeSummary: 'Retain scalar records, layers and parameter edit',
    });
    expect(saved.documentReference.documentId).toBe(documentReference.documentId);
    expect(saved.molecularDocumentPath).toBe(first.molecularDocumentPath);
    expect(saved.revisionId).not.toBe(first.revisionId);
    const closeDocument = async () => {
      const views = await call('app_views', { operation: { kind: 'inspect' } });
      for (const tab of views.panels
        .flatMap((panel: any) => panel.tabs)
        .filter(
          (tab: any) =>
            tab.type === 'structure' && tab.entityId?.includes(documentReference.documentId)
        ))
        await call('app_views', { operation: { kind: 'close', tabId: tab.id } });
    };
    await closeDocument();
    await call('mol_open_tab', { documentReference });
    await readyScene({ documentReference });
    expect(
      (await call('mol_data', { operation: 'inspect', documentReference })).datasets
    ).toHaveLength(0);
    expect(
      await call('mol_data', { operation: 'apply', documentReference, layer: numeric }, true)
    ).toMatchObject({ ok: false, error: { code: 'HISTORICAL_DOCUMENT_READ_ONLY' } });
    await closeDocument();
    const notebook = await call('notebook_document', {
      operation: {
        kind: 'create',
        title: 'Document reference contract',
        destinationProject: workspace.dir,
      },
    });
    await call('open_tab', {
      type: 'page',
      entityId: notebook.pageId,
      label: 'Document reference contract',
    });
    const notebookSurface = page.locator(`[data-page-id="${notebook.pageId}"]`);
    await expect(notebookSurface.locator('.ProseMirror')).toBeVisible();
    let state = await call('notebook_document', {
      pageId: notebook.pageId,
      operation: { kind: 'inspect' },
    });
    const inspectedDocument = await call('workspace_files', {
      operation: { kind: 'inspect', path: saved.molecularDocumentPath },
    });
    await call('notebook_document', {
      pageId: notebook.pageId,
      expectedRevision: state.revision,
      operation: {
        kind: 'insert',
        index: state.blockCount,
        source: {
          kind: 'file',
          path: saved.molecularDocumentPath,
          expectedRevision: inspectedDocument.revision,
        },
      },
    });
    state = await call('notebook_document', {
      pageId: notebook.pageId,
      operation: { kind: 'inspect' },
    });
    await call('notebook_document', {
      pageId: notebook.pageId,
      expectedRevision: state.revision,
      operation: {
        kind: 'splice-blocks',
        index: state.blockCount,
        deleteCount: 0,
        blocks: [
          {
            type: 'paragraph',
            content: [
              {
                type: 'text',
                text: 'The supplied document link',
                marks: [{ type: 'link', attrs: { href: saved.inlineLink } }],
              },
            ],
          },
        ],
      },
    });
    state = await call('notebook_document', {
      pageId: notebook.pageId,
      operation: { kind: 'inspect' },
    });
    await call('notebook_document', {
      pageId: notebook.pageId,
      expectedRevision: state.revision,
      operation: { kind: 'save' },
    });
    await expect(
      notebookSurface.locator('[data-reference-uri][data-entity-type="molecular-document"]')
    ).toHaveCount(2);
    await expect(notebookSurface.locator('a[href^="dnaforge-chat:"]')).toHaveCount(0);
    await client!.close();
    client = undefined;
    const originalPath = join(workspace.dir, '1D3Z.cif');
    expect(digest(readFileSync(originalPath))).toBe(originalHash);
    unlinkSync(originalPath);
    const restarted = await relaunchElectron();
    watch(restarted);
    await connect(restarted);
    const chip = restarted
      .locator(
        `[data-page-id="${notebook.pageId}"] [data-reference-uri][data-entity-type="molecular-document"]`
      )
      .first();
    await expect(chip).toBeVisible();
    await chip.click();
    const panel = restarted.getByTestId('structure-3d-panel').filter({ visible: true });
    await expect(panel).toHaveAttribute('data-render-state', 'loaded', { timeout: 90_000 });
    await readyScene({ documentReference: saved.documentReference });
    const reopened = await call('mol_data', {
      operation: 'inspect',
      documentReference: saved.documentReference,
      includeRecords: true,
    });
    expect(reopened.datasets.find((dataset: any) => dataset.id === datasetId).records).toEqual(
      records
    );
    expect(reopened.activeLayerId).toBe(categorical.id);
    expect(reopened.layers).toHaveLength(2);
    expect(
      reopened.mappings.some((mapping: any) =>
        mapping.resolution.unresolved.some((row: any) => row.row === 3)
      )
    ).toBe(true);
    const scene = await call('mol_get_scene', {
      documentReference: saved.documentReference,
      includeParameterSchema: true,
      parameterLimit: 256,
    });
    expect(scene.documentOwner).toMatchObject({
      kind: 'document',
      documentId: documentReference.documentId,
      path: saved.molecularDocumentPath,
      historical: false,
    });
    const restoredPosition = scene.parameterSchema.parameters.find(
      (parameter: any) => parameter.path === camera.path
    ).value;
    position.forEach((value: number, index: number) =>
      expect(restoredPosition[index]).toBeCloseTo(value, 6)
    );
    const viewer = panel.locator('.molstar-viewer-container');
    await expect(viewer).toHaveAttribute('data-structure-key', /\S+/);
    const key = (await viewer.getAttribute('data-structure-key'))!;
    await expectScientificMolstarDraw(restarted, key);
    const samples = await restarted.evaluate(
      (key) => (window.__test as any).getActiveStructureColorSamplesForTest(key),
      key
    );
    for (const [residue, color] of [
      [20, 0x1144aa],
      [21, 0xee5500],
      [22, 0x9ca3af],
    ]) {
      const selected = samples.filter(
        (sample: any) => sample.labelAsymId === 'A' && sample.labelSeqId === residue
      );
      expect(selected.length).toBeGreaterThan(0);
      expect(
        selected.every(
          (sample: any) =>
            sample.colors.length && sample.colors.every((value: number) => value === color)
        )
      ).toBe(true);
    }
    const disk = JSON.parse(readFileSync(saved.molecularDocumentPath, 'utf8'));
    expect(disk.id).toBe(documentReference.documentId);
    expect(disk.history.map((entry: any) => entry.referenceId)).toEqual([
      first.revisionId,
      saved.revisionId,
    ]);
    const providerTitle = 'Provider provenance contract';
    const providerReferenceId = randomUUID();
    const providerSource = {
      source: 'pdb',
      sourceId: '1D3Z',
      providerIdentityKey: 'RCSB:1D3Z:ENTRY',
    };
    const providerDocument = {
      ...disk,
      id: randomUUID(),
      name: providerTitle,
      currentReferenceId: providerReferenceId,
      history: [
        {
          referenceId: providerReferenceId,
          snapshot: {
            ...disk.history.at(-1).snapshot,
            title: providerTitle,
            source: providerSource,
            presentation: undefined,
          },
        },
      ],
    };
    const providerPath = join(workspace.dir, `${providerTitle}.dnaforge-molecular.json`);
    writeFileSync(providerPath, JSON.stringify(providerDocument, null, 2) + '\n');
    await call('open_tab', { type: 'file', entityId: providerPath });
    let providerTarget:
      | { structureViewId: string; documentReference: Record<string, unknown> }
      | undefined;
    await expect
      .poll(async () => {
        const providerListing = await call(
          'mol_list_structures',
          molecularReadback.structureDetails
        );
        providerTarget = providerListing.structures.find(
          (entry: { documentOwner?: { documentId?: string } }) =>
            entry.documentOwner?.documentId === providerDocument.id
        );
        return Boolean(providerTarget);
      })
      .toBe(true);
    await readyScene({ documentReference: providerTarget!.documentReference });
    await call('mol_save_view', {
      documentReference: providerTarget!.documentReference,
      title: providerTitle,
      caption: 'Provider provenance on the unchanged deposited 1D3Z fixture.',
      evidence: [],
    });
    const providerSaved = JSON.parse(readFileSync(providerPath, 'utf8'));
    expect(providerSaved.id).toBe(providerDocument.id);
    expect(providerSaved.history).toHaveLength(2);
    expect(providerSaved.history[0]).toEqual(providerDocument.history[0]);
    expect(providerSaved.history.at(-1).snapshot.source).toEqual(providerSource);
    expect(providerSaved.history.at(-1).snapshot.coordinates).toEqual(
      providerDocument.history[0].snapshot.coordinates
    );
    const providerPanel = restarted.locator(
      `[data-testid="structure-3d-panel"][data-structure-agent-host="${providerTarget!.structureViewId}"]`
    );
    await expect(providerPanel).toHaveCount(1);
    const controls = providerPanel.getByTestId('molecular-presentation-controls');
    const saveButton = controls.getByTestId('presentation-save');
    await expect(controls.getByTestId('presentation-history')).toBeVisible();
    await expect(controls).toHaveAttribute('data-save-state', 'Saved');
    await expect(saveButton).toBeDisabled();
    const focusSurface = providerPanel.getByTestId('structure-canvas-focus-surface');
    await focusSurface.focus();
    await expect(focusSurface).toBeFocused();
    await expect(focusSurface).toHaveCSS('box-shadow', 'none');
    await providerPanel.getByRole('button', { name: 'Advanced settings', exact: true }).click();
    await restarted.getByLabel('Data view', { exact: true }).selectOption(numeric.id);
    await restarted.getByRole('button', { name: 'Close advanced settings', exact: true }).click();
    await expect(controls).toHaveAttribute('data-save-state', 'Unsaved changes');
    await expect(saveButton).toBeEnabled();
    const saveBounds = await saveButton.boundingBox();
    await saveButton.click();
    await expect(saveButton).toBeDisabled();
    await expect(controls).toHaveAttribute('data-save-state', 'Saved');
    await expect(saveButton).toBeDisabled();
    await expect(saveButton).toHaveText('Save');
    expect(await saveButton.boundingBox()).toEqual(saveBounds);
    const userSaved = JSON.parse(readFileSync(providerPath, 'utf8'));
    expect(userSaved.id).toBe(providerDocument.id);
    expect(userSaved.history).toHaveLength(3);
    expect(userSaved.history.slice(0, 2)).toEqual(providerSaved.history);
    expect(userSaved.history.at(-1).snapshot.source).toEqual(providerSource);
    expect(userSaved.history.at(-1).snapshot.molecularData.activeLayerId).toBe(numeric.id);
    expect(userSaved.history.at(-1).snapshot.molecularData.datasets).toEqual(
      providerSaved.history.at(-1).snapshot.molecularData.datasets
    );
    await restarted.getByRole('button', { name: `Close ${providerTitle}`, exact: true }).click();
    await call('open_tab', { type: 'file', entityId: providerPath });
    await expect(providerPanel).toHaveAttribute('data-render-state', 'loaded', { timeout: 90_000 });
    await expect(providerPanel.getByTestId('presentation-history')).toBeVisible();
    await expect(providerPanel.getByTestId('presentation-save')).toBeDisabled();
    const restoredKey = await providerPanel
      .locator('.molstar-viewer-container')
      .getAttribute('data-structure-key');
    expect(restoredKey).toBeTruthy();
    await expectScientificMolstarDraw(restarted, restoredKey!);
    const retained = readSavedMolecularSnapshot(workspace.dir, saved.documentReference);
    expect(retained.coordinates.sha256).toBe(originalHash);
    expect(digest(Buffer.from(retained.coordinates.text, 'utf8'))).toBe(originalHash);
    expect(existsSync(join(workspace.dir, '1D3Z.cif'))).toBe(false);
    expect(errors).toEqual([]);
  } finally {
    await client?.close();
    await info.attach('molecular-document-tool-receipts', {
      body: JSON.stringify(receipts, null, 2),
      contentType: 'application/json',
    });
  }
});
