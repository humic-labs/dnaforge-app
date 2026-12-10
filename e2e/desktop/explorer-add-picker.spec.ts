import { test, expect } from './scenario-fixtures';
import type { Locator, Page } from './base-fixtures';

async function openProjectScopedAddPicker(
  desktopPage: Page,
  projectPath = '/mock/test/workspace',
  projectName = 'DNA project'
): Promise<Locator> {
  const rootFolder = desktopPage.locator(`[data-entry-path="${projectPath}"]`).first();
  if (!(await rootFolder.isVisible())) await desktopPage.getByTestId('files-button').click();
  await expect(rootFolder).toBeVisible();
  await rootFolder.click({ button: 'right' });
  const contextMenu = desktopPage.getByRole('menu', { name: `File actions for ${projectName}` });
  await contextMenu.getByRole('menuitem', { name: 'New…' }).hover();
  return desktopPage.getByTestId('explorer-add-picker');
}

async function chooseImport(picker: Locator, entityLabel: string) {
  await picker.getByRole('menuitem', { name: entityLabel }).click();
  const actions = picker.page().getByRole('menu', { name: `${entityLabel} actions` });
  await actions.getByRole('menuitem', { name: 'Import' }).click();
}

test.describe('Explorer Add native cascade @scenario @evidence', () => {
  test('creates a transient assembly and warns only after the first edit', async ({
    desktopPage,
    applyScenario,
  }) => {
    await applyScenario({
      workspace: {
        folders: [{ path: '/mock/test/workspace', name: 'DNA project' }],
        selectedPath: '/mock/test/workspace',
      },
    });
    const createBlankAssembly = async () => {
      const picker = await openProjectScopedAddPicker(desktopPage);
      await picker.getByRole('menuitem', { name: 'Assembly' }).click();
      await desktopPage
        .getByRole('menu', { name: 'Assembly actions' })
        .getByRole('menuitem', { name: 'Blank assembly' })
        .click();
      await expect(desktopPage.getByText('Empty Design', { exact: true })).toBeVisible();
    };

    await createBlankAssembly();
    await desktopPage.getByRole('button', { name: 'Close Untitled Assembly' }).click();
    await expect(desktopPage.getByText('Do you want to save changes?')).toHaveCount(0);
    await expect(desktopPage.getByText('Empty Design', { exact: true })).toHaveCount(0);

    await createBlankAssembly();
    await desktopPage.getByTestId('design-rename-button').click();
    const nameInput = desktopPage.getByTestId('design-name-input');
    await nameInput.fill('Edited Assembly');
    await nameInput.press('Enter');
    await expect(desktopPage.getByLabel('Unsaved changes')).toBeVisible();

    await desktopPage.getByRole('button', { name: 'Close Edited Assembly' }).click();
    await expect(desktopPage.getByText('Do you want to save changes?')).toBeVisible();
    await desktopPage.getByRole('button', { name: "Don't Save" }).click();
    await expect(desktopPage.getByText('Empty Design', { exact: true })).toHaveCount(0);
  });

  test('renders every mounted root as a project with strong dividers and no writes to references', async ({
    desktopPage,
    applyScenario,
  }) => {
    await applyScenario({
      workspace: {
        folders: [
          { path: '/mock/test/workspace', name: 'DNA project' },
          { path: '/mock/reference/dev-assets', name: 'Dev Assets', pinned: true },
          { path: '/mock/reference/test-fixtures', name: 'Test Fixtures', pinned: true },
          {
            path: '/mock/reference/human-genome-fixtures',
            name: 'Human Genome Fixtures',
            pinned: true,
          },
        ],
        selectedPath: '/mock/test/workspace',
      },
    });
    const projectsHeading = desktopPage.getByText('Projects', { exact: true });
    if (!(await projectsHeading.isVisible())) await desktopPage.getByTestId('files-button').click();

    await expect(projectsHeading).toBeVisible();
    await expect(desktopPage.getByTestId('project-header-switcher')).toHaveCount(0);
    await expect(desktopPage.getByTestId('appbar-project-switcher')).toHaveCount(0);
    await expect(desktopPage.getByTestId('share-snapshot-button')).toHaveCount(0);

    const roots = desktopPage.locator('[data-workspace-root-path]');
    const rootCount = await roots.count();
    expect(rootCount).toBeGreaterThanOrEqual(4);
    await expect(desktopPage.getByText(`${rootCount} open`, { exact: true })).toBeVisible();
    const rootElements = await roots.all();
    for (const [index, root] of rootElements.entries()) {
      await expect(root).toHaveCSS(
        'border-bottom-width',
        index === rootElements.length - 1 ? '0px' : '2px'
      );
      await expect(root.locator('[data-project-root-icon="true"]')).toBeVisible();
    }
    for (const referenceProject of ['Dev Assets', 'Test Fixtures', 'Human Genome Fixtures']) {
      const fixtureRoot = roots.filter({ hasText: referenceProject }).first();
      await expect(fixtureRoot).toBeVisible();
      await expect(
        fixtureRoot.getByRole('button', { name: `Create in ${referenceProject}` })
      ).toHaveCount(0);
      await expect(
        fixtureRoot.getByRole('button', { name: `Project actions for ${referenceProject}` })
      ).toBeVisible();
    }
  });

  test('opens the existing Benchling migration from the project-scale action', async ({
    desktopPage,
    applyScenario,
  }) => {
    await applyScenario({
      workspace: {
        folders: [{ path: '/mock/test/workspace', name: 'DNA project' }],
        selectedPath: '/mock/test/workspace',
      },
    });

    const folderPicker = await openProjectScopedAddPicker(desktopPage);
    await expect(
      folderPicker.getByRole('menuitem', { name: 'Migrate from Benchling' })
    ).toHaveCount(0);
    await desktopPage.keyboard.press('Escape');
    await desktopPage.getByTestId('lims-button').click();
    const migrateFromRegistry = async () => {
      await desktopPage.getByTestId('lims-registry-add-button').click();
      const picker = desktopPage.getByTestId('explorer-add-picker');
      const migrate = picker.getByRole('menuitem', { name: 'Migrate from Benchling' });
      await expect(migrate).toBeEnabled();
      await migrate.click();
      await expect(picker).toHaveCount(0);
      await expect(desktopPage.getByTestId('benchling-migration-wizard')).toBeVisible();
      await expect(
        desktopPage.getByTestId('benchling-migration-local-export-intake')
      ).toBeVisible();
      await expect(desktopPage.getByTestId('benchling-migration-error')).toHaveCount(0);
    };
    await migrateFromRegistry();
    await desktopPage.getByTestId('benchling-migration-close').click();
    await migrateFromRegistry();
  });

  test('preserves the open child menu across a diagonal safe-triangle pointer path', async ({
    desktopPage,
    applyScenario,
  }) => {
    await applyScenario({
      workspace: {
        folders: [{ path: '/mock/test/workspace', name: 'DNA project' }],
        selectedPath: '/mock/test/workspace',
      },
    });

    const picker = await openProjectScopedAddPicker(desktopPage);
    const dnaSequences = picker.getByRole('menuitem', { name: 'DNA sequences' });
    const dnaOligos = picker.getByRole('menuitem', { name: 'DNA oligos' });
    await dnaSequences.hover();

    const dnaActions = desktopPage.getByRole('menu', { name: 'DNA sequences actions' });
    await expect(dnaActions).toBeVisible();
    const dnaBox = await dnaSequences.boundingBox();
    const dnaOligoBox = await dnaOligos.boundingBox();
    const actionBox = await dnaActions.boundingBox();
    expect(dnaBox).not.toBeNull();
    expect(dnaOligoBox).not.toBeNull();
    expect(actionBox).not.toBeNull();

    await desktopPage.mouse.move(dnaBox!.x + dnaBox!.width * 0.25, dnaBox!.y + dnaBox!.height / 2);
    await desktopPage.mouse.move(
      dnaOligoBox!.x + dnaOligoBox!.width * 0.8,
      dnaOligoBox!.y + dnaOligoBox!.height / 2
    );
    await desktopPage.mouse.move(actionBox!.x + 12, actionBox!.y + actionBox!.height / 2);

    await expect(dnaActions).toBeVisible();
    await expect(desktopPage.getByRole('menu', { name: 'DNA oligos actions' })).toHaveCount(0);

    await expect(picker.getByRole('menu', { name: /import options/i })).toHaveCount(0);

    await desktopPage.mouse.move(dnaOligoBox!.x + 4, dnaOligoBox!.y + dnaOligoBox!.height / 2);
    await expect(desktopPage.getByRole('menu', { name: 'DNA oligos actions' })).toBeVisible();

    const moreRegistryTypes = picker.getByRole('menuitem', { name: 'More Registry types…' });
    await moreRegistryTypes.hover();
    const registryActions = desktopPage.getByRole('menu', { name: 'More Registry types… actions' });
    await expect(registryActions).toBeVisible();

    await picker.getByText('Add to folder', { exact: true }).hover();
    expect(await registryActions.count()).toBe(0);

    await moreRegistryTypes.hover();
    await expect(registryActions).toBeVisible();
    const pickerBox = await picker.boundingBox();
    expect(pickerBox).not.toBeNull();
    await desktopPage.mouse.move(pickerBox!.x - 12, pickerBox!.y + pickerBox!.height / 2);
    expect(await registryActions.count()).toBe(0);

    await desktopPage.keyboard.press('Escape');
    const rootFolder = desktopPage.locator('[data-entry-path="/mock/test/workspace"]').first();
    await rootFolder.click({ button: 'right' });
    const contextMenu = desktopPage.getByRole('menu', { name: 'File actions for workspace' });
    const newFile = contextMenu.getByRole('menuitem', { name: 'New…' });
    await newFile.hover();

    const linkedPicker = desktopPage.getByTestId('explorer-add-picker');
    await expect(linkedPicker).toBeVisible();
    const copyPath = contextMenu.getByRole('menuitem', { name: 'Copy Path' });
    const newFileBox = await newFile.boundingBox();
    const copyPathBox = await copyPath.boundingBox();
    const linkedPickerBox = await linkedPicker.boundingBox();
    expect(newFileBox).not.toBeNull();
    expect(copyPathBox).not.toBeNull();
    expect(linkedPickerBox).not.toBeNull();

    await desktopPage.mouse.move(
      newFileBox!.x + newFileBox!.width * 0.25,
      newFileBox!.y + newFileBox!.height / 2
    );
    await desktopPage.mouse.move(
      copyPathBox!.x + copyPathBox!.width * 0.8,
      copyPathBox!.y + copyPathBox!.height / 2
    );
    await desktopPage.mouse.move(
      linkedPickerBox!.x + 16,
      linkedPickerBox!.y + linkedPickerBox!.height * 0.45
    );

    await expect(contextMenu).toBeVisible();
    await expect(linkedPicker).toBeVisible();

    const linkedDnaSequences = linkedPicker.getByRole('menuitem', { name: 'DNA sequences' });
    await linkedDnaSequences.hover();
    const linkedDnaActions = desktopPage.getByRole('menu', { name: 'DNA sequences actions' });
    const importAction = linkedDnaActions.getByRole('menuitem', { name: 'Import' });
    await expect(importAction).toBeVisible();
    await expect(linkedPicker.getByRole('menu', { name: /import options/i })).toHaveCount(0);
  });

  test('opens the type-first cascade from folder New File with no header Add menu', async ({
    desktopPage,
    applyScenario,
  }) => {
    await applyScenario({
      workspace: {
        folders: [{ path: '/mock/test/workspace', name: 'DNA project' }],
        selectedPath: '/mock/test/workspace',
      },
    });

    const rootFolder = desktopPage.locator('[data-entry-path="/mock/test/workspace"]').first();
    await expect(rootFolder).toBeVisible();
    await rootFolder.click({ button: 'right' });
    const contextMenu = desktopPage.getByRole('menu', { name: 'File actions for workspace' });
    await expect(contextMenu).toBeVisible();
    const newFile = contextMenu.getByRole('menuitem', { name: 'New…' });
    await newFile.hover();

    const picker = desktopPage.getByTestId('explorer-add-picker');
    await expect(picker).toBeVisible();
    await expect(picker).toHaveAttribute('data-launch-source', 'context-menu');
    await expect(picker).toHaveAttribute('data-destination-path', '/mock/test/workspace');
    await expect(picker.getByText('Add to folder')).toBeVisible();
    await expect(picker.getByText('workspace/')).toBeVisible();
    await expect(contextMenu).toBeVisible();
    const contextTopMenu = picker;
    await expect(contextTopMenu).toHaveAccessibleName('Add to folder workspace/');

    await expect(desktopPage.getByRole('button', { name: 'New…', exact: true })).toHaveCount(0);
    for (const entityType of [
      { label: 'Notebook Entry', iconId: 'notebook' },
      { label: 'Assembly', iconId: 'assembly' },
      { label: 'DNA sequences', iconId: 'dna-sequences' },
      { label: 'DNA oligos', iconId: 'dna-oligos' },
      { label: 'RNA oligos', iconId: 'rna-oligos' },
      { label: 'Strains', iconId: 'strains' },
      { label: 'Proteins', iconId: 'proteins' },
      { label: 'More Registry types…', iconId: 'registry-types' },
    ]) {
      const menuItem = contextTopMenu.getByRole('menuitem', { name: entityType.label });
      await expect(menuItem).toBeVisible();
      await expect(menuItem.getByTestId(`entity-icon-${entityType.iconId}`)).toBeVisible();
    }
    await expect(contextTopMenu.getByText('Project-scale actions')).toHaveCount(0);
    await expect(picker.getByText(/organisms|guide rnas|plasmid|chromosome/i)).toHaveCount(0);
    const firstType = contextTopMenu.getByRole('menuitem', { name: 'Notebook Entry' });
    const headerLabel = picker.getByText('Add to folder');
    const newFileBox = await newFile.boundingBox();
    const firstTypeBox = await firstType.boundingBox();
    const headerBox = await headerLabel.boundingBox();
    expect(newFileBox).not.toBeNull();
    expect(firstTypeBox).not.toBeNull();
    expect(headerBox).not.toBeNull();
    expect(Math.abs(firstTypeBox!.y - newFileBox!.y)).toBeLessThanOrEqual(1);
    expect(headerBox!.y + headerBox!.height).toBeLessThanOrEqual(firstTypeBox!.y);
    await picker.getByRole('menuitem', { name: 'Strains' }).click();
    const strainActions = desktopPage.getByRole('menu', { name: 'Strains actions' });
    await expect(strainActions).toBeVisible();
    await expect(strainActions.getByRole('menuitem', { name: 'Create' })).toBeEnabled();
    await expect(strainActions.getByRole('menuitem', { name: 'Import' })).toBeEnabled();
  });

  test('opens the shared type-first picker from Registry instead of its legacy Import wizard', async ({
    desktopPage,
    applyScenario,
  }) => {
    await applyScenario({
      workspace: {
        folders: [{ path: '/mock/test/workspace', name: 'DNA project' }],
        selectedPath: '/mock/test/workspace',
      },
    });

    await desktopPage.getByTestId('lims-button').click();
    const registryAdd = desktopPage.getByTestId('lims-registry-add-button');
    await expect(registryAdd).toHaveAccessibleName('Add');
    await expect(registryAdd).not.toContainText('Import');
    await registryAdd.click();

    const picker = desktopPage.getByTestId('explorer-add-picker');
    await expect(picker).toHaveAttribute('data-launch-source', 'registry');
    await expect(picker).not.toHaveAttribute('data-destination-path');
    await picker.getByRole('menuitem', { name: 'DNA oligos' }).click();
    const actions = desktopPage.getByRole('menu', { name: 'DNA oligos actions' });
    await actions.getByRole('menuitem', { name: 'Import' }).click();

    await expect(picker).toHaveCount(0);
    await expect(desktopPage.getByTestId('lims-import-wizard')).toBeVisible();
    await expect(desktopPage.getByTestId('lims-import-type-step')).toHaveCount(0);
    await desktopPage.getByTestId('lims-import-data-tab-paste').click();
    const pasteInput = desktopPage.getByTestId('lims-import-paste-input');
    await expect(pasteInput).toBeVisible();

    await pasteInput.fill('Name,Sequence\nRegistry oligo,ACGTACGTACGTACGTACGT');
    await desktopPage.getByTestId('lims-import-paste-preview').click();
    await expect(desktopPage.getByTestId('lims-import-plan-overlay')).toBeVisible();
    await desktopPage.getByTestId('lims-import-next').click();

    await expect(desktopPage.getByTestId('lims-import-destination-unset')).toBeVisible();
    await expect(desktopPage.getByTestId('lims-import-apply')).toBeDisabled();
  });

  test('requires a Registry Create location and creates a real empty DNA sequence', async ({
    desktopPage,
    applyScenario,
  }) => {
    await applyScenario({
      workspace: {
        folders: [{ path: '/mock/test/workspace', name: 'DNA project' }],
        selectedPath: '/mock/test/workspace',
      },
    });

    await desktopPage.getByTestId('lims-button').click();
    await desktopPage.getByTestId('lims-registry-add-button').click();
    const picker = desktopPage.getByTestId('explorer-add-picker');
    await picker.getByRole('menuitem', { name: 'DNA sequences' }).click();
    await desktopPage
      .getByRole('menu', { name: 'DNA sequences actions' })
      .getByRole('menuitem', { name: 'Create' })
      .click();

    const dialog = desktopPage.getByTestId('registry-create-destination-dialog');
    await expect(dialog).toBeVisible();
    await expect(dialog.getByTestId('registry-create-name')).toHaveValue('Untitled DNA sequence');
    await expect(dialog.getByTestId('registry-create-destination-unset')).toBeVisible();
    await expect(dialog.getByTestId('registry-create-destination-continue')).toBeDisabled();

    await dialog.getByTestId('registry-create-destination-folder-/mock/test/workspace').click();
    await expect(dialog.getByTestId('registry-create-destination-current')).toContainText(
      '/mock/test/workspace'
    );
    await dialog.getByTestId('registry-create-name').fill('Registry empty sequence');
    await dialog.getByTestId('registry-create-destination-continue').click();

    await expect(dialog).toHaveCount(0);
    await expect(desktopPage.getByTestId('sequence-loaded')).toContainText('0 bp');
    await expect(desktopPage.getByTestId('edit-mode-bar')).toBeVisible();
    await expect(desktopPage.getByTestId('sequence-error')).toHaveCount(0);
  });

  test('creates an empty entity from the project Add picker in that project', async ({
    desktopPage,
    applyScenario,
  }) => {
    await applyScenario({
      workspace: {
        folders: [{ path: '/mock/test/workspace', name: 'DNA project' }],
        selectedPath: '/mock/test/workspace',
      },
    });

    const picker = await openProjectScopedAddPicker(desktopPage);
    await picker.getByRole('menuitem', { name: 'DNA oligos' }).click();
    const create = desktopPage
      .getByRole('menu', { name: 'DNA oligos actions' })
      .getByRole('menuitem', { name: 'Create' });
    await expect(create).toBeEnabled();
    await create.click();

    await expect(picker).toHaveCount(0);

    await expect(desktopPage.getByTestId('registry-create-destination-dialog')).toHaveCount(0);
    await expect(desktopPage.getByTestId('primer-creation-tab')).toBeVisible();
    await expect(desktopPage.locator('[role="tab"][data-tab-type="primer"]')).toHaveAttribute(
      'data-tab-label',
      'Untitled DNA Oligo'
    );
  });

  test('opens a concrete schema draft from More Registry types Create', async ({
    desktopPage,
    applyScenario,
  }) => {
    await applyScenario({
      workspace: {
        folders: [{ path: '/mock/test/workspace', name: 'DNA project' }],
        selectedPath: '/mock/test/workspace',
      },
    });

    const picker = await openProjectScopedAddPicker(desktopPage);
    await picker.getByRole('menuitem', { name: 'More Registry types…' }).click();
    const create = desktopPage
      .getByRole('menu', { name: 'More Registry types… actions' })
      .getByRole('menuitem', { name: 'Create' });
    await expect(create).toBeEnabled();
    await create.click();

    await expect(desktopPage.getByTestId('registry-create-destination-dialog')).toHaveCount(0);
    const dialog = desktopPage.getByRole('dialog', { name: 'Create Registry entity' });
    await expect(dialog).toBeVisible();
    await dialog.getByTestId('schema-entity-type-organism').click();
    await expect(desktopPage.getByRole('dialog', { name: 'Create Organism' })).toBeVisible();
    await expect(desktopPage.getByTestId('schema-entity-name-input')).toBeVisible();
    await expect(desktopPage.getByTestId('schema-entity-field-taxid')).toBeVisible();
    await expect(desktopPage.getByTestId('schema-entity-field-scientificName')).toBeVisible();
  });

  test('opens schema-backed strain creation from the Add cascade', async ({
    desktopPage,
    applyScenario,
  }) => {
    await applyScenario({
      workspace: {
        folders: [{ path: '/mock/test/workspace', name: 'DNA project' }],
        selectedPath: '/mock/test/workspace',
      },
    });

    await desktopPage.getByTestId('files-button').click();
    const picker = await openProjectScopedAddPicker(desktopPage);
    await picker.getByRole('menuitem', { name: 'Strains' }).click();
    await desktopPage
      .getByRole('menu', { name: 'Strains actions' })
      .getByRole('menuitem', { name: 'Create' })
      .click();

    const dialog = desktopPage.getByRole('dialog', { name: 'Create strain' });
    await expect(dialog).toBeVisible();
    await expect(dialog.getByTestId('strain-name-input')).toBeVisible();
    await expect(dialog.getByTestId('strain-field-genotypeCanonical')).toBeVisible();
    await expect(dialog.getByText('More details')).toBeVisible();
    await expect(dialog.getByTestId('strain-field-species')).not.toBeVisible();
  });

  test('opens package-backed protein creation from the Add cascade', async ({
    desktopPage,
    applyScenario,
  }) => {
    await applyScenario({
      workspace: {
        folders: [{ path: '/mock/test/workspace', name: 'DNA project' }],
        selectedPath: '/mock/test/workspace',
      },
    });

    await desktopPage.getByTestId('files-button').click();
    const picker = await openProjectScopedAddPicker(desktopPage);
    await picker.getByRole('menuitem', { name: 'Proteins' }).click();
    const actions = desktopPage.getByRole('menu', { name: 'Proteins actions' });
    await expect(actions.getByRole('menuitem', { name: 'Create' })).toBeEnabled();
    await actions.getByRole('menuitem', { name: 'Create' }).click();

    const creationTab = desktopPage.getByTestId('protein-creation-tab');
    await expect(creationTab).toBeVisible();
    await expect(creationTab.getByTestId('protein-draft-name')).toBeVisible();
    await expect(creationTab.getByTestId('protein-draft-sequence')).toBeVisible();
    await expect(creationTab.getByTestId('protein-draft-save')).toBeDisabled();

    await creationTab.getByTestId('protein-draft-name').fill('mioC protein');
    await creationTab.getByTestId('protein-draft-sequence').fill('MKKIGYSAR');
    await expect(creationTab.getByTestId('protein-draft-save')).toBeEnabled();
    await expect(desktopPage.getByRole('tab', { name: 'mioC protein' })).toBeVisible();
  });

  test('opens standalone DNA oligo creation from the Add cascade', async ({
    desktopPage,
    applyScenario,
  }) => {
    await applyScenario({
      workspace: {
        folders: [{ path: '/mock/test/workspace', name: 'DNA project' }],
        selectedPath: '/mock/test/workspace',
      },
    });

    await desktopPage.getByTestId('files-button').click();
    const picker = await openProjectScopedAddPicker(desktopPage);
    await picker.getByRole('menuitem', { name: 'DNA oligos' }).click();
    await desktopPage
      .getByRole('menu', { name: 'DNA oligos actions' })
      .getByRole('menuitem', { name: 'Create' })
      .click();

    await expect(picker).toHaveCount(0);
    await expect(desktopPage.getByTestId('entity-creation-dialog')).toHaveCount(0);
    const tab = desktopPage.getByTestId('primer-creation-tab');
    await expect(tab).toBeVisible();
    const primerTabControl = desktopPage.locator('[role="tab"][data-tab-type="primer"]');
    await expect(primerTabControl).toHaveAttribute('data-tab-label', 'Untitled DNA Oligo');
    await expect(tab.getByText('Primer sequence', { exact: true })).toHaveCount(0);
    await expect(tab.getByTestId('primer-sequence-input')).toBeVisible();
    await expect(tab.getByTestId('primer-sequence-input')).toHaveAttribute('wrap', 'soft');
    await expect(tab.getByTestId('primer-sequence-input')).toHaveAttribute(
      'placeholder',
      'Type or paste bases · / for modifications'
    );
    await expect(tab.getByTestId('primer-order-type')).toHaveText('DNA Oligo');
    await expect(tab.getByTestId('primer-order-type-dna')).toHaveCount(0);
    await expect(tab.getByTestId('primer-order-type-rna')).toHaveCount(0);
    await tab.getByTestId('primer-sequence-input').fill('');
    await expect(tab.getByTestId('primer-sequence-five-prime')).toHaveCSS('user-select', 'none');
    await tab.getByTestId('primer-sequence-input').fill('ATCGATCGATCGATCGATCG');
    await expect(tab.getByTestId('primer-sequence-three-prime')).toHaveCSS('user-select', 'none');
    await expect(tab.getByTestId('primer-sequence-input')).toHaveValue('ATCGATCGATCGATCGATCG');
    await expect(tab.getByTestId('primer-sequence-shell')).toHaveCSS('box-shadow', 'none');
    await expect(tab.getByTestId('primer-standalone-sequence-editor')).toHaveCSS(
      'border-top-width',
      '0px'
    );
    await expect(tab.getByTestId('primer-standalone-sequence-editor')).toHaveCSS(
      'border-bottom-width',
      '0px'
    );

    await tab.getByTestId('primer-sequence-input').fill('/pho');
    const modificationPicker = desktopPage.getByTestId('primer-modification-picker');
    await expect(modificationPicker).toBeVisible();
    await expect(modificationPicker).toContainText('IDT modifications');
    await expect(
      modificationPicker.getByRole('link', { name: /browse the IDT modification catalog/i })
    ).toHaveAttribute('href', 'https://www.idtdna.com/site/catalog/modifications');
    const [pickerBox, anchorBox] = await Promise.all([
      modificationPicker.boundingBox(),
      tab.locator('[data-slash-picker-anchor="true"]').boundingBox(),
    ]);
    expect(pickerBox).not.toBeNull();
    expect(anchorBox).not.toBeNull();
    expect(Math.abs((pickerBox?.x ?? 0) - (anchorBox?.x ?? 0))).toBeLessThanOrEqual(2);

    await tab.getByTestId('primer-sequence-input').fill('/');
    const categoryFilter = modificationPicker.getByTestId('primer-modification-category-filter');
    const positionFilter = modificationPicker.getByTestId('primer-modification-position-filter');
    const openPositionMenu = async () => {
      await positionFilter.click();
      return desktopPage.getByRole('menu', { name: 'IDT modification position' });
    };
    const clearPositions = async () => {
      const menu = await openPositionMenu();
      const clear = menu.getByRole('menuitem', { name: 'Clear' });
      if (await clear.isEnabled()) await clear.click();
      await positionFilter.click();
    };
    await categoryFilter.click();
    let categoryMenu = desktopPage.getByRole('menu', {
      name: 'IDT modification category',
    });
    const [categoryTriggerBox, categoryMenuBox] = await Promise.all([
      categoryFilter.boundingBox(),
      categoryMenu.boundingBox(),
    ]);
    expect(categoryTriggerBox).not.toBeNull();
    expect(categoryMenuBox).not.toBeNull();
    expect(
      Math.abs(
        (categoryMenuBox?.x ?? 0) +
          (categoryMenuBox?.width ?? 0) -
          ((categoryTriggerBox?.x ?? 0) + (categoryTriggerBox?.width ?? 0))
      )
    ).toBeLessThanOrEqual(1);
    await categoryMenu.getByRole('menuitemcheckbox', { name: /Fluorophores/ }).check();
    await categoryFilter.click();
    let positionMenu = await openPositionMenu();
    const [positionTriggerBox, positionMenuBox] = await Promise.all([
      positionFilter.boundingBox(),
      positionMenu.boundingBox(),
    ]);
    expect(positionTriggerBox).not.toBeNull();
    expect(positionMenuBox).not.toBeNull();
    expect(
      Math.abs(
        (positionMenuBox?.y ?? 0) -
          ((positionTriggerBox?.y ?? 0) + (positionTriggerBox?.height ?? 0) + 4)
      )
    ).toBeLessThanOrEqual(1);
    expect(Math.abs((positionMenuBox?.x ?? 0) - (positionTriggerBox?.x ?? 0))).toBeLessThanOrEqual(
      1
    );
    const [positionTriggerStyle, positionMenuStyle] = await Promise.all([
      positionFilter.evaluate((element) => {
        const style = getComputedStyle(element);
        return {
          backgroundColor: style.backgroundColor,
          borderBottomWidth: style.borderBottomWidth,
        };
      }),
      positionMenu.evaluate((element) => {
        const style = getComputedStyle(element);
        return {
          backgroundColor: style.backgroundColor,
          borderWidth: style.borderLeftWidth,
          borderRadius: style.borderTopLeftRadius,
        };
      }),
    ]);
    expect(positionTriggerStyle.borderBottomWidth).toBe('1px');
    expect(positionTriggerStyle.backgroundColor).not.toBe('rgba(0, 0, 0, 0)');
    expect(positionMenuStyle.backgroundColor).not.toBe('rgba(0, 0, 0, 0)');
    expect(positionMenuStyle.borderWidth).toBe('1px');
    expect(positionMenuStyle.borderRadius).toBe('8px');
    await positionMenu.getByRole('menuitemcheckbox', { name: /3′ end/ }).check();
    await expect(
      modificationPicker.getByRole('option', { name: /3′ 6-FAM 36-FAM$/i })
    ).toBeVisible();
    await expect(modificationPicker.getByRole('option', { name: /5′ 6-FAM 56-FAM$/i })).toHaveCount(
      0
    );

    await positionMenu.getByRole('menuitemcheckbox', { name: /5′ end/ }).check();
    await expect(
      modificationPicker.getByRole('option', { name: /3′ 6-FAM 36-FAM$/i })
    ).toBeVisible();
    await expect(
      modificationPicker.getByRole('option', { name: /5′ 6-FAM 56-FAM$/i })
    ).toBeVisible();
    await expect(positionFilter).toContainText('2 selected');
    await positionMenu.getByRole('menuitemcheckbox', { name: /5′ end/ }).uncheck();
    await positionFilter.click();

    await categoryFilter.click();
    categoryMenu = desktopPage.getByRole('menu', {
      name: 'IDT modification category',
    });
    await categoryMenu.getByRole('menuitemcheckbox', { name: /Click Chemistry/ }).check();
    await categoryFilter.click();
    await clearPositions();
    await expect(
      modificationPicker.getByRole('option', { name: /5′ 6-FAM 56-FAM$/i })
    ).toBeVisible();
    await expect(
      modificationPicker.getByRole('option', { name: /5′ Hexynyl.*5Hexynyl/i })
    ).toBeVisible();

    await categoryFilter.click();
    categoryMenu = desktopPage.getByRole('menu', {
      name: 'IDT modification category',
    });
    await categoryMenu.getByRole('menuitem', { name: 'Clear' }).click();
    await categoryMenu.getByRole('menuitemcheckbox', { name: /Phosphorylation/ }).check();
    await categoryFilter.click();
    positionMenu = await openPositionMenu();
    await positionMenu.getByRole('menuitemcheckbox', { name: /Internal/ }).check();
    await positionFilter.click();
    await expect(modificationPicker).toContainText('No IDT modifications match these filters.');
    await categoryFilter.click();
    categoryMenu = desktopPage.getByRole('menu', {
      name: 'IDT modification category',
    });
    await categoryMenu.getByRole('menuitem', { name: 'Clear' }).click();
    await categoryMenu.getByRole('menuitemcheckbox', { name: /Click Chemistry/ }).check();
    await categoryFilter.click();
    await clearPositions();
    await expect(
      modificationPicker.getByRole('option', { name: /5′ Hexynyl.*5Hexynyl/i })
    ).toBeVisible();
    await categoryFilter.click();
    categoryMenu = desktopPage.getByRole('menu', {
      name: 'IDT modification category',
    });
    await categoryMenu.getByRole('menuitem', { name: 'Clear' }).click();
    await categoryFilter.click();
    await clearPositions();
    const modificationResults = modificationPicker.getByTestId('primer-modification-results');
    for (let index = 0; index < 24; index += 1) {
      await tab.getByTestId('primer-sequence-input').press('ArrowDown');
    }
    const keyboardScrollState = await modificationResults.evaluate((results) => {
      const active = results.querySelector<HTMLElement>(
        'button[role="option"][aria-selected="true"]'
      );
      if (!active) return null;
      const resultsRect = results.getBoundingClientRect();
      const activeRect = active.getBoundingClientRect();
      return {
        scrollTop: results.scrollTop,
        fullyVisible:
          activeRect.top >= resultsRect.top - 1 && activeRect.bottom <= resultsRect.bottom + 1,
      };
    });
    expect(keyboardScrollState?.scrollTop).toBeGreaterThan(0);
    expect(keyboardScrollState?.fullyVisible).toBe(true);
    await tab.getByTestId('primer-sequence-input').fill('/pho');
    await expect(
      modificationPicker.getByRole('option', { name: /5′ phosphorylation.*5Phos/i })
    ).toBeVisible();
    await expect(
      modificationPicker.getByRole('option', { name: /3′ phosphorylation.*3Phos/i })
    ).toBeVisible();

    await tab.getByTestId('primer-sequence-input').press('ArrowLeft');
    await expect(modificationPicker).toHaveCount(0);

    await tab.getByTestId('primer-sequence-input').fill('AC/spacer');
    await expect(
      modificationPicker.getByRole('option', { name: /5′ Spacer 18.*5Sp18/i })
    ).toBeVisible();
    await expect(
      modificationPicker.getByRole('option', { name: /Internal Spacer 18.*iSp18/i })
    ).toBeVisible();
    await expect(
      modificationPicker.getByRole('option', { name: /3′ Spacer 18.*3Sp18/i })
    ).toBeVisible();
    await modificationPicker.getByRole('option', { name: /Internal Spacer 18.*iSp18/i }).click();
    await expect(tab.getByTestId('primer-sequence-input')).toHaveValue('AC/iSp18/');
    await expect(tab.getByRole('button', { name: 'Save Primer' })).toBeDisabled();
    await expect(tab.getByTestId('primer-form-error')).toContainText('between two bases');
    await tab.getByTestId('primer-sequence-input').press('G');
    await expect(tab.getByTestId('primer-sequence-input')).toHaveValue('AC/iSp18/G');
    await expect(tab.getByTestId('primer-sequence-input')).not.toHaveAttribute('aria-invalid');
    await expect(tab.getByTestId('primer-form-error')).toHaveCount(0);

    await tab.getByTestId('primer-sequence-input').fill('');
    await tab.getByTestId('primer-sequence-input').fill('/');
    await expect(modificationPicker).toBeVisible();
    await modificationPicker.getByRole('option', { name: /5′ Spacer 18.*5Sp18/i }).hover();
    const pickerPreview = modificationPicker.getByTestId('primer-modification-preview');
    await expect(pickerPreview).toContainText('5′ Spacer 18');
    await expect(pickerPreview.getByTestId('primer-modification-facts')).toContainText(
      '344.3 g/mol'
    );
    await expect(pickerPreview.locator('img')).toHaveCount(0);
    await expect(pickerPreview.getByTestId('primer-modification-product-link')).toHaveAttribute(
      'href',
      'https://www.idtdna.com/site/Catalog/Modifications/Product/1086'
    );

    await tab.getByTestId('primer-sequence-input').fill('AC/iSuper-dG');
    const uncommonModification = modificationPicker.getByRole('option', {
      name: /Internal Super G.*iSuper-dG/i,
    });
    await uncommonModification.hover();
    await expect(pickerPreview.getByTestId('primer-modification-facts')).toContainText(
      '329.2 g/mol'
    );
    await uncommonModification.click();
    await expect(tab.getByTestId('primer-sequence-input')).toHaveValue('AC/iSuper-dG/');
    await tab.getByTestId('primer-sequence-input').press('T');
    await expect(tab.getByTestId('primer-sequence-input')).not.toHaveAttribute('aria-invalid');

    await tab.getByTestId('primer-sequence-input').fill('AC/affinity');
    await modificationPicker.getByRole('option', { name: /Affinity Plus A.*\+A/i }).click();
    await expect(tab.getByTestId('primer-sequence-input')).toHaveValue('AC+A');
    await expect(tab.getByTestId('primer-sequence-input')).not.toHaveAttribute('aria-invalid');

    await tab.getByTestId('primer-sequence-input').fill('/pho');
    await modificationPicker.getByRole('option', { name: /5′ phosphorylation.*5Phos/i }).click();
    await expect(tab.getByTestId('primer-sequence-input')).toHaveValue('/5Phos/');

    await tab.getByTestId('primer-sequence-input').fill('/NotARealMod/ACGT');
    const unknownModification = tab.locator('[data-oligo-status="unknown-modification"]');
    await expect(unknownModification).toHaveClass(/bg-error\/10/);
    await expect(unknownModification).toHaveClass(/text-error/);
    await unknownModification.hover();
    await expect(desktopPage.getByRole('tooltip')).toContainText('Not recognized by IDT');

    await tab.getByTestId('primer-sequence-input').fill('A/5BiodT/CG');
    const invalidModification = tab.locator('[data-vendor-code="5BiodT"]');
    await expect(invalidModification).toHaveAttribute('data-oligo-error', 'true');
    await expect(invalidModification).toHaveAttribute('data-oligo-status', 'incompatible-position');
    await expect(invalidModification).toHaveClass(/bg-warning\/15/);
    await expect(invalidModification).toHaveClass(/text-warning/);
    await invalidModification.hover();
    await expect(desktopPage.getByRole('tooltip')).toContainText(
      'Recognized by IDT, wrong position'
    );
    await expect(tab.getByRole('button', { name: 'Save Primer' })).toBeDisabled();
    await expect(tab.getByTestId('primer-form-error')).toContainText(
      '/5BiodT/ can only be used at the 5′ end'
    );

    await tab.getByTestId('primer-sequence-input').fill('/5YakYel/AC/36-TAMSp/');
    await expect(tab.getByRole('button', { name: 'Save Primer' })).toBeDisabled();
    await expect(tab.getByTestId('primer-form-error')).toContainText(
      'does not allow Yakima Yellow and TAMRA'
    );

    await tab.getByTestId('primer-sequence-input').fill('A/iDTPA//iDTPA//iDTPA//iDTPA/T');
    await expect(tab.getByTestId('primer-form-warning')).toContainText(
      'documents adjacent DTPA series of 2 or 3'
    );
    await expect(tab.getByTestId('primer-sequence-input')).not.toHaveAttribute('aria-invalid');
    await expect(tab.getByTestId('primer-form-error')).toHaveCount(0);

    await tab.getByTestId('primer-sequence-input').fill('/5Phos/ARY/iBiodT/G');
    const highlightedSequence = tab.getByTestId('primer-sequence-highlight');
    const modificationRuns = highlightedSequence.locator('[data-oligo-run="modification"]');
    const degenerateRuns = highlightedSequence.locator('[data-oligo-run="degenerate-base"]');
    await expect(modificationRuns).toHaveCount(2);
    await expect(modificationRuns.first()).toHaveText('/5Phos/');
    await expect(degenerateRuns).toHaveText(['R', 'Y']);
    const semanticColors = await highlightedSequence.evaluate((element) => {
      const base = element.querySelector<HTMLElement>('[data-oligo-run="base"]');
      const modification = element.querySelector<HTMLElement>('[data-oligo-run="modification"]');
      const degenerate = element.querySelector<HTMLElement>('[data-oligo-run="degenerate-base"]');
      return {
        base: base ? getComputedStyle(base).color : null,
        modification: modification ? getComputedStyle(modification).color : null,
        degenerate: degenerate ? getComputedStyle(degenerate).color : null,
      };
    });
    expect(semanticColors.modification).not.toBe(semanticColors.base);
    expect(semanticColors.degenerate).not.toBe(semanticColors.base);
    await expect(degenerateRuns.first()).toHaveAttribute('data-oligo-visual-state', 'special-base');
    await expect(degenerateRuns.first()).toHaveClass(/text-oligo-special/);
    await expect(degenerateRuns.first()).not.toHaveClass(/text-warning/);

    await highlightedSequence.locator('[data-vendor-code="iBiodT"]').hover();
    await expect(desktopPage.getByTestId('primer-modification-token-preview')).toContainText(
      'Internal Biotin-dT'
    );
    await expect(desktopPage.getByTestId('primer-modification-token-preview')).toContainText(
      '684.7 g/mol'
    );
    await expect(
      desktopPage.getByTestId('primer-modification-token-preview').locator('img')
    ).toHaveCount(0);
    await expect(desktopPage.getByTestId('primer-modification-token-product-link')).toHaveAttribute(
      'href',
      'https://www.idtdna.com/site/Catalog/Modifications/Product/1105'
    );
    await highlightedSequence.locator('[data-vendor-code="5Phos"]').click();
    await expect(modificationPicker).toBeVisible();
    await expect(desktopPage.getByTestId('primer-modification-token-preview')).toHaveCount(0);
    await highlightedSequence.locator('[data-vendor-code="iBiodT"]').hover({ force: true });
    await expect(desktopPage.getByTestId('primer-modification-token-preview')).toHaveCount(0);
    await modificationPicker.getByRole('option', { name: /5′ Spacer 18.*5Sp18/i }).click();
    await expect(tab.getByTestId('primer-sequence-input')).toHaveValue('/5Sp18/ARY/iBiodT/G');

    await tab.getByTestId('primer-sequence-input').fill('/5Phos/ATCGATCGATCGATCGATCG/3SpC3/');
    await tab.getByTestId('primer-sequence-input').click({ button: 'right' });
    const copyMenu = desktopPage.getByRole('menu', { name: 'Primer copy options' });
    await expect(copyMenu).toBeVisible();
    await expect(copyMenu.getByRole('menuitem')).toHaveCount(2);
    await expect(copyMenu.getByRole('menuitem', { name: 'Copy bases' })).toBeVisible();
    await expect(copyMenu.getByRole('menuitem', { name: 'Copy for IDT' })).toBeVisible();
    await expect(desktopPage.getByText('Copy Special')).toHaveCount(0);
    await expect(desktopPage.getByText('Natural DNA')).toHaveCount(0);
    await desktopPage.keyboard.press('Escape');

    const primerEditor = tab.getByRole('main', { name: 'Primer editor' });
    const sequenceShell = tab.getByTestId('primer-sequence-shell');
    const shellTopBeforeLongEntry = (await sequenceShell.boundingBox())!.y;
    await tab.getByTestId('primer-sequence-input').fill('ACGT'.repeat(500));
    const longSequenceScroll = await tab.getByTestId('primer-sequence-input').evaluate((input) => {
      const textarea = input as HTMLTextAreaElement;
      const main = textarea.closest('main[aria-label="Primer editor"]') as HTMLElement;
      textarea.scrollTop = textarea.scrollHeight;
      textarea.dispatchEvent(new Event('scroll', { bubbles: true }));
      const backdrop = document.querySelector(
        '[data-testid="primer-sequence-highlight"]'
      ) as HTMLElement | null;
      const inputRect = textarea.getBoundingClientRect();
      const mainRect = main.getBoundingClientRect();
      return {
        inputScrollTop: textarea.scrollTop,
        backdropScrollTop: backdrop?.scrollTop ?? -1,
        inputHeight: inputRect.height,
        mainHeight: mainRect.height,
        bottomGap: mainRect.bottom - inputRect.bottom,
      };
    });
    expect(longSequenceScroll.inputHeight).toBeGreaterThan(longSequenceScroll.mainHeight - 100);
    expect(longSequenceScroll.bottomGap).toBeGreaterThanOrEqual(27);
    expect(longSequenceScroll.bottomGap).toBeLessThanOrEqual(29);
    expect(longSequenceScroll.inputScrollTop).toBeGreaterThan(0);
    expect(longSequenceScroll.backdropScrollTop).toBe(longSequenceScroll.inputScrollTop);
    await expect.poll(() => primerEditor.evaluate((element) => element.scrollTop)).toBe(0);
    expect((await sequenceShell.boundingBox())!.y).toBe(shellTopBeforeLongEntry);
    await tab.getByTestId('primer-sequence-input').fill('ATCGATCGATCGATCGATCG');
    await expect(tab.getByTestId('primer-creation-form')).toBeVisible();
    await expect(tab.getByTestId('primer-schema-select')).toHaveValue('schema-entity-oligo');
    await expect(tab.getByTestId('primer-schema-select')).toContainText('DNA Oligo');
    await expect(tab.getByTestId('entity-schema-field-notes')).toHaveCount(0);
    await expect(tab.getByTestId('primer-form-title')).toHaveText('Untitled DNA Oligo');
    await tab.getByTestId('primer-form-title').dblclick();
    await expect(tab.getByTestId('primer-name-input')).toBeFocused();
    await tab.getByRole('button', { name: 'Edit primer name' }).click();
    await expect(tab.getByTestId('primer-name-input')).toBeFocused();
    await tab.getByTestId('primer-name-input').fill('Library_F1');
    await expect(primerTabControl).toHaveAttribute('data-tab-label', 'Library_F1');
    await tab.getByTestId('primer-name-input').fill('');
    await expect(primerTabControl).toHaveAttribute('data-tab-label', 'Untitled DNA Oligo');

    const destinationTrigger = tab.getByTestId('primer-save-location-trigger');
    await expect(destinationTrigger).toContainText('DNA project');
    await expect(destinationTrigger).toHaveAttribute('aria-expanded', 'true');
    const destinationTree = tab.getByTestId('primer-save-location-picker');
    await expect(destinationTree).toBeVisible();
    await expect(desktopPage.getByTestId('primer-save-location-menu')).toHaveCount(0);
    const selectedDestination = destinationTree.getByTestId(
      'primer-picker-folder-/mock/test/workspace'
    );
    await expect(selectedDestination).toHaveClass(/text-accent/);

    const sequencesFolder = destinationTree.locator(
      '[data-entry-path="/mock/test/workspace/sequences"]'
    );
    await expect(sequencesFolder).toBeVisible();
    await sequencesFolder.click();
    await expect(destinationTrigger).toContainText('DNA project / sequences');
    await expect(destinationTrigger).toHaveAttribute('aria-expanded', 'true');
    await expect(destinationTree).toBeVisible();
    await expect(
      destinationTree.locator('[data-entry-path="/mock/test/workspace/sequences/gfp.fasta"]')
    ).toBeVisible();

    await destinationTrigger.click();
    await expect(destinationTrigger).toHaveAttribute('aria-expanded', 'false');
    await expect(destinationTree).toHaveCount(0);
    await destinationTrigger.click();
    await expect(destinationTrigger).toHaveAttribute('aria-expanded', 'true');
    await expect(tab.getByTestId('primer-save-location-picker')).toBeVisible();

    const expandedLocationBox = await tab
      .getByTestId('primer-save-location-expanded')
      .boundingBox();
    const actionBarBox = await tab.getByTestId('primer-form-actions').boundingBox();
    expect(expandedLocationBox).not.toBeNull();
    expect(actionBarBox).not.toBeNull();
    expect(expandedLocationBox!.height).toBeGreaterThan(240);
    expect(
      Math.abs(actionBarBox!.y - (expandedLocationBox!.y + expandedLocationBox!.height))
    ).toBeLessThanOrEqual(5);

    const formBox = await tab.getByTestId('primer-creation-form').boundingBox();
    const actionBox = await tab.getByTestId('primer-form-actions').boundingBox();
    expect(formBox).not.toBeNull();
    expect(actionBox).not.toBeNull();
    expect(
      Math.abs(actionBox!.y + actionBox!.height - (formBox!.y + formBox!.height))
    ).toBeLessThanOrEqual(1);
    await expect(tab.getByText('Forward', { exact: false })).toHaveCount(0);
    await expect(tab.getByText('Reverse', { exact: false })).toHaveCount(0);
  });

  test('opens RNA oligo creation with RNA-specific modification discovery', async ({
    desktopPage,
    applyScenario,
  }) => {
    await applyScenario({
      workspace: {
        folders: [{ path: '/mock/test/workspace', name: 'RNA project' }],
        selectedPath: '/mock/test/workspace',
      },
    });

    await desktopPage.getByTestId('files-button').click();
    const picker = await openProjectScopedAddPicker(desktopPage);
    await picker.getByRole('menuitem', { name: 'RNA oligos' }).click();
    await desktopPage
      .getByRole('menu', { name: 'RNA oligos actions' })
      .getByRole('menuitem', { name: 'Create' })
      .click();

    const tab = desktopPage.getByTestId('primer-creation-tab');
    await expect(tab.getByTestId('primer-order-type')).toHaveText('RNA Oligo');
    await expect(desktopPage.locator('[role="tab"][data-tab-type="primer"]')).toHaveAttribute(
      'data-tab-label',
      'Untitled RNA Oligo'
    );
    await expect(tab.getByTestId('primer-order-type-dna')).toHaveCount(0);
    await expect(tab.getByTestId('primer-order-type-rna')).toHaveCount(0);
    const sequenceInput = tab.getByTestId('primer-sequence-input');
    await expect(sequenceInput).toHaveAttribute(
      'placeholder',
      'Type or paste bases · / for modifications'
    );

    await sequenceInput.fill('UT');
    await expect(sequenceInput).not.toHaveAttribute('aria-invalid');
    const highlightedSequence = tab.getByTestId('primer-sequence-highlight');
    await expect(highlightedSequence.locator('[data-oligo-run="rna-base"]')).toHaveText('U');
    const alternatePolymerBase = highlightedSequence.locator(
      '[data-oligo-run="alternate-polymer-base"]'
    );
    await expect(alternatePolymerBase).toHaveText('T');
    await expect(alternatePolymerBase).toHaveAttribute('data-oligo-visual-state', 'special-base');
    await expect(alternatePolymerBase).toHaveClass(/text-oligo-special/);
    await expect(alternatePolymerBase).not.toHaveClass(/text-warning/);

    await sequenceInput.fill('/55HydMe');
    const modificationPicker = desktopPage.getByTestId('primer-modification-picker');
    await expect(modificationPicker).toBeVisible();
    await expect(
      modificationPicker.getByRole('option', { name: /Hydroxymethyl dC.*55HydMe-dC/i })
    ).toHaveCount(0);

    await sequenceInput.fill('/5IRD700');
    await expect(
      modificationPicker.getByRole('option', { name: /IRDye.*700.*5IRD700/i })
    ).toHaveCount(0);

    await sequenceInput.fill('rA/i2F');
    const fluoroUOption = modificationPicker.getByRole('option', {
      name: /Fluoro U.*i2FU/i,
    });
    await expect(fluoroUOption).toBeVisible();
    await fluoroUOption.click();
    await expect(sequenceInput).toHaveValue('rA/i2FU/');
    await expect(sequenceInput).toHaveAttribute('aria-invalid', 'true');
    await sequenceInput.fill('rA/i2FU/rC');
    await expect(sequenceInput).not.toHaveAttribute('aria-invalid');

    await sequenceInput.fill('/pho');
    await expect(
      modificationPicker.getByRole('option', { name: /5′ phosphorylation.*5Phos/i })
    ).toBeVisible();
    await modificationPicker.getByTestId('primer-modification-category-filter').click();
    await expect(
      desktopPage.getByRole('menu', { name: 'IDT modification category' })
    ).toBeVisible();
  });

  test('opens the shared Registry workbench from the strain and all-types routes', async ({
    desktopPage,
    applyScenario,
  }) => {
    await applyScenario({
      workspace: {
        folders: [{ path: '/mock/test/workspace', name: 'DNA project' }],
        selectedPath: '/mock/test/workspace',
      },
    });

    let picker = await openProjectScopedAddPicker(desktopPage);
    await chooseImport(picker, 'Strains');
    let wizard = desktopPage.getByTestId('lims-import-wizard');
    await expect(wizard).toContainText('Import strains');
    await expect(wizard.getByTestId('lims-import-data-tab-upload')).toHaveAttribute(
      'data-active',
      'true'
    );
    await wizard.getByTestId('lims-import-cancel').click();

    picker = await openProjectScopedAddPicker(desktopPage);
    await chooseImport(picker, 'More Registry types…');
    wizard = desktopPage.getByTestId('lims-import-wizard');
    await expect(wizard.getByTestId('lims-import-type-step')).toBeVisible();
    await expect(wizard).toContainText('What are you importing?');
  });

  test('opens the typed Registry wizard for DNA oligo import', async ({
    desktopPage,
    applyScenario,
  }) => {
    await applyScenario({
      workspace: {
        folders: [{ path: '/mock/test/workspace', name: 'DNA project' }],
        selectedPath: '/mock/test/workspace',
      },
    });

    await desktopPage.getByTestId('files-button').click();
    const picker = await openProjectScopedAddPicker(desktopPage);
    await chooseImport(picker, 'DNA oligos');

    const wizard = desktopPage.getByTestId('lims-import-wizard');
    await expect(wizard).toBeVisible();
    await expect(wizard).toContainText('Import DNA oligos');
    await expect(wizard.getByTestId('lims-import-type-step')).toHaveCount(0);
    await expect(wizard.getByTestId('lims-import-data-tab-upload')).toHaveAttribute(
      'data-active',
      'true'
    );
  });

  test('opens the shared entity import wizard for protein FASTA and tables', async ({
    desktopPage,
    applyScenario,
  }) => {
    await applyScenario({
      workspace: {
        folders: [{ path: '/mock/test/workspace', name: 'DNA project' }],
        selectedPath: '/mock/test/workspace',
      },
    });

    await desktopPage.getByTestId('files-button').click();
    const picker = await openProjectScopedAddPicker(desktopPage);
    await chooseImport(picker, 'Proteins');

    const wizard = desktopPage.getByTestId('lims-import-wizard');
    await expect(wizard).toBeVisible();
    await expect(wizard).toContainText('Import proteins');
    await expect(wizard).toContainText('Protein FASTA, CSV, TSV, or Excel');
    await expect(wizard.getByTestId('lims-import-type-step')).toHaveCount(0);
    await expect(wizard.getByTestId('lims-import-data-tab-upload')).toHaveAttribute(
      'data-active',
      'true'
    );
  });

  test('pastes real multi-FASTA proteins with protein-specific guidance', async ({
    desktopPage,
    applyScenario,
  }) => {
    await applyScenario({
      workspace: {
        folders: [{ path: '/mock/test/workspace', name: 'DNA project' }],
        selectedPath: '/mock/test/workspace',
      },
    });

    const picker = await openProjectScopedAddPicker(desktopPage);
    await chooseImport(picker, 'Proteins');

    const wizard = desktopPage.getByTestId('lims-import-wizard');
    await wizard.getByTestId('lims-import-data-tab-paste').click();
    const pasteInput = wizard.getByTestId('lims-import-paste-input');
    await expect(wizard.getByTestId('lims-import-data-tab-paste')).toHaveAttribute(
      'data-active',
      'true'
    );
    await expect(pasteInput).toHaveAttribute('placeholder', /Protein table:/);
    await expect(pasteInput).toHaveAttribute('placeholder', /Amino acid sequence/);
    await expect(pasteInput).toHaveAttribute('placeholder', /Multi-FASTA:/);
    await expect(pasteInput).toHaveAttribute('placeholder', /P0A7M2/);
    await expect(pasteInput).not.toHaveAttribute('placeholder', /primer-1|nucleotide/i);

    const multiFasta = [
      '>sp|P0A7M2|RL28_ECOLI Large ribosomal subunit protein bL28 OS=Escherichia coli (strain K12)',
      'MSRVCQVTGKRPVTGNNRSHALNATKRRFLPNLHSHRFWVESEKRFVTLRVSAKGMRVIDKKGIDTVLAELRARGEKY',
      '>sp|P0A7M6|RL29_ECOLI Large ribosomal subunit protein uL29 OS=Escherichia coli (strain K12)',
      'MKAKELREKSVEELNTELLNLLREQFNLRMQAASGQLQQSHLLKQVRRDVARVKTLLNEKAGA',
    ].join('\n');
    await pasteInput.fill(multiFasta);
    await wizard.getByTestId('lims-import-paste-preview').click();

    await expect(desktopPage.getByTestId('lims-import-plan-overlay')).toBeVisible();
    await expect(desktopPage.getByTestId('lims-import-status-line')).toContainText('2 proteins');
    await expect(desktopPage.getByText('sp|P0A7M2|RL28_ECOLI', { exact: true })).toBeVisible();
    await expect(desktopPage.getByText('sp|P0A7M6|RL29_ECOLI', { exact: true })).toBeVisible();
  });

  test('keeps manual paste available inside the RNA oligo import wizard', async ({
    desktopPage,
    applyScenario,
  }) => {
    await applyScenario({
      workspace: {
        folders: [{ path: '/mock/test/workspace', name: 'DNA project' }],
        selectedPath: '/mock/test/workspace',
      },
    });

    const picker = await openProjectScopedAddPicker(desktopPage);
    await chooseImport(picker, 'RNA oligos');

    const wizard = desktopPage.getByTestId('lims-import-wizard');
    await wizard.getByTestId('lims-import-data-tab-paste').click();
    await expect(wizard.getByTestId('lims-import-data-tab-paste')).toHaveAttribute(
      'data-active',
      'true'
    );
    await expect(wizard.getByTestId('lims-import-data-tab-paste')).toBeVisible();
    await expect(wizard).toContainText('Import RNA oligos');

    const notation = '/5Phos/rArCrGrUrArCrGrUrArC';
    await wizard
      .getByTestId('lims-import-paste-input')
      .fill(`Name,Sequence\nRNA import,${notation}`);
    await wizard.getByTestId('lims-import-paste-preview').click();

    await expect(desktopPage.getByTestId('lims-import-plan-overlay')).toBeVisible();
    await expect(desktopPage.getByTestId('lims-import-status-line')).toContainText('1 oligo');
    const row = desktopPage.getByTestId('lims-import-record-row-2');
    await expect(row).toContainText('RNA import');
    await expect(row).toContainText(notation);
    await expect(row.getByTestId('lims-import-record-row-2-accepted')).toBeChecked();
  });

  test('creates an editable zero-base DNA sequence from the shared picker', async ({
    desktopPage,
    applyScenario,
  }) => {
    await applyScenario({
      workspace: {
        folders: [{ path: '/mock/test/workspace', name: 'DNA project' }],
        selectedPath: '/mock/test/workspace',
      },
    });

    const picker = await openProjectScopedAddPicker(desktopPage);
    await picker.getByRole('menuitem', { name: 'DNA sequences' }).click();
    const actions = desktopPage.getByRole('menu', { name: 'DNA sequences actions' });
    await expect(actions.getByRole('menuitem', { name: 'Create' })).toBeEnabled();
    await actions.getByRole('menuitem', { name: 'Create' }).click();

    await expect(picker).toHaveCount(0);
    const nameInput = desktopPage.getByTestId('file-tree-rename-input');
    await expect(nameInput).toBeVisible();
    await expect(nameInput).toHaveValue('Untitled DNA sequence');
    await nameInput.fill('Named empty sequence');
    await nameInput.press('Enter');
    await expect(desktopPage.getByTestId('sequence-loaded')).toBeVisible();
    await expect(desktopPage.getByTestId('sequence-loaded')).toContainText('0 bp');
    await expect(desktopPage.getByTestId('edit-mode-bar')).toBeVisible();
    await expect(desktopPage.getByTestId('sequence-error')).toHaveCount(0);
    await expect(desktopPage.getByTestId('sequence-map-surface-layout')).toHaveAttribute(
      'data-empty-sequence-entry',
      'true'
    );
    await expect(desktopPage.getByTestId('sequence-minimap')).not.toBeVisible();
    await expect(desktopPage.getByTestId('empty-sequence-entry-cue')).toHaveAttribute(
      'data-variant',
      'caret'
    );
    await expect(desktopPage.getByTestId('empty-sequence-entry-caret')).toBeVisible();
    await expect(desktopPage.getByTestId('empty-sequence-entry-rows')).toHaveCount(0);
    await expect(desktopPage.getByTestId('empty-sequence-entry-hint')).toHaveCount(0);

    await desktopPage.keyboard.type('A');
    await expect(desktopPage.getByTestId('empty-sequence-entry-cue')).toHaveCount(0);
    await desktopPage.getByTestId('edit-mode-save-btn').click();
    await expect(desktopPage.getByTestId('edit-mode-bar')).toHaveCount(0);

    const loaded = await desktopPage.evaluate(() => window.__test?.getLoadedSequences());
    const created = loaded?.sequences.find(
      (sequence) => sequence.documentId === loaded.activeDocumentId
    );
    expect(created).toMatchObject({ length: 1, dirty: false });
  });

  test('places Edit in the sequence document header beside registration controls', async ({
    desktopPage,
    applyScenario,
  }) => {
    const filePath = '/mock/test/workspace/plasmid.gb';
    const documentId = 'editable-dna-sequence';
    await applyScenario({
      workspace: {
        folders: [{ path: '/mock/test/workspace', name: 'DNA project' }],
        selectedPath: '/mock/test/workspace',
      },
      canvas: {
        tabs: [
          {
            type: 'sequence',
            entityId: documentId,
            label: 'Editable DNA sequence',
            sequenceDocument: { kind: 'catalog-sequence', entityId: documentId },
          },
        ],
        activeTabIndex: 0,
      },
      sequences: {
        [documentId]: {
          id: documentId,
          name: 'Editable DNA sequence',
          sequence: 'ATGC',
          length: 4,
          circular: false,
          annotations: [],
        },
      },
      sequenceSources: {
        [documentId]: { sourcePath: filePath, name: 'Editable DNA sequence' },
      },
      files: {
        [filePath]: `LOCUS       Editable_DNA_sequence       4 bp    DNA     linear
DEFINITION  Editable DNA sequence.
FEATURES             Location/Qualifiers
ORIGIN
        1 atgc
//
`,
      },
    });

    const documentHeader = desktopPage.getByTestId('sequence-info-bar');
    const editButton = documentHeader.getByRole('button', { name: 'Edit sequence' });
    await expect(editButton).toBeVisible();
    await expect(documentHeader.getByTestId('lims-registration-badge')).toBeVisible();
    await expect(
      desktopPage.getByTestId('sequence-pane-controls').getByRole('button', {
        name: 'Edit sequence',
      })
    ).toHaveCount(0);
    await expect(desktopPage.getByTestId('sequence-view-toolbar')).toHaveCount(0);

    await editButton.click();
    await expect(desktopPage.getByTestId('edit-mode-bar')).toBeVisible();
  });

  test('discard exits edit mode and restores an empty DNA sequence', async ({
    desktopPage,
    applyScenario,
  }) => {
    const filePath = '/mock/test/workspace/plasmid.gb';
    const documentId = 'empty-dna-sequence';
    await applyScenario({
      workspace: {
        folders: [{ path: '/mock/test/workspace', name: 'DNA project' }],
        selectedPath: '/mock/test/workspace',
      },
      canvas: {
        tabs: [
          {
            type: 'sequence',
            entityId: documentId,
            label: 'Empty DNA sequence',
            sequenceDocument: { kind: 'catalog-sequence', entityId: documentId },
          },
        ],
        activeTabIndex: 0,
      },
      sequences: {
        [documentId]: {
          id: documentId,
          name: 'Empty DNA sequence',
          sequence: '',
          length: 0,
          circular: false,
          annotations: [],
        },
      },
      sequenceSources: {
        [documentId]: { sourcePath: filePath, name: 'Empty DNA sequence' },
      },
      files: {
        [filePath]: `LOCUS       Empty_DNA_sequence          0 bp    DNA     linear
DEFINITION  Empty DNA sequence.
FEATURES             Location/Qualifiers
ORIGIN
//
`,
      },
    });

    await expect(desktopPage.getByTestId('edit-mode-bar')).toBeVisible();
    await desktopPage.getByTestId('edit-mode-discard-btn').click();
    await expect(desktopPage.getByTestId('edit-mode-bar')).toHaveCount(0);
    await desktopPage
      .getByTestId('sequence-info-bar')
      .getByRole('button', { name: 'Edit sequence' })
      .click();
    await desktopPage
      .getByTestId('sequence-canvas-interactive')
      .click({ position: { x: 100, y: 50 }, force: true });
    await desktopPage.keyboard.type('A');
    await desktopPage.getByTestId('edit-mode-discard-btn').click();
    await expect(desktopPage.getByTestId('edit-mode-bar')).toHaveCount(0);
    await expect(desktopPage.getByTestId('sequence-loaded')).toContainText('0 bp');
    await expect(desktopPage.getByTestId('empty-sequence-entry-cue')).toHaveCount(0);
  });

  test('renders all three empty-entry treatments in the real sequence editor', async ({
    desktopPage,
    applyScenario,
  }) => {
    const filePath = '/mock/test/workspace/Empty DNA sequence.gb';
    const documentId = 'empty-dna-sequence';
    const sequence = {
      id: documentId,
      name: 'Empty DNA sequence',
      sequence: '',
      length: 0,
      circular: false,
      annotations: [],
    };

    for (const variant of ['caret', 'rows', 'hint'] as const) {
      await applyScenario({
        canvas: {
          tabs: [
            {
              type: 'sequence',
              entityId: documentId,
              label: 'Empty DNA sequence',
              sequenceDocument: { kind: 'catalog-sequence', entityId: documentId },
            },
          ],
          activeTabIndex: 0,
        },
        sequences: { [documentId]: sequence },
        sequenceSources: {
          [documentId]: { sourcePath: filePath, name: 'Empty DNA sequence' },
        },
        emptySequenceEntryCue: variant,
      });

      await expect(desktopPage.getByTestId('sequence-loaded')).toBeVisible();
      await expect(desktopPage.getByTestId('sequence-minimap')).not.toBeVisible();
      await expect(desktopPage.getByTestId('empty-sequence-entry-cue')).toHaveAttribute(
        'data-variant',
        variant
      );
      await expect(desktopPage.getByTestId('empty-sequence-entry-rows')).toHaveCount(
        variant === 'rows' ? 1 : 0
      );
      await expect(desktopPage.getByTestId('empty-sequence-entry-hint')).toHaveCount(
        variant === 'hint' ? 1 : 0
      );
    }
  });

  test('publishes the three empty-sequence comparisons as one-click DevPanel presets', async ({
    desktopPage,
    applyScenario,
  }) => {
    await applyScenario({});
    await desktopPage.keyboard.press('Meta+Shift+.');

    const search = desktopPage.getByTestId('devpanel-search');
    await expect(search).toBeVisible();
    await search.fill('Empty sequence');

    await expect(desktopPage.getByTestId('devpanel-empty-sequence-caret')).toBeVisible();
    await expect(desktopPage.getByTestId('devpanel-empty-sequence-rows')).toBeVisible();
    await expect(desktopPage.getByTestId('devpanel-empty-sequence-hint')).toBeVisible();

    await desktopPage.getByTestId('devpanel-empty-sequence-rows').click();
    await expect(desktopPage.getByTestId('empty-sequence-entry-cue')).toHaveAttribute(
      'data-variant',
      'rows'
    );
    await expect(desktopPage.getByTestId('empty-sequence-entry-rows')).toBeVisible();
  });
});
