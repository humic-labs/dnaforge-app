// @electron-lane macos-gpu
import { randomUUID } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { parseGenBankFull, type Annotation } from '@waypoint/sequence-utils';
import { derivePublicPuc19ScenarioFrame } from '../../apps/desktop/src/test/scenarios/public-puc19-scenario-frame';
import type { AppScenario } from '../../apps/desktop/src/test/scenarios/types';
import { test, expect, openSequenceDocument } from './electron-fixtures';
import { mountedScenarioFolder } from './helpers/mounted-scenario-folder';
import { preserveTerminalClipboard } from './helpers/terminal-clipboard-snapshot';
import { seedLegacySequencePrimerBinding } from './helpers/search-native-fixture-oracles';
import { wrapNucleotidePoint } from '../helpers/wrap-viewer';
import { isScenarioPresetAndTestBridgeReady } from '../helpers/desktop-test-window';

test.use({ electronLaunchConfig: { backgroundWindow: true } });

const sourceContent = readFileSync('test-fixtures/sequences/circular/pUC19.gb', 'utf8');
const targetContent = readFileSync('test-fixtures/sequences/linear/sfgfp-cds.gb', 'utf8');
const sourceSequence = parseGenBankFull(sourceContent);
const targetSequence = parseGenBankFull(targetContent);
const copiedSourceAnnotations = sourceSequence.annotations.flatMap((annotation) =>
  annotation.start > annotation.end
    ? [
        { ...annotation, end: sourceSequence.sequence.length, segments: undefined },
        { ...annotation, start: 1, segments: undefined },
      ]
    : [annotation]
);
const projectName = 'Save primer ownership';

function featureProof(annotation: Annotation) {
  return {
    name: annotation.name,
    type: annotation.type,
    start: annotation.start,
    end: annotation.end,
    direction: annotation.direction,
    segments: annotation.segments,
    qualifiers: Object.fromEntries(
      Object.entries(annotation.qualifiers ?? {}).filter(
        ([key]) => key !== '_locationString' && key !== 'dnaforge_ann_id'
      )
    ),
  };
}

function featureMultiset(annotations: Annotation[]) {
  return annotations
    .map(featureProof)
    .sort(
      (a, b) =>
        a.start - b.start ||
        a.end - b.end ||
        a.name.localeCompare(b.name) ||
        a.type.localeCompare(b.type)
    );
}

function managedScenario(): AppScenario {
  const root = '/mock/test/workspace/save-primer-ownership';
  return {
    dev: { scenarioId: `save-primer-${randomUUID()}`, initializeGit: true },
    workspace: { folders: [{ path: root, name: projectName }], selectedPath: `${root}/source.gb` },
    files: { [`${root}/source.gb`]: sourceContent, [`${root}/target.gb`]: targetContent },
    sequences: {
      'fixture:source': { ...sourceSequence, id: 'fixture:source' },
      'fixture:target': { ...targetSequence, id: 'fixture:target' },
    },
    sequenceSources: {
      'fixture:source': { sourcePath: `${root}/source.gb`, name: 'Source' },
      'fixture:target': { sourcePath: `${root}/target.gb`, name: 'Target' },
    },
    canvas: {
      tabs: [
        {
          type: 'sequence',
          entityId: 'fixture:source',
          label: 'Source',
          sequenceDocument: { kind: 'catalog-sequence', entityId: 'fixture:source' },
        },
        {
          type: 'sequence',
          entityId: 'fixture:target',
          label: 'Target',
          sequenceDocument: { kind: 'catalog-sequence', entityId: 'fixture:target' },
        },
      ],
      activeTabIndex: 0,
      layout: 'single',
    },
  };
}

function productFiles(root: string): string[] {
  return readdirSync(root, { withFileTypes: true }).flatMap((entry) => {
    if (entry.name.startsWith('.')) return [];
    const path = join(root, entry.name);
    if (entry.isDirectory()) return productFiles(path);
    return entry.isFile() && entry.name.endsWith('.gb') ? [path] : [];
  });
}

for (const kind of ['legacy', 'artifact']) {
  test(`keyboard rich paste preserves the ${kind} primer through native Save and reopen`, async ({
    noWorkspacePage: page,
    noWorkspaceElectronApp: electronApp,
  }, testInfo) => {
    test.setTimeout(120_000);
    await page.waitForFunction(
      () => typeof window.__scenarios?.applyScenarioDev === 'function' && Boolean(window.__test)
    );
    await page.evaluate(async (scenario) => {
      const scenarios = window.__scenarios;
      if (!scenarios || typeof scenarios.applyScenarioDev !== 'function')
        throw new Error('DevPanel materializer unavailable');
      await scenarios.applyScenarioDev(scenario);
    }, managedScenario());
    const root = (await mountedScenarioFolder(page, projectName)).path;
    expect(root).toContain('/managed-workspaces/');
    const products = productFiles(root);
    const source = products.filter(
      (path) => parseGenBankFull(readFileSync(path, 'utf8')).sequence === sourceSequence.sequence
    );
    const target = products.filter(
      (path) => parseGenBankFull(readFileSync(path, 'utf8')).sequence === targetSequence.sequence
    );
    expect(source).toHaveLength(1);
    expect(target).toHaveLength(1);
    const sourcePath = source[0];
    const targetPath = target[0];
    if (!sourcePath || !targetPath)
      throw new Error('Managed native imports did not produce both documents');
    const sourceBytes = readFileSync(sourcePath, 'utf8');
    const sourceFeatureIds = parseGenBankFull(sourceBytes).annotations.map(
      (annotation) => annotation.qualifiers?.dnaforge_ann_id?.[0]
    );
    const targetBefore = parseGenBankFull(readFileSync(targetPath, 'utf8'));
    const sourceDocument = await openSequenceDocument(page, sourcePath);
    const sourceId = await page.evaluate(async (path) => {
      const rows = await window.electronAPI.db.select<Array<{ id: number }>>(
        `SELECT s.id FROM sequences s JOIN indexed_files f ON f.id = s.file_id WHERE f.path = ?`,
        [path]
      );
      if (!rows[0]) throw new Error('Source sequence has no SQLite identity');
      return rows[0].id;
    }, sourcePath);
    const primerSequence = sourceSequence.sequence.slice(2, 22).toUpperCase();
    const seeded =
      kind === 'legacy'
        ? await seedLegacySequencePrimerBinding(electronApp, {
            workspaceRoot: root,
            sourcePath,
            sequenceId: sourceId,
            name: 'copied-owned-primer',
            sequence: primerSequence,
            start: 2,
            end: 22,
            strand: 1,
          })
        : await page.evaluate(
            async (input) => {
              const bridge = window.__test;
              if (!bridge) throw new Error('Native test setup bridge unavailable');
              return bridge.seedBoundPrimerArtifact({
                workspaceRoot: input.root,
                name: 'copied-owned-primer',
                sequence: input.primerSequence,
                targetFilePath: input.sourcePath,
                targetDocumentId: input.sourceDocumentId,
                targetLength: input.sourceLength,
                targetTopology: 'circular',
                bindingSequenceId: input.sourceId,
                bindingStart: 2,
                bindingEnd: 22,
                bindingStrand: 1,
              });
            },
            {
              root,
              sourcePath,
              sourceDocumentId: sourceDocument.documentId,
              sourceLength: sourceSequence.sequence.length,
              sourceId,
              primerSequence,
            }
          );
    const readSourceBinding = () =>
      page.evaluate(
        async ({ primerId, sequenceId }) =>
          window.electronAPI.db.select<
            Array<{ id: string; binding_start: number; binding_end: number; strand: number }>
          >(
            `SELECT id, binding_start, binding_end, strand FROM primer_bindings WHERE primer_id = ? AND sequence_id = ?`,
            [primerId, sequenceId]
          ),
        { primerId: seeded.primerId, sequenceId: sourceId }
      );
    const sourceBindings = await readSourceBinding();
    expect(sourceBindings).toHaveLength(1);
    await page.getByTestId(`tab-${sourceDocument.tabId}`).hover();
    await page.getByTestId(`tab-close-${sourceDocument.tabId}`).click();
    await expect(page.getByTestId(`tab-${sourceDocument.tabId}`)).toHaveCount(0);
    const refreshedSource = await openSequenceDocument(page, sourcePath);
    expect(refreshedSource.documentId).toBe(sourceDocument.documentId);
    const originalSourceBinding = sourceBindings[0];
    if (!originalSourceBinding) throw new Error('Expected the seeded source primer attachment');
    await page.getByTestId('toolbar-primers').click();
    await expect(page.getByTestId('primers-drawer')).toBeVisible();
    await expect(page.getByTestId(`primer-row-${originalSourceBinding.id}`)).toContainText(
      'copied-owned-primer'
    );
    await page.getByTestId('toolbar-primers').click();
    await expect(page.getByTestId('primers-drawer')).toHaveCount(0);
    const restoreClipboard = await preserveTerminalClipboard({
      ownedTexts: [sourceSequence.sequence],
    });
    let primary: unknown;
    let primaryPresent = false;
    try {
      await page.getByTestId('sequence-edit-button').click();
      await expect(page.getByTestId('edit-mode-bar')).toBeVisible();
      await page
        .getByTestId('sequence-canvas-interactive')
        .click({ position: await wrapNucleotidePoint(page, 100) });
      await page.keyboard.press('ControlOrMeta+a');
      await expect
        .poll(() =>
          page.evaluate((id) => {
            const bridge = window.__test;
            if (!bridge) throw new Error('Native document bridge unavailable');
            return bridge.getSequenceStore().drafts[id]?.selection;
          }, sourceDocument.documentId)
        )
        .toEqual({ start: 0, end: sourceSequence.sequence.length - 1 });
      const selectionState = await page.evaluate(() => {
        const selection = window.getSelection();
        return {
          hasNativeText: Boolean(
            selection && !selection.isCollapsed && selection.toString().trim().length > 0
          ),
          activeTag: document.activeElement?.tagName,
        };
      });
      await testInfo.attach('synthetic-selection-before-copy', {
        body: JSON.stringify(selectionState),
        contentType: 'application/json',
      });
      expect(selectionState.hasNativeText).toBe(false);
      await page.keyboard.press('ControlOrMeta+c');
      await page.waitForFunction(
        (expected) => window.__test?.getRichSequenceClipboard()?.sequence === expected,
        sourceSequence.sequence,
        { timeout: 15_000 }
      );
      await restoreClipboard.claimSyntheticText(sourceSequence.sequence);
      await testInfo.attach('known-synthetic-copied-features', {
        body: JSON.stringify({
          source: parseGenBankFull(sourceBytes).annotations,
          copied: await page.evaluate(() => window.__test?.getRichSequenceClipboard()?.annotations),
        }),
        contentType: 'application/json',
      });
      await expect
        .poll(() =>
          page.evaluate((primerId) => {
            const bridge = window.__test;
            if (!bridge) throw new Error('Native clipboard bridge unavailable');
            return bridge
              .getRichSequenceClipboard()
              ?.primerBindings.some((binding) => binding.primerId === primerId);
          }, seeded.primerId)
        )
        .toBe(true);
      const targetDocument = await openSequenceDocument(page, targetPath);
      await page.getByTestId('sequence-edit-button').click();
      await expect(page.getByTestId('edit-mode-bar')).toBeVisible();
      const targetCursor = await page.evaluate((id) => {
        const draft = window.__test?.getSequenceStore().drafts[id];
        return {
          cursor: draft?.cursor,
          selection: draft?.selection,
          length: draft?.sequence.length,
        };
      }, targetDocument.documentId);
      expect(targetCursor).toEqual({
        cursor: 0,
        selection: null,
        length: targetSequence.sequence.length,
      });
      await testInfo.attach('native-keyboard-paste-start', {
        body: JSON.stringify({ documentId: targetDocument.documentId, ...targetCursor }),
        contentType: 'application/json',
      });
      await page.keyboard.press('Home');
      await page.keyboard.press('ControlOrMeta+v');
      await page.getByTestId('edit-mode-save-btn').click();
      await expect(page.getByTestId('edit-mode-bar')).toBeHidden({ timeout: 20_000 });
      const expectedBases = `${sourceSequence.sequence.toUpperCase()}${targetSequence.sequence}`;
      const saved = parseGenBankFull(readFileSync(targetPath, 'utf8'));
      expect(saved.sequence).toBe(expectedBases);
      const expectedFeatures = [
        ...copiedSourceAnnotations,
        ...targetSequence.annotations.map((annotation) => ({
          ...annotation,
          start: annotation.start + sourceSequence.sequence.length,
          end: annotation.end + sourceSequence.sequence.length,
          segments: annotation.segments?.map((segment) => ({
            start: segment.start + sourceSequence.sequence.length,
            end: segment.end + sourceSequence.sequence.length,
          })),
        })),
      ];
      await testInfo.attach('saved-feature-projection', {
        body: JSON.stringify({
          expected: featureMultiset(expectedFeatures),
          saved: featureMultiset(saved.annotations),
          savedWithIdentityAndLocationCache: saved.annotations,
        }),
        contentType: 'application/json',
      });
      expect(featureMultiset(saved.annotations)).toEqual(featureMultiset(expectedFeatures));
      const savedFeatureIds = saved.annotations.map(
        (annotation) => annotation.qualifiers?.dnaforge_ann_id?.[0]
      );
      expect(savedFeatureIds.every((id) => typeof id === 'string' && id.length > 0)).toBe(true);
      expect(new Set(savedFeatureIds).size).toBe(saved.annotations.length);
      expect(savedFeatureIds.filter((id) => sourceFeatureIds.includes(id))).toEqual([]);
      const existingTargetIds = targetBefore.annotations
        .map((annotation) => annotation.qualifiers?.dnaforge_ann_id?.[0])
        .filter((id): id is string => typeof id === 'string');
      for (const id of existingTargetIds) {
        expect(savedFeatureIds).toContain(id);
      }
      await testInfo.attach('managed-feature-identity-assignment', {
        body: JSON.stringify({
          sourcePreExistingIds: sourceFeatureIds.filter((id) => typeof id === 'string'),
          targetPreExistingIds: existingTargetIds,
          savedUniqueIds: savedFeatureIds,
          newTargetIds: savedFeatureIds.filter((id) => !existingTargetIds.includes(id ?? '')),
          nativePreservationOfAssignedSourceIdsQualified: sourceFeatureIds.some(
            (id) => typeof id === 'string'
          ),
        }),
        contentType: 'application/json',
      });
      expect(readFileSync(sourcePath, 'utf8')).toBe(sourceBytes);
      const readTargetBindings = () =>
        page.evaluate(
          async ({ primerId, targetPath }) => {
            const identity = await window.electronAPI.db.select<Array<{ id: number }>>(
              `SELECT s.id FROM sequences s JOIN indexed_files f ON f.id = s.file_id WHERE f.path = ?`,
              [targetPath]
            );
            if (!identity[0]) throw new Error('Target sequence has no SQLite identity');
            return window.electronAPI.db.select(
              `SELECT id, binding_start, binding_end, strand FROM primer_bindings WHERE primer_id = ? AND sequence_id = ?`,
              [primerId, identity[0].id]
            );
          },
          { primerId: seeded.primerId, targetPath }
        );
      const targetBindings = await readTargetBindings();
      expect(targetBindings).toEqual([
        { id: expect.any(String), binding_start: 2, binding_end: 22, strand: 1 },
      ]);
      expect(await readSourceBinding()).toEqual(sourceBindings);
      await page.getByTestId(`tab-${targetDocument.tabId}`).hover();
      await page.getByTestId(`tab-close-${targetDocument.tabId}`).click();
      await expect(page.getByTestId(`tab-${targetDocument.tabId}`)).toHaveCount(0);
      const reopened = await openSequenceDocument(page, targetPath);
      expect(reopened.documentId).toBe(targetDocument.documentId);
      await expect
        .poll(() =>
          page.evaluate((id) => {
            const bridge = window.__test;
            if (!bridge) throw new Error('Native document bridge unavailable');
            return bridge.getSequenceStore().sequences[id]?.sequence;
          }, reopened.documentId)
        )
        .toBe(expectedBases);
      expect(await readTargetBindings()).toEqual(targetBindings);
      if (seeded.artifactPath) {
        const artifact: unknown = JSON.parse(readFileSync(seeded.artifactPath, 'utf8'));
        expect(artifact).toHaveProperty('bindings.length', 2);
        expect(artifact).toMatchObject({
          bindings: expect.arrayContaining([
            expect.objectContaining({
              target: expect.objectContaining({ documentId: sourceDocument.documentId }),
              coordinates: { system: 'zero_based_half_open', start: 2, end: 22, strand: 1 },
            }),
            expect.objectContaining({
              target: expect.objectContaining({ documentId: targetDocument.documentId }),
              coordinates: { system: 'zero_based_half_open', start: 2, end: 22, strand: 1 },
            }),
          ]),
        });
      }
      expect(await readSourceBinding()).toEqual(sourceBindings);
      const windowState = await electronApp.evaluate(({ BrowserWindow }) => {
        const window = BrowserWindow.getAllWindows()[0];
        return { visible: window?.isVisible(), focused: window?.isFocused() };
      });
      expect(windowState).toEqual({ visible: true, focused: false });
      await page.screenshot({ path: testInfo.outputPath('saved-reopened.png') });
      await testInfo.attach('native-result', {
        body: JSON.stringify({
          kind,
          root,
          sourcePath,
          targetPath,
          documentId: reopened.documentId,
          targetBindings,
          sourceBindings,
          windowState,
        }),
        contentType: 'application/json',
      });
    } catch (error) {
      primary = error;
      primaryPresent = true;
    }
    try {
      await restoreClipboard();
    } catch (error) {
      if (primaryPresent)
        throw new AggregateError(
          [primary, error],
          'Native Save proof and clipboard restoration both failed'
        );
      throw error;
    } finally {
      await testInfo.attach('clipboard-custody', {
        body: JSON.stringify(restoreClipboard.result ?? { state: 'NO_TERMINAL_RECEIPT' }),
        contentType: 'application/json',
      });
    }
    if (primaryPresent) throw primary;
  });
}

test('select-all follows the reopened active document without clipboard mutation', async ({
  noWorkspacePage: page,
}, testInfo) => {
  await page.waitForFunction(
    () => typeof window.__scenarios?.applyScenarioDev === 'function' && Boolean(window.__test)
  );
  await page.evaluate(async (scenario) => {
    const scenarios = window.__scenarios;
    if (!scenarios || typeof scenarios.applyScenarioDev !== 'function')
      throw new Error('DevPanel materializer unavailable');
    await scenarios.applyScenarioDev(scenario);
  }, managedScenario());
  const root = (await mountedScenarioFolder(page, projectName)).path;
  const products = productFiles(root).filter(
    (path) => parseGenBankFull(readFileSync(path, 'utf8')).sequence === sourceSequence.sequence
  );
  expect(products).toHaveLength(1);
  const path = products[0];
  if (!path) throw new Error('Managed source document missing');
  const first = await openSequenceDocument(page, path);
  await page.getByTestId(`tab-${first.tabId}`).hover();
  await page.getByTestId(`tab-close-${first.tabId}`).click();
  await expect(page.getByTestId(`tab-${first.tabId}`)).toHaveCount(0);
  const otherDocumentId = await page.evaluate(() => {
    const bridge = window.__test;
    if (!bridge) throw new Error('Native document bridge unavailable');
    const tabs = Object.values(bridge.getCanvasStore().panels).flatMap((panel) =>
      panel.tabs.filter((tab) => tab.id === panel.activeTabId)
    );
    const active = tabs[0];
    if (tabs.length !== 1 || active?.type !== 'sequence')
      throw new Error('Expected one active native target document');
    return active.entityId;
  });
  await page.waitForFunction(
    (id) => Boolean(window.__test?.sequenceSelection?.[id]),
    otherDocumentId
  );
  await expect(page.getByTestId('sequence-canvas-interactive')).toBeVisible();
  await page.keyboard.press('ControlOrMeta+a');
  await expect
    .poll(() =>
      page.evaluate((id) => window.__test?.sequenceSelection?.[id]?.getSelection(), otherDocumentId)
    )
    .toMatchObject({ kind: 'range', start: 0, end: targetSequence.sequence.length - 1 });
  await page.keyboard.press('Escape');
  await expect
    .poll(() =>
      page.evaluate(
        (id) => window.__test?.sequenceSelection?.[id]?.getSelection().kind,
        otherDocumentId
      )
    )
    .toBe('none');
  const current = await openSequenceDocument(page, path);
  expect(current.documentId).toBe(first.documentId);
  await page.getByTestId('sequence-edit-button').click();
  await expect(page.getByTestId('edit-mode-bar')).toBeVisible();
  await page.keyboard.press('ControlOrMeta+a');
  await page.waitForFunction((id) => {
    const bridge = window.__test;
    return (
      Boolean(bridge?.getSequenceStore().drafts[id]?.selection) ||
      Object.values(bridge?.sequenceSelection ?? {}).some(
        (api) => api.getSelection().kind === 'range'
      )
    );
  }, current.documentId);
  const snapshot = await page.evaluate((documentId) => {
    const bridge = window.__test;
    if (!bridge) throw new Error('Native document bridge unavailable');
    const store = bridge.getSequenceStore();
    return {
      selection: store.drafts[documentId]?.selection,
      sequenceLength: store.drafts[documentId]?.sequence.length,
      activeElement: document.activeElement?.tagName,
      activeTestId: document.activeElement?.getAttribute('data-testid'),
      nativeDocumentSelections: Object.fromEntries(
        Object.entries(bridge.sequenceSelection ?? {}).map(([id, api]) => [id, api.getSelection()])
      ),
      activeTabs: Object.values(bridge.getCanvasStore().panels).flatMap((panel) =>
        panel.tabs
          .filter((tab) => tab.id === panel.activeTabId)
          .map((tab) => ({ id: tab.id, entityId: tab.entityId, type: tab.type }))
      ),
    };
  }, current.documentId);
  await testInfo.attach('keyboard-owner-snapshot', {
    body: JSON.stringify({
      activeDocumentId: current.documentId,
      earlierMountedDocumentId: otherDocumentId,
      ...snapshot,
    }),
    contentType: 'application/json',
  });
  expect(snapshot.sequenceLength).toBe(sourceSequence.sequence.length);
  expect(snapshot.selection).toEqual({ start: 0, end: sourceSequence.sequence.length - 1 });
});

test('select-all follows an assembly and sequence tab handoff without clipboard mutation', async ({
  noWorkspacePage: page,
}, testInfo) => {
  await page.waitForFunction(isScenarioPresetAndTestBridgeReady);
  await page.evaluate(async () => {
    await window.__scenarios?.applyDevScenarioPreset('assembly-ui-cleanup-showcase');
  });
  const initial = await page.evaluate(() => {
    const bridge = window.__test;
    if (!bridge) throw new Error('Native design bridge unavailable');
    const designs = bridge.getDesignStore();
    const designId = designs.activeDesignId;
    const design = designId ? designs.designs[designId] : null;
    const tabs = Object.values(bridge.getCanvasStore().panels).flatMap((panel) => panel.tabs);
    const tab = tabs.find((entry) => entry.type === 'design' && entry.entityId === designId);
    if (!design || !tab) throw new Error('Managed assembly is not open');
    return {
      designId: design.id,
      tabId: tab.id,
      design,
      length: design.regions.reduce((length, region) => length + region.sequence.length, 0),
      roots: window.__workspaceStore.getState().folders.map((folder) => folder.path),
    };
  });
  expect(initial.design.spacers).toHaveLength(0);
  expect(initial.length).toBeGreaterThan(0);
  expect(initial.roots).toHaveLength(1);
  const root = initial.roots[0];
  if (!root || !root.includes('/managed-workspaces/'))
    throw new Error('Assembly source must belong to its managed project');
  await page.getByTestId('sequence-renderer-visibility-sequence').click();
  await expect(page.getByTestId('sequence-canvas-interactive')).toBeVisible();
  await page
    .getByTestId('sequence-canvas-interactive')
    .click({ position: await wrapNucleotidePoint(page, 10) });
  await page.keyboard.press('ControlOrMeta+a');
  const readSelection = (id: string) =>
    page.evaluate((entityId) => window.__test?.sequenceSelection?.[entityId]?.getSelection(), id);
  await expect
    .poll(() => readSelection(initial.designId))
    .toMatchObject({
      kind: 'range',
      start: 0,
      end: initial.length - 1,
    });
  await page.keyboard.press('Escape');
  await expect.poll(() => readSelection(initial.designId)).toMatchObject({ kind: 'none' });
  const assemblySourceSequence = parseGenBankFull(derivePublicPuc19ScenarioFrame(sourceContent));
  const products = productFiles(root).filter(
    (path) =>
      parseGenBankFull(readFileSync(path, 'utf8')).sequence === assemblySourceSequence.sequence
  );
  expect(products).toHaveLength(1);
  const sourcePath = products[0];
  if (!sourcePath) throw new Error('Managed assembly source missing');
  const document = await openSequenceDocument(page, sourcePath);
  await expect(page.getByTestId('sequence-canvas-interactive')).toBeVisible();
  await page
    .getByTestId('sequence-canvas-interactive')
    .click({ position: await wrapNucleotidePoint(page, 10) });
  await page.keyboard.press('ControlOrMeta+a');
  await expect
    .poll(() => readSelection(document.documentId))
    .toMatchObject({
      kind: 'range',
      start: 0,
      end: assemblySourceSequence.sequence.length - 1,
    });
  expect(await readSelection(initial.designId)).toMatchObject({ kind: 'none' });
  await page.keyboard.press('Escape');
  await expect.poll(() => readSelection(document.documentId)).toMatchObject({ kind: 'none' });
  await page.getByTestId(`tab-${initial.tabId}`).click();
  await expect(page.getByTestId('sequence-canvas-interactive')).toBeVisible();
  await page.keyboard.press('ControlOrMeta+a');
  await expect
    .poll(() => readSelection(initial.designId))
    .toMatchObject({
      kind: 'range',
      start: 0,
      end: initial.length - 1,
    });
  expect(await readSelection(document.documentId)).toMatchObject({ kind: 'none' });
  const after = await page.evaluate(
    (id) => window.__test?.getDesignStore().designs[id],
    initial.designId
  );
  expect(after).toEqual(initial.design);
  await testInfo.attach('assembly-sequence-keyboard-handoff', {
    body: JSON.stringify({
      designId: initial.designId,
      assemblyLength: initial.length,
      sourceDocumentId: document.documentId,
      finalAssemblySelection: await readSelection(initial.designId),
      inactiveSequenceSelection: await readSelection(document.documentId),
      designUnchanged: true,
    }),
    contentType: 'application/json',
  });
});
