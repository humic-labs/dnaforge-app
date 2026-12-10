// @electron-lane linux
import { createHash, randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { Page } from '@playwright/test';
import {
  ensureManagedGenBankAnnotationIds,
  listManagedGenBankAnnotations,
  parseGenBankFull,
  serializeGenBank,
} from '@waypoint/sequence-utils';
import { canonicalizeAcceptedAssemblyValue } from '../../apps/desktop/src/features/assembly/accepted-canonical';
import type { AcceptedAssemblySidecarPayload } from '../../apps/desktop/src/features/assembly/accepted-types';
import {
  parseSequencePackageDocument,
  fromPackageRelative,
  serializeSequencePackageDocument,
} from '../../apps/desktop/src/db/sequence-package';
import { prepareSequencePackageRevision } from '../../apps/desktop/src/db/sequence-package-versioning';
import type { AppendSequenceEvidenceStateRequest } from '../../apps/desktop/src/shared/sequence-package-evidence';
import { test, expect } from './electron-fixtures';
import { mountedScenarioFolder } from './helpers/mounted-scenario-folder';
import type { DesktopTestWindow } from '../helpers/desktop-test-window';

async function applySequenceMetadataScenario(
  page: Page,
  exposeWebgl = false
): Promise<{ name: string; path: string }> {
  await page.evaluate(async (shouldExposeWebgl) => {
    await window.__scenarios.applyDevScenarioPreset('sequence-package-metadata');
    if (shouldExposeWebgl) window.__webglExposeForTests = true;
  }, exposeWebgl);
  return mountedScenarioFolder(page, 'sequence-metadata');
}

async function closePreparedScenarioMetadata(page: Page) {
  await expect(page.getByTestId('sequence-loaded')).toBeVisible();
  const drawer = page.getByTestId('sequence-metadata-drawer');
  await expect(drawer).toBeVisible();
  await expect(drawer.getByTestId('sequence-metadata-name')).toHaveText('pUC19 sequence');

  await page.evaluate(() => window.__scenarios.cancelSequenceDrawerToolbarRetry());
  await drawer.getByRole('button', { name: 'Close metadata' }).click();
  await expect(drawer).toHaveCount(0);
  const root = (await mountedScenarioFolder(page, 'sequence-metadata')).path;
  const markerPath = join(root, 'sequences', 'pUC19-package', '.forge', 'plasmid.json');
  const markerBytes = readFileSync(markerPath, 'utf8');
  const documentId = parseSequencePackageDocument(markerBytes).id;

  await expect
    .poll(() =>
      page.evaluate(async (id) => {
        const [entity] = await window.electronAPI.lims.queryEntities({ id, limit: 1 });
        return entity?.registryId ?? '';
      }, documentId)
    )
    .toMatch(/\S/);
  expect(readFileSync(markerPath, 'utf8')).toBe(markerBytes);
  return drawer;
}

test('saved assembly opens in the sequence tab without drafting, and history opens its sources', async ({
  page,
}) => {
  test.setTimeout(90_000);
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.waitForFunction(() => Boolean(window.__scenarios?.applyDevScenarioPreset));
  const root = (await applySequenceMetadataScenario(page, true)).path;
  const drawer = await closePreparedScenarioMetadata(page);
  const packageRoot = join(root, 'sequences', 'pUC19-package');
  const markerPath = join(packageRoot, '.forge', 'plasmid.json');
  const productPath = join(packageRoot, 'physical-pUC19.gb');
  const document = parseSequencePackageDocument(readFileSync(markerPath, 'utf8'));
  expect(document.assembly?.accepted).toBeUndefined();
  await expect(page.getByTestId('toolbar-assembly')).toHaveCount(0);
  await expect(page.getByTestId('toolbar-structure')).toBeVisible();
  const product = parseGenBankFull(readFileSync(productPath, 'utf8'));
  const sourceInputs = [product.sequence.slice(0, 1000), product.sequence.slice(1000)].map(
    (sequence, index) => {
      const name = `History source ${index + 1}`;
      const path = join(root, `history-source-${index + 1}.gb`);
      writeFileSync(
        path,
        serializeGenBank({
          id: `source-${index}`,
          name,
          sequence,
          length: sequence.length,
          annotations: [],
          circular: false,
        })
      );
      return { name, path, sequence };
    }
  );

  await page.evaluate((workspaceRoot) => {
    window.dispatchEvent(
      new CustomEvent('waypoint:workspace-files-changed', { detail: { workspaceRoot } })
    );
  }, root);
  const ownedSources = sourceInputs.map((source, index) => {
    const packageRoot = join(root, `history-source-${index + 1}`);
    return { source, packageRoot, markerPath: join(packageRoot, '.forge', 'plasmid.json') };
  });
  await expect
    .poll(() => ownedSources.filter((source) => existsSync(source.markerPath)).length)
    .toBe(ownedSources.length);
  const materializedSources = ownedSources.map(({ source, packageRoot, markerPath }) => {
    const marker = parseSequencePackageDocument(readFileSync(markerPath, 'utf8'));
    const productPath = fromPackageRelative(marker.product.file, packageRoot);
    expect(parseGenBankFull(readFileSync(productPath, 'utf8')).sequence).toBe(source.sequence);
    return { source, marker, productPath };
  });
  const parts = materializedSources.map(({ source, marker }, index) => {
    return {
      id: `part-${index}`,
      sourceSequenceId: marker.id,
      sourceSequenceName: source.name,
      sourceType: 'pcr' as const,
      sourceStart: 0,
      sourceEnd: source.sequence.length,
      sequence: source.sequence,
      annotations: [],
    };
  });
  const canonical = {
    schemaVersion: 1 as const,
    designId: 'history-design',
    constructId: document.id,
    designName: 'Saved history',
    topology: 'circular' as const,
    assemblyMethod: 'gibson' as const,
    backboneSequenceId: null,
    defaultHomologyLength: 30,
    productSequence: product.sequence,
    regions: parts,
    spacers: [],
    homologyRegions: [],
    designPrimers: [],
    sourceProvenance: parts.map((part, index) => ({
      regionId: part.id,
      sourceType: 'pcr' as const,
      sourceSequenceId: part.sourceSequenceId,
      sourceSequenceName: part.sourceSequenceName,
      sourceLocator: materializedSources[index].productPath,
      sourceSequenceChecksum: `sha256:${createHash('sha256').update(part.sequence).digest('hex')}`,
      sourceLength: part.sequence.length,
      sourceIsCircular: false,
      copiedDirection: 'forward' as const,
      selectedSourceRange: { start: 0, end: part.sequence.length },
      includedSourceSegments: [
        {
          start: 0,
          end: part.sequence.length,
          strand: 'forward' as const,
          role: 'included-template' as const,
        },
      ],
      sourceAnnotations: [],
      copiedAnnotations: [],
    })),
  };
  const checksum = `sha256:${createHash('sha256').update(canonicalizeAcceptedAssemblyValue(canonical)).digest('hex')}`;
  const accepted: AcceptedAssemblySidecarPayload = {
    type: 'accepted_assembly',
    schemaVersion: 1,
    acceptedAssemblyVersionId: 'history-accepted',
    lifecycleState: 'written',
    acceptedAt: '2026-09-28T00:00:00Z',
    designId: canonical.designId,
    constructId: document.id,
    designName: canonical.designName,
    construction: {
      method: 'gibson',
      topology: 'circular',
      canonicalDraftChecksum: checksum,
      regionCount: 2,
      spacerCount: 0,
    },
    projectionInput: { ...canonical, canonicalDraftChecksum: checksum },
    validationSnapshot: {
      schemaVersion: 1,
      designId: canonical.designId,
      designVersion: 1,
      assemblyMethod: 'gibson',
      projectionInputChecksum: checksum,
      validatedAt: '2026-09-28T00:00:00Z',
      clean: true,
      issues: [],
    },
    artifacts: {
      productGenBankPath: productPath,
      sidecarJsonPath: markerPath,
      primerCsvPath: '',
      primerFastaPath: '',
      productSequenceChecksum: `sha256:${createHash('sha256').update(product.sequence).digest('hex')}`,
      primerCsvChecksum: '',
      primerFastaChecksum: '',
      canonicalDraftChecksum: checksum,
    },
  };
  document.assembly = { accepted };
  writeFileSync(markerPath, serializeSequencePackageDocument(document));
  const savedMarkerBytes = readFileSync(markerPath);
  const savedProductBytes = readFileSync(productPath);
  const originalTab = await page.evaluate(() => {
    const state = window.__canvasStore.getState();
    const panel = state.panels[state.focusedPanelId];
    return {
      activeTabId: panel.activeTabId,
      tabs: panel.tabs.map((tab) => ({ id: tab.id, type: tab.type, entityId: tab.entityId })),
    };
  });
  await page.evaluate((path) => {
    window.dispatchEvent(new CustomEvent('waypoint:workspace-files-changed', { detail: { path } }));
  }, packageRoot);
  const metadataTool = page.getByTestId('toolbar-metadata');
  await expect(metadataTool).toBeEnabled();
  await page.getByTestId('sequence-edit-button').click();
  await expect(page.getByTestId('edit-mode-bar')).toBeVisible();
  await page
    .locator('[data-testid="sequence-viewer-container"] canvas')
    .first()
    .click({
      position: { x: 100, y: 50 },
      force: true,
    });
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur?.());
  await page.evaluate((documentId) => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (window as unknown as DesktopTestWindow).__test
      .getSequenceStore()
      .dispatchEdit(documentId, { type: 'SET_CURSOR', position: 0 });
  }, document.id);
  await page.keyboard.type('T');
  await expect
    .poll(() =>
      page.evaluate((documentId) => {
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const store = (window as unknown as DesktopTestWindow).__test.getSequenceStore();
        return {
          length: store.sequences[documentId]?.sequence.length,
          dirty: store.dirtyPaths[documentId] === true,
        };
      }, document.id)
    )
    .toEqual({ length: product.length + 1, dirty: true });
  await metadataTool.click();
  const savedView = page.getByTestId('sequence-assembly-history');
  await expect(savedView).toBeVisible();
  await expect(savedView.getByTestId('metadata-edit-assembly')).toHaveText('Edit assembly');
  await expect(
    savedView.locator('[data-accepted-assembly-version-id="history-accepted"]')
  ).toBeVisible();
  await expect(page.getByTestId('sequence-info-bar')).toContainText(
    `${(product.length + 1).toLocaleString()} bp`
  );
  await expect(page.getByTestId('sequence-read-only-indicator')).toHaveCount(0);
  await expect(savedView.getByTestId('assembly-history-part-0-0')).toContainText(
    'History source 1'
  );
  await expect(savedView.getByTestId('assembly-history-part-0-1')).toContainText(
    'History source 2'
  );
  const junctions = savedView.getByTestId('junction-workbench');
  await expect(junctions).toBeVisible();
  await expect(junctions).toHaveAttribute('data-read-only', 'true');
  await expect(junctions.getByTestId('junction-workbench-card').first()).toBeVisible();
  await expect(junctions.locator('input, textarea, select')).toHaveCount(0);
  await expect(junctions.getByTestId('assembly-review-controls')).toHaveCount(0);
  await expect(
    savedView.getByRole('region', { name: 'Assembly joins', exact: true })
  ).toBeVisible();
  await expect(
    savedView.locator('[data-accepted-assembly-version-id="history-accepted"]')
  ).toBeVisible();
  await expect(page.getByTestId('sequence-info-bar')).toContainText(
    `${(product.length + 1).toLocaleString()} bp`
  );
  await expect(page.getByTestId('sequence-read-only-indicator')).toHaveCount(0);
  await expect(savedView.getByTestId('assembly-history-part-0-0')).toContainText(
    'History source 1'
  );
  await expect(savedView.getByTestId('assembly-history-part-0-1')).toContainText(
    'History source 2'
  );
  await expect(savedView.getByTestId('assembly-recipe-join-0')).toBeVisible();
  await expect(page.getByTestId('webgl-render-host').locator('canvas')).toBeVisible();
  await savedView.getByTestId('metadata-edit-assembly').click();
  const editDecision = page.getByTestId('assembly-edit-unsaved-dialog');
  await expect(editDecision).toBeVisible();
  await editDecision.getByRole('button', { name: 'Cancel' }).click();
  await expect(editDecision).toHaveCount(0);
  await expect(savedView).toBeVisible();
  await metadataTool.click();
  await expect(savedView).toHaveCount(0);
  await expect(page.getByTestId('sequence-loaded')).toBeVisible();
  await expect(page.getByTestId('edit-mode-bar')).toBeVisible();
  await expect
    .poll(() =>
      page.evaluate((documentId) => {
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const store = (window as unknown as DesktopTestWindow).__test.getSequenceStore();
        return {
          length: store.sequences[documentId]?.sequence.length,
          dirty: store.dirtyPaths[documentId] === true,
        };
      }, document.id)
    )
    .toEqual({ length: product.length + 1, dirty: true });
  expect(
    await page.evaluate(() => {
      const state = window.__canvasStore.getState();
      const panel = state.panels[state.focusedPanelId];
      return {
        activeTabId: panel.activeTabId,
        tabs: panel.tabs.map((tab) => ({ id: tab.id, type: tab.type, entityId: tab.entityId })),
      };
    })
  ).toEqual(originalTab);
  expect(readFileSync(markerPath)).toEqual(savedMarkerBytes);
  expect(readFileSync(productPath)).toEqual(savedProductBytes);
  await page.getByTestId('edit-mode-discard-btn').click();
  await expect(page.getByTestId('edit-mode-bar')).toHaveCount(0);

  const beforeHistory = parseSequencePackageDocument(readFileSync(markerPath, 'utf8'));
  const archived = await prepareSequencePackageRevision({
    current: beforeHistory,
    currentProductContent: savedProductBytes.toString('utf8'),
    next: { ...beforeHistory, name: 'History checkpoint' },
    nextProductContent: savedProductBytes.toString('utf8'),
    kind: 'metadata-update',
    operationId: 'history-e2e-checkpoint',
    revisionId: 'history-e2e-checkpoint',
    adoptedRevisionId: 'history-e2e-earlier',
  });
  for (const snapshot of archived.snapshots) {
    const path = fromPackageRelative(snapshot.path, packageRoot);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, snapshot.content);
  }
  writeFileSync(markerPath, serializeSequencePackageDocument(archived.document));
  await page.evaluate((path) => {
    window.dispatchEvent(new CustomEvent('waypoint:workspace-files-changed', { detail: { path } }));
  }, packageRoot);
  await page.getByTestId('toolbar-git-history').click();
  const packageHistory = page.getByTestId('sequence-package-history');
  await expect(packageHistory).toBeVisible();
  await expect(packageHistory.getByTestId('history-revision-history-e2e-earlier')).toBeVisible();
  await packageHistory.getByTestId('history-revision-history-e2e-earlier').click();
  await expect(packageHistory.getByTestId('history-selected-details')).toContainText(
    beforeHistory.name
  );
  await expect(page.getByTestId('sequence-read-only-indicator')).toBeVisible();
  await packageHistory.getByTestId('history-current').click();
  await expect(page.getByTestId('sequence-read-only-indicator')).toHaveCount(0);
  await packageHistory.getByRole('combobox', { name: 'Choose source for Name' }).click();
  await page
    .getByTestId('restore-source-options-name')
    .getByRole('option', {
      name: /Earlier saved sequence/,
    })
    .click();
  await packageHistory.getByRole('button', { name: 'Preview Restore' }).click();
  await expect(packageHistory.getByTestId('restore-preview')).toContainText('1 item will change');
  await packageHistory.getByRole('button', { name: 'Restore as new version' }).click();
  await expect
    .poll(() => {
      const restored = parseSequencePackageDocument(readFileSync(markerPath, 'utf8'));
      return {
        name: restored.name,
        count: restored.versionHistory.revisions.length,
        kind: restored.versionHistory.revisions.at(-1)?.kind,
        parentId: restored.versionHistory.revisions.at(-1)?.parentId,
      };
    })
    .toEqual({
      name: beforeHistory.name,
      count: 3,
      kind: 'restore',
      parentId: 'history-e2e-checkpoint',
    });
  expect(readFileSync(productPath)).toEqual(savedProductBytes);
  expect(
    await page.evaluate(
      (id) => window.__canvasStore.getState().findTab('sequence', id)?.tabId,
      document.id
    )
  ).toBe(originalTab.activeTabId);
  await page.getByTestId('toolbar-git-history').click();
  expect(readFileSync(productPath)).toEqual(savedProductBytes);

  await page.getByTestId('toolbar-metadata').click();
  await expect(drawer).toBeVisible();
  await drawer.getByRole('button', { name: 'Close metadata' }).click();
  await page.getByTestId('sequence-renderer-visibility-map').click();
  await page.getByTestId('toolbar-metadata').click();
  const history = drawer.getByTestId('sequence-assembly-history');
  await expect(history).toBeVisible();
  const segments = () =>
    page.evaluate(
      () =>
        window.__webglState?.backboneSegments?.map(
          ({ start, end, color, strokeWidth, regionId }) => ({
            start,
            end,
            color,
            strokeWidth,
            regionId,
          })
        ) ?? []
    );
  await history.getByRole('heading', { name: 'Assembly', exact: true }).hover();
  await expect.poll(segments).toEqual([
    expect.objectContaining({ start: 0, end: 1000, regionId: parts[0].id, strokeWidth: 5.25 }),
    expect.objectContaining({
      start: 1000,
      end: product.length,
      regionId: parts[1].id,
      strokeWidth: 5.25,
    }),
  ]);
  const normal = await segments();
  await history.getByRole('button', { name: 'Open source History source 1' }).hover();
  await expect
    .poll(segments)
    .toEqual([expect.objectContaining({ regionId: parts[0].id, strokeWidth: 7 }), normal[1]]);
  expect((await segments())[0].color).not.toBe(normal[0].color);
  await expect(page.getByTestId('webgl-render-host').locator('canvas')).toBeVisible();
  expect(await page.evaluate(() => window.__webglReady && Boolean(window.__webglRenderer))).toBe(
    true
  );
  await page.mouse.move(10, 10);
  await expect.poll(segments).toEqual([]);

  await page.evaluate(() => {
    const proof = window as unknown as {
      __assemblySourceNavigation?: { entityId: string; start: number; end: number }[];
    };
    proof.__assemblySourceNavigation = [];
    window.__canvasStore.subscribe((state) => {
      for (const panel of Object.values(state.panels)) {
        for (const tab of panel.tabs) {
          const range = tab.viewState?.highlightRange;
          if (tab.type === 'sequence' && range)
            proof.__assemblySourceNavigation?.push({
              entityId: tab.entityId,
              start: range.start,
              end: range.end,
            });
        }
      }
    });
  });

  for (const [index, part] of parts.entries()) {
    await history.getByRole('button', { name: `Open source ${part.sourceSequenceName}` }).click();
    await expect
      .poll(() =>
        page.evaluate(() => {
          const state = window.__canvasStore.getState();
          const panel = state.panels[state.focusedPanelId];
          const active = panel.tabs.find((tab) => tab.id === panel.activeTabId);
          return {
            type: active?.type,
            label: active?.label,
          };
        })
      )
      .toEqual({
        type: 'sequence',
        label: `history-source-${index + 1}`,
      });
    await expect(page.getByTestId('sequence-loaded')).toBeVisible();
    await expect(page.getByTestId('sequence-info-path')).toHaveText(`history-source-${index + 1}`);
    await expect(page.getByTestId('sequence-info-bar')).toContainText(
      `${part.sequence.length.toLocaleString()} bp`
    );
    await expect
      .poll(() =>
        page.evaluate(async () => {
          const state = window.__canvasStore.getState();
          const panel = state.panels[state.focusedPanelId];
          const active = panel.tabs.find((tab) => tab.id === panel.activeTabId);
          if (!active) return null;
          const files = await window.electronAPI.db.select<{ path: string }[]>(
            'SELECT path FROM catalog_entity_files WHERE entity_id = ? AND status = ?',
            [active.entityId, 'current']
          );
          return files[0]?.path;
        })
      )
      .toBe(ownedSources[index].packageRoot);
    const sourceId = await page.evaluate(() => {
      const state = window.__canvasStore.getState();
      const panel = state.panels[state.focusedPanelId];
      return panel.tabs.find((tab) => tab.id === panel.activeTabId)?.entityId;
    });
    if (!sourceId) throw new Error('The opened assembly source has no document identity.');
    expect(sourceId).toBe(part.sourceSequenceId);
    await expect
      .poll(() =>
        page.evaluate(
          (id) =>
            (
              window as unknown as {
                __test: {
                  getSequenceStore(): { sequences: Record<string, { sequence: string }> };
                };
              }
            ).__test.getSequenceStore().sequences[id]?.sequence,
          sourceId
        )
      )
      .toBe(part.sequence);
    expect(
      await page.evaluate(
        () =>
          (window as unknown as { __assemblySourceNavigation: unknown[] })
            .__assemblySourceNavigation
      )
    ).toContainEqual({ entityId: sourceId, start: 0, end: part.sequence.length - 1 });
    await expect
      .poll(() =>
        page.evaluate(
          () =>
            Object.values(window.__canvasStore.getState().panels)
              .flatMap((panel) => panel.tabs)
              .filter((tab) => tab.type === 'sequence').length
        )
      )
      .toBe(index + 2);
    await page.evaluate((id) => {
      const state = window.__canvasStore.getState();
      const tab = state.findTab('sequence', id);
      if (!tab) throw new Error('Product tab is missing.');
      state.setActiveTab(tab.panelId, tab.tabId);
    }, document.id);
    await expect(history).toBeVisible();
    await expect(history.getByRole('alert')).toHaveCount(0);
  }
  await drawer.getByRole('button', { name: 'Close metadata' }).click();
  await page.getByTestId('toolbar-metadata').click();
  await expect(savedView).toBeVisible();
  await savedView.getByTestId('metadata-edit-assembly').click();
  await expect(page.getByTestId('assembly-return-to-sequence')).toBeVisible();
  const editingTab = await page.evaluate(() => {
    const state = window.__canvasStore.getState();
    const panel = state.panels[state.focusedPanelId];
    return panel.tabs.find((tab) => tab.id === panel.activeTabId);
  });
  expect(editingTab).toMatchObject({
    id: originalTab.activeTabId,
    entityId: document.id,
    type: 'sequence',
  });
  expect(editingTab?.assemblyEditDesignId).toBeTruthy();
  const withCopy = parseSequencePackageDocument(readFileSync(markerPath, 'utf8'));
  expect(
    withCopy.members.some(
      (member) => member.role === 'assembly-working-copy' && member.path.startsWith('contents/')
    )
  ).toBe(true);
  await page.getByTestId('assembly-return-to-sequence').click();
  await page.getByTestId('toolbar-git-history').click();
  const compose = page.getByTestId('history-compose-assembly');
  await expect(compose.getByTestId('assembly-stage-target')).toContainText(
    'Continue existing copy'
  );
  await compose.getByRole('button', { name: 'Add historical piece' }).click();
  await compose.getByRole('combobox', { name: 'Target slot 1' }).selectOption({ index: 1 });
  await compose.getByRole('combobox', { name: 'Saved source 1' }).selectOption({ index: 1 });
  await compose.getByRole('button', { name: 'Preview composition' }).click();
  await expect(compose.getByTestId('assembly-composition-ready')).toBeVisible();
  const revisionCountBeforeStage = parseSequencePackageDocument(readFileSync(markerPath, 'utf8'))
    .versionHistory.revisions.length;
  await compose.getByRole('button', { name: 'Stage in Assembly' }).click();
  await expect(page.getByTestId('assembly-return-to-sequence')).toBeVisible();
  const stagedTab = await page.evaluate((id) => {
    const state = window.__canvasStore.getState();
    const found = state.findTab('sequence', id);
    return found ? state.panels[found.panelId].tabs.find((tab) => tab.id === found.tabId) : null;
  }, document.id);
  expect(stagedTab).toMatchObject({ id: originalTab.activeTabId });
  expect(stagedTab?.assemblyEditDesignId).toBeTruthy();
  const afterStage = parseSequencePackageDocument(readFileSync(markerPath, 'utf8'));
  expect(afterStage.versionHistory.revisions.length).toBe(revisionCountBeforeStage);
  expect(
    afterStage.members.filter((member) => member.role === 'assembly-working-copy')
  ).toHaveLength(1);
  await page.getByTestId('assembly-return-to-sequence').click();
  await page.getByTestId('sequence-edit-button').click();
  await page.getByTestId('sequence-renderer-visibility-sequence').click();
  await page
    .locator('[data-testid="sequence-viewer-container"] canvas')
    .first()
    .click({ position: { x: 100, y: 50 }, force: true });
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur?.());
  await page.evaluate((documentId) => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (window as unknown as DesktopTestWindow).__test
      .getSequenceStore()
      .dispatchEdit(documentId, { type: 'SET_CURSOR', position: 0 });
  }, document.id);
  await page.keyboard.type('T');
  await expect
    .poll(() =>
      page.evaluate((id) => {
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        return (window as unknown as DesktopTestWindow).__test.getSequenceStore().dirtyPaths[id];
      }, document.id)
    )
    .toBe(true);
  await metadataTool.click();
  await savedView.getByTestId('metadata-edit-assembly').click();
  await expect(editDecision).toBeVisible();
  await editDecision.getByRole('button', { name: 'Save changes' }).click();
  await expect(editDecision).toHaveCount(0);
  await expect(page.getByTestId('assembly-return-to-sequence')).toBeVisible();
  await expect
    .poll(
      () =>
        parseSequencePackageDocument(readFileSync(markerPath, 'utf8')).versionHistory.revisions.at(
          -1
        )?.kind
    )
    .toBe('sequence-save');
  await page.getByTestId('assembly-return-to-sequence').click();
  await page.getByTestId('sequence-edit-button').click();
  await page.getByTestId('sequence-renderer-visibility-sequence').click();
  await page
    .locator('[data-testid="sequence-viewer-container"] canvas')
    .first()
    .click({ position: { x: 100, y: 50 }, force: true });
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur?.());
  await page.evaluate((documentId) => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (window as unknown as DesktopTestWindow).__test
      .getSequenceStore()
      .dispatchEdit(documentId, { type: 'SET_CURSOR', position: 0 });
  }, document.id);
  await page.keyboard.type('A');
  const savedProductBeforeDiscard = readFileSync(productPath);
  await metadataTool.click();
  await savedView.getByTestId('metadata-edit-assembly').click();
  await expect(editDecision).toBeVisible();
  await editDecision.getByRole('button', { name: 'Discard changes' }).click();
  await expect(editDecision).toHaveCount(0);
  await expect(page.getByTestId('assembly-return-to-sequence')).toBeVisible();
  expect(readFileSync(productPath)).toEqual(savedProductBeforeDiscard);
  expect(
    await page.evaluate((id) => {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      return (
        (window as unknown as DesktopTestWindow).__test.getSequenceStore().dirtyPaths[id] === true
      );
    }, document.id)
  ).toBe(false);
  expect(errors).toEqual([]);
});

test('a packaged sequencing review reopens in Alignments without a sidecar', async ({ page }) => {
  test.setTimeout(90_000);
  await page.waitForFunction(() => Boolean(window.__scenarios?.applyDevScenarioPreset));
  const root = (await applySequenceMetadataScenario(page)).path;
  await closePreparedScenarioMetadata(page);
  const packageRoot = join(root, 'sequences', 'pUC19-package');
  const productPath = join(packageRoot, 'physical-pUC19.gb');
  const marker = parseSequencePackageDocument(
    readFileSync(join(packageRoot, '.forge', 'plasmid.json'), 'utf8')
  );
  const queryPath = join(packageRoot, 'contents', 'review-read.fasta');
  mkdirSync(dirname(queryPath), { recursive: true });
  writeFileSync(queryPath, '>review-read\nAACC\n');
  const request = {
    workspaceRoot: root,
    packageRoot,
    packageId: marker.id,
    sourcePath: productPath,
    sessionId: 'review-session',
    session: {
      name: 'Package-owned review',
      mode: 'one-per-clone' as const,
      createdAt: '2026-09-28T00:00:00Z',
    },
    runId: 'review-run',
    queries: [{ id: 'review-query', label: 'Frozen read', path: queryPath }],
  };
  const prepared = await page.evaluate(
    (input) => window.electronAPI.fs.prepareSequenceEvidenceRun(input),
    request
  );
  const inputRevision = `pairwise-session-alignment-v1:sha256:${'a'.repeat(64)}`;
  await page.evaluate((input) => window.electronAPI.fs.activateSequenceEvidenceRun(input), {
    ...request,
    managedOperationId: 'review-operation',
    inputRevision,
  });
  const result = {
    inputRevision,
    referenceRevision: prepared.run.reference.sequenceRevision,
    results: [
      {
        queryId: 'review-query',
        queryRevision: `pairwise-query-v1:sha256:${createHash('sha256').update(JSON.stringify('AACC')).digest('hex')}`,
        alignment: {
          aligned_query: 'AACC',
          aligned_reference: 'AACC',
          identity: 100,
          mutations: [],
          alignment_length: 4,
        },
      },
    ],
  };
  await page.evaluate((input) => window.electronAPI.fs.completeSequenceEvidenceRun(input), {
    ...request,
    managedOperationId: 'review-operation',
    inputRevision,
    result,
  });
  await page.evaluate((input) => window.electronAPI.fs.appendSequenceEvidenceState(input), {
    workspaceRoot: root,
    packageRoot,
    packageId: marker.id,
    runId: 'review-run',
    stateId: 'review-state',
    classifier: 'mutation-impact-v1',
    session: { ...request.session, archived: false },
    tracks: [
      {
        queryId: 'review-query',
        label: 'Frozen read',
        alignment: {
          alignedReference: 'AACC',
          alignedQuery: 'AACC',
          identity: 100,
          coverageStart: 1,
          coverageEnd: 4,
          algorithm: 'pairwise',
        },
        mutations: [],
        status: 'pass',
        userStatus: 'variants',
        userOverrideReason: 'Historical review',
        alignedAt: '2026-09-28T00:00:00Z',
      },
    ],
  } satisfies AppendSequenceEvidenceStateRequest);
  await page.getByTestId('toolbar-alignments').click();
  await expect(page.getByText('Package-owned review').first()).toBeVisible();
  await expect(page.getByText('Frozen read').first()).toBeVisible();
  const observed = await page.evaluate((documentId) => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const state = (window as unknown as DesktopTestWindow).__storeRefs.verificationStore.getState();
    return state.verificationState[documentId]?.sessions[0]?.tracks[0];
  }, marker.id);
  expect(observed).toMatchObject({
    evidenceRunId: 'review-run',
    userStatus: 'variants',
    testedReference: { checkpointId: prepared.run.reference.checkpointId },
  });
  const row = page.locator('[data-testid="alignment-clone-row"][data-track-label="Frozen read"]');
  await row.getByTitle(/Override: variants/).click();
  const reason = 'Reviewed through the visible menu';
  await page.getByPlaceholder('Reason (optional)').fill(reason);

  await page.getByRole('button', { name: 'Pass', exact: true }).click();
  await expect(row.getByTitle(new RegExp(`Override: pass.*${reason}`))).toBeVisible();
  await expect
    .poll(() => {
      const saved = parseSequencePackageDocument(
        readFileSync(join(packageRoot, '.forge', 'plasmid.json'), 'utf8')
      );
      const state = saved.evidenceRuns?.find((run) => run.id === request.runId)?.states?.at(-1);
      return state
        ? readFileSync(fromPackageRelative(state.artifact.path, packageRoot), 'utf8').includes(
            reason
          )
        : false;
    })
    .toBe(true);
});

test('Save and selective product Restore publish inspectable versions of the same package', async ({
  page,
  electronApp,
}) => {
  test.setTimeout(90_000);
  await page.waitForFunction(() => Boolean(window.__scenarios?.applyDevScenarioPreset));
  const root = (await applySequenceMetadataScenario(page)).path;
  await closePreparedScenarioMetadata(page);
  const packageRoot = join(root, 'sequences', 'pUC19-package');
  const markerPath = join(packageRoot, '.forge', 'plasmid.json');
  const markerBefore = parseSequencePackageDocument(readFileSync(markerPath, 'utf8'));
  const productPath = join(packageRoot, markerBefore.product.file);
  const productBefore = readFileSync(productPath, 'utf8');
  const tabBefore = await page.evaluate(
    (id) => window.__canvasStore.getState().findTab('sequence', id)?.tabId,
    markerBefore.id
  );
  await page.getByTestId('sequence-edit-button').click();
  await expect(page.getByTestId('edit-mode-bar')).toBeVisible();
  await page
    .locator('[data-testid="sequence-viewer-container"] canvas')
    .first()
    .click({
      position: { x: 100, y: 50 },
      force: true,
    });
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur?.());
  await page.evaluate((documentId) => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (window as unknown as DesktopTestWindow).__test
      .getSequenceStore()
      .dispatchEdit(documentId, { type: 'SET_CURSOR', position: 0 });
  }, markerBefore.id);
  await page.keyboard.type('T');
  await expect
    .poll(() =>
      page.evaluate((documentId) => {
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const store = (window as unknown as DesktopTestWindow).__test.getSequenceStore();
        return store.dirtyPaths[documentId] === true;
      }, markerBefore.id)
    )
    .toBe(true);
  await page.getByTestId('edit-mode-save-btn').click();
  await expect(page.getByTestId('edit-mode-bar')).toHaveCount(0);
  await expect
    .poll(
      () =>
        parseSequencePackageDocument(readFileSync(markerPath, 'utf8')).versionHistory.revisions
          .length
    )
    .toBe(2);
  const saved = parseSequencePackageDocument(readFileSync(markerPath, 'utf8'));
  expect(saved.id).toBe(markerBefore.id);
  expect(saved.versionHistory.revisions.map((revision) => revision.kind)).toEqual([
    'adopted',
    'sequence-save',
  ]);
  expect(readFileSync(productPath, 'utf8')).not.toBe(productBefore);
  const originalRevision = saved.versionHistory.revisions[0];
  expect(
    readFileSync(fromPackageRelative(originalRevision.productSnapshot.path, packageRoot), 'utf8')
  ).toBe(productBefore);

  await page.getByTestId('toolbar-git-history').click();
  const history = page.getByTestId('sequence-package-history');
  await expect(history.getByTestId(`history-revision-${originalRevision.id}`)).toBeVisible();
  await history
    .getByRole('combobox', { name: 'Choose source for Complete sequence product snapshot' })
    .click();
  await page
    .getByTestId('restore-source-options-product')
    .getByRole('option', { name: /Earlier saved sequence/ })
    .click();
  await history.getByRole('button', { name: 'Preview Restore' }).click();
  await expect(history.getByTestId('restore-preview')).toContainText('1 item will change');
  const gateKey = `selective-restore-result-${randomUUID()}`;
  await electronApp.evaluate(
    ({ ipcMain }, { key, packageRoot }) => {
      type Handler = (event: Electron.IpcMainInvokeEvent, ...args: unknown[]) => unknown;
      const handlers = (ipcMain as unknown as { _invokeHandlers: Map<string, Handler> })
        ._invokeHandlers;
      const channel = 'fs:applySequenceRestore';
      const original = handlers.get(channel);
      if (!original) throw new Error('Native sequence Restore handler is unavailable');
      let release!: () => void;
      const gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      Reflect.set(globalThis, key, () => {
        handlers.set(channel, original);
        release();
        Reflect.deleteProperty(globalThis, key);
      });
      handlers.set(channel, async (event, ...args) => {
        const result = await original(event, ...args);
        const request = args[0];
        if (
          request &&
          typeof request === 'object' &&
          'packageRoot' in request &&
          request.packageRoot === packageRoot
        ) {
          await gate;
        }
        return result;
      });
    },
    { key: gateKey, packageRoot }
  );
  try {
    await history.getByRole('button', { name: 'Restore as new version' }).click();
    await expect
      .poll(() => {
        const current = parseSequencePackageDocument(readFileSync(markerPath, 'utf8'));
        return {
          count: current.versionHistory.revisions.length,
          kind: current.versionHistory.revisions.at(-1)?.kind,
          parent: current.versionHistory.revisions.at(-1)?.parentId,
        };
      })
      .toEqual({ count: 3, kind: 'restore', parent: saved.versionHistory.headId });
    const published = parseSequencePackageDocument(readFileSync(markerPath, 'utf8'));
    await page.evaluate((path) => {
      window.dispatchEvent(
        new CustomEvent('waypoint:workspace-files-changed', { detail: { path } })
      );
    }, packageRoot);
    await expect(
      history.getByTestId(`history-revision-${published.versionHistory.headId}`)
    ).toBeVisible();
    await expect(history.getByTestId(`history-revision-${originalRevision.id}`)).toBeDisabled();
  } finally {
    await electronApp.evaluate((_electron, key) => Reflect.get(globalThis, key)(), gateKey);
  }
  const restored = parseSequencePackageDocument(readFileSync(markerPath, 'utf8'));
  expect(restored.versionHistory.revisions.at(-1)?.sources?.product?.revisionId).toBe(
    originalRevision.id
  );
  expect(readFileSync(productPath, 'utf8')).toBe(productBefore);
  expect(
    await page.evaluate(
      (id) => window.__canvasStore.getState().findTab('sequence', id)?.tabId,
      markerBefore.id
    )
  ).toBe(tabBefore);
  await expect(history.getByRole('button', { name: 'Restore as new version' })).toHaveCount(0);
  await history.getByTestId(`history-revision-${saved.versionHistory.headId}`).click();
  await expect(history.getByTestId('history-selected-details')).toContainText(
    saved.versionHistory.headId!
  );
  await history.getByTestId(`history-revision-${originalRevision.id}`).click();
  await expect(history.getByTestId('history-selected-details')).toContainText(originalRevision.id);
});

test('History restores one saved annotation without replacing the sequence or its peers', async ({
  page,
}) => {
  test.setTimeout(90_000);
  await page.waitForFunction(() => Boolean(window.__scenarios?.applyDevScenarioPreset));
  const root = (await applySequenceMetadataScenario(page)).path;
  await closePreparedScenarioMetadata(page);
  const packageRoot = join(root, 'sequences', 'pUC19-package');
  const markerPath = join(packageRoot, '.forge', 'plasmid.json');
  const marker = parseSequencePackageDocument(readFileSync(markerPath, 'utf8'));
  const productPath = join(packageRoot, marker.product.file);
  const oldContent = ensureManagedGenBankAnnotationIds(
    readFileSync(productPath, 'utf8'),
    randomUUID
  );
  const markerAnnotation = listManagedGenBankAnnotations(oldContent).find(
    (annotation) => annotation.name === 'lacZ-alpha'
  );
  if (!markerAnnotation) throw new Error('The managed lacZ-alpha annotation is unavailable.');
  expect(markerAnnotation.name).toBe('lacZ-alpha');
  const changedContent = oldContent.replace('/label="lacZ-alpha"', '/label="Changed marker"');
  expect(changedContent).not.toBe(oldContent);
  const before = await prepareSequencePackageRevision({
    current: null,
    currentProductContent: null,
    next: marker,
    nextProductContent: oldContent,
    kind: 'sequence-save',
    operationId: 'annotation-before',
    revisionId: 'annotation-before',
  });
  const after = await prepareSequencePackageRevision({
    current: before.document,
    currentProductContent: oldContent,
    next: before.document,
    nextProductContent: changedContent,
    kind: 'sequence-save',
    operationId: 'annotation-after',
    revisionId: 'annotation-after',
  });
  for (const snapshot of [...before.snapshots, ...after.snapshots]) {
    const path = fromPackageRelative(snapshot.path, packageRoot);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, snapshot.content);
  }
  writeFileSync(productPath, changedContent);
  writeFileSync(markerPath, serializeSequencePackageDocument(after.document));
  await page.evaluate((path) => {
    window.dispatchEvent(new CustomEvent('waypoint:workspace-files-changed', { detail: { path } }));
  }, packageRoot);
  await page.getByTestId('toolbar-git-history').click();
  const history = page.getByTestId('sequence-package-history');
  await expect(history.getByTestId('history-revision-annotation-before')).toBeVisible();
  await history
    .getByRole('combobox', { name: 'Choose source for Annotation: Changed marker' })
    .click();
  await page
    .getByTestId(`restore-source-options-annotation:${markerAnnotation.id}`)
    .getByRole('option', { name: /Sequence saved/ })
    .last()
    .click();
  await history.getByRole('button', { name: 'Preview Restore' }).click();
  await expect(history.getByTestId('restore-preview')).toContainText('1 item will change');
  await history.getByRole('button', { name: 'Restore as new version' }).click();
  await expect
    .poll(
      () =>
        parseSequencePackageDocument(readFileSync(markerPath, 'utf8')).versionHistory.revisions
          .length
    )
    .toBe(3);
  expect(readFileSync(productPath, 'utf8')).toBe(oldContent);
  const restored = parseSequencePackageDocument(readFileSync(markerPath, 'utf8'));
  expect(restored.versionHistory.revisions.at(-1)?.sources).toMatchObject({
    [`annotation:${markerAnnotation.id}`]: { revisionId: 'annotation-before' },
  });
});

test('History detaches and restores one package-owned user attachment', async ({ page }) => {
  test.setTimeout(90_000);
  await page.waitForFunction(() => Boolean(window.__scenarios?.applyDevScenarioPreset));
  const root = (await applySequenceMetadataScenario(page)).path;
  await closePreparedScenarioMetadata(page);
  const packageRoot = join(root, 'sequences', 'pUC19-package');
  const markerPath = join(packageRoot, '.forge', 'plasmid.json');
  const marker = parseSequencePackageDocument(readFileSync(markerPath, 'utf8'));
  const productPath = join(packageRoot, marker.product.file);
  const productBefore = readFileSync(productPath);
  const attachmentBytes = Buffer.from([0, 255, 71, 80, 75]);
  const member = {
    id: randomUUID(),
    role: 'user' as const,
    path: 'contents/history-trace.bin',
    replaceable: false,
    createdAt: '2026-09-30T00:00:00Z',
  };
  const attachmentDigest = `sha256:${createHash('sha256').update(attachmentBytes).digest('hex')}`;
  const initial = await prepareSequencePackageRevision({
    current: null,
    currentProductContent: null,
    next: {
      ...marker,
      members: [...marker.members, member],
      userAttachments: { trace: { memberId: member.id, sha256: attachmentDigest } },
    },
    nextProductContent: productBefore.toString('utf8'),
    kind: 'member-update',
    operationId: 'attachment-before',
    revisionId: 'attachment-before',
  });
  for (const snapshot of initial.snapshots) {
    const path = fromPackageRelative(snapshot.path, packageRoot);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, snapshot.content);
  }
  const attachmentPath = fromPackageRelative(member.path, packageRoot);
  mkdirSync(dirname(attachmentPath), { recursive: true });
  writeFileSync(attachmentPath, attachmentBytes);
  writeFileSync(markerPath, serializeSequencePackageDocument(initial.document));
  await page.evaluate((path) => {
    window.dispatchEvent(new CustomEvent('waypoint:workspace-files-changed', { detail: { path } }));
  }, packageRoot);
  const originalTab = await page.evaluate(
    (id) => window.__canvasStore.getState().findTab('sequence', id)?.tabId,
    marker.id
  );
  await page.getByTestId('toolbar-git-history').click();
  const history = page.getByTestId('sequence-package-history');
  await expect(history.getByTestId('attachment-trace')).toBeVisible();
  await history.getByTestId('attachment-trace').getByRole('button', { name: 'Detach' }).click();
  await expect(history.getByTestId('attachment-preview')).toContainText('Preview detach');
  expect(
    parseSequencePackageDocument(readFileSync(markerPath, 'utf8')).userAttachments.trace
  ).toBeDefined();
  await history.getByRole('button', { name: 'Confirm attachment change' }).click();
  await expect
    .poll(() => {
      const current = parseSequencePackageDocument(readFileSync(markerPath, 'utf8'));
      return {
        count: current.versionHistory.revisions.length,
        present: Boolean(current.userAttachments.trace),
      };
    })
    .toEqual({ count: 2, present: false });
  expect(readFileSync(attachmentPath)).toEqual(attachmentBytes);
  expect(readFileSync(productPath)).toEqual(productBefore);
  await history.getByRole('combobox', { name: 'Choose source for Attachment trace' }).click();
  await page
    .getByTestId('restore-source-options-user-attachment:trace')
    .getByRole('option', { name: /Attachment updated/ })
    .last()
    .click();
  await history.getByRole('button', { name: 'Preview Restore' }).click();
  await expect(history.getByTestId('restore-preview')).toContainText('1 item will change');
  await history.getByRole('button', { name: 'Restore as new version' }).click();
  await expect
    .poll(() => {
      const current = parseSequencePackageDocument(readFileSync(markerPath, 'utf8'));
      return {
        count: current.versionHistory.revisions.length,
        kind: current.versionHistory.revisions.at(-1)?.kind,
        attachment: current.userAttachments.trace,
      };
    })
    .toEqual({
      count: 3,
      kind: 'restore',
      attachment: { memberId: member.id, sha256: attachmentDigest },
    });
  expect(readFileSync(productPath)).toEqual(productBefore);
  expect(readFileSync(attachmentPath)).toEqual(attachmentBytes);
  expect(
    await page.evaluate(
      (id) => window.__canvasStore.getState().findTab('sequence', id)?.tabId,
      marker.id
    )
  ).toBe(originalTab);
});

test('History reloads an externally saved revision before attaching binary bytes', async ({
  page,
  electronApp,
}) => {
  await page.waitForFunction(() => Boolean(window.__scenarios?.applyDevScenarioPreset));
  const root = (await applySequenceMetadataScenario(page)).path;
  await closePreparedScenarioMetadata(page);
  const packageRoot = join(root, 'sequences', 'pUC19-package');
  const markerPath = join(packageRoot, '.forge', 'plasmid.json');
  const marker = parseSequencePackageDocument(readFileSync(markerPath, 'utf8'));
  const productPath = join(packageRoot, marker.product.file);
  const productBefore = readFileSync(productPath);
  const initial = await prepareSequencePackageRevision({
    current: null,
    currentProductContent: null,
    next: marker,
    nextProductContent: productBefore.toString('utf8'),
    kind: 'sequence-save',
    operationId: 'binary-attachment-before',
    revisionId: 'binary-attachment-before',
  });
  for (const snapshot of initial.snapshots) {
    const path = fromPackageRelative(snapshot.path, packageRoot);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, snapshot.content);
  }
  const initialMarker = serializeSequencePackageDocument(initial.document);
  writeFileSync(markerPath, initialMarker);
  const sourceBytes = Buffer.from([0, 1, 255, 17, 42, 0]);
  const sourcePath = join(root, 'binary-attachment-input.bin');
  writeFileSync(sourcePath, sourceBytes);
  await page.evaluate((path) => {
    window.dispatchEvent(new CustomEvent('waypoint:workspace-files-changed', { detail: { path } }));
  }, packageRoot);
  await page.getByTestId('toolbar-git-history').click();
  await expect(page.getByTestId('history-revision-binary-attachment-before')).toBeVisible();
  await page.getByTestId('toolbar-git-history').click();

  const external = await prepareSequencePackageRevision({
    current: initial.document,
    currentProductContent: productBefore.toString('utf8'),
    next: { ...initial.document, name: 'Saved by another view' },
    nextProductContent: productBefore.toString('utf8'),
    kind: 'metadata-update',
    operationId: 'binary-attachment-external-save',
    revisionId: 'binary-attachment-external-save',
  });
  for (const snapshot of external.snapshots) {
    const path = fromPackageRelative(snapshot.path, packageRoot);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, snapshot.content);
  }
  const externalMarker = serializeSequencePackageDocument(external.document);
  writeFileSync(markerPath, externalMarker);
  await electronApp.evaluate(({ dialog }, filePath) => {
    const state = globalThis as typeof globalThis & {
      __binaryAttachmentOriginalDialog?: typeof dialog.showOpenDialog;
    };
    state.__binaryAttachmentOriginalDialog = dialog.showOpenDialog;
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [filePath] });
  }, sourcePath);
  try {
    await page.getByTestId('toolbar-git-history').click();
    const attachments = page
      .getByTestId('sequence-package-history')
      .getByRole('region', { name: 'Package attachments' });
    await attachments.getByRole('button', { name: 'Attach file', exact: true }).click();
    await expect(
      attachments.locator('[data-testid="attachment-preview"], [role="alert"]')
    ).toBeVisible();
    expect(await attachments.getByRole('alert').allTextContents()).toEqual([]);
    await expect(attachments.getByTestId('attachment-preview')).toContainText('Preview attach');
    expect(readFileSync(markerPath, 'utf8')).toBe(externalMarker);
    await attachments.getByRole('button', { name: 'Confirm attachment change' }).click();
    await expect(attachments.getByTestId('attachment-preview')).toHaveCount(0);
    expect(await attachments.getByRole('alert').allTextContents()).toEqual([]);
    const after = parseSequencePackageDocument(readFileSync(markerPath, 'utf8'));
    expect(after.id).toBe(marker.id);
    expect(after.name).toBe('Saved by another view');
    expect(after.versionHistory.revisions).toHaveLength(3);
    expect(Object.values(after.userAttachments)).toHaveLength(1);
    const [attachment] = Object.values(after.userAttachments);
    expect(attachment.sha256).toBe(
      `sha256:${createHash('sha256').update(sourceBytes).digest('hex')}`
    );
    const member = after.members.find((entry) => entry.id === attachment.memberId);
    if (!member) throw new Error('The attachment has no retained package member.');
    expect(readFileSync(fromPackageRelative(member.path, packageRoot))).toEqual(sourceBytes);
    expect(readFileSync(productPath)).toEqual(productBefore);
  } finally {
    await electronApp.evaluate(({ dialog }) => {
      const state = globalThis as typeof globalThis & {
        __binaryAttachmentOriginalDialog?: typeof dialog.showOpenDialog;
      };
      if (state.__binaryAttachmentOriginalDialog) {
        dialog.showOpenDialog = state.__binaryAttachmentOriginalDialog;
        delete state.__binaryAttachmentOriginalDialog;
      }
    });
  }
});

test('agent attachment Preview and Apply use the real bridge and package publisher', async ({
  electronApp,
  page,
  sidecarRuntime,
}) => {
  test.setTimeout(90_000);
  await page.waitForFunction(() => Boolean(window.__scenarios?.applyDevScenarioPreset));
  const folder = await applySequenceMetadataScenario(page);
  await closePreparedScenarioMetadata(page);
  const packageRoot = join(folder.path, 'sequences', 'pUC19-package');
  const markerPath = join(packageRoot, '.forge', 'plasmid.json');
  const marker = parseSequencePackageDocument(readFileSync(markerPath, 'utf8'));
  const productPath = join(packageRoot, marker.product.file);
  const productBefore = readFileSync(productPath);
  const initial = await prepareSequencePackageRevision({
    current: null,
    currentProductContent: null,
    next: marker,
    nextProductContent: productBefore.toString('utf8'),
    kind: 'sequence-save',
    operationId: 'agent-attachment-baseline',
    revisionId: 'agent-attachment-baseline',
  });
  for (const snapshot of initial.snapshots) {
    const path = fromPackageRelative(snapshot.path, packageRoot);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, snapshot.content);
  }
  writeFileSync(markerPath, serializeSequencePackageDocument(initial.document));
  const inputBytes = Buffer.from([0, 1, 255, 2]);
  writeFileSync(join(folder.path, 'agent-input.bin'), inputBytes);
  await page.evaluate((path) => {
    window.dispatchEvent(new CustomEvent('waypoint:workspace-files-changed', { detail: { path } }));
  }, packageRoot);
  await page.getByTestId('toolbar-git-history').click();
  await expect(page.getByTestId('history-revision-agent-attachment-baseline')).toBeVisible();
  const originalTab = await page.evaluate(
    (id) => window.__canvasStore.getState().findTab('sequence', id)?.tabId,
    marker.id
  );
  await expect
    .poll(
      async () => {
        const state = await electronApp.evaluate(
          () =>
            (
              globalThis as unknown as {
                __waypointTest: { getSidecarSessionState(): { state: string } };
              }
            ).__waypointTest.getSidecarSessionState().state
        );
        if (state !== 'ready') return { state, healthy: false };
        const healthy = await fetch(`http://127.0.0.1:${sidecarRuntime.apiPort}/health`)
          .then((response) => response.ok)
          .catch(() => false);
        return { state, healthy };
      },
      { timeout: 60_000 }
    )
    .toEqual({ state: 'ready', healthy: true });
  type BridgeResponse = {
    ok: boolean;
    result?: Record<string, unknown>;
    error?: { code?: string; message?: string };
  };
  const call = (toolName: string, args: unknown) =>
    electronApp.evaluate(
      async (_electron, request) => {
        const bridge = (
          globalThis as unknown as {
            __waypointTest: { callRendererToolForTest(input: typeof request): Promise<unknown> };
          }
        ).__waypointTest;
        return bridge.callRendererToolForTest(request);
      },
      {
        turnId: 'sequence-agent-attachment',
        toolName,
        args,
        actionId: randomUUID(),
        auditMode: 'local' as const,
      }
    ) as Promise<BridgeResponse>;
  const sourcePath = `${folder.name}/agent-input.bin`;
  const preview = await call('preview_sequence_user_attachment_mutation', {
    documentId: marker.id,
    kind: 'attach',
    sourcePath,
  });
  expect(preview).toMatchObject({ ok: true });
  expect(preview.result).toMatchObject({
    ok: true,
    documentId: marker.id,
    kind: 'attach',
    sourceSha256: `sha256:${createHash('sha256').update(inputBytes).digest('hex')}`,
  });
  expect(preview.result).not.toHaveProperty('sourcePath');
  const { ok: _previewOk, ...reviewed } = preview.result!;
  const applyArgs = { ...reviewed, sourcePath };
  const applied = await call('apply_sequence_user_attachment_mutation', applyArgs);
  expect(applied).toMatchObject({
    ok: true,
    result: { ok: true, durableStage: 'package-revision-published', alreadyPublished: false },
  });
  const saved = parseSequencePackageDocument(readFileSync(markerPath, 'utf8'));
  const attachmentId = String(reviewed.attachmentId);
  const attached = saved.userAttachments[attachmentId];
  expect(saved.versionHistory.revisions).toHaveLength(2);
  expect(attached.sha256).toBe(reviewed.sourceSha256);
  const member = saved.members.find((candidate) => candidate.id === attached.memberId);
  expect(member?.path).toMatch(/^contents\/user-attachment-/);
  expect(readFileSync(fromPackageRelative(member!.path, packageRoot))).toEqual(inputBytes);
  const retried = await call('apply_sequence_user_attachment_mutation', applyArgs);
  expect(retried).toMatchObject({
    ok: true,
    result: { ok: true, alreadyPublished: true, revisionId: saved.versionHistory.headId },
  });
  expect(
    parseSequencePackageDocument(readFileSync(markerPath, 'utf8')).versionHistory.revisions
  ).toHaveLength(2);
  expect(readFileSync(productPath)).toEqual(productBefore);
  expect(
    await page.evaluate(
      (id) => window.__canvasStore.getState().findTab('sequence', id)?.tabId,
      marker.id
    )
  ).toBe(originalTab);
});

test('a first managed annotation Save gives the open editor a durable feature identity', async ({
  page,
}) => {
  test.setTimeout(90_000);
  await page.waitForFunction(() => Boolean(window.__scenarios?.applyDevScenarioPreset));
  const root = (await applySequenceMetadataScenario(page)).path;
  const drawer = page.getByTestId('sequence-metadata-drawer');
  await expect(drawer).toBeVisible();
  await drawer.getByRole('button', { name: 'Close metadata' }).click();
  const packageRoot = join(root, 'sequences', 'pUC19-package');
  const markerPath = join(packageRoot, '.forge', 'plasmid.json');
  const marker = parseSequencePackageDocument(readFileSync(markerPath, 'utf8'));
  const productPath = join(packageRoot, marker.product.file);

  const waitForEditorInput = async () =>
    expect
      .poll(() =>
        page.evaluate(
          (id) =>
            (
              window as unknown as {
                __test: { isSequenceEditorInputFrozen(documentId: string): boolean };
              }
            ).__test.isSequenceEditorInputFrozen(id),
          marker.id
        )
      )
      .toBe(false);
  const editName = async (name: string) =>
    page.evaluate(
      ({ id, nextName }) => {
        const store = (
          window as unknown as {
            __test: {
              getSequenceStore(): {
                sequences: Record<string, ReturnType<typeof parseGenBankFull>>;
                updateAnnotation(
                  documentId: string,
                  index: number,
                  patch: {
                    name: string;
                    type: string;
                    direction: 1 | -1 | 0;
                    color: string;
                    start: number;
                    end: number;
                  }
                ): void;
              };
            };
          }
        ).__test.getSequenceStore();
        const annotation = store.sequences[id].annotations[0];
        store.updateAnnotation(id, 0, {
          name: nextName,
          type: annotation.type,
          direction: annotation.direction,
          color: annotation.color ?? '#000000',
          start: annotation.start,
          end: annotation.end,
        });
      },
      { id: marker.id, nextName: name }
    );
  await waitForEditorInput();
  await editName('First saved name');
  await page.keyboard.press('ControlOrMeta+s');
  await expect
    .poll(
      () =>
        parseSequencePackageDocument(readFileSync(markerPath, 'utf8')).versionHistory.revisions
          .length
    )
    .toBe(2);
  const firstId = listManagedGenBankAnnotations(readFileSync(productPath, 'utf8'))[0].id;
  await expect
    .poll(() =>
      page.evaluate(
        (id) =>
          (
            window as unknown as {
              __test: {
                getSequenceStore(): {
                  sequences: Record<
                    string,
                    {
                      annotations: Array<{ qualifiers?: Record<string, string[]> }>;
                    }
                  >;
                };
              };
            }
          ).__test.getSequenceStore().sequences[id].annotations[0].qualifiers?.dnaforge_ann_id?.[0],
        marker.id
      )
    )
    .toBe(firstId);
  await waitForEditorInput();
  await editName('Second saved name');
  await page.keyboard.press('ControlOrMeta+s');
  await expect
    .poll(
      () =>
        parseSequencePackageDocument(readFileSync(markerPath, 'utf8')).versionHistory.revisions
          .length
    )
    .toBe(3);
  expect(listManagedGenBankAnnotations(readFileSync(productPath, 'utf8'))[0].id).toBe(firstId);
});
