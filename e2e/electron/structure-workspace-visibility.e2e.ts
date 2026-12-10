// @electron-lane linux
import { createHash } from 'node:crypto';
import {
  copyFileSync,
  existsSync,
  lstatSync,
  readdirSync,
  readFileSync,
  realpathSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { test as base, expect, fileTreeItemByName } from './electron-fixtures';
import { createTestWorkspace, type TestWorkspace } from './fixtures/git-workspace';
import {
  readActiveStructureCameraSnapshot,
  withPlatformCommandKey as withSelectionModifier,
} from './cross-surface-residue/bridge';
import {
  expectScientificMolstarDraw,
  expectScientificMolstarDraw as requireNativeDraw,
} from './helpers/expect-scientific-molstar-draw';
import { molecularReadback } from './helpers/molecular-readback-options';
import { declareStandaloneCoordinateFiles } from './helpers/standalone-coordinate-fixture';
import { workspaceFileTreeReadinessEntry } from './helpers/workspace-file-tree-readiness';
import { prepareAgentWorkspace } from './helpers/agent-caller-ready';
import { callStdioTool, callStdioToolExpectingRejection } from './helpers/accepted-assembly-mcp';
import { createMcpTestClient, useStdioClient } from './helpers/mcp-client-lifecycle';
import { createElectronMcpStdioTransport } from './helpers/mcp-stdio-launch';
import {
  getCurrentMolecularSnapshot,
  parseMolecularDocument,
  serializeMolecularDocument,
} from '../../apps/desktop/src/shared/molecular-document';

import { buildDefaultMolecularDocument } from '../../apps/desktop/src/shared/default-molecular-view';

const coordinateFixtures = {
  '1D3Z.cif': join(__dirname, '../../test-fixtures/molecular-data/1D3Z.cif'),
  '1FS0.pdb': join(__dirname, '../../test-fixtures/structure-complexes/rcsb/1FS0.pdb'),
} as const;

function openableMolecularRow(documentPath: string) {
  const row = `[data-testid="file-tree-item"][data-entry-path=${JSON.stringify(documentPath)}]`;
  return `${row}:is(:not([data-document-availability]), [data-document-availability="ready"])`;
}

function resolveFixtureCoordinate(
  workspaceRoot: string,
  sourceName: keyof typeof coordinateFixtures
) {
  const expectedDigest = createHash('sha256')
    .update(readFileSync(coordinateFixtures[sourceName]))
    .digest('hex');
  const sourcePath = join(workspaceRoot, sourceName);
  const entryName = workspaceFileTreeReadinessEntry(workspaceRoot, sourcePath, expectedDigest);
  if (entryName === sourceName) return { documentPath: sourcePath, originalPath: sourcePath };
  const key = createHash('sha256').update(`coordinate:${sourceName}`).digest('hex');
  const journal = join(workspaceRoot, '.dnaforge-molecular-migrations', key);
  const matches: string[] = [];
  for (const entry of readdirSync(journal, { withFileTypes: true })) {
    if (!entry.isDirectory() || !/^attempt-[a-zA-Z0-9]+$/u.test(entry.name)) continue;
    const attempt = join(journal, entry.name);
    const completePath = join(attempt, 'complete.json');
    if (!existsSync(completePath)) continue;
    const complete = JSON.parse(readFileSync(completePath, 'utf8'));
    const manifest = JSON.parse(readFileSync(join(attempt, 'manifest.json'), 'utf8'));
    if (
      manifest.schema !== 'dnaforge.molecular-migration.v1' ||
      manifest.kind !== 'coordinate' ||
      manifest.sourceName !== sourceName ||
      manifest.attempt !== entry.name ||
      typeof manifest.productName !== 'string' ||
      !manifest.productName.endsWith('.dnaforge-molecular.json') ||
      /[\\/]/u.test(manifest.productName) ||
      complete.schema !== 'dnaforge.molecular-migration-complete.v1' ||
      complete.productSha256 !== manifest.product?.sha256 ||
      complete.sourceSha256 !== manifest.source?.sha256
    )
      throw new Error(`Invalid completed coordinate migration for ${sourceName}.`);
    if (manifest.productName !== entryName || complete.sourceSha256 !== expectedDigest)
      throw new Error(`Coordinate migration does not match the original fixture: ${sourceName}`);
    const documentPath = join(workspaceRoot, entryName);
    const originalPath = join(attempt, `source-${sourceName}`);
    for (const [path, expected] of [
      [documentPath, complete.productSha256],
      [originalPath, complete.sourceSha256],
    ]) {
      workspaceFileTreeReadinessEntry(realpathSync(workspaceRoot), realpathSync(path));
      if (
        !lstatSync(path).isFile() ||
        createHash('sha256').update(readFileSync(path)).digest('hex') !== expected
      )
        throw new Error(
          `Coordinate migration artifact differs from its completed receipt: ${path}`
        );
    }
    matches.push(originalPath);
  }
  if (matches.length !== 1)
    throw new Error(
      `Expected one completed coordinate migration for ${sourceName}, found ${matches.length}.`
    );
  return { documentPath: join(workspaceRoot, entryName), originalPath: matches[0] };
}

const test = base.extend<{ workspace: TestWorkspace }>({
  // eslint-disable-next-line no-empty-pattern
  workspace: async ({}, use) => {
    const workspace = createTestWorkspace({
      name: 'e2e3346-structure-workspace-visibility',
      fixture: 'smallCircular',
    });
    copyFileSync(coordinateFixtures['1D3Z.cif'], join(workspace.dir, '1D3Z.cif'));
    copyFileSync(coordinateFixtures['1FS0.pdb'], join(workspace.dir, '1FS0.pdb'));
    writeFileSync(
      join(workspace.dir, 'Queued protein.dnaforge-molecular.json'),
      serializeMolecularDocument(
        await buildDefaultMolecularDocument({
          name: 'Queued protein',
          format: 'cif',
          text: readFileSync(join(workspace.dir, '1D3Z.cif'), 'utf8'),
          createdAt: 1_000,
          documentId: '514d4195-c1e3-4417-886b-6e487b778222',
          referenceId: '5b551071-e418-43b0-a594-2aa97f4a8363',
        })
      )
    );
    workspace.git('add .');
    workspace.git('commit -m "Add deposited protein coordinates"');
    try {
      await use(workspace);
    } finally {
      workspace.cleanup();
    }
  },
});

const it = test.extend({
  workspace: async ({ workspace }, use) => {
    declareStandaloneCoordinateFiles(workspace, ['1FS0.pdb']);
    await use(workspace);
  },
});

test('Reference Genomes suspends a saved protein and Files restores the same tab and camera', async ({
  page,
  workspace,
}) => {
  test.setTimeout(120_000);
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  const { documentPath, originalPath: source } = resolveFixtureCoordinate(
    workspace.dir,
    '1D3Z.cif'
  );
  const digest = () => createHash('sha256').update(readFileSync(source)).digest('hex');
  const originalDigest = digest();
  const selectedTabs = () =>
    page.evaluate(() => {
      const bridge = window.__test;
      if (!bridge) throw new Error('Native canvas observation is unavailable');
      const state = bridge.getCanvasState() as {
        activePanelId: string;
        panels: Record<string, { activeTabId: string | null }>;
      };
      return {
        activePanelId: state.activePanelId,
        tabs: Object.entries(state.panels).map(([id, panel]) => [id, panel.activeTabId]),
      };
    });

  await page
    .locator(`[data-testid="file-tree-item"][data-entry-path=${JSON.stringify(documentPath)}]`)
    .dblclick();
  const panel = page.getByTestId('structure-3d-panel');
  await expect(panel).toHaveAttribute('data-render-state', 'loaded', { timeout: 60_000 });
  await expect(panel.locator('canvas').first()).toBeVisible();
  const key = await panel
    .locator('[data-structure-key]')
    .first()
    .getAttribute('data-structure-key');
  if (!key) throw new Error('Loaded structure has no viewer key');
  const camera = () => readActiveStructureCameraSnapshot(page, key);
  await expect.poll(camera).not.toBeNull();
  let originalCamera = await camera();
  await expect
    .poll(async () => {
      const current = await camera();
      const settled = isDeepStrictEqual(current, originalCamera);
      originalCamera = current;
      return settled;
    })
    .toBe(true);
  const originalTabs = await selectedTabs();

  await page.getByTestId('reference-picker-open').click();
  await expect(page.getByTestId('reference-genome-library')).toBeVisible();
  await expect(page.getByTestId('explorer-workspace-surface')).toHaveAttribute(
    'aria-hidden',
    'true'
  );
  await expect(panel).toHaveCount(1);
  await expect(panel).toBeHidden();
  expect(await selectedTabs()).toEqual(originalTabs);

  await page.getByTestId('files-button').click();
  await expect(panel).toHaveAttribute('data-render-state', 'loaded', { timeout: 30_000 });
  await expect(panel.locator('canvas').first()).toBeVisible();
  await expect(panel.locator('[data-structure-key]').first()).toHaveAttribute(
    'data-structure-key',
    key
  );
  await expect.poll(camera).toEqual(originalCamera);
  expect(await selectedTabs()).toEqual(originalTabs);
  expect(digest()).toBe(originalDigest);
  expect(errors).toEqual([]);
});

test('native cartoon focus excludes omitted waters and retains polymer targets', async ({
  page,
  workspace,
}) => {
  test.setTimeout(120_000);
  const { documentPath, originalPath: source } = resolveFixtureCoordinate(
    workspace.dir,
    '1FS0.pdb'
  );
  const digest = () => createHash('sha256').update(readFileSync(source)).digest('hex');
  const originalDigest = digest();
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await prepareAgentWorkspace(page, workspace.dir);
  await page.locator(openableMolecularRow(documentPath)).dblclick();
  const panel = page.getByTestId('structure-3d-panel');
  await expect(panel).toHaveAttribute('data-render-state', 'loaded', { timeout: 60_000 });
  const key = await panel
    .locator('[data-structure-key]')
    .first()
    .getAttribute('data-structure-key');
  if (!key) throw new Error('Loaded protein has no native viewer key');
  await requireNativeDraw(page, key);
  type Scene = {
    scene: string;
    native: {
      camera: { position: number[]; target: number[]; up: number[] };
      components: Array<{ representations: Array<{ type: string; alpha: number }> }>;
    };
  };
  type SceneNode = {
    kind: string;
    params?: Record<string, unknown>;
    custom?: Record<string, unknown>;
    children?: SceneNode[];
  };
  const client = createMcpTestClient({ name: 'e2e3885-native-focus', version: '0.0.0' });
  await useStdioClient(
    client,
    await createElectronMcpStdioTransport(page),
    async () => {
      const views = await callStdioTool<{ structures: Array<{ structureViewId: string }> }>(
        client,
        'mol_list_structures',
        {}
      );
      expect(views.structures).toHaveLength(1);
      const structureViewId = views.structures[0].structureViewId;
      const readScene = () =>
        callStdioTool<Scene>(client, 'mol_get_scene', {
          structureViewId,
          ...molecularReadback.sceneDocument,
          ...molecularReadback.sceneDetails,
        });
      const starter = await readScene();
      const document: { root: SceneNode } = JSON.parse(starter.scene);
      const structure = document.root.children?.find((node) => node.kind === 'download')
        ?.children?.[0]?.children?.[0];
      if (structure?.kind !== 'structure') throw new Error('Starter has no molecular structure');
      structure.children = [
        {
          kind: 'component',
          params: { selector: 'all' },
          custom: { dnaforge_presentation_role: 'context' },
          children: [
            {
              kind: 'representation',
              params: { type: 'cartoon' },
              children: [{ kind: 'color', params: { color: '#3388ff' } }],
            },
          ],
        },
      ];
      const target = starter.native.camera.target;
      document.root.children = (document.root.children ?? []).filter(
        (node) => node.kind !== 'camera'
      );
      document.root.children.push({
        kind: 'camera',
        params: {
          target,
          position: [target[0] + 30, target[1] + 20, target[2] + 70],
          up: [0, 1, 0],
        },
      });
      const applied = await callStdioTool<Scene & { rendered: boolean }>(
        client,
        'mol_apply_scene',
        {
          structureViewId,
          scene: JSON.stringify(document),
        }
      );
      expect(applied.rendered).toBe(true);
      await requireNativeDraw(page, key);
      const beforeFocus = await readScene();
      expect(beforeFocus.native.components.flatMap((item) => item.representations)).toEqual([
        expect.objectContaining({ type: 'cartoon', alpha: 1 }),
      ]);
      const refused = await callStdioToolExpectingRejection(client, 'mol_focus', {
        structureViewId,
        selection: 'chain G',
      });
      expect(refused.code).toBe('FOCUS_SELECTION_NOT_RENDERED');
      const afterRefusal = await readScene();
      expect(afterRefusal.scene).toBe(beforeFocus.scene);
      expect(afterRefusal.native.camera).toEqual(beforeFocus.native.camera);
      await callStdioTool(client, 'mol_focus', {
        structureViewId,
        selection: 'chain G and polymer',
      });
      await expect
        .poll(async () => (await readScene()).native.camera.target)
        .not.toEqual(beforeFocus.native.camera.target);
      const focused = await readScene();
      expect(focused.native.components).toEqual(beforeFocus.native.components);
      expect(
        [
          ...focused.native.camera.position,
          ...focused.native.camera.target,
          ...focused.native.camera.up,
        ].every(Number.isFinite)
      ).toBe(true);
      await requireNativeDraw(page, key);
      await test.info().attach('native-cartoon-focus-readback.json', {
        body: Buffer.from(JSON.stringify({ beforeFocus, refused, afterRefusal, focused })),
        contentType: 'application/json',
      });
      await test.info().attach('native-cartoon-polymer-focus.png', {
        body: await panel.locator('canvas').first().screenshot(),
        contentType: 'image/png',
      });
    },
    { label: 'e2e3885-native-focus' }
  );
  expect(digest()).toBe(originalDigest);
  expect(errors).toEqual([]);
});

test('native protein selection retains a two-pixel outer edge without filling the residue', async ({
  page,
  workspace,
}) => {
  test.setTimeout(120_000);
  const { documentPath, originalPath: source } = resolveFixtureCoordinate(
    workspace.dir,
    '1D3Z.cif'
  );
  const digest = () => createHash('sha256').update(readFileSync(source)).digest('hex');
  const originalDigest = digest();
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page
    .locator(`[data-testid="file-tree-item"][data-entry-path=${JSON.stringify(documentPath)}]`)
    .dblclick();
  const panel = page.getByTestId('structure-3d-panel');
  await expect(panel).toHaveAttribute('data-render-state', 'loaded', { timeout: 60_000 });
  const key = await panel
    .locator('[data-structure-key]')
    .first()
    .getAttribute('data-structure-key');
  if (!key) throw new Error('Loaded protein has no native viewer key');
  await requireNativeDraw(page, key);
  const chain = panel.getByTestId('chain-track-A');
  await expect(chain).toHaveCount(1);
  if ((await chain.getAttribute('data-collapsed')) === 'collapsed')
    await chain.getByRole('button', { name: /^Expand chain .* sequence$/ }).click();
  const residue = chain.getByTestId('residue-A-1');
  await expect(residue).toBeVisible();
  await withSelectionModifier(page, () => residue.click());
  await expect(residue).toHaveAttribute('data-state', 'selected');
  await page.getByTestId('files-button').hover();
  const nativeSelection = () =>
    page.evaluate(async (structureKey) => {
      const bridge = window.__test;
      if (!bridge) throw new Error('Native protein observation is unavailable');
      return (await bridge.getStructureSpinDiagnostics(structureKey))
        .filter((entry) => entry.isConnected && entry.structureCount > 0)
        .map((entry) => ({
          marking: entry.canvasMarking as Record<string, unknown>,
          renderer: entry.canvasRenderer as Record<string, unknown>,
          maximumMarkerAverage: Math.max(...entry.renderObjectMarkerAverages, 0),
        }));
    }, key);
  await expect
    .poll(async () => (await nativeSelection()).map((entry) => entry.maximumMarkerAverage))
    .toEqual([expect.any(Number)]);
  await expect
    .poll(async () => (await nativeSelection())[0]?.maximumMarkerAverage ?? 0)
    .toBeGreaterThan(0);
  await requireNativeDraw(page, key);
  const selected = await nativeSelection();
  await test.info().attach('native-protein-selected-marking.json', {
    body: Buffer.from(JSON.stringify(selected)),
    contentType: 'application/json',
  });
  await test.info().attach('native-protein-selected-canvas.png', {
    body: await panel.locator('canvas').first().screenshot(),
    contentType: 'image/png',
  });
  expect(selected).toHaveLength(1);
  expect(selected[0].marking.enabled).toBe(true);
  expect(selected[0].marking.selectEdgeStrength).toBeGreaterThan(0);
  expect(selected[0].marking.edgeScale).toBeGreaterThanOrEqual(2);
  expect(selected[0].marking.selectInnerEdgeStrength).toBe(0);
  expect(selected[0].renderer.selectStrength).toBe(0);
  await panel.getByTestId('structure-clear-selection-button').click();
  await expect(residue).not.toHaveAttribute('data-state', 'selected');
  await expect.poll(async () => (await nativeSelection())[0]?.maximumMarkerAverage).toBe(0);
  expect(digest()).toBe(originalDigest);
  expect(errors).toEqual([]);
});

test('native scene camera edits publish the authored framing before returning', async ({
  page,
  workspace,
}) => {
  test.setTimeout(120_000);
  const { documentPath, originalPath: source } = resolveFixtureCoordinate(
    workspace.dir,
    '1FS0.pdb'
  );
  const digest = () => createHash('sha256').update(readFileSync(source)).digest('hex');
  const originalDigest = digest();
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await prepareAgentWorkspace(page, workspace.dir);
  await page
    .locator(`[data-testid="file-tree-item"][data-entry-path=${JSON.stringify(documentPath)}]`)
    .dblclick();
  const panel = page.getByTestId('structure-3d-panel');
  await expect(panel).toHaveAttribute('data-render-state', 'loaded', { timeout: 60_000 });
  const key = await panel
    .locator('[data-structure-key]')
    .first()
    .getAttribute('data-structure-key');
  if (!key) throw new Error('Loaded protein has no native viewer key');
  await requireNativeDraw(page, key);
  type Scene = {
    scene: string;
    rendered: boolean;
    native: {
      camera: { target: number[]; position: number[]; mode: string; fov: number };
    };
  };
  const client = createMcpTestClient({ name: 'e2e3885-native-camera', version: '0.0.0' });
  await useStdioClient(
    client,
    await createElectronMcpStdioTransport(page),
    async () => {
      const views = await callStdioTool<{ structures: Array<{ structureViewId: string }> }>(
        client,
        'mol_list_structures',
        {}
      );
      expect(views.structures).toHaveLength(1);
      const structureViewId = views.structures[0].structureViewId;
      const starter = await callStdioTool<Scene>(client, 'mol_get_scene', {
        structureViewId,
        ...molecularReadback.sceneDocument,
        ...molecularReadback.sceneDetails,
      });
      const document = JSON.parse(starter.scene);
      const target = starter.native.camera.target;
      document.root.children = document.root.children.filter(
        (node: { kind: string }) => node.kind !== 'camera'
      );
      const camera = { kind: 'camera', params: { target, position: target, up: [0, 1, 0] } };
      document.root.children.push(camera);
      for (const offset of [
        [30, 20, 70],
        [36, 24, 84],
      ]) {
        camera.params.position = target.map((value, index) => value + offset[index]);
        const applied = await callStdioTool<Scene>(client, 'mol_apply_scene', {
          structureViewId,
          scene: JSON.stringify(document),
          ...molecularReadback.appliedSceneDetails,
        });
        await test.info().attach(`native-camera-${offset[0]}.json`, {
          body: Buffer.from(JSON.stringify({ requested: camera.params, applied })),
          contentType: 'application/json',
        });
        expect(applied.rendered).toBe(true);
        applied.native.camera.target.forEach((value, index) =>
          expect(value).toBeCloseTo(target[index], 3)
        );
        const direction = applied.native.camera.position.map(
          (value, index) => value - target[index]
        );
        const length = Math.hypot(...direction);
        const halfFov = applied.native.camera.fov / 2;
        const referenceDistance =
          length *
          2 *
          (applied.native.camera.mode === 'orthographic' ? Math.tan(halfFov) : Math.sin(halfFov));
        expect(referenceDistance).toBeCloseTo(Math.hypot(...offset), 3);
        direction.forEach((value, index) =>
          expect(value / length).toBeCloseTo(offset[index] / Math.hypot(...offset), 3)
        );
        await requireNativeDraw(page, key);
        await test.info().attach(`native-camera-${offset[0]}.png`, {
          body: await panel.locator('canvas').first().screenshot(),
          contentType: 'image/png',
        });
      }
    },
    { label: 'e2e3885-native-camera' }
  );
  expect(digest()).toBe(originalDigest);
  expect(errors).toEqual([]);
});

it('saved residue selection follows coordinate tab promotion into its molecular document', async ({
  page,
  workspace,
}) => {
  test.setTimeout(180_000);
  const source = join(workspace.dir, '1FS0.pdb');
  const viewPath = join(workspace.dir, '1FS0.dnaforge-molecular.json');
  const digest = () =>
    createHash('sha256')
      .update(
        existsSync(viewPath)
          ? getCurrentMolecularSnapshot(parseMolecularDocument(readFileSync(viewPath, 'utf8')))
              .coordinates.text
          : readFileSync(source)
      )
      .digest('hex');
  const originalDigest = digest();
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await prepareAgentWorkspace(page, workspace.dir);
  const file = page.locator('[data-testid="file-tree-item"][data-entry-name="1FS0.pdb"]');
  await expect(file).toBeVisible({ timeout: 30_000 });
  await file.dblclick();

  const panel = page.getByTestId('structure-3d-panel');
  await expect(panel).toHaveAttribute('data-render-state', 'loaded', { timeout: 60_000 });
  const showSequence = panel.getByRole('button', { name: 'Show sequence', exact: true });
  if (await showSequence.count()) await showSequence.click();
  const residue = panel.locator(
    '[data-coordinate-status="modeled"][data-auth-asym-id="G"][data-position="19"]'
  );
  await expect(residue).toBeVisible({ timeout: 60_000 });
  await residue.click();

  const legend = panel.getByTestId('structure-color-legend');
  await legend
    .getByTestId('structure-selection-controls')
    .getByRole('button', { name: 'Save', exact: true })
    .click();
  await legend.getByTestId('structure-selection-save-label').fill('Lysine anchor');
  await legend.getByTestId('structure-selection-save-label').press('Enter');

  await expect
    .poll(
      () =>
        existsSync(viewPath)
          ? (
              JSON.parse(readFileSync(viewPath, 'utf8')) as {
                selections?: Array<{ name: string }>;
              }
            ).selections?.map((selection) => selection.name)
          : null,
      { timeout: 60_000 }
    )
    .toEqual(['Lysine anchor']);
  expect(existsSync(join(workspace.dir, 'Selections'))).toBe(false);
  await expect(
    page.locator('[data-testid="structure-saved-selection-row"]').filter({
      hasText: 'Lysine anchor',
    })
  ).toBeVisible({ timeout: 30_000 });

  const key = await panel
    .locator('[data-structure-key]')
    .first()
    .getAttribute('data-structure-key');
  if (!key) throw new Error('The saved molecular view has no native viewer key');
  await requireNativeDraw(page, key);
  const client = createMcpTestClient({ name: 'e2e3885-saved-selection', version: '0.0.0' });
  await useStdioClient(
    client,
    await createElectronMcpStdioTransport(page),
    async () => {
      const listed = await callStdioTool<{
        selections: Array<{ name: string; relativePath: string }>;
      }>(client, 'list_saved_residue_selections', {});
      expect(listed.selections).toEqual([
        expect.objectContaining({
          name: 'Lysine anchor',
          relativePath: '1FS0.dnaforge-molecular.json',
        }),
      ]);
    },
    { label: 'e2e3885-saved-selection' }
  );
  expect(digest()).toBe(originalDigest);
  expect(errors).toEqual([]);
});

type NativeBindingContention = {
  originals: Map<string, (...args: unknown[]) => Promise<unknown>>;
  queued: boolean;
  completed: boolean;
  error: string | null;
  release: () => Promise<void>;
};

test('saved molecular views survive catalog reconciliation while their project owner is active and cold restart', async ({
  page,
  electronApp,
  workspace,
  relaunchElectron,
}, info) => {
  test.setTimeout(180_000);
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await fileTreeItemByName(page, 'Queued protein.dnaforge-molecular.json').dblclick();
  await expect(page.getByTestId('structure-3d-panel')).toHaveAttribute(
    'data-render-state',
    'loaded',
    { timeout: 60_000 }
  );
  const owner = await page.evaluate(() => {
    const tab = Object.values(window.__test.getCanvasStore().panels)
      .flatMap((panel) => panel.tabs)
      .find((tab) => tab.type === 'structure' && tab.label === 'Queued protein');
    const path = tab?.initialStructureAttrs?.molecularDocumentPath;
    if (!tab || !path) throw Error('The native molecular file has no document owner.');
    return { path, entityId: tab.entityId.replace(/^molecular-document:/, '') };
  });
  const original = readFileSync(owner.path);
  await page.getByRole('button', { name: 'Close Queued protein', exact: true }).click();
  await electronApp.evaluate(
    ({ ipcMain }, { path, root }) => {
      type Handler = (...args: unknown[]) => Promise<unknown>;
      const handlers = (ipcMain as unknown as { _invokeHandlers: Map<string, Handler> })
        ._invokeHandlers;
      const originals = new Map<string, Handler>();
      for (const channel of [
        'molecularDocuments:read',
        'fs:beginWorkspaceMutation',
        'fs:endWorkspaceMutation',
        'db:bindCatalogEntityFile',
      ]) {
        const handler = handlers.get(channel);
        if (!handler) throw Error(`Missing native ownership boundary: ${channel}`);
        originals.set(channel, handler);
      }
      let armed = true;
      let token: unknown;
      let ownerEvent: unknown;
      const state: NativeBindingContention = {
        originals,
        queued: false,
        completed: false,
        error: null,
        release: async () => {
          if (token !== undefined) {
            const current = token;
            token = undefined;
            await originals.get('fs:endWorkspaceMutation')!(ownerEvent, current);
          }
        },
      };
      (
        globalThis as unknown as { molecularBindingContention: NativeBindingContention }
      ).molecularBindingContention = state;
      for (const channel of [
        'molecularDocuments:read',
        'fs:beginWorkspaceMutation',
        'db:bindCatalogEntityFile',
      ]) {
        ipcMain.removeHandler(channel);
        ipcMain.handle(channel, async (...args) => {
          if (channel === 'molecularDocuments:read') {
            const result = await originals.get(channel)!(...args);
            if (armed && (args[1] as { path?: string })?.path === path) {
              armed = false;
              ownerEvent = args[0];
              token = await originals.get('fs:beginWorkspaceMutation')!(
                ownerEvent,
                root,
                undefined,
                true
              );
            }
            return result;
          }
          const result = originals.get(channel)!(...args);
          if (
            token !== undefined &&
            (channel === 'fs:beginWorkspaceMutation'
              ? args[1] === root
              : (args[1] as { path?: string })?.path === path)
          ) {
            state.queued = true;
          }
          if (
            channel === 'db:bindCatalogEntityFile' &&
            (args[1] as { path?: string })?.path === path
          ) {
            void result.then(
              () => {
                state.completed = true;
              },
              (error: unknown) => {
                state.error = error instanceof Error ? error.message : String(error);
                state.completed = true;
              }
            );
          }
          return result;
        });
      }
    },
    { path: owner.path, root: workspace.dir }
  );
  const observation = () =>
    electronApp.evaluate(() => {
      const state = (
        globalThis as unknown as { molecularBindingContention: NativeBindingContention }
      ).molecularBindingContention;
      return { queued: state.queued, completed: state.completed, error: state.error };
    });
  try {
    await fileTreeItemByName(page, 'Queued protein.dnaforge-molecular.json').dblclick();
    await expect.poll(async () => (await observation()).queued).toBe(true);
    await page.evaluate(
      async ({ entityId, root }) => {
        const [entity] = await window.electronAPI.db.select<
          Array<{ locator: string; metadata: string | null }>
        >('SELECT locator,metadata FROM catalog_entities WHERE id=?', [entityId]);
        if (!entity) throw Error('The opened molecular file has no catalog identity.');
        await window.electronAPI.db.registerCatalogEntity({
          id: entityId,
          type: 'molecular-document',
          name: 'Reconciled protein',
          locator: entity.locator,
          storageType: 'file',
          workspaceRoot: root,
          metadata: JSON.parse(entity.metadata ?? '{}'),
        });
      },
      { entityId: owner.entityId, root: workspace.dir }
    );
    await electronApp.evaluate(() =>
      (
        globalThis as unknown as { molecularBindingContention: NativeBindingContention }
      ).molecularBindingContention.release()
    );
    await expect.poll(async () => (await observation()).completed).toBe(true);
    expect(await observation()).toEqual({ queued: true, completed: true, error: null });
    await expect(page.getByTestId('structure-3d-panel')).toHaveAttribute(
      'data-render-state',
      'loaded'
    );
    expect(readFileSync(owner.path)).toEqual(original);
    await info.attach('native-binding-contention', {
      body: JSON.stringify(await observation()),
      contentType: 'application/json',
    });
  } finally {
    await electronApp.evaluate(async ({ ipcMain }) => {
      const state = (
        globalThis as unknown as { molecularBindingContention: NativeBindingContention }
      ).molecularBindingContention;
      await state.release();
      for (const [channel, handler] of state.originals) {
        ipcMain.removeHandler(channel);
        ipcMain.handle(channel, handler);
      }
    });
  }
  const restarted = await relaunchElectron();
  restarted.on('pageerror', (error) => errors.push(error.message));
  const panel = restarted.getByTestId('structure-3d-panel');
  await expect(panel).toHaveAttribute('data-render-state', 'loaded', { timeout: 60_000 });
  const key = await panel
    .locator('[data-structure-key]')
    .first()
    .getAttribute('data-structure-key');
  if (!key) throw Error('The automatically restored molecular view has no viewer key.');
  await expectScientificMolstarDraw(restarted, key);
  expect(readFileSync(owner.path)).toEqual(original);
  expect(errors).toEqual([]);
});
