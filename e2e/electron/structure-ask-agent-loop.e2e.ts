// @electron-lane macos-gpu
import type { DesktopTestWindow } from '../helpers/desktop-test-window';
import { prepareAgentWorkspace } from './helpers/agent-caller-ready';

import {
  test as base,
  expect,
  _electron,
  type ElectronApplication,
  type Locator,
  type Page,
} from '@playwright/test';
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'fs';
import { createHash } from 'node:crypto';
import { join } from 'path';

import {
  cleanupWebGLElectron,
  createWebGLElectronEnv,
  createWebGLUserData,
  ELECTRON_MAIN,
  prepareWebGLPage,
  printWebGLElectronDiagnostics,
  registerWebGLElectronDiagnostics,
} from './fixtures/webgl-electron';
import {
  MOLSTAR_LIVE_WEBGL_LINUX_CI_SKIP_REASON,
  shouldSkipMolstarLiveWebglOnThisRunner,
} from './fixtures/molstar-live-webgl';
import {
  CONVERSATION_TITLE_REQUEST_MARKER,
  createToolCallSSE,
  getCapturedToolRequests,
  sendWhenReady,
  setupCapturingToolLLM,
} from './helpers/ai-tool-call-mock';
import { nativeSelectionGreenPixelStats } from './helpers/molstar-native-selection-photons';
import { createTestWorkspace } from './fixtures/git-workspace';
import { fileTreeItemByName, openSequenceDocument } from './electron-fixtures';
import { verifyAlignmentProteinContext } from './helpers/alignment-protein-context';
import { parseAgentCallerResponse } from '../../apps/desktop/src/shared/agent-caller';
import { notebookPackagePaths } from '../../apps/desktop/src/db/notebook-package';
import { readCanonicalNotebookPackage } from '../../apps/desktop/src/db/notebook-package-migration';
import { canonicalNotebookJson } from '../../apps/desktop/src/db/notebook-markdown-codec';
import { NotebookDocumentModel } from '../../apps/desktop/src/shared/notebook-model/document';
import { openStructureSettings, showStructureSequence } from './helpers/structure-viewer-controls';
import { resolveMigratedFixtureSequence } from './helpers/workspace-file-tree-readiness';
import {
  molecularDocumentReferenceLocator,
  molecularDocumentReferenceSchema,
} from '../../apps/desktop/src/shared/molecular-document-reference';
import { jsonAttachment, pngAttachment } from '../helpers/test-attachments';
import { waitForWorkspaceReconciliation } from './helpers/renderer-workspace-mount';

const PDB_3OAA = readFileSync(
  join(__dirname, '../../test-fixtures/structure-complexes/rcsb/3OAA.pdb'),
  'utf8'
);

const PDB_3OAA_CHAIN_A = [
  'HEADER    3OAA CHAIN A — E2E-1415 PUBLIC FIXTURE SLICE',
  ...PDB_3OAA.split(/\r?\n/).filter(
    (line) => (line.startsWith('ATOM  ') || line.startsWith('HETATM')) && line[21] === 'A'
  ),
  'TER',
  'END',
  '',
].join('\n');
const PDB_3OAA_CHAINS_ABCD = [
  'HEADER    3OAA CHAINS A-D — E2E-1415 PUBLIC MULTI-CHAIN FIXTURE SLICE',
  ...PDB_3OAA.split(/\r?\n/).filter(
    (line) =>
      (line.startsWith('ATOM  ') || line.startsWith('HETATM')) &&
      ['A', 'B', 'C', 'D'].includes(line[21] ?? '')
  ),
  'TER',
  'END',
  '',
].join('\n');

function createFourChainStructureAttrs(structureId: string, data: string): Record<string, unknown> {
  return {
    id: structureId,
    source: 'file',
    sourceId: data,
    label: '3OAA chains A-D',
    showSequenceViewer: true,
    scene: {
      schemaVersion: 1,
      sceneId: `scene:${structureId}:3OAA:A-D`,
      sceneKind: 'complex',
      primaryResourceId: 'RCSB:3OAA:ENTRY',
      queryAnchor: {
        memberId: 'member:A',
        label: 'Chain A',
        targetSelection: {
          pdbId: '3OAA',
          entityIds: ['1'],
          authAsymIds: ['A'],
        },
      },
      activeFocus: {
        memberId: 'member:A',
        role: 'query_anchor',
        mappingStatus: 'external_only',
        selection: {
          pdbId: '3OAA',
          entityIds: ['1'],
          authAsymIds: ['A'],
        },
      },
      members: ['A', 'B', 'C', 'D'].map((chain, index) => ({
        memberId: `member:${chain}`,
        kind: 'protein',
        displayName: `3OAA chain ${chain}`,
        pdbEntityId: String(index + 1),
        authAsymIds: [chain],
        selection: {
          pdbId: '3OAA',
          entityIds: [String(index + 1)],
          authAsymIds: [chain],
        },
        relationToAnchor: chain === 'A' ? 'query' : 'known_partner',
        mappingStatus: 'external_only',
      })),
      layers: [],
      provenance: { createdBy: 'electron-e2e', provider: 'rcsb' },
    },
    view: {
      schemaVersion: 1,
      activeRecipeId: 'query-in-complex',
      recipe: {
        schemaVersion: 1,
        id: 'query-in-complex',
        name: 'Query in Complex',
        origin: 'builtin',
        layers: [
          {
            id: 'context-complex-cartoon',
            target: { kind: 'whole-complex' },
            representation: { kind: 'cartoon' },
            color: { mode: 'context-muted' },
            visible: true,
            order: 10,
          },
          {
            id: 'query-anchor-cartoon',
            target: { kind: 'query-anchor' },
            representation: { kind: 'cartoon' },
            color: { mode: 'chain' },
            visible: true,
            order: 20,
          },
        ],
      },
      detailMemberIds: ['member:A'],
      showWater: false,
      spin: false,
    },
  };
}
const AF_P39702_CIF = readFileSync(
  join(__dirname, '../../test-fixtures/structure-complexes/alphafold/AF-P39702-F1-model_v6.cif'),
  'utf8'
);

async function nativeShiftClick(page: Page, target: Locator): Promise<void> {
  await page.keyboard.down('Shift');
  try {
    await target.click();
  } finally {
    await page.keyboard.up('Shift');
  }
}

async function nativeAdditiveClick(page: Page, target: Locator): Promise<void> {
  const modifier = process.platform === 'darwin' ? 'Meta' : 'Control';
  await page.keyboard.down(modifier);
  try {
    await target.click();
  } finally {
    await page.keyboard.up(modifier);
  }
}

async function exerciseNativeChainMultiRange(
  page: Page,
  root: Locator,
  readSelection: () => Promise<
    | {
        selectedCount: number;
        selectionAnchor?: { chain?: string } | null;
      }
    | null
    | undefined
  >
): Promise<void> {
  for (const chain of ['A', 'B', 'C', 'D']) {
    const row = root.getByTestId(`chain-track-${chain}`);
    if ((await row.getAttribute('data-collapsed')) === 'collapsed') {
      await row.getByRole('button', { name: /^Expand chain .* sequence$/ }).click();
    }
  }
  const chainA = root.getByTestId('chain-selection-toggle-A');
  const chainB = root.getByTestId('chain-selection-toggle-B');
  const chainC = root.getByTestId('chain-selection-toggle-C');
  const chainD = root.getByTestId('chain-selection-toggle-D');
  const chainCounts = Object.fromEntries(
    await Promise.all(
      ['A', 'B', 'C', 'D'].map(async (chain) => [
        chain,
        await root
          .locator(
            `[data-testid="chain-track-${chain}"] [data-testid^="residue-${chain}-"][data-position]`
          )
          .count(),
      ])
    )
  ) as Record<'A' | 'B' | 'C' | 'D', number>;
  expect(Object.values(chainCounts).every((count) => count > 100)).toBe(true);

  await chainA.click();
  await expect.poll(readSelection).toMatchObject({ selectedCount: chainCounts.A });
  await expect(chainA).toHaveAttribute('data-selection-state', 'all');

  await nativeShiftClick(page, chainB);
  await expect.poll(readSelection).toMatchObject({
    selectedCount: chainCounts.A + chainCounts.B,
    selectionAnchor: { chain: 'A' },
  });
  await expect(chainA).toHaveAttribute('data-selection-state', 'all');
  await expect(chainB).toHaveAttribute('data-selection-state', 'all');

  await nativeAdditiveClick(page, chainD);
  await expect.poll(readSelection).toMatchObject({
    selectedCount: chainCounts.A + chainCounts.B + chainCounts.D,
    selectionAnchor: { chain: 'D' },
  });
  await expect(chainC).toHaveAttribute('data-selection-state', 'none');

  await nativeShiftClick(page, chainC);
  await expect.poll(readSelection).toMatchObject({
    selectedCount: chainCounts.A + chainCounts.B + chainCounts.C + chainCounts.D,
    selectionAnchor: { chain: 'D' },
  });
  await expect(chainC).toHaveAttribute('data-selection-state', 'all');

  await nativeShiftClick(page, chainD);
  await expect.poll(readSelection).toMatchObject({
    selectedCount: chainCounts.A + chainCounts.B + chainCounts.D,
    selectionAnchor: { chain: 'D' },
  });
  await expect(chainC).toHaveAttribute('data-selection-state', 'none');

  await chainC.click();
  await expect.poll(readSelection).toMatchObject({
    selectedCount: chainCounts.C,
    selectionAnchor: { chain: 'C' },
  });
  await expect(chainA).toHaveAttribute('data-selection-state', 'none');
  await expect(chainB).toHaveAttribute('data-selection-state', 'none');
  await expect(chainC).toHaveAttribute('data-selection-state', 'all');
  await expect(chainD).toHaveAttribute('data-selection-state', 'none');
  await expect(root.locator('[data-state="selected"][data-position]')).toHaveCount(chainCounts.C);
}

type NotebookSaveGate = typeof globalThis & {
  __notebookPublication?: {
    original: typeof import('node:fs/promises').rename;
    release?: () => void;
  };
};

async function holdNotebookPublication(app: ElectronApplication, source: string) {
  await app.evaluate((_electron, target) => {
    const { createRequire, syncBuiltinESMExports } = process.getBuiltinModule('module');
    const files: typeof import('node:fs/promises') = createRequire(process.execPath)(
      'node:fs/promises'
    );
    const state: NonNullable<NotebookSaveGate['__notebookPublication']> = {
      original: files.rename,
    };
    (globalThis as NotebookSaveGate).__notebookPublication = state;
    files.rename = async (from, to) => {
      if (String(from) === target || String(to) === target) {
        await new Promise<void>((resolve, reject) => {
          const timeout = setTimeout(
            () => reject(new Error('Notebook publication was not released')),
            30_000
          );
          state.release = () => {
            clearTimeout(timeout);
            resolve();
          };
        });
      }
      await state.original(from, to);
    };
    syncBuiltinESMExports();
  }, source);
}

async function releaseNotebookPublication(app: ElectronApplication) {
  await app.evaluate(() => {
    const globals = globalThis as NotebookSaveGate;
    const state = globals.__notebookPublication;
    if (!state) return;
    const { createRequire, syncBuiltinESMExports } = process.getBuiltinModule('module');
    const files: typeof import('node:fs/promises') = createRequire(process.execPath)(
      'node:fs/promises'
    );
    files.rename = state.original;
    syncBuiltinESMExports();
    state.release?.();
    delete globals.__notebookPublication;
  });
}

type MountedStructureWorkspace = ReturnType<typeof createTestWorkspace> & {
  originalNotebook: Buffer;
};

const test = base.extend<{
  electronApp: ElectronApplication;
  page: Page;
  mountedWorkspace: MountedStructureWorkspace;
}>({
  // eslint-disable-next-line no-empty-pattern
  mountedWorkspace: async ({}, use) => {
    const workspace = createTestWorkspace({
      name: 'structure-ask-mounted',
      fixture: 'structureS288cVps8',
    });
    const legacyNotebookPath = join(workspace.dir, 'Structure Drop Regression.wpnote.json');
    writeFileSync(
      legacyNotebookPath,
      JSON.stringify(
        {
          schema: 'waypoint.notebook.v1',
          kind: 'notebook',
          id: 'e2e-1415-structure-drop-regression',
          title: 'Structure Drop Regression',
          content: {
            type: 'doc',
            content: [
              {
                type: 'paragraph',
                content: [{ type: 'text', text: 'Notebook save overlap baseline' }],
              },
              {
                type: 'embed',
                attrs: {
                  type: 'structure3d',
                  refId: 'e2e-1415-local-multichain-drop',
                  data: {},
                },
              },
            ],
          },
          updatedAt: '2026-07-15T00:00:00.000Z',
          storage: {
            type: 'database',
            table: 'pages',
            id: 'e2e-1415-structure-drop-regression',
          },
        },
        null,
        2
      ),
      'utf8'
    );
    workspace.commit('Add structure drop regression notebook');
    try {
      await use({ ...workspace, originalNotebook: readFileSync(legacyNotebookPath) });
    } finally {
      workspace.cleanup();
    }
  },
  // eslint-disable-next-line no-empty-pattern
  electronApp: async ({ mountedWorkspace, deviceScaleFactor }, use, testInfo) => {
    const userData = createWebGLUserData(
      `electron-userdata-structure-ask-${process.pid}-${testInfo.workerIndex}`,
      { sidecarMode: 'isolated' }
    );
    let app: ElectronApplication | null = null;
    try {
      const env = createWebGLElectronEnv();
      delete env.ELECTRON_DISABLE_GPU;
      if (process.env.CI && process.platform === 'linux') {
        env.WAYPOINT_E2E_FORCE_SWIFTSHADER = '1';
        env.LIBGL_ALWAYS_SOFTWARE ??= '1';
      }
      app = await _electron.launch({
        args: [
          ELECTRON_MAIN,
          '--e2e',
          ...(deviceScaleFactor === undefined
            ? []
            : [`--force-device-scale-factor=${deviceScaleFactor}`]),
          `--user-data-dir=${userData}`,
          `--workspace=${mountedWorkspace.dir}`,
          ...(process.env.CI ? ['--no-sandbox'] : []),
        ],
        env,
        timeout: 30_000,
      });
      registerWebGLElectronDiagnostics(app, userData);
      await use(app);
    } finally {
      if (app && testInfo.status !== testInfo.expectedStatus) printWebGLElectronDiagnostics(app);
      await cleanupWebGLElectron(app, userData);
    }
  },
  page: async ({ electronApp, mountedWorkspace }, use) => {
    const page = await electronApp.firstWindow();
    await prepareWebGLPage(page);
    await prepareAgentWorkspace(page, mountedWorkspace.dir);
    await use(page);
  },
});

test.skip(shouldSkipMolstarLiveWebglOnThisRunner(), MOLSTAR_LIVE_WEBGL_LINUX_CI_SKIP_REASON);

test.describe('structure Ask-Agent closed loop', () => {
  test.beforeEach(async ({ page }) => {
    const associationPrompt = page.getByRole('status').filter({
      hasText: 'Make DNAForge the default app for',
    });
    await page.addLocatorHandler(associationPrompt, async () => {
      await associationPrompt.getByRole('button', { name: 'Not now', exact: true }).click();
    });
  });

  test.use({ deviceScaleFactor: 2 });
  test('local multi-chain PDB drop keeps the residue inventory usable @evidence', async ({
    page,
    electronApp,
    mountedWorkspace,
  }) => {
    test.setTimeout(180_000);
    const catalogBindingErrors: string[] = [];
    page.on('console', (message) => {
      const text = message.text();
      if (text.includes('UNIQUE constraint failed: catalog_entity_files.entity_id')) {
        catalogBindingErrors.push(text);
      }
    });

    const embed = page.locator('[data-embed-type="3d"]').first();
    const legacyNotebookPath = join(mountedWorkspace.dir, 'Structure Drop Regression.wpnote.json');
    const notebookEditor = page.locator('[data-page-id]').filter({ has: embed });
    const inspectNotebook = async () => {
      const documentId = await notebookEditor.getAttribute('data-page-id');
      if (!documentId) throw new Error('The structure notebook has no native document ID');
      return page.evaluate(
        (id) =>
          window.electronAPI.notebook.execute({
            documentId: id,
            operation: { kind: 'inspect-copy' },
          }),
        documentId
      );
    };
    try {
      const notebook = page
        .locator('[data-testid="file-tree-item"]')
        .filter({ hasText: 'Structure Drop Regression' })
        .first();
      await expect(notebook).toBeVisible({ timeout: 30_000 });
      await notebook.dblclick();

      const structureInput = embed.locator('input[type="text"]').first();
      await expect(structureInput).toBeVisible({ timeout: 30_000 });
      expect((await inspectNotebook()).dirty).toBe(false);
      const markdownPath = notebookPackagePaths(
        join(mountedWorkspace.dir, 'Structure Drop Regression')
      ).markdownPath;
      const publishedPath = existsSync(legacyNotebookPath) ? legacyNotebookPath : markdownPath;
      const previousBytes = readFileSync(publishedPath);
      await holdNotebookPublication(electronApp, publishedPath);
      const paragraph = notebookEditor
        .locator('.ProseMirror[contenteditable="true"]')
        .getByText('Notebook save overlap baseline', { exact: true });
      await paragraph.click();
      await page.keyboard.press('End');
      await page.keyboard.insertText(' edited');
      await expect(
        notebookEditor.getByText('Notebook save overlap baseline edited', { exact: true })
      ).toBeVisible();
      await expect
        .poll(() =>
          electronApp.evaluate(() =>
            Boolean((globalThis as NotebookSaveGate).__notebookPublication?.release)
          )
        )
        .toBe(true);
      const captured = await inspectNotebook();
      expect(captured).toMatchObject({ dirty: true, saving: true });

      await structureInput.evaluate((element, pdb) => {
        const transfer = new DataTransfer();
        transfer.items.add(new File([pdb], '3OAA.pdb', { type: 'chemical/x-pdb' }));
        element.dispatchEvent(
          new DragEvent('dragover', {
            bubbles: true,
            cancelable: true,
            dataTransfer: transfer,
          })
        );
        element.dispatchEvent(
          new DragEvent('drop', {
            bubbles: true,
            cancelable: true,
            dataTransfer: transfer,
          })
        );
      }, PDB_3OAA);
      await expect(embed.getByText('3OAA.pdb', { exact: true }).first()).toBeVisible();
      await expect.poll(async () => (await inspectNotebook()).revision).not.toBe(captured.revision);
      expect(readFileSync(publishedPath)).toEqual(previousBytes);
      await releaseNotebookPublication(electronApp);
      await expect
        .poll(async () => {
          const snapshot = await inspectNotebook();
          return { persistedRevision: snapshot.persistedRevision, dirty: snapshot.dirty };
        })
        .toEqual({ persistedRevision: captured.revision, dirty: true });
    } finally {
      await releaseNotebookPublication(electronApp);
    }

    await expect(embed.locator('.molstar-viewer-container')).toBeVisible({ timeout: 60_000 });
    await showStructureSequence(embed);
    await expect(embed.getByTestId('structure-chain-table')).toBeVisible({ timeout: 60_000 });

    const expandChainA = embed.getByRole('button', {
      name: 'Expand chain A sequence',
      exact: true,
    });
    const residueA57 = embed.getByTestId('residue-A-57');
    await expect(expandChainA.or(residueA57).first()).toBeVisible({ timeout: 60_000 });
    if (await expandChainA.isVisible()) await expandChainA.click();
    await expect(residueA57).toBeVisible({ timeout: 60_000 });
    await expect(embed.getByTestId('chain-track-H')).toBeVisible({ timeout: 30_000 });
    await expect(embed).not.toContainText('3D structure rendering failed');
    await expect(embed).not.toContainText('Failed to reconcile MolStar structure rendering');

    const molstarCanvas = embed.locator('.molstar-viewer-container canvas').first();
    const unselectedPhotonStats = await nativeSelectionGreenPixelStats(
      await molstarCanvas.screenshot({ scale: 'device' })
    );
    expect(unselectedPhotonStats.count).toBe(0);
    await embed.getByTestId('residue-A-57').click();
    await expect(embed.getByTestId('residue-A-57-interaction-frame')).toBeVisible();
    const markingDiagnostics = await expect
      .poll(
        () =>
          page.evaluate(async () => {
            const diagnostics = await window.__test!.getStructureSpinDiagnostics();
            return diagnostics.find(
              (diagnostic) => diagnostic.isConnected && diagnostic.structureCount > 0
            );
          }),
        { timeout: 10_000, intervals: [100, 250, 500] }
      )
      .toMatchObject({
        canvasTransparency: 'wboit',
        canvasPostprocessing: {
          antialiasing: { name: 'smaa' },
        },
        canvasMarking: {
          enabled: true,
          selectEdgeColor: 0x00ca00,
          selectEdgeStrength: 1,
        },
      })
      .then(() =>
        page.evaluate(async () => {
          const diagnostics = await window.__test!.getStructureSpinDiagnostics();
          return diagnostics.find(
            (diagnostic) => diagnostic.isConnected && diagnostic.structureCount > 0
          );
        })
      );
    expect(
      Math.max(...(markingDiagnostics?.renderObjectMarkerAverages ?? [0])),
      `Mol* selection manager changed without marking render state: ${JSON.stringify(markingDiagnostics)}`
    ).toBeGreaterThan(0);

    await page.evaluate(() => window.__waypoint_clearToasts?.());
    await embed
      .getByTestId('structure-selection-controls')
      .getByRole('button', { name: 'Target selection', exact: true })
      .click();
    const selectionZoomCanvas = embed.locator('.molstar-viewer-container canvas').first();
    const readCamera = async () =>
      page.evaluate(
        async (structureKey) =>
          JSON.stringify(
            (await window.__test!.getStructureSpinDiagnostics(structureKey)).find(
              (diagnostic) => diagnostic.isConnected && diagnostic.key === structureKey
            )?.cameraSnapshot
          ),
        markingDiagnostics!.key
      );
    await expect
      .poll(async () => {
        const before = await readCamera();
        await page.evaluate(
          () =>
            new Promise<void>((resolve) =>
              requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
            )
        );
        return before === (await readCamera());
      })
      .toBe(true);

    const centeredCamera = await readCamera();
    const cameraDistance = (snapshot: string | undefined) => {
      const camera = JSON.parse(snapshot ?? '{}') as { position: number[]; target: number[] };
      return Math.hypot(
        ...camera.position.map((coordinate, axis) => coordinate - camera.target[axis])
      );
    };
    const centeredDistance = cameraDistance(centeredCamera);
    await selectionZoomCanvas.hover();
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());

    // Mol*'s default "Focus and zoom" binding: dragging upward with the middle button
    // moves the camera toward its target. Long drags keep the number of rendered frames
    // low, which matters on runners that draw this structure slowly.
    const zoomBox = await selectionZoomCanvas.boundingBox();
    if (!zoomBox) throw new Error('The Mol* canvas has no bounds to zoom within.');
    const zoomX = zoomBox.x + zoomBox.width / 2;
    const zoomY = zoomBox.y + zoomBox.height * 0.75;
    for (
      let step = 0;
      step < 40 && cameraDistance(await readCamera()) > centeredDistance * 0.25;
      step++
    ) {
      await page.mouse.move(zoomX, zoomY);
      await page.mouse.down({ button: 'middle' });
      await page.mouse.move(zoomX, zoomY - zoomBox.height * 0.3, { steps: 4 });
      await page.mouse.up({ button: 'middle' });
      await page.evaluate(
        () =>
          new Promise<void>((resolve) =>
            requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
          )
      );
    }
    await expect.poll(readCamera).not.toBe(centeredCamera);
    await expect
      .poll(async () => cameraDistance(await readCamera()))
      .toBeLessThanOrEqual(centeredDistance * 0.25);
    await page.getByTestId('files-button').hover();

    let previousCameraSnapshot: string | null = null;
    await expect
      .poll(
        async () => {
          const snapshot = await page.evaluate(async (structureKey) => {
            const diagnostics = await window.__test!.getStructureSpinDiagnostics(structureKey);
            const camera = diagnostics.find(
              (diagnostic) => diagnostic.isConnected && diagnostic.key === structureKey
            )?.cameraSnapshot;
            return camera ? JSON.stringify(camera) : null;
          }, markingDiagnostics!.key);
          const settled = snapshot !== null && snapshot === previousCameraSnapshot;
          previousCameraSnapshot = snapshot;
          return settled;
        },
        { timeout: 10_000, intervals: [100, 250, 500] }
      )
      .toBe(true);
    await page.evaluate(
      () =>
        new Promise<void>((resolve) => {
          requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
        })
    );
    expect(await page.evaluate(() => window.devicePixelRatio)).toBe(2);
    const selectedCanvasPng = await molstarCanvas.screenshot({ scale: 'device' });
    const selectedPhotonStats = await nativeSelectionGreenPixelStats(selectedCanvasPng);
    const selectedCssCanvasPng = await molstarCanvas.screenshot({ scale: 'css' });
    const selectedCssPhotonStats = await nativeSelectionGreenPixelStats(selectedCssCanvasPng);
    await test.info().attach('3OAA-A57-selected-css-canvas', pngAttachment(selectedCssCanvasPng));
    await test
      .info()
      .attach('3OAA-A57-selected-css-photon-stats', jsonAttachment(selectedCssPhotonStats, 2));
    expect(
      selectedCssPhotonStats.count,
      `Native selection was not visible at CSS pixel scale: ${JSON.stringify(selectedCssPhotonStats)}`
    ).toBeGreaterThan(100);
    const selectedCanvasPath = test.info().outputPath('3OAA-A57-selected-molstar-canvas.png');
    const selectedPhotonStatsPath = test.info().outputPath('3OAA-A57-selected-photon-stats.json');
    writeFileSync(selectedCanvasPath, selectedCanvasPng);
    writeFileSync(selectedPhotonStatsPath, JSON.stringify(selectedPhotonStats, null, 2));
    await test.info().attach('3OAA-A57-selected-molstar-canvas.png', {
      path: selectedCanvasPath,
      contentType: 'image/png',
    });
    await test.info().attach('3OAA-A57-selected-photon-stats.json', {
      path: selectedPhotonStatsPath,
      contentType: 'application/json',
    });
    console.log(`[E2E-1415 photon proof] ${JSON.stringify(selectedPhotonStats)}`);
    expect(
      selectedPhotonStats.count,
      `Mol* selection state existed but the framebuffer contained no native green edge: ${JSON.stringify(selectedPhotonStats)}`
    ).toBeGreaterThan(100);
    expect(selectedPhotonStats.count).toBeGreaterThan(unselectedPhotonStats.count);

    await expect.poll(() => existsSync(`${legacyNotebookPath}.legacy`)).toBe(true);
    expect(readFileSync(`${legacyNotebookPath}.legacy`)).toEqual(mountedWorkspace.originalNotebook);
    expect(existsSync(legacyNotebookPath)).toBe(false);
    expect(
      JSON.parse(
        readFileSync(
          join(mountedWorkspace.dir, 'Structure Drop Regression/.forge/notebook.json'),
          'utf8'
        )
      ).formatVersion
    ).toBe(2);

    await embed.getByTestId('residue-A-57').click({ button: 'right' });
    const menu = page.getByTestId('structure-context-menu');
    await expect(menu).toBeVisible({ timeout: 10_000 });
    await expect(
      menu.getByRole('menuitem', { name: /Ask AI about selected residue A:GLY 57/i })
    ).toBeEnabled();
    expect(
      catalogBindingErrors,
      `Legacy notebook migration violated the one-current-file invariant:\n${catalogBindingErrors.join('\n')}`
    ).toEqual([]);

    let current = await inspectNotebook();
    try {
      await expect
        .poll(
          async () => {
            current = await inspectNotebook();
            return {
              dirty: current.dirty,
              saving: current.saving,
              acknowledged: current.revision === current.persistedRevision,
            };
          },
          { timeout: 20_000 }
        )
        .toEqual({ dirty: false, saving: false, acknowledged: true });
    } finally {
      await test.info().attach(
        'final-native-notebook-save.json',
        jsonAttachment({
          dirty: current.dirty,
          saving: current.saving,
          revision: current.revision,
          persistedRevision: current.persistedRevision,
          canonicalFingerprint: current.canonicalFingerprint,
          warnings: current.warnings,
        })
      );
    }
    const saved = await readCanonicalNotebookPackage(
      {
        readTextFile: async (path) => readFileSync(path, 'utf8'),
        exists: async (path) => existsSync(path),
      },
      join(mountedWorkspace.dir, 'Structure Drop Regression')
    );
    const disk = new NotebookDocumentModel(saved.parsed.content, saved.parsed.title).content;
    const fingerprint = (content: unknown) =>
      createHash('sha256').update(canonicalNotebookJson(content)).digest('hex');
    expect(fingerprint(disk)).toBe(fingerprint(current.copy.content));
    expect(disk.content?.[0]?.content?.[0]?.text).toBe('Notebook save overlap baseline edited');
    expect(disk.content?.some((block) => block.attrs?.data?.label === '3OAA.pdb')).toBe(true);
  });

  test('keeps the application resolver available after the last sequence host unmounts', async ({
    page,
    mountedWorkspace,
  }) => {
    const failedResponses: Array<{ status: number; url: string }> = [];
    page.on('response', (response) => {
      if (response.status() >= 400) {
        failedResponses.push({ status: response.status(), url: response.url() });
      }
    });
    await page.route('**/external/fetch', async (route) => {
      const body = route.request().postDataJSON() as { provider?: string; external_id?: string };
      if (body.provider !== 'rcsb' || body.external_id !== 'RCSB:1TUP:ENTRY') {
        await route.continue();
        return;
      }
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          provider: 'rcsb',
          external_id: body.external_id,
          external_resource_id: 'e2e1415-resolver-invariant-1tup',
          cache_hit: false,
          license: 'CC0-1.0',
          attribution: 'RCSB Protein Data Bank; PDB ID 1TUP',
          metadata: {
            pdb_id: '1TUP',
            title: 'E2E-1415 resolver ownership fixture',
            experimental_method: 'X-ray',
            chain_count: 1,
            chain_ids: ['A'],
            chains: [{ description: 'Protein chain A', polymer_type: 'Protein' }],
            provider_url: 'https://www.rcsb.org/structure/1TUP',
          },
          xref_count: 0,
        }),
      });
    });
    await page.evaluate(waitForWorkspaceReconciliation, mountedWorkspace.dir);
    const openedFile = await openSequenceDocument(
      page,
      resolveMigratedFixtureSequence(mountedWorkspace.dir, mountedWorkspace.gbFile)
    );

    await page.waitForFunction((documentId) => {
      const state = window.__test?.getCanvasState();
      return Object.values(state?.panels ?? {}).some((panel) =>
        panel.tabs.some((tab) => tab.type === 'sequence' && tab.entityId === documentId)
      );
    }, openedFile.documentId);

    await page.evaluate(() => {
      if (!window.__test) throw new Error('renderer test bridge is unavailable');
      window.__test.closeAllTabs();
    });
    await page.waitForFunction(() => {
      const state = window.__test?.getCanvasState();
      return Object.values(state?.panels ?? {}).every((panel) => panel.tabs.length === 0);
    });

    const observed = await page.evaluate(async () => {
      if (!window.__test) throw new Error('renderer test bridge is unavailable');
      const before = window.__test.getStructureDrawerState();
      await window.__test.openStructureDrawer({
        translation: 'MKRISTTITTTITITTGNGAG',
        cdsLabel: 'resolver ownership invariant',
        hints: { dbXrefs: ['PDB:1TUP'] },
      });
      return {
        before,
        after: window.__test.getStructureDrawerState(),
        bodyText: document.body.innerText,
      };
    });

    expect(observed.before.status).toBe('idle');
    expect(observed.after).toMatchObject({
      requestId: 1,
      status: 'rendering',
      error: null,
      request: {
        cdsLabel: 'resolver ownership invariant',
        hints: { dbXrefs: ['PDB:1TUP'] },
      },
      resolved: {
        source: 'pdb_xref',
        structure: { kind: 'pdb', pdbId: '1TUP' },
      },
    });
    expect(observed.bodyText).not.toContain('Structure resolver not initialized');
    expect(failedResponses).toEqual([]);
  });

  test('linked drawer distinguishes native Shift selection and dismisses its menu on a MolStar left-click', async ({
    page,
    mountedWorkspace,
  }) => {
    test.setTimeout(120_000);
    const workspace = mountedWorkspace;

    try {
      await page.evaluate(waitForWorkspaceReconciliation, workspace.dir);
      const openedFile = await openSequenceDocument(
        page,
        resolveMigratedFixtureSequence(workspace.dir, workspace.gbFile)
      );
      const documentId = openedFile.documentId;
      await expect(page.getByTestId('sequence-loaded')).toHaveAttribute(
        'data-document-id',
        documentId
      );

      const openedDrawer = await page.evaluate(
        ({ result, documentId }) => {
          if (!window.__test) throw new Error('renderer test bridge is unavailable');
          window.__test.setStructureDrawerResolverResultForTest(result);
          return window.__test.openStructureDrawerForCdsLabel(
            documentId,
            'VPS8 CDS (CORVET complex membrane-binding subunit VPS8)'
          );
        },
        {
          result: {
            source: 'uniprot_xref',
            identity: 1,
            structure: { kind: 'data', format: 'mmcif', data: AF_P39702_CIF },
            accession: 'P39702',
            confidenceNote: 'E2E-1415 real linked AlphaFold/CDS selection regression',
          },
          documentId,
        }
      );
      expect(openedDrawer, openedDrawer.reason).toMatchObject({ ok: true });

      const drawer = page.getByTestId('structure-drawer-content');
      await expect(drawer).toBeVisible({ timeout: 10_000 });
      await expect
        .poll(
          () =>
            page.evaluate(() => {
              if (!window.__test) throw new Error('renderer test bridge is unavailable');
              return window.__test.getStructureDrawerState().status;
            }),
          {
            timeout: 30_000,
          }
        )
        .toBe('ready');
      const panel = drawer.getByTestId('structure-3d-panel');
      await expect(panel).toHaveAttribute('data-render-state', 'loaded', { timeout: 30_000 });
      await showStructureSequence(panel);
      const structureId = await panel.getAttribute('data-structure-id');
      expect(structureId).toBeTruthy();
      if (!structureId) throw new Error('linked drawer did not expose a structure id');
      const sessions = await page.evaluate(() =>
        window.__test!.getStructureResidueSessionsForTest()
      );
      const session = Object.values(sessions).find(
        (candidate) => candidate.structureId === structureId && candidate.phase === 'interactive'
      );
      expect(session, 'linked drawer did not expose an interactive residue session').toBeTruthy();
      if (!session) throw new Error('linked drawer did not expose an interactive residue session');
      const interactionKey = session.bindingId ?? structureId;
      const registrationId = session.structureViewId ?? structureId;
      const readSelection = () =>
        page.evaluate((id) => {
          if (!window.__test) throw new Error('renderer test bridge is unavailable');
          return window.__test.getStructureInteractionState(id);
        }, interactionKey);

      await showStructureSequence(drawer);
      const residue86 = drawer.getByTestId('residue-A-86');
      const residue109 = drawer.getByTestId('residue-A-109');
      const residue96 = drawer.getByTestId('residue-A-96');
      const residue195 = drawer.getByTestId('residue-A-195');
      const residue205 = drawer.getByTestId('residue-A-205');
      const residue210 = drawer.getByTestId('residue-A-210');
      const residue311 = drawer.getByTestId('residue-A-311');

      const projected = await page.evaluate(
        ({ filePath }) => {
          if (!window.__test) throw new Error('renderer test bridge is unavailable');
          return window.__test.setSequenceSelectedCodons(filePath, [
            { start: 255, end: 257, strand: 1 },
          ]);
        },
        { filePath: documentId }
      );
      expect(projected).toEqual({ ok: true });
      await expect.poll(readSelection).toMatchObject({
        selectedCount: 1,
        selected: [{ position: 86 }],
      });
      await nativeAdditiveClick(page, residue86);
      await expect.poll(readSelection).toMatchObject({ selectedCount: 0, selected: [] });
      await expect(drawer.locator('[data-state="selected"][data-position]')).toHaveCount(0);

      await residue86.click();
      await expect.poll(readSelection).toMatchObject({
        selectedCount: 1,
        selected: [{ position: 86 }],
      });

      await nativeShiftClick(page, residue109);
      await expect
        .poll(async () => {
          const state = await readSelection();
          return {
            selectedCount: state?.selectedCount,
            positions: state?.selected.map((residue) => residue.position),
            anchor: state?.selectionAnchor?.position,
          };
        })
        .toEqual({
          selectedCount: 24,
          positions: Array.from({ length: 24 }, (_, index) => 86 + index),
          anchor: 86,
        });
      await expect(drawer.locator('[data-state="selected"][data-position]')).toHaveCount(24);

      await nativeShiftClick(page, residue96);
      await expect
        .poll(async () => {
          const state = await readSelection();
          return {
            selectedCount: state?.selectedCount,
            positions: state?.selected.map((residue) => residue.position),
            anchor: state?.selectionAnchor?.position,
          };
        })
        .toEqual({
          selectedCount: 11,
          positions: Array.from({ length: 11 }, (_, index) => 86 + index),
          anchor: 86,
        });

      await nativeShiftClick(page, residue109);
      await nativeAdditiveClick(page, residue195);
      await nativeShiftClick(page, residue210);
      await expect
        .poll(async () => {
          const state = await readSelection();
          return {
            selectedCount: state?.selectedCount,
            positions: state?.selected.map((residue) => residue.position),
            anchor: state?.selectionAnchor?.position,
          };
        })
        .toEqual({
          selectedCount: 40,
          positions: [
            ...Array.from({ length: 24 }, (_, index) => 86 + index),
            ...Array.from({ length: 16 }, (_, index) => 195 + index),
          ],
          anchor: 195,
        });

      await nativeShiftClick(page, residue205);
      await expect.poll(readSelection).toMatchObject({
        selectedCount: 35,
        selectionAnchor: { position: 195 },
      });

      await nativeAdditiveClick(page, residue311);
      await expect.poll(readSelection).toMatchObject({ selectedCount: 36 });
      await expect(drawer.locator('[data-state="selected"][data-position]')).toHaveCount(36);
      await expect
        .poll(
          () =>
            page.evaluate(
              async (path) =>
                (
                  await (
                    window as unknown as DesktopTestWindow
                  ).__test.getSequenceResidueSelections(path)
                ).length,
              documentId
            ),
          { timeout: 10_000 }
        )
        .toBe(36);

      const activeRunFrameStyles = await Promise.all(
        [residue86, drawer.getByTestId('residue-A-87'), residue109, residue195].map((residue) =>
          residue
            .locator('[data-testid$="-interaction-frame"]')
            .evaluate((node) => (node as HTMLElement).style.cssText)
        )
      );

      const selectionControls = drawer.getByRole('group', { name: 'Structure color key' });
      const legend = drawer.getByTestId('structure-color-legend');
      await drawer.evaluate((root) => {
        const probeWindow = window as typeof window & {
          __E2E1415_SAVED_SELECTION_VIEWER_RELOADS__?: number;
          __E2E1415_SAVED_SELECTION_VIEWER_OBSERVER__?: MutationObserver;
        };
        probeWindow.__E2E1415_SAVED_SELECTION_VIEWER_RELOADS__ = 0;
        probeWindow.__E2E1415_SAVED_SELECTION_VIEWER_OBSERVER__?.disconnect();
        const observer = new MutationObserver(() => {
          if (root.querySelector('[data-testid="molstar-react-loading-overlay"]')) {
            probeWindow.__E2E1415_SAVED_SELECTION_VIEWER_RELOADS__ =
              (probeWindow.__E2E1415_SAVED_SELECTION_VIEWER_RELOADS__ ?? 0) + 1;
          }
        });
        observer.observe(root, { childList: true, subtree: true });
        probeWindow.__E2E1415_SAVED_SELECTION_VIEWER_OBSERVER__ = observer;
      });
      const associationNotice = page.getByTestId('toast-info').filter({
        hasText: 'Make DNAForge the default app for GenBank files?',
      });
      if (await associationNotice.isVisible()) {
        await associationNotice.getByRole('button', { name: 'Not now', exact: true }).click();
      }
      const savedViews = () =>
        readdirSync(workspace.dir).filter((name) => name.endsWith('.dnaforge-molecular.json'));
      await selectionControls.getByRole('button', { name: 'Save', exact: true }).click();
      await selectionControls
        .getByTestId('structure-selection-save-label')
        .fill('VPS8 disjoint pocket');
      await selectionControls.getByTestId('structure-selection-save-label').press('Enter');
      await test.step('Saved selection is written into a new view file', async () => {
        await expect
          .poll(() =>
            savedViews().filter(
              (name) =>
                (
                  JSON.parse(readFileSync(join(workspace.dir, name), 'utf8')) as {
                    selections?: unknown[];
                  }
                ).selections?.length === 1
            )
          )
          .toHaveLength(1);
        expect(existsSync(join(workspace.dir, 'Selections'))).toBe(false);
        expect(existsSync(join(workspace.dir, 'Structures'))).toBe(false);
        await expect(fileTreeItemByName(page, savedViews()[0]).first()).toBeVisible({
          timeout: 30_000,
        });
      });
      await test.step('Open structure shows the saved selection without reloading', async () => {
        const { id } = (
          JSON.parse(readFileSync(join(workspace.dir, savedViews()[0]), 'utf8')) as {
            selections: Array<{ id: string }>;
          }
        ).selections[0];
        const row = legend.locator(
          `[data-testid="structure-saved-selection-row"][data-selection-id="${id}"]`
        );
        await expect(row).toBeVisible({ timeout: 10_000 });
        await expect(row).toContainText('VPS8 disjoint pocket');
        await expect(panel).toHaveAttribute('data-render-state', 'loaded');
        expect(
          await page.evaluate(
            () =>
              (
                window as typeof window & {
                  __E2E1415_SAVED_SELECTION_VIEWER_RELOADS__?: number;
                }
              ).__E2E1415_SAVED_SELECTION_VIEWER_RELOADS__ ?? 0
          )
        ).toBe(0);
      });

      const artifactName = savedViews()[0];
      const artifact = (
        JSON.parse(readFileSync(join(workspace.dir, artifactName), 'utf8')) as {
          selections: unknown[];
        }
      ).selections[0] as {
        id: string;
        color: string;
        currentRevisionId: string;
        revisions: Array<{
          members: Array<{
            selection: { target: { intervals: Array<{ start: number; end: number }> } };
            residueIdentities: Array<{
              polymerIndex: number;
              authSeqId: number;
              labelCompId: string;
              oneLetterCode: string;
            }>;
            scope: { kind: string; structureRevisionId?: string };
          }>;
          structureRevisions: Array<{ coordinateDigestSha256: string }>;
        }>;
      };
      expect(artifact.revisions).toHaveLength(1);
      expect(artifact.color).toBe('#22c55e');
      expect(artifact.revisions[0]?.members).toHaveLength(1);
      expect(artifact.revisions[0]?.members[0]?.selection.target.intervals).toEqual([
        { start: 85, end: 108 },
        { start: 194, end: 204 },
        { start: 310, end: 310 },
      ]);
      expect(artifact.revisions[0]?.members[0]?.scope).toMatchObject({
        kind: 'structure-chain-instance',
        structureRevisionId: expect.any(String),
      });
      expect(artifact.revisions[0]?.members[0]?.residueIdentities).toHaveLength(36);
      expect(artifact.revisions[0]?.members[0]?.residueIdentities).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            polymerIndex: 85,
            authSeqId: 86,
            labelCompId: expect.any(String),
            oneLetterCode: expect.any(String),
          }),
          expect.objectContaining({ polymerIndex: 310, authSeqId: 311 }),
        ])
      );
      expect(artifact.revisions[0]?.structureRevisions[0]?.coordinateDigestSha256).toMatch(
        /^[a-f0-9]{64}$/
      );

      await expect.poll(readSelection).toMatchObject({ selectedCount: 0, selected: [] });
      expect(
        await page.evaluate(() => {
          const probeWindow = window as typeof window & {
            __E2E1415_SAVED_SELECTION_VIEWER_RELOADS__?: number;
            __E2E1415_SAVED_SELECTION_VIEWER_OBSERVER__?: MutationObserver;
          };
          probeWindow.__E2E1415_SAVED_SELECTION_VIEWER_OBSERVER__?.disconnect();
          return probeWindow.__E2E1415_SAVED_SELECTION_VIEWER_RELOADS__ ?? 0;
        }),
        'Persisting selection provenance reconstructed the live Mol* viewer'
      ).toBe(0);
      await expect(panel).toHaveAttribute('data-render-state', 'loaded');
      const persistedView = await expect
        .poll(async () => {
          const attrs = (await page.evaluate(
            (id) => (window as unknown as DesktopTestWindow).__test.getStructureAttrsForTest(id),
            registrationId
          )) as {
            highlightGroups?: unknown[];
            savedSelectionRefs?: Array<{
              selectionId: string;
              revisionId: string;
              artifactPath: string;
              visible: boolean;
            }>;
            structureArtifactRef?: { artifactPath: string; coordinateDigestSha256: string };
          } | null;
          return attrs;
        })
        .toMatchObject({
          savedSelectionRefs: [
            {
              selectionId: artifact.id,
              revisionId: artifact.currentRevisionId,
              artifactPath: artifactName,
              visible: true,
            },
          ],
        });
      void persistedView;

      await page.evaluate(() => window.__waypoint_clearToasts?.());
      const savedRow = legend.locator(
        `[data-testid="structure-saved-selection-row"][data-selection-id="${artifact.id}"]`
      );
      await expect(savedRow).toBeVisible();
      await expect(savedRow).toContainText('VPS8 disjoint pocket');

      const sideChainsBeforeActivation = await page.evaluate(
        (id) =>
          (window as unknown as DesktopTestWindow).__test.getStructureSideChainVisibilityForTest(
            id
          ),
        registrationId
      );
      await savedRow
        .getByRole('button', { name: 'Select VPS8 disjoint pocket', exact: true })
        .click();

      const savedPositions = [
        ...Array.from({ length: 24 }, (_, index) => 86 + index),
        ...Array.from({ length: 11 }, (_, index) => 195 + index),
        311,
      ];
      await expect
        .poll(async () => {
          const state = await readSelection();
          return {
            selectedCount: state?.selectedCount,
            positions: state?.selected.map((residue) => residue.position),
          };
        })
        .toEqual({ selectedCount: 36, positions: savedPositions });
      await expect(drawer.locator('[data-state="selected"][data-position]')).toHaveCount(36);
      await expect
        .poll(
          () =>
            page.evaluate(
              async (path) =>
                (
                  await (
                    window as unknown as DesktopTestWindow
                  ).__test.getSequenceResidueSelections(path)
                ).length,
              documentId
            ),
          { timeout: 10_000 }
        )
        .toBe(36);

      await expect
        .poll(
          async () => {
            const readback = await page.evaluate(
              (id) =>
                (
                  window as unknown as DesktopTestWindow
                ).__test.getActiveMolstarSelectedResiduesForTest(id),
              structureId
            );
            if (!readback?.ok) return [];
            return readback.residues
              .filter((residue: { chain: string }) => residue.chain === 'A')
              .map((residue: { position: number }) => residue.position)
              .sort((left: number, right: number) => left - right);
          },
          { timeout: 20_000 }
        )
        .toEqual(savedPositions);

      const savedSelectionMarking = await expect
        .poll(
          () =>
            page.evaluate(async () => {
              const diagnostics = await window.__test!.getStructureSpinDiagnostics();
              return diagnostics.find(
                (diagnostic) => diagnostic.isConnected && diagnostic.structureCount > 0
              );
            }),
          { timeout: 10_000, intervals: [100, 250, 500] }
        )
        .toMatchObject({
          canvasMarking: {
            enabled: true,
            selectEdgeColor: 0x00ca00,
            selectEdgeStrength: 1,
          },
        })
        .then(() =>
          page.evaluate(async () => {
            const diagnostics = await window.__test!.getStructureSpinDiagnostics();
            return diagnostics.find(
              (diagnostic) => diagnostic.isConnected && diagnostic.structureCount > 0
            );
          })
        );
      expect(
        Math.max(...(savedSelectionMarking?.renderObjectMarkerAverages ?? [0])),
        `Saved-selection activation updated logical selection without Mol*'s canonical green marking: ${JSON.stringify(savedSelectionMarking)}`
      ).toBeGreaterThan(0);
      expect(
        await page.evaluate(
          (id) =>
            (window as unknown as DesktopTestWindow).__test.getStructureSideChainVisibilityForTest(
              id
            ),
          registrationId
        )
      ).toEqual(sideChainsBeforeActivation);

      await expect(selectionControls.getByRole('checkbox', { name: 'Side chains' })).toHaveCount(0);
      await expect(
        drawer.getByTestId('structure-viewer-overlay-controls').getByRole('checkbox', {
          name: 'Side chains',
        })
      ).toHaveCount(0);
      const setSelectionSideChains = async (visible: boolean) => {
        const result = await page.evaluate(
          ({ id, visible }) =>
            (window as unknown as DesktopTestWindow).__test.setStructureSideChainVisibilityForTest(
              id,
              'selection',
              visible
            ),
          { id: registrationId, visible }
        );
        expect(result).toEqual({ ok: true });
      };
      const sideChainEventOffset = await page.evaluate(
        () =>
          (window as unknown as DesktopTestWindow).__WAYPOINT_STRUCTURE_SIDE_CHAIN_VISUALIZATION__
            ?.events?.length ?? 0
      );
      await setSelectionSideChains(true);
      await expect
        .poll(
          () =>
            page.evaluate(
              () =>
                (window as unknown as DesktopTestWindow)
                  .__WAYPOINT_STRUCTURE_SIDE_CHAIN_VISUALIZATION__?.last ?? null
            ),
          { timeout: 10_000 }
        )
        .toMatchObject({ enabled: true, selectedCount: 36, operation: 'create' });

      for (let iteration = 0; iteration < 10; iteration += 1) {
        await setSelectionSideChains(false);
        await expect
          .poll(() =>
            page.evaluate(
              () =>
                (window as unknown as DesktopTestWindow)
                  .__WAYPOINT_STRUCTURE_SIDE_CHAIN_VISUALIZATION__?.last?.operation
            )
          )
          .toBe('hide');
        await setSelectionSideChains(true);
        await expect
          .poll(() =>
            page.evaluate(
              () =>
                (window as unknown as DesktopTestWindow)
                  .__WAYPOINT_STRUCTURE_SIDE_CHAIN_VISUALIZATION__?.last?.operation
            )
          )
          .toBe('show');
      }

      const sideChainToggleEvents = await page.evaluate(
        (offset) =>
          (
            (window as unknown as DesktopTestWindow).__WAYPOINT_STRUCTURE_SIDE_CHAIN_VISUALIZATION__
              ?.events ?? []
          ).slice(offset),
        sideChainEventOffset
      );
      expect(
        sideChainToggleEvents.filter(
          (event: { operation: string }) =>
            event.operation === 'create' || event.operation === 'replace'
        )
      ).toHaveLength(1);
      expect(
        sideChainToggleEvents.filter((event: { operation: string }) => event.operation === 'hide')
      ).toHaveLength(10);
      expect(
        sideChainToggleEvents.filter((event: { operation: string }) => event.operation === 'show')
      ).toHaveLength(10);
      expect(
        new Set(
          sideChainToggleEvents
            .map((event: { componentRef?: string }) => event.componentRef)
            .filter(Boolean)
        ).size
      ).toBe(1);
      await expect(panel).toHaveAttribute('data-render-state', 'loaded');
      expect(
        await page.evaluate(
          (id) =>
            (window as unknown as DesktopTestWindow).__test.getStructureSideChainVisibilityForTest(
              id
            ),
          registrationId
        )
      ).toMatchObject({ selection: true });

      const savedRunFrameStyles = await Promise.all(
        [residue86, drawer.getByTestId('residue-A-87'), residue109, residue195].map((residue) =>
          residue
            .locator('[data-testid$="-interaction-frame"]')
            .evaluate((node) => (node as HTMLElement).style.cssText)
        )
      );
      expect(savedRunFrameStyles).toEqual(activeRunFrameStyles);

      const savedRunEdges = await Promise.all(
        [residue86, drawer.getByTestId('residue-A-87'), residue109, residue195].map((residue) =>
          residue.locator('[data-testid$="-interaction-frame"]').evaluate((node) => {
            const style = getComputedStyle(node);
            return {
              borderLeftWidth: style.borderLeftWidth,
              borderRightWidth: style.borderRightWidth,
            };
          })
        )
      );
      expect(savedRunEdges).toEqual([
        { borderLeftWidth: '1px', borderRightWidth: '0px' },
        { borderLeftWidth: '0px', borderRightWidth: '0px' },
        { borderLeftWidth: '0px', borderRightWidth: '1px' },
        { borderLeftWidth: '1px', borderRightWidth: '0px' },
      ]);

      const residue85 = drawer.getByTestId('residue-A-85');
      await residue85.click();
      await expect.poll(readSelection).toMatchObject({
        selectedCount: 1,
        selected: [{ position: 85 }],
      });
      await expect(residue86).not.toHaveAttribute('data-state', 'selected');
      await page.evaluate(
        (id) => (window as unknown as DesktopTestWindow).__test.clearStructureSelectionForTest(id),
        interactionKey
      );

      const chainToggle = drawer.getByTestId('chain-collapse-toggle-A');
      await chainToggle.click();
      await expect(chainToggle).toHaveAttribute('aria-expanded', 'false');
      await chainToggle.click();
      let continuouslyExpandedSince = Date.now();
      await expect
        .poll(
          async () => {
            const expanded = (await chainToggle.getAttribute('aria-expanded')) === 'true';
            if (!expanded) continuouslyExpandedSince = Date.now();
            return expanded ? Date.now() - continuouslyExpandedSince : 0;
          },
          { timeout: 3_000, intervals: [100] }
        )
        .toBeGreaterThanOrEqual(1_000);
      await expect(drawer.getByTestId('chain-track-A')).toHaveAttribute(
        'data-collapsed',
        'expanded'
      );
      await expect
        .poll(() =>
          page.evaluate(
            () =>
              (window as unknown as DesktopTestWindow).__WAYPOINT_STRUCTURE_SELECTION_HIGHLIGHT__
                ?.last
          )
        )
        .toMatchObject({
          selectedCount: 0,
          savedGroupCount: 0,
          applied: { saved: false, selected: false },
        });

      await residue311.click();
      await expect.poll(readSelection).toMatchObject({
        selectedCount: 1,
        selected: [{ position: 311 }],
      });
      await expect(drawer.locator('[data-state="selected"][data-position]')).toHaveCount(1);

      const chainA = drawer.getByTestId('chain-selection-toggle-A');
      const chainResidueCount = await drawer
        .locator('[data-testid="chain-track-A"] [data-testid^="residue-A-"][data-position]')
        .count();
      expect(chainResidueCount).toBeGreaterThan(500);
      await chainA.click();
      await expect.poll(readSelection).toMatchObject({ selectedCount: chainResidueCount });
      await expect(chainA).toHaveAttribute('data-selection-state', 'all');
      await nativeAdditiveClick(page, chainA);
      await expect.poll(readSelection).toMatchObject({ selectedCount: 0, selected: [] });
      await expect(chainA).toHaveAttribute('data-selection-state', 'none');

      await residue86.click({ button: 'right' });
      const menu = page.getByTestId('structure-context-menu');
      await expect(menu).toBeVisible({ timeout: 5_000 });
      const canvas = drawer.locator('.molstar-viewer-container canvas').first();
      const canvasBox = await canvas.boundingBox();
      if (!canvasBox) throw new Error('MolStar canvas did not expose a clickable bounding box');
      await page.mouse.click(
        canvasBox.x + canvasBox.width * 0.75,
        canvasBox.y + canvasBox.height * 0.75,
        { button: 'left' }
      );
      await expect(menu).toBeHidden({ timeout: 5_000 });
    } finally {
      void workspace;
    }
  });

  test('AlphaFold notebook settings stay reachable from the embedding and within the window', async ({
    page,
  }) => {
    test.setTimeout(120_000);
    const identity = 'AF:P39702:F1:V6:MODEL:AF-P39702-F1-model_v6';

    await page.evaluate(
      ({ cif, identity }) => {
        const originalFetch = window.fetch.bind(window);
        window.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
          const url =
            typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
          if (!url.endsWith('/external/structure/bytes')) return originalFetch(input, init);
          const body = JSON.parse(String(init?.body)) as { provider: string; external_id: string };
          if (body.provider !== 'alphafold' || body.external_id !== identity) {
            throw new Error(`Unexpected AlphaFold fixture request: ${JSON.stringify(body)}`);
          }
          return new Response(cif, {
            status: 200,
            headers: {
              'Content-Type': 'chemical/x-mmcif',
              'X-Structure-Format': 'mmcif',
              'X-External-Id': identity,
            },
          });
        };
      },
      { cif: AF_P39702_CIF, identity }
    );
    await page.evaluate(async (sourceId) => {
      const pages = window.__test!.getPageStore();
      await pages.initialize();
      const id = await pages.createPage('AlphaFold notebook settings regression');
      await pages.savePage(id, {
        type: 'doc',
        content: [
          {
            type: 'embed',
            attrs: {
              type: 'structure3d',
              refId: 'alphafold-settings',
              data: {
                id: 'alphafold-settings',
                source: 'alphafold',
                sourceId,
                providerIdentityKey: sourceId,
                accession: 'P39702',
                fragment: 'F1',
                version: 'V6',
                modelId: 'AF-P39702-F1-model_v6',
                label: 'P39702',
              },
            },
          },
        ],
      });
      window
        .__test!.getCanvasStore()
        .openWithSmartPlacement('page', id, 'AlphaFold notebook settings regression');
    }, identity);
    const embed = page.locator('[data-embed-type="3d"]');
    await expect(embed.locator('canvas').first()).toBeVisible({ timeout: 30_000 });
    await expect(
      embed.getByRole('button', { name: 'Advanced settings', exact: true })
    ).toBeVisible();
    const settings = await openStructureSettings(page, embed);
    for (const testId of ['structure-view-recipe-trigger', 'color-mode-select']) {
      const bounds = await settings.getByTestId(testId).evaluate((element) => ({
        control: element.getBoundingClientRect().toJSON(),
        host: element.closest('[role="dialog"]')!.getBoundingClientRect().toJSON(),
        viewport: { width: innerWidth, height: innerHeight },
      }));
      expect(bounds.control.right, JSON.stringify(bounds)).toBeLessThanOrEqual(
        bounds.host.right + 1
      );
      expect(bounds.control.left, JSON.stringify(bounds)).toBeGreaterThanOrEqual(
        bounds.host.left - 1
      );
      expect(bounds.host.right, JSON.stringify(bounds)).toBeLessThanOrEqual(bounds.viewport.width);
      expect(bounds.host.bottom, JSON.stringify(bounds)).toBeLessThanOrEqual(
        bounds.viewport.height
      );
      expect(bounds.host.left, JSON.stringify(bounds)).toBeGreaterThanOrEqual(0);
      expect(bounds.host.top, JSON.stringify(bounds)).toBeGreaterThanOrEqual(0);
    }
    const settingsImage = test.info().outputPath('alphafold-notebook-settings.png');
    await settings.screenshot({ path: settingsImage });
    await test.info().attach('AlphaFold notebook settings', {
      contentType: 'image/png',
      path: settingsImage,
    });
    const recipe = settings.getByTestId('structure-view-recipe-trigger');
    await recipe.click();
    const recipeMenu = page.getByTestId('structure-view-recipe-menu');
    await expect(recipeMenu).toBeVisible();
    await expect
      .poll(() => recipeMenu.evaluate((menu) => menu.contains(document.activeElement)))
      .toBe(true);
    await page.keyboard.press('Escape');
    await expect(recipeMenu).not.toBeVisible();
    await expect(settings).toBeVisible();
    await expect(recipe).toBeFocused();
    const color = settings.getByTestId('color-mode-select');
    await color.selectOption('chain');
    await expect(color).toHaveValue('chain');
    await color.selectOption('plddt');
    await expect(color).toHaveValue('plddt');
  });

  test('page embed amino-acid letters use fixed-anchor Shift ranges and platform toggles', async ({
    page,
  }) => {
    test.setTimeout(120_000);
    const structureId = 'e2e-1415-page-embed-shift';
    const pageId = await page.evaluate(
      async ({ structureAttrs }) => {
        if (!window.__test) throw new Error('renderer test bridge is unavailable');
        const pageStore = window.__test.getPageStore();
        await pageStore.initialize();
        const id = await pageStore.createPage('E2E-1415 page embed Shift regression');
        await pageStore.savePage(id, {
          type: 'doc',
          content: [
            {
              type: 'embed',
              attrs: {
                type: 'structure3d',
                refId: 'e2e-1415-structure-page-embed',
                data: structureAttrs,
              },
            },
          ],
        });
        window.__test
          .getCanvasStore()
          .openWithSmartPlacement('page', id, 'E2E-1415 page embed Shift regression');
        return id;
      },
      {
        structureId,
        structureAttrs: createFourChainStructureAttrs(structureId, PDB_3OAA_CHAINS_ABCD),
      }
    );
    expect(pageId).toBeTruthy();

    const embed = page.locator('[data-embed-type="3d"]');
    await expect(embed).toBeVisible({ timeout: 30_000 });
    await showStructureSequence(embed);
    await expect(embed.getByTestId('structure-chain-table')).toBeVisible({ timeout: 30_000 });

    const readSelection = () =>
      page.evaluate((id) => {
        if (!window.__test) throw new Error('renderer test bridge is unavailable');
        return window.__test.getStructureInteractionState(id);
      }, structureId);
    const residue57 = embed.getByTestId('residue-A-57');
    const residue86 = embed.getByTestId('residue-A-86');
    const residue102 = embed.getByTestId('residue-A-102');
    const residue195 = embed.getByTestId('residue-A-195');
    const residue205 = embed.getByTestId('residue-A-205');
    const residue210 = embed.getByTestId('residue-A-210');

    await residue57.click();
    await expect.poll(readSelection).toMatchObject({
      selectedCount: 1,
      selected: [{ position: 57 }],
    });
    await nativeShiftClick(page, residue102);
    await expect
      .poll(async () => {
        const state = await readSelection();
        return {
          selectedCount: state?.selectedCount,
          positions: state?.selected.map((residue) => residue.position),
          anchor: state?.selectionAnchor?.position,
        };
      })
      .toEqual({
        selectedCount: 46,
        positions: Array.from({ length: 46 }, (_, index) => 57 + index),
        anchor: 57,
      });
    await expect(embed.locator('[data-state="selected"][data-position]')).toHaveCount(46);

    await nativeShiftClick(page, residue86);
    await expect.poll(readSelection).toMatchObject({
      selectedCount: 30,
      selectionAnchor: { position: 57 },
    });

    await nativeShiftClick(page, residue102);
    await nativeAdditiveClick(page, residue195);
    await nativeShiftClick(page, residue210);
    await expect.poll(readSelection).toMatchObject({
      selectedCount: 62,
      selectionAnchor: { position: 195 },
    });
    await nativeShiftClick(page, residue205);
    await expect.poll(readSelection).toMatchObject({
      selectedCount: 57,
      selectionAnchor: { position: 195 },
    });

    await residue195.click();
    await expect.poll(readSelection).toMatchObject({
      selectedCount: 1,
      selected: [{ position: 195 }],
    });
    await expect(embed.locator('[data-state="selected"][data-position]')).toHaveCount(1);

    await exerciseNativeChainMultiRange(page, embed, readSelection);
  });

  test('standalone structure tab preserves disjoint Shift ranges for residues and chains', async ({
    page,
  }) => {
    test.setTimeout(120_000);
    const structureId = 'e2e-1415-standalone-multirange';
    const structureAttrs = createFourChainStructureAttrs(structureId, PDB_3OAA_CHAINS_ABCD);
    const opened = await page.evaluate(
      ({ structureAttrs, structureId }) => {
        if (!window.__test) throw new Error('renderer test bridge is unavailable');
        return window.__test
          .getCanvasStore()
          .openWithSmartPlacement(
            'structure',
            structureId,
            '3OAA A-D multi-range regression',
            structureAttrs
          );
      },
      { structureAttrs, structureId }
    );
    expect(opened).toBeTruthy();

    const panel = page.getByTestId('structure-3d-panel');
    await expect(panel).toHaveAttribute('data-render-state', 'loaded', { timeout: 30_000 });
    const readSelection = () =>
      page.evaluate((id) => {
        if (!window.__test) throw new Error('renderer test bridge is unavailable');
        return window.__test.getStructureInteractionState(id);
      }, structureId);

    await panel.getByTestId('residue-A-57').click();
    await expect.poll(readSelection).toMatchObject({
      selectedCount: 1,
      selected: [{ position: 57 }],
    });
    await nativeShiftClick(page, panel.getByTestId('residue-A-102'));
    await expect
      .poll(async () => {
        const state = await readSelection();
        return {
          selectedCount: state?.selectedCount,
          positions: state?.selected.map((residue) => residue.position),
          anchor: state?.selectionAnchor?.position,
        };
      })
      .toEqual({
        selectedCount: 46,
        positions: Array.from({ length: 46 }, (_, index) => 57 + index),
        anchor: 57,
      });
    await expect(panel.locator('[data-state="selected"][data-position]')).toHaveCount(46);

    await nativeAdditiveClick(page, panel.getByTestId('residue-A-195'));
    await nativeShiftClick(page, panel.getByTestId('residue-A-210'));
    await expect.poll(readSelection).toMatchObject({
      selectedCount: 62,
      selectionAnchor: { position: 195 },
    });
    await nativeShiftClick(page, panel.getByTestId('residue-A-205'));
    await expect.poll(readSelection).toMatchObject({
      selectedCount: 57,
      selectionAnchor: { position: 195 },
    });

    await panel.getByTestId('residue-A-195').click();
    await expect.poll(readSelection).toMatchObject({
      selectedCount: 1,
      selected: [{ position: 195 }],
    });
    await expect(panel.locator('[data-state="selected"][data-position]')).toHaveCount(1);

    await exerciseNativeChainMultiRange(page, panel, readSelection);
  });

  test('right-click seeds native coordinates; chat tool paints exact disjoint residues and clears once', async ({
    page,
  }) => {
    test.skip(
      true,
      'known issue: macOS Mol* lane fails on dev — E2E-4620. The structure panel header never becomes clickable.'
    );
    test.setTimeout(120_000);

    const opened = await page.evaluate(
      async ({ data }) => {
        return (window as unknown as DesktopTestWindow).__test.openStructureDataForTest(
          data,
          'RCSB 3OAA chain A'
        );
      },
      { data: PDB_3OAA_CHAIN_A }
    );
    expect(opened).toMatchObject({ ok: true, viewerId: expect.stringMatching(/^data:/) });
    const viewerId = (opened as { viewerId: string }).viewerId;

    const viewer = page.locator(`.molstar-viewer-container[data-structure-key="${viewerId}"]`);
    await expect(viewer).toBeVisible({ timeout: 30_000 });
    await expect
      .poll(
        () =>
          page.evaluate(
            (id) =>
              (
                window as unknown as DesktopTestWindow
              ).__test.getActiveMolstarSelectedResiduesForTest(id),
            viewerId
          ),
        { timeout: 30_000 }
      )
      .toMatchObject({ ok: true });

    await showStructureSequence(page.getByTestId('structure-3d-panel'));
    const chainAResidues = page.locator(
      '[data-testid="chain-track-A"] [data-testid^="residue-A-"][data-position]'
    );
    await expect.poll(() => chainAResidues.count(), { timeout: 30_000 }).toBeGreaterThan(100);
    const chainAResidueCount = await chainAResidues.count();
    const chainASelection = page.getByTestId('chain-selection-toggle-A');
    await expect(chainASelection).toHaveAttribute('data-selection-state', 'none');

    await page.getByTestId('residue-A-57').click();
    await chainASelection.click();
    await expect
      .poll(
        () =>
          page.evaluate(
            (id) =>
              (window as unknown as DesktopTestWindow).__test.getStructureInteractionState(id),
            viewerId
          ),
        { timeout: 10_000 }
      )
      .toMatchObject({ selectedCount: chainAResidueCount });
    await expect(page.locator('[data-state="selected"][data-position]')).toHaveCount(
      chainAResidueCount
    );
    await expect(chainASelection).toHaveAttribute('data-selection-state', 'all');

    await nativeAdditiveClick(page, chainASelection);
    await expect
      .poll(
        () =>
          page.evaluate(
            (id) =>
              (window as unknown as DesktopTestWindow).__test.getStructureInteractionState(id),
            viewerId
          ),
        { timeout: 10_000 }
      )
      .toMatchObject({ selectedCount: 0, selected: [] });
    await expect(page.locator('[data-state="selected"][data-position]')).toHaveCount(0);
    await expect(chainASelection).toHaveAttribute('data-selection-state', 'none');

    await chainASelection.click();
    await expect
      .poll(
        () =>
          page.evaluate(
            (id) =>
              (window as unknown as DesktopTestWindow).__test.getStructureInteractionState(id),
            viewerId
          ),
        { timeout: 10_000 }
      )
      .toMatchObject({ selectedCount: chainAResidueCount });
    await expect(page.locator('[data-state="selected"][data-position]')).toHaveCount(
      chainAResidueCount
    );
    await expect(chainASelection).toHaveAttribute('data-selection-state', 'all');
    await page.evaluate(
      (id) => (window as unknown as DesktopTestWindow).__test.clearStructureSelectionForTest(id),
      viewerId
    );

    await page.getByTestId('residue-A-57').click();
    await nativeAdditiveClick(page, page.getByTestId('residue-A-102'));
    await nativeAdditiveClick(page, page.getByTestId('residue-A-195'));
    await expect
      .poll(
        () =>
          page.evaluate(
            (id) =>
              (window as unknown as DesktopTestWindow).__test.getStructureInteractionState(id),
            viewerId
          ),
        { timeout: 10_000 }
      )
      .toMatchObject({ selectedCount: 3 });
    await expect(page.locator('[data-state="selected"][data-position]')).toHaveCount(3);

    const menu = page.getByTestId('structure-context-menu');

    await page.getByTestId('residue-A-58').click({ button: 'right' });
    await expect(menu).toBeVisible({ timeout: 10_000 });
    await expect(
      menu.getByRole('menuitem', { name: 'Ask AI about 3 selected residues' })
    ).toBeEnabled();
    await expect
      .poll(
        () =>
          page.evaluate(
            (id) =>
              (window as unknown as DesktopTestWindow).__test.getStructureInteractionState(id),
            viewerId
          ),
        { timeout: 10_000 }
      )
      .toMatchObject({ selectedCount: 3 });
    await page.keyboard.press('Escape');

    await page.getByTestId('structure-3d-panel-header').click({ button: 'right' });
    await expect(menu).toBeVisible({ timeout: 10_000 });
    await expect(
      menu.getByRole('menuitem', { name: 'Ask AI about 3 selected residues' })
    ).toBeEnabled();
    await page.keyboard.press('Escape');

    const canvas = viewer.locator('canvas').first();
    await expect(canvas).toBeVisible({ timeout: 20_000 });
    await page.evaluate(() => {
      delete (window as unknown as DesktopTestWindow).__WAYPOINT_MOLSTAR_INTERACTION_CLICK__;
    });
    const cameraBeforeDrag = await page.evaluate(
      (id) =>
        (window as unknown as DesktopTestWindow).__test.getActiveStructureCameraSnapshotForTest(id),
      viewerId
    );
    expect(cameraBeforeDrag).toMatchObject({ ok: true });

    const canvasBox = await canvas.boundingBox();
    if (!canvasBox) throw new Error('MolStar canvas did not expose a drag bounding box');
    const dragStart = {
      x: canvasBox.x + canvasBox.width * 0.55,
      y: canvasBox.y + canvasBox.height * 0.55,
    };
    await page.mouse.move(dragStart.x, dragStart.y);
    await page.mouse.down({ button: 'right' });
    await page.mouse.move(dragStart.x + 90, dragStart.y + 45, { steps: 8 });
    await page.mouse.up({ button: 'right' });
    await expect(menu).toHaveCount(0);
    await expect
      .poll(
        async () =>
          JSON.stringify(
            await page.evaluate(
              (id) =>
                (
                  window as unknown as DesktopTestWindow
                ).__test.getActiveStructureCameraSnapshotForTest(id),
              viewerId
            )
          ),
        { timeout: 10_000 }
      )
      .not.toBe(JSON.stringify(cameraBeforeDrag));
    await expect
      .poll(
        () =>
          page.evaluate(
            (id) =>
              (window as unknown as DesktopTestWindow).__test.getStructureInteractionState(id),
            viewerId
          ),
        { timeout: 10_000 }
      )
      .toMatchObject({ selectedCount: 3 });

    const cameraBeforeRightClick = await page.evaluate(
      (id) =>
        (window as unknown as DesktopTestWindow).__test.getActiveStructureCameraSnapshotForTest(id),
      viewerId
    );
    await canvas.click({ button: 'right', force: true });
    await expect(menu).toBeVisible({ timeout: 10_000 });
    await expect
      .poll(
        () =>
          page.evaluate(
            () =>
              (window as unknown as DesktopTestWindow).__WAYPOINT_MOLSTAR_INTERACTION_CLICK__
                ?.last ?? null
          ),
        { timeout: 10_000 }
      )
      .toMatchObject({ stage: 'non-primary-click-ignored', button: 2 });
    const cameraAfterRightClick = await page.evaluate(
      (id) =>
        (window as unknown as DesktopTestWindow).__test.getActiveStructureCameraSnapshotForTest(id),
      viewerId
    );
    expect(cameraAfterRightClick).toEqual(cameraBeforeRightClick);
    const askButton = menu.getByRole('menuitem', { name: 'Ask AI about 3 selected residues' });
    await expect(askButton).toBeEnabled();
    await askButton.click();

    const picker = page.getByTestId('ask-ai-picker');
    await expect(picker).toBeVisible({ timeout: 10_000 });
    await page.keyboard.press('Enter');
    await expect(picker).toBeHidden({ timeout: 10_000 });

    const inline = page.getByTestId('ask-ai-inline-chat');
    await expect(inline).toBeVisible({ timeout: 10_000 });
    const chip = inline.locator('[data-testid^="ref-chip-"]').first();
    await expect(chip).toBeVisible();
    await expect(page.getByTestId('user-message')).toHaveCount(0);
    await expect(page.getByTestId('assistant-message')).toHaveCount(0);

    const refId = ((await chip.getAttribute('data-testid')) ?? '').replace(/^ref-chip-/, '');
    const { reference, resolvedDocument } = await page.evaluate(async (id) => {
      const api = (window as unknown as DesktopTestWindow).__test;
      return {
        reference: await api.getEntityReferenceForTest(id),
        resolvedDocument: await api.resolveMolecularDocumentResultForTest(id),
      };
    }, refId);
    const descriptor = JSON.parse((reference as { data: string }).data);
    const documentReference = molecularDocumentReferenceSchema.parse(
      descriptor.molecularDocumentReference
    );
    expect(reference).toMatchObject({
      entity_type: 'molecular-document',
      locator: molecularDocumentReferenceLocator(documentReference),
      workspace_scope: documentReference.projectId,
    });
    expect(documentReference.viewId).toEqual(expect.any(String));
    expect(resolvedDocument.documentReference).toEqual(documentReference);
    expect(resolvedDocument.saved.document.id).toBe(documentReference.documentId);
    expect(resolvedDocument.snapshot.title).toBe('RCSB 3OAA chain A');
    const savedHighlightGroupId = JSON.parse(
      (reference as { deep_link_params: string }).deep_link_params
    ).highlightGroups[0].id;
    expect(savedHighlightGroupId).toEqual(expect.any(String));
    expect(descriptor).toMatchObject({
      kind: 'structure',
      coordinateSystem: 'auth_seq_id-1-indexed-inclusive',
      measured: {
        structureRef: viewerId,
        residueCount: 3,
        regionCount: 3,
        disjoint: true,
        selections: [
          {
            chain: 'A',
            regions: [
              { start: 57, end: 57 },
              { start: 102, end: 102 },
              { start: 195, end: 195 },
            ],
          },
        ],
        residueIdentities: [
          { chain: 'A', authSeqId: 57, labelCompId: 'GLY', oneLetterCode: 'G' },
          { chain: 'A', authSeqId: 102, labelCompId: 'GLY', oneLetterCode: 'G' },
          { chain: 'A', authSeqId: 195, labelCompId: 'TYR', oneLetterCode: 'Y' },
        ],
        residues: [
          {
            chain: 'A',
            authSeqId: 57,
            labelCompId: 'GLY',
            oneLetterCode: 'G',
            identityStatus: 'known',
          },
          {
            chain: 'A',
            authSeqId: 102,
            labelCompId: 'GLY',
            oneLetterCode: 'G',
            identityStatus: 'known',
          },
          {
            chain: 'A',
            authSeqId: 195,
            labelCompId: 'TYR',
            oneLetterCode: 'Y',
            identityStatus: 'known',
          },
        ],
        residueOmittedCount: 0,
        residueIdentityKnownCount: 3,
        residueIdentityUnknownCount: 0,
        residueIdentityOmittedCount: 0,
      },
    });
    expect(descriptor.measured.selections[0].regions).not.toContainEqual({ start: 57, end: 195 });

    await page.evaluate(
      (id) => (window as unknown as DesktopTestWindow).__test.clearStructureSelectionForTest(id),
      viewerId
    );

    await page.getByTestId('structure-3d-panel-header').click({ button: 'right' });
    await expect(menu).toBeVisible({ timeout: 10_000 });
    await expect(menu.getByRole('menuitem', { name: 'Select residues to ask AI' })).toBeDisabled();
    await expect
      .poll(
        () =>
          page.evaluate(
            (id) =>
              (window as unknown as DesktopTestWindow).__test.getStructureInteractionState(id),
            viewerId
          ),
        { timeout: 10_000 }
      )
      .toMatchObject({ selectedCount: 0 });
    await page.getByTestId('structure-3d-panel-header').click();
    await expect(menu).toBeHidden();
    await expect(inline).toBeVisible();

    const cameraBeforeListRightClick = await page.evaluate(
      (id) =>
        (window as unknown as DesktopTestWindow).__test.getActiveStructureCameraSnapshotForTest(id),
      viewerId
    );
    await page.getByTestId('residue-A-58').click({ button: 'right' });
    await expect(menu).toBeVisible({ timeout: 10_000 });
    await expect(
      menu.getByRole('menuitem', { name: 'Ask AI about selected residue A:ASN 58' })
    ).toBeEnabled();
    await expect
      .poll(
        () =>
          page.evaluate(
            (id) =>
              (window as unknown as DesktopTestWindow).__test.getStructureInteractionState(id),
            viewerId
          ),
        { timeout: 10_000 }
      )
      .toMatchObject({
        selectedCount: 1,
        selected: [{ chain: 'A', position: 58, labelCompId: 'ASN' }],
      });
    expect(
      await page.evaluate(
        (id) =>
          (window as unknown as DesktopTestWindow).__test.getActiveStructureCameraSnapshotForTest(
            id
          ),
        viewerId
      )
    ).toEqual(cameraBeforeListRightClick);
    await page.getByTestId('structure-3d-panel-header').click();
    await expect(menu).toBeHidden();
    await expect(inline).toBeVisible();
    await page.evaluate(
      (id) => (window as unknown as DesktopTestWindow).__test.clearStructureSelectionForTest(id),
      viewerId
    );

    const callerResponse = await page.evaluate(async () => {
      const baseUrl = await window.electronAPI.config.getApiUrl();
      const response = await fetch(`${baseUrl}/mcp/caller`, { cache: 'no-store' });
      if (!response.ok)
        throw new Error(`Current agent authority returned HTTP ${response.status}.`);
      return response.json();
    });
    expect(parseAgentCallerResponse(callerResponse).agentIdentityId).toEqual(expect.any(String));

    await setupCapturingToolLLM(page, [
      createToolCallSSE(
        [{ name: 'mol_set_representation', input: { viewerId, representation: 'surface' } }],
        'Selecting the surface view.'
      ),
      createToolCallSSE(
        [{ name: 'mol_set_color', input: { viewerId, colorMode: 'plddt' } }],
        'Applying pLDDT coloring to the selected surface recipe.'
      ),
      createToolCallSSE(
        [
          {
            name: 'mol_set_representation',
            input: { viewerId, representation: 'surface' },
          },
        ],
        'Selecting the surface recipe before highlighting residues.'
      ),
      createToolCallSSE(
        [{ name: 'mol_set_color', input: { viewerId, colorMode: 'plddt' } }],
        'Applying pLDDT coloring to the selected surface recipe.'
      ),
      createToolCallSSE(
        [
          {
            name: 'highlight_residues',
            input: {
              structureRef: viewerId,
              chain: 'A',
              regions: [
                { start: 57, end: 57 },
                { start: 102, end: 102 },
                { start: 195, end: 195 },
              ],
              label: 'Selected residues',
            },
          },
        ],
        'Highlighting the exact residues after the surface and colors are ready.'
      ),

      createToolCallSSE(
        [
          { name: 'mol_get_state', input: { viewerId } },
          {
            name: 'create_reference',
            input: {
              entityType: 'structure',
              displayLabel: (reference as { display_label: string }).display_label,
              selection: {
                kind: 'existing_reference',
                referenceId: refId,
              },
            },
          },
        ],
        'Checking the resulting live state and saving the exact selection.'
      ),
    ]);
    await sendWhenReady(
      page,
      'Show me these three residues in the 3D structure as a surface colored by pLDDT.'
    );
    await expect
      .poll(
        async () =>
          (await getCapturedToolRequests(page)).filter(
            (body) => !body.includes(CONVERSATION_TITLE_REQUEST_MARKER)
          ).length,
        { timeout: 30_000 }
      )
      .toBeGreaterThanOrEqual(4);
    const toolRequests = await getCapturedToolRequests(page);
    const toolResults = toolRequests.flatMap((request) => {
      const body = JSON.parse(request) as {
        messages?: Array<{
          role?: string;
          content?: Array<{ type?: string; content?: string }>;
        }>;
      };
      return (body.messages ?? []).flatMap((message) =>
        (message.content ?? [])
          .filter((block) => block.type === 'tool_result' && block.content)
          .map((block) => JSON.parse(block.content ?? '{}') as Record<string, unknown>)
      );
    });
    expect(toolResults.find((result) => result.highlighted === true)).toMatchObject({
      ok: true,
      highlighted: true,
      residueCount: 3,
      selections: [
        {
          chain: 'A',
          regions: [
            { start: 57, end: 57 },
            { start: 102, end: 102 },
            { start: 195, end: 195 },
          ],
        },
      ],
    });
    expect(toolResults).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ ok: true, viewerId, representation: 'surface' }),
        expect.objectContaining({ ok: true, viewerId, colorMode: 'plddt' }),
      ])
    );

    const readCompletedToolOutput = (toolName: string) =>
      page.evaluate((name) => {
        const chat = (window as unknown as DesktopTestWindow).__chatStore.getState();
        const state = chat._convStates.get(chat.askAiInlineChat?.conversationId);
        const message = state?.messages.findLast(
          (item: { role: string; toolName?: string; content: string }) =>
            item.role === 'tool' && item.toolName === name
        );
        return message ? JSON.parse(message.content).output : null;
      }, toolName);
    await expect
      .poll(() => readCompletedToolOutput('create_reference'))
      .toMatchObject({ referenceId: refId, reused: true });
    await expect(page.getByTestId('confirm-dialog')).toHaveCount(0);
    await expect
      .poll(() => readCompletedToolOutput('mol_get_state'))
      .toMatchObject({
        ok: true,
        structures: [
          expect.objectContaining({ viewerId, representation: 'surface', colorMode: 'plddt' }),
        ],
      });

    const createReferenceResult = inline.locator(
      '[data-testid="tool-result"][data-tool-name="create_reference"][data-tool-status="completed"]'
    );
    const aiSelectionObject = createReferenceResult.locator(
      'xpath=ancestor::*[starts-with(@data-testid, "ref-object-")]'
    );
    await expect(aiSelectionObject).toBeVisible({ timeout: 20_000 });
    await expect(aiSelectionObject).toContainText(
      (reference as { display_label: string }).display_label
    );
    await aiSelectionObject.getByRole('button', { name: 'Show selected residues' }).click();
    await expect(aiSelectionObject.locator('[data-testid^="ref-residue-"]')).toHaveCount(3);
    await expect(aiSelectionObject).toContainText('GLY');
    await expect(aiSelectionObject).toContainText('TYR');
    await expect(aiSelectionObject).not.toContainText('57–195');
    await aiSelectionObject
      .getByRole('button', {
        name: `Open ${(reference as { display_label: string }).display_label} in 3D`,
        exact: true,
      })
      .click();
    await expect
      .poll(
        () =>
          page.evaluate(async (id) => {
            const attrs = await (
              window as unknown as DesktopTestWindow
            ).__test.getStructureAttrsForTest(id);
            return attrs?.highlightGroups ?? [];
          }, viewerId),
        { timeout: 20_000 }
      )
      .toMatchObject([
        {
          id: savedHighlightGroupId,
          selections: [
            {
              chain: 'A',
              ranges: [
                [57, 57],
                [102, 102],
                [195, 195],
              ],
            },
          ],
        },
      ]);

    await expect
      .poll(
        async () => {
          const readback = await page.evaluate(
            (id) =>
              (
                window as unknown as DesktopTestWindow
              ).__test.getActiveMolstarSelectedResiduesForTest(id),
            viewerId
          );
          if (!readback?.ok) return [];
          return readback.residues
            .filter((residue: { chain: string }) => residue.chain === 'A')
            .map((residue: { position: number }) => residue.position)
            .sort((left: number, right: number) => left - right);
        },
        { timeout: 20_000 }
      )
      .toEqual([57, 102, 195]);

    await page.evaluate(
      (id) =>
        (window as unknown as DesktopTestWindow).__test.selectStructureResidue(id, {
          chain: 'A',
          baseChain: 'A',
          labelAsymId: 'A',
          authAsymId: 'A',
          position: 58,
        }),
      viewerId
    );
    await expect
      .poll(
        () =>
          page.evaluate(
            (id) => (window as unknown as DesktopTestWindow).__test.getStructureAttrsForTest(id),
            viewerId
          ),
        { timeout: 10_000 }
      )
      .toMatchObject({ highlightGroups: [] });

    await aiSelectionObject.getByTestId(/^ref-chip-/).click();
    await expect
      .poll(
        async () => {
          const readback = await page.evaluate(
            (id) =>
              (
                window as unknown as DesktopTestWindow
              ).__test.getActiveMolstarSelectedResiduesForTest(id),
            viewerId
          );
          if (!readback?.ok) return [];
          return readback.residues
            .filter((residue: { chain: string }) => residue.chain === 'A')
            .map((residue: { position: number }) => residue.position)
            .sort((left: number, right: number) => left - right);
        },
        { timeout: 20_000 }
      )
      .toEqual([57, 102, 195]);

    await page.evaluate(
      (id) => (window as unknown as DesktopTestWindow).__test.clearStructureSelectionForTest(id),
      viewerId
    );
    await page.evaluate(
      (id) =>
        (window as unknown as DesktopTestWindow).__test.selectStructureResidue(id, {
          chain: 'A',
          baseChain: 'A',
          labelAsymId: 'A',
          authAsymId: 'A',
          position: 601,
          compId: 'MG',
          labelCompId: 'MG',
        }),
      viewerId
    );
    await expect
      .poll(
        () =>
          page.evaluate(
            (id) =>
              (window as unknown as DesktopTestWindow).__test.getStructureInteractionState(id),
            viewerId
          ),
        { timeout: 10_000 }
      )
      .toMatchObject({ selected: [{ position: 601, compId: 'MG' }] });

    const userMessageCount = await page.getByTestId('user-message').count();
    const assistantMessageCount = await page.getByTestId('assistant-message').count();
    await canvas.click({ button: 'right', force: true });
    await expect(menu).toBeVisible({ timeout: 10_000 });
    const askLigandButton = menu.getByRole('menuitem', {
      name: 'Ask AI about selected residue A:MG 601',
    });
    await expect(askLigandButton).toBeEnabled();
    await askLigandButton.click();
    await expect(picker).toBeVisible({ timeout: 10_000 });
    await expect(page.getByTestId('user-message')).toHaveCount(userMessageCount);
    await expect(page.getByTestId('assistant-message')).toHaveCount(assistantMessageCount);

    const ligandAsk = await page.evaluate(() => {
      const pending = (window as unknown as DesktopTestWindow).__chatStore.getState()
        .pendingAskAiPicker;
      return {
        descriptor: JSON.parse(pending?.reference?.data ?? '{}'),
        deepLink: JSON.parse(pending?.reference?.deep_link_params ?? '{}'),
      };
    });
    expect(ligandAsk).toMatchObject({
      descriptor: {
        kind: 'structure',
        measured: {
          residueCount: 1,
          selections: [
            {
              chain: 'A',
              compId: 'MG',
              regions: [{ start: 601, end: 601 }],
            },
          ],
          residueIdentities: [{ chain: 'A', authSeqId: 601, labelCompId: 'MG' }],
          residueIdentityKnownCount: 1,
          residueIdentityUnknownCount: 0,
        },
      },
      deepLink: {
        highlightGroups: [
          {
            selections: [
              {
                chain: 'A',
                compId: 'MG',
                ranges: [[601, 601]],
              },
            ],
          },
        ],
      },
    });
  });

  test('completed CLI create_reference results persist as expandable objects and reopen opposite the chat pane', async ({
    page,
  }) => {
    test.setTimeout(120_000);

    const opened = await page.evaluate(
      async ({ data }) => {
        if (!window.__test) throw new Error('renderer test bridge is unavailable');
        return window.__test.openStructureDataForTest(data, 'RCSB 3OAA CLI object regression');
      },
      { data: PDB_3OAA_CHAIN_A }
    );
    expect(opened).toMatchObject({ ok: true, viewerId: expect.stringMatching(/^data:/) });
    const viewerId = (opened as { viewerId: string }).viewerId;

    const viewer = page.getByTestId('structure-3d-panel').filter({ visible: true });
    await expect(viewer).toHaveAttribute('data-structure-id', viewerId);
    await expect(viewer).toHaveAttribute('data-render-state', 'loaded');

    const seeded = await page.evaluate(async (structureRef) => {
      if (!window.__test) throw new Error('renderer test bridge is unavailable');
      const testWindow = window as unknown as DesktopTestWindow;
      const reference = await testWindow.__test.createEntityReferenceForTest({
        entityType: 'structure',
        displayLabel: 'CLI exact 3OAA residue selection',

        locator: `entity://structure/${structureRef}`,
        deepLinkParams: {
          highlightGroups: [
            {
              id: 'agent-reference-selection',
              label: 'CLI exact 3OAA residue selection',
              selections: [
                {
                  chain: 'A',
                  baseChain: 'A',
                  labelAsymId: 'A',
                  authAsymId: 'A',
                  entityId: '1',
                  operator: '1_555',
                  ranges: [
                    [57, 57],
                    [102, 102],
                    [195, 195],
                  ],
                },
              ],
            },
          ],
        },
        data: {
          schemaVersion: 2,
          kind: 'structure',
          label: 'CLI exact 3OAA residue selection',
          locator: { structureRef },
          measured: {
            structureRef,
            residueCount: 3,
            regionCount: 3,
            disjoint: true,
            residues: [
              {
                chain: 'A',
                authSeqId: 57,
                labelCompId: 'GLY',
                oneLetterCode: 'G',
                identityStatus: 'known',
              },
              {
                chain: 'A',
                authSeqId: 102,
                labelCompId: 'GLY',
                oneLetterCode: 'G',
                identityStatus: 'known',
              },
              {
                chain: 'A',
                authSeqId: 195,
                labelCompId: 'TYR',
                oneLetterCode: 'Y',
                identityStatus: 'known',
              },
            ],
            residueOmittedCount: 0,
          },
          bases: 'not_included',
          fetch: { tools: ['mol_get_state'] },
        },
        source: 'ai',
      });
      const toolInput = {
        entityType: 'structure',
        displayLabel: reference.display_label,
        selection: {
          kind: 'existing_reference',
          referenceId: reference.id,
        },
      };
      const listeners = new Set<(payload: unknown) => void>();
      const emit = (sessionId: string, event: Record<string, unknown>) => {
        for (const listener of listeners) {
          listener({
            sessionId,
            provider: 'claude-agent-sdk',
            type: 'trace',
            event,
          });
        }
      };
      (window as unknown as DesktopTestWindow).__waypointTestAgentSession = {
        onEvent(callback: (payload: unknown) => void) {
          listeners.add(callback);
          return () => listeners.delete(callback);
        },
        async start(request: { sessionId: string }) {
          const base = {
            transport: 'claude-agent-sdk',
            receivedAt: '2026-07-14T22:03:51.899Z',
            versions: { sdkVersion: 'test', cliVersion: 'test' },
          };
          emit(request.sessionId, {
            ...base,
            sequence: 0,
            providerEventType: 'assistant',
            raw: { type: 'assistant' },
            display: {
              kind: 'tool',
              title: 'Using tool',
              status: 'requested',
              text: 'mcp__dnaforge__create_reference',
            },
            toolCalls: [
              {
                id: 'toolu-cli-ref-1',
                name: 'create_reference',
                mcpServer: 'dnaforge',
                status: 'requested',
                input: toolInput,
              },
            ],
          });
          emit(request.sessionId, {
            ...base,
            sequence: 1,
            providerEventType: 'user',
            raw: { type: 'user' },
            display: {
              kind: 'tool',
              title: 'Used DNAForge tool',
              status: 'completed',
              text: 'create_reference',
            },
            toolCalls: [
              {
                id: 'toolu-cli-ref-1',
                name: 'create_reference',
                mcpServer: 'dnaforge',
                status: 'completed',
                output: {
                  ok: true,
                  toolName: 'create_reference',
                  status: 'completed',
                  result: {
                    ok: true,
                    result: { referenceId: reference.id, reused: true },
                  },
                },
              },
            ],
          });
          emit(request.sessionId, {
            ...base,
            sequence: 2,
            providerEventType: 'assistant',
            raw: {
              type: 'assistant',
              item: { text: 'Created the exact clickable selection object.' },
            },
            display: {
              kind: 'assistant_text',
              title: 'Assistant',
              text: 'Created the exact clickable selection object.',
              visibility: 'diagnostic',
            },
          });
          return {
            sessionId: request.sessionId,
            provider: 'claude-agent-sdk',
            authorityProfileId: 'claude-agent-sdk:native-workspace-write',
            ok: true,
            text: 'Created the exact clickable selection object.',
            durationMs: 1,
            stopState: 'completed',
          };
        },
        async cancel() {
          return { ok: true, cancelled: true };
        },
      };
      const agentDetection = {
        codex: {
          cli: 'missing' as const,
          path: null,
          auth: 'unauthenticated' as const,
          defaultModel: null,
          authMode: null,
          authFilePresent: false,
        },
        claudeCode: {
          cli: 'installed' as const,
          path: '/usr/local/bin/claude',
          auth: 'authenticated' as const,
          defaultModel: null,
          keychainEntryPresent: true,
          credentialsFilePresent: null,
        },
      };
      testWindow.__aiSettingsStore.setState({
        assistantRoute: {
          kind: 'cli',
          transport: 'claude-agent-sdk',
          permissionMode: 'native-cli',
        },
        agentTransport: 'claude-agent-sdk',
        isConfigured: true,
        agentDetection,

        refreshAgentDetection: async () => {
          testWindow.__aiSettingsStore.setState({ agentDetection });
          return agentDetection;
        },
      });
      const conversationId = crypto.randomUUID();
      const canvas = testWindow.__canvasStore.getState();
      canvas.retargetChatTabOpposite(
        canvas.findTab('structure', structureRef)?.panelId,
        conversationId
      );
      return { referenceId: reference.id, conversationId, toolInput };
    }, viewerId);

    await expect(page.getByTestId('ai-input')).toBeVisible({ timeout: 10_000 });
    await sendWhenReady(page, 'Return a clickable selection object for the exact residues.');

    const completedObject = page
      .locator('[data-testid^="ref-object-"]')
      .filter({ hasText: 'CLI exact 3OAA residue selection' });
    await expect(completedObject).toBeVisible({ timeout: 20_000 });
    const completedMarker = completedObject.locator(
      '[data-testid="tool-result"][data-tool-name="create_reference"]'
    );
    await expect(completedMarker).toHaveAttribute('data-tool-status', 'completed');
    expect(JSON.parse((await completedMarker.getAttribute('data-tool-input')) ?? '{}')).toEqual(
      seeded.toolInput
    );

    await completedObject.getByRole('button', { name: 'Show selected residues' }).click();
    const rows = completedObject.locator('[role="listitem"]');
    await expect(rows).toHaveCount(3);
    await expect(rows.nth(0)).toContainText('G');
    await expect(rows.nth(0)).toContainText('GLY');
    await expect(rows.nth(0)).toContainText('Chain A · 57');
    await expect(rows.nth(1)).toContainText('Chain A · 102');
    await expect(rows.nth(2)).toContainText('Y');
    await expect(rows.nth(2)).toContainText('TYR');
    await expect(rows.nth(2)).toContainText('Chain A · 195');

    const before = await page.evaluate(() => window.__test?.getCanvasState());
    const beforeChatPanel = before?.panels.find((panel) =>
      panel.tabs.some((tab) => tab.type === 'chat' && tab.entityId === seeded.conversationId)
    );
    const beforeStructurePanel = before?.panels.find((panel) =>
      panel.tabs.some((tab) => tab.type === 'structure' && tab.entityId === viewerId)
    );
    expect(before?.panels).toHaveLength(2);
    expect(beforeChatPanel?.id).toBeTruthy();
    expect(beforeStructurePanel?.id).toBeTruthy();
    expect(beforeStructurePanel?.id).not.toBe(beforeChatPanel?.id);
    await completedObject.getByTestId(`ref-chip-${seeded.referenceId}`).click();
    await expect
      .poll(() => page.evaluate(() => window.__test?.getCanvasState().panels.length))
      .toBe(2);
    const after = await page.evaluate(() => window.__test?.getCanvasState());
    const chatPanel = after?.panels.find((panel) =>
      panel.tabs.some((tab) => tab.type === 'chat' && tab.entityId === seeded.conversationId)
    );
    const structurePanel = after?.panels.find((panel) =>
      panel.tabs.some((tab) => tab.type === 'structure' && tab.entityId === viewerId)
    );
    expect(chatPanel?.id).toBeTruthy();
    expect(structurePanel?.id).toBeTruthy();
    expect(structurePanel?.id).not.toBe(chatPanel?.id);
    await expect
      .poll(
        () =>
          page.evaluate(async (id) => {
            if (!window.__test) throw new Error('renderer test bridge is unavailable');
            const attrs = await window.__test.getStructureAttrsForTest(id);
            return attrs?.highlightGroups ?? [];
          }, viewerId),
        { timeout: 20_000 }
      )
      .toMatchObject([
        {
          id: 'agent-reference-selection',
          selections: [
            {
              chain: 'A',
              ranges: [
                [57, 57],
                [102, 102],
                [195, 195],
              ],
            },
          ],
        },
      ]);
  });
});

test('clone substitution opens the mapped reference residue in real MolStar', async ({ page }) => {
  test.skip(
    true,
    'known issue: macOS Mol* lane fails on dev — E2E-4622. The clone substitution shows the structure display error.'
  );
  test.setTimeout(120_000);
  test.skip(shouldSkipMolstarLiveWebglOnThisRunner(), MOLSTAR_LIVE_WEBGL_LINUX_CI_SKIP_REASON);
  await verifyAlignmentProteinContext(page);
});
