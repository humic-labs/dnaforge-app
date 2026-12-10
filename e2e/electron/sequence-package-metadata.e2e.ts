// @electron-lane linux
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { GENBANK_LOCUS_ENCODING_COMMENT, parseGenBankFull } from '@waypoint/sequence-utils';
import { test, expect } from './electron-fixtures';
import { mountedScenarioFolder } from './helpers/mounted-scenario-folder';
import { collectLimsRuntimeFailures } from './lims-shared';

interface ScenarioBridge {
  applyDevScenarioPreset(id: string): Promise<void>;
}

test.describe('sequence package metadata', () => {
  test('renames the package-backed sequence without renaming files and reopens it from Registry', async ({
    page,
  }) => {
    test.setTimeout(90_000);

    await page.waitForFunction(
      () =>
        typeof (window as unknown as { __scenarios?: ScenarioBridge }).__scenarios
          ?.applyDevScenarioPreset === 'function',
      null,
      { timeout: 15_000 }
    );
    await page.evaluate(async () => {
      await (
        window as unknown as { __scenarios: ScenarioBridge }
      ).__scenarios.applyDevScenarioPreset('sequence-package-metadata');
    });
    const workspaceRoot = (await mountedScenarioFolder(page, 'sequence-metadata')).path;

    const packageRoot = join(workspaceRoot, 'sequences', 'pUC19-package');
    const productPath = join(packageRoot, 'physical-pUC19.gb');
    const metaPath = join(packageRoot, '.forge', 'plasmid.json');
    expect(existsSync(productPath)).toBe(true);
    expect(existsSync(metaPath)).toBe(true);
    const original = parseGenBankFull(readFileSync(productPath, 'utf8'));
    const originalBases = original.sequence;
    const originalLocus = original.name;
    expect(originalLocus).toMatch(/^\S+$/);

    await expect(page.getByTestId('sequence-loaded')).toBeVisible({ timeout: 15_000 });
    await expect(
      page.getByTestId('sequence-info-bar').getByRole('button', { name: 'Genetic code' })
    ).toHaveCount(0);
    const drawer = page.getByTestId('sequence-metadata-drawer');
    await expect(drawer).toBeVisible({ timeout: 10_000 });
    await expect(drawer.getByTestId('sequence-metadata-name')).toHaveText('pUC19 sequence');
    await drawer.getByRole('button', { name: 'Close metadata' }).click();
    await expect(drawer).toHaveCount(0);
    await page.getByTestId('toolbar-metadata').click();
    await expect(drawer).toBeVisible();
    await expect(drawer.getByRole('button', { name: 'Edit Genetic code' })).toBeVisible();
    const sequenceName = drawer.getByTestId('sequence-metadata-name');
    await expect(sequenceName).toHaveText('pUC19 sequence');
    await expect(drawer.getByRole('textbox', { name: 'Name' })).toHaveCount(0);
    await expect(drawer.getByTestId('sequence-metadata-size')).toHaveText('2,686 bp');
    await expect(drawer.getByRole('button', { name: 'Edit Topology' })).toHaveText('Circular');
    await expect(drawer.getByText(/Shown in the sequence tab/i)).toHaveCount(0);
    await expect(drawer.getByText(/Files item/i)).toHaveCount(0);
    await expect(drawer.getByText('Description')).toBeVisible();
    await expect(drawer.getByTestId('sequence-metadata-add-field')).toHaveCount(0);

    await drawer.getByTestId('sequence-metadata-rename-button').click();
    const nameEditor = drawer.getByRole('textbox', { name: 'Name' });
    await expect(nameEditor).toBeFocused();
    await nameEditor.fill('Canceled pUC19 sequence');
    await nameEditor.press('Escape');
    await drawer.getByRole('button', { name: 'Edit Topology' }).click();
    await page.getByRole('option', { name: 'Linear', exact: true }).click();
    await drawer.getByRole('button', { name: 'Discard changes' }).click();
    await expect(sequenceName).toHaveText('pUC19 sequence');
    await expect(drawer.getByRole('button', { name: 'Edit Topology' })).toHaveText('Circular');

    await sequenceName.hover();
    await expect(
      drawer.getByTestId('sequence-metadata-rename-button').locator('span').last()
    ).toHaveCSS('opacity', '1');
    await drawer.getByTestId('sequence-metadata-rename-button').click();
    await expect(nameEditor).toBeFocused();
    await nameEditor.press('Escape');
    await drawer.getByRole('button', { name: 'Edit Topology' }).click();
    await page.getByRole('option', { name: 'Linear', exact: true }).click();
    await expect(drawer.getByRole('button', { name: 'Update entity' })).toBeEnabled();

    await drawer.getByRole('button', { name: 'Edit Description' }).click();
    await drawer.getByRole('textbox', { name: /^Description/ }).fill('Package-backed metadata');
    await drawer.getByRole('button', { name: 'Edit Genetic code' }).click();
    await expect(drawer.getByTestId('sequence-metadata-genetic-code')).toBeEnabled();
    await page.getByTestId('genetic-code-option-3').click();
    await expect(drawer.getByTestId('entity-details-panel')).toHaveAttribute(
      'data-editing',
      'true'
    );
    await drawer.getByTestId('sequence-metadata-rename-button').click();
    await nameEditor.fill('Renamed pUC19 sequence');
    await nameEditor.press('Enter');
    await expect(sequenceName).toHaveText('Renamed pUC19 sequence');
    await expect
      .poll(() => JSON.parse(readFileSync(metaPath, 'utf8')).name)
      .toBe('Renamed pUC19 sequence');
    const beforeUpdate = JSON.parse(readFileSync(metaPath, 'utf8'));
    expect(beforeUpdate.product.topology).toBe('circular');
    expect(beforeUpdate.entity.fields.description).toBeUndefined();
    expect(parseGenBankFull(readFileSync(productPath, 'utf8')).chosenGeneticCode).toBeUndefined();
    await expect(drawer.getByRole('button', { name: 'Edit Description' })).toHaveText(
      'Package-backed metadata'
    );
    await expect(drawer.getByRole('button', { name: 'Edit Genetic code' })).toContainText('3 —');
    await expect(drawer.getByRole('button', { name: 'Update entity' })).toBeEnabled();
    await drawer.getByTestId('sequence-metadata-save').click();

    await expect
      .poll(
        () => {
          const marker = JSON.parse(readFileSync(metaPath, 'utf8')) as {
            name?: string;
            product?: { topology?: string };
            entity?: { fields?: Record<string, unknown> };
          };
          return {
            name: marker.name,
            topology: marker.product?.topology,
            description: marker.entity?.fields?.description,
          };
        },
        { timeout: 15_000 }
      )
      .toEqual({
        name: 'Renamed pUC19 sequence',
        topology: 'linear',
        description: 'Package-backed metadata',
      });

    expect(existsSync(join(workspaceRoot, 'sequences', 'pUC19-package'))).toBe(true);
    expect(existsSync(productPath)).toBe(true);
    const productBytes = readFileSync(productPath, 'utf8');
    const locusLine = productBytes.split('\n').find((line) => line.startsWith('LOCUS'));
    expect(locusLine?.split(/\s+/)[1]).toBe(encodeURIComponent(originalLocus));
    expect(locusLine).toMatch(/^LOCUS\s+\S+\s+\d+\s+bp\b.*\blinear\b/i);
    expect(productBytes).toContain(GENBANK_LOCUS_ENCODING_COMMENT);
    expect(productBytes.split(GENBANK_LOCUS_ENCODING_COMMENT)).toHaveLength(2);
    expect(parseGenBankFull(productBytes).name).toBe(originalLocus);
    expect(parseGenBankFull(productBytes).sequence === originalBases).toBe(true);
    expect(parseGenBankFull(productBytes).chosenGeneticCode).toBe(3);
    await expect(page.getByTestId('sequence-minimap')).toHaveAttribute('data-circular', 'false');

    const marker = JSON.parse(readFileSync(metaPath, 'utf8')) as { id: string; name: string };
    await expect
      .poll(
        () =>
          page.evaluate(async (id) => {
            const [entity] = await window.electronAPI.lims.queryEntities({
              id,
              includeArchived: true,
              limit: 1,
            });
            return entity ? { name: entity.name, description: entity.fields.description } : null;
          }, marker.id),
        { timeout: 20_000 }
      )
      .toEqual({ name: 'Renamed pUC19 sequence', description: 'Package-backed metadata' });

    await expect
      .poll(
        () =>
          execFileSync('git', ['status', '--porcelain', '--', 'sequences/pUC19-package'], {
            cwd: workspaceRoot,
            encoding: 'utf8',
          }).trim(),
        { timeout: 15_000 }
      )
      .toBe('');

    await expect(drawer.getByTestId('entity-details-panel')).toHaveAttribute(
      'data-editing',
      'false'
    );
    await drawer.getByRole('button', { name: 'Close metadata' }).click();
    await expect(drawer).toHaveCount(0);
    await page.evaluate((entityId) => {
      const state = window.__canvasStore.getState();
      for (const [panelId, panel] of Object.entries(state.panels)) {
        for (const tab of [...panel.tabs]) {
          if (tab.type === 'sequence' && tab.entityId === entityId) {
            state.closeTab(panelId, tab.id);
          }
        }
      }
    }, marker.id);
    await expect
      .poll(() =>
        page.evaluate(
          (entityId) =>
            Object.values(window.__canvasStore.getState().panels).flatMap((panel) =>
              panel.tabs.filter((tab) => tab.type === 'sequence' && tab.entityId === entityId)
            ).length,
          marker.id
        )
      )
      .toBe(0);

    await page.getByTestId('lims-button').click();
    const registryRow = page.getByTestId(`lims-registry-compact-row-${marker.id}`);
    await expect(registryRow).toContainText('Renamed pUC19 sequence', { timeout: 15_000 });
    await page.getByTestId(`lims-registry-compact-open-${marker.id}`).click();

    await expect(page.getByTestId('sequence-loaded')).toBeVisible({ timeout: 15_000 });
    await expect(page.getByTestId('sequence-info-bar')).toContainText('2,686 bp');
    await page.getByTestId('toolbar-metadata').click();
    await expect(drawer.getByTestId('sequence-metadata-name')).toHaveText('Renamed pUC19 sequence');
    await expect(drawer.getByRole('button', { name: 'Edit Description' })).toHaveText(
      'Package-backed metadata'
    );

    await expect
      .poll(() =>
        page.evaluate(() => {
          const state = window.__canvasStore.getState();
          const sequenceTabs = Object.values(state.panels).flatMap((panel) =>
            panel.tabs.filter((tab) => tab.type === 'sequence')
          );
          return {
            count: sequenceTabs.length,
            entityId: sequenceTabs[0]?.entityId ?? null,
            packageId: sequenceTabs[0]?.sequenceDocument?.packageId ?? null,
          };
        })
      )
      .toEqual({ count: 1, entityId: marker.id, packageId: marker.id });

    const postReopenMissingTabWarnings: string[] = [];
    page.on('console', (message) => {
      const text = message.text();
      if (text.includes('[useTabViewState] Tab not found')) {
        postReopenMissingTabWarnings.push(text);
      }
    });

    const readManagedTabViewState = () =>
      page.evaluate(
        ({ packageId, physicalProductPath }) => {
          const tabs = Object.values(window.__canvasStore.getState().panels).flatMap(
            (panel) => panel.tabs
          );
          const managedTab = tabs.find(
            (tab) => tab.type === 'sequence' && tab.entityId === packageId
          );
          const physicalPathTab = tabs.find(
            (tab) => tab.type === 'sequence' && tab.entityId === physicalProductPath
          );
          return {
            viewState: managedTab?.viewState ?? null,
            physicalPathTabExists: physicalPathTab !== undefined,
          };
        },
        { packageId: marker.id, physicalProductPath: productPath }
      );

    await page.getByTestId('sequence-renderer-visibility-map').click();
    await expect(page.getByTestId('sequence-renderer-visibility-map')).toHaveAttribute(
      'aria-pressed',
      'true'
    );
    await expect
      .poll(async () => (await readManagedTabViewState()).viewState?.sequenceRendererVisibility)
      .toBe('map');

    await page.getByTestId('sequence-map-placement-horizontal').click();
    await expect
      .poll(async () => ({
        visibility: (await readManagedTabViewState()).viewState?.sequenceRendererVisibility,
        layout: (await readManagedTabViewState()).viewState?.sequenceMapLayout,
        renderedLayout: await page
          .getByTestId('sequence-map-surface-layout')
          .getAttribute('data-layout-orientation'),
      }))
      .toEqual({ visibility: 'both', layout: 'horizontal', renderedLayout: 'horizontal' });

    await page.getByTestId('sequence-map-placement-vertical').click();
    await expect
      .poll(async () => ({
        layout: (await readManagedTabViewState()).viewState?.sequenceMapLayout,
        renderedLayout: await page
          .getByTestId('sequence-map-surface-layout')
          .getAttribute('data-layout-orientation'),
      }))
      .toEqual({ layout: 'vertical', renderedLayout: 'vertical' });

    await expect(page.getByTestId('sequence-wrap-mode')).toBeVisible();
    await expect(page.getByTestId('sequence-view-mode-toggle')).toHaveCount(0);
    await expect(page.getByTestId('sequence-viewer-1d')).toHaveCount(0);
    await expect(page.getByTestId('sequence-viewer-container')).toHaveAttribute(
      'data-sequence-view-mode',
      '2d'
    );

    const zoomSlider = page.getByTestId('sequence-pane-zoom-slider');
    await zoomSlider.evaluate((node) => {
      const input = node as HTMLInputElement;
      const setter = Object.getOwnPropertyDescriptor(
        window.HTMLInputElement.prototype,
        'value'
      )?.set;
      setter?.call(input, '90');
      input.dispatchEvent(new Event('input', { bubbles: true }));
      input.dispatchEvent(new Event('change', { bubbles: true }));
    });
    await expect
      .poll(async () => ({
        mode: await page
          .getByTestId('sequence-viewer-container')
          .getAttribute('data-sequence-view-mode'),
        zoom: (await readManagedTabViewState()).viewState?.sequenceViewportZoomLevel,
        sliderValue: await zoomSlider.inputValue(),
        physicalPathTabExists: (await readManagedTabViewState()).physicalPathTabExists,
      }))
      .toEqual({
        mode: '2d',
        zoom: 90,
        sliderValue: '90',
        physicalPathTabExists: false,
      });
    expect(postReopenMissingTabWarnings).toEqual([]);
  });

  test('adopts a custom sequence schema in the package and Registry without losing old fields', async ({
    page,
  }) => {
    test.setTimeout(90_000);
    const failures = collectLimsRuntimeFailures(page);
    await page.waitForFunction(
      () =>
        typeof (window as unknown as { __scenarios?: ScenarioBridge }).__scenarios
          ?.applyDevScenarioPreset === 'function',
      null,
      { timeout: 15_000 }
    );
    await page.evaluate(async () => {
      await (
        window as unknown as { __scenarios: ScenarioBridge }
      ).__scenarios.applyDevScenarioPreset('sequence-package-metadata');
    });
    const workspaceRoot = (await mountedScenarioFolder(page, 'sequence-metadata')).path;
    const metaPath = join(workspaceRoot, 'sequences', 'pUC19-package', '.forge', 'plasmid.json');
    const drawer = page.getByTestId('sequence-metadata-drawer');
    await expect(drawer).toBeVisible({ timeout: 15_000 });

    await drawer.getByRole('button', { name: 'Edit Description' }).click();
    const description = drawer.getByRole('textbox', { name: 'Description' });
    await description.fill('Preserved description');
    await description.blur();
    await drawer.getByRole('button', { name: 'Update entity' }).click();
    await expect(drawer.getByTestId('entity-details-panel')).toHaveAttribute(
      'data-editing',
      'false'
    );
    await expect
      .poll(() => {
        const marker = JSON.parse(readFileSync(metaPath, 'utf8')) as {
          entity?: { fields?: Record<string, unknown> };
        };
        return marker.entity?.fields?.description;
      })
      .toBe('Preserved description');

    await page.evaluate(async () => {
      await window.electronAPI.lims.defineSchema({
        id: 'schema-custom-sequence-e2e',
        kind: 'entity',
        name: 'custom_sequence_e2e',
        displayName: 'Custom sequence',
        baseKind: 'sequence',
        fields: [{ key: 'source', label: 'Source', type: 'text' }],
        existingPolicy: 'reject',
      });
    });
    await drawer.getByRole('button', { name: 'Edit Schema' }).click();
    await page
      .getByRole('option', { name: 'Custom sequence custom_sequence_e2e · v1', exact: true })
      .click();
    const additionalDetails = drawer.getByRole('region', {
      name: 'Additional details',
      exact: true,
    });
    await expect(additionalDetails).toBeVisible();
    await expect(additionalDetails.getByText('Description', { exact: true })).toBeVisible();
    await expect(
      additionalDetails.getByText('Preserved description', { exact: true })
    ).toBeVisible();
    await expect(drawer.getByText('Other metadata (1)', { exact: true })).toHaveCount(0);
    await drawer.getByRole('button', { name: 'Edit Source' }).click();
    const source = drawer.getByRole('textbox', { name: 'Source' });
    await source.fill('Lab');
    await source.blur();
    await drawer.getByRole('button', { name: 'Update entity' }).click();

    await expect(drawer.getByTestId('entity-details-panel')).toHaveAttribute(
      'data-editing',
      'false'
    );
    await expect
      .poll(() => {
        const marker = JSON.parse(readFileSync(metaPath, 'utf8')) as {
          id: string;
          entity?: { schema?: { schemaRevisionId?: string }; fields?: Record<string, unknown> };
        };
        return {
          revision: marker.entity?.schema?.schemaRevisionId,
          description: marker.entity?.fields?.description,
          source: marker.entity?.fields?.source,
        };
      })
      .toEqual({
        revision: 'schema-custom-sequence-e2e-v1',
        description: 'Preserved description',
        source: 'Lab',
      });
    const marker = JSON.parse(readFileSync(metaPath, 'utf8')) as { id: string; name: string };
    await expect
      .poll(() =>
        page.evaluate(async (id) => {
          const [entity] = await window.electronAPI.lims.queryEntities({ id, limit: 1 });
          return entity
            ? {
                kind: entity.kind,
                revision: entity.schemaRevisionId,
                description: entity.fields.description,
                source: entity.fields.source,
              }
            : null;
        }, marker.id)
      )
      .toEqual({
        kind: 'custom_sequence_e2e',
        revision: 'schema-custom-sequence-e2e-v1',
        description: 'Preserved description',
        source: 'Lab',
      });

    await page.getByTestId('lims-button').click();
    await page.getByTestId('lims-registry-expand').click();
    await page
      .getByTestId(`lims-registry-row-${marker.id}`)
      .getByText(marker.name, { exact: true })
      .click();
    const preview = page.getByTestId('lims-registry-preview');
    await expect(preview).toContainText('Custom sequence');
    await expect(preview.getByRole('button', { name: 'Edit Source' })).toBeVisible();
    await expect(preview.getByRole('textbox')).toHaveCount(0);
    await expect(preview).toContainText('Lab');
    const details = preview.getByTestId('entity-details-panel');
    await preview.getByRole('button', { name: 'Edit Source' }).click();
    await expect(details).toBeVisible();
    await expect(details).toHaveAttribute('data-editing', 'true');
    await expect(details.getByTestId('sequence-metadata-save')).toBeDisabled();
    const sourceInMetadata = details.getByRole('textbox', { name: 'Source' });
    await expect(sourceInMetadata).toHaveValue('Lab');
    await sourceInMetadata.fill('Temporary draft');
    await expect(details.getByTestId('sequence-metadata-save')).toBeEnabled();
    await sourceInMetadata.fill('Lab');
    await expect(details.getByTestId('sequence-metadata-save')).toBeDisabled();
    await sourceInMetadata.fill('Metadata edit');
    await sourceInMetadata.blur();
    await details.getByRole('button', { name: 'Update entity' }).click();
    await expect(details).toHaveAttribute('data-editing', 'false');
    await expect
      .poll(() => {
        const packageRecord = JSON.parse(readFileSync(metaPath, 'utf8')) as {
          entity?: { fields?: Record<string, unknown> };
        };
        return packageRecord.entity?.fields?.source;
      })
      .toBe('Metadata edit');
    await expect
      .poll(() =>
        page.evaluate(async (id) => {
          const [entity] = await window.electronAPI.lims.queryEntities({ id, limit: 1 });
          return entity?.fields.source ?? null;
        }, marker.id)
      )
      .toBe('Metadata edit');
    expect(failures).toEqual([]);
  });

  test('tab Rename opens metadata with the current name selected', async ({ page }) => {
    test.setTimeout(60_000);

    await page.waitForFunction(
      () =>
        typeof (window as unknown as { __scenarios?: ScenarioBridge }).__scenarios
          ?.applyDevScenarioPreset === 'function',
      null,
      { timeout: 15_000 }
    );
    await page.evaluate(async () => {
      await (
        window as unknown as { __scenarios: ScenarioBridge }
      ).__scenarios.applyDevScenarioPreset('sequence-package-metadata');
    });

    await expect(page.getByTestId('sequence-loaded')).toBeVisible({ timeout: 15_000 });
    const drawer = page.getByTestId('sequence-metadata-drawer');
    await expect(drawer).toBeVisible({ timeout: 10_000 });

    const bar = page.getByTestId('sequence-info-bar');
    await expect(bar).toBeVisible();
    const barBox = await bar.boundingBox();
    expect(barBox?.height ?? 0).toBeGreaterThanOrEqual(36);
    await expect(bar).toContainText('pUC19 sequence');
    const scenarioRoot = (await mountedScenarioFolder(page, 'sequence-metadata')).path;
    const locus = parseGenBankFull(
      readFileSync(join(scenarioRoot, 'sequences', 'pUC19-package', 'physical-pUC19.gb'), 'utf8')
    ).name;
    expect(locus).toMatch(/^\S+$/);
    await expect(bar).not.toContainText(locus);
    await expect(drawer.getByText('Description')).toBeVisible();

    await page.getByRole('tab', { name: 'pUC19 sequence' }).click({ button: 'right' });
    await page.getByTestId('tab-context-menu').getByRole('menuitem', { name: 'Rename' }).click();

    const sequenceName = drawer.getByRole('textbox', { name: 'Name' });
    await expect(sequenceName).toBeVisible();
    await expect(sequenceName).toBeFocused();
    await expect(sequenceName).toHaveValue('pUC19 sequence');
    await expect
      .poll(() =>
        sequenceName.evaluate((element) => {
          const input = element as HTMLInputElement;
          return { start: input.selectionStart, end: input.selectionEnd, value: input.value };
        })
      )
      .toEqual({ start: 0, end: 'pUC19 sequence'.length, value: 'pUC19 sequence' });
  });
});
