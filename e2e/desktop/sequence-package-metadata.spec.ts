import {
  buildSequencePackageDocument,
  serializeSequencePackageDocument,
} from '../../apps/desktop/src/db/sequence-package';
import { test, expect } from './scenario-fixtures';

const WORKSPACE_ROOT = '/mock/test/workspace/sequence-metadata-browser';
const PACKAGE_ROOT = `${WORKSPACE_ROOT}/sequences/pUC19-package`;
const PRODUCT_PATH = `${PACKAGE_ROOT}/physical-pUC19.gb`;
const META_PATH = `${PACKAGE_ROOT}/.forge/plasmid.json`;
const PACKAGE_ID = 'sequence-metadata-browser-package';

test.describe('sequence package metadata drawer', () => {
  test('Metadata fields retain edits when desktop publication is unavailable', async ({
    desktopPage,
    applyScenario,
  }) => {
    const document = buildSequencePackageDocument({
      id: PACKAGE_ID,
      name: 'pUC19 sequence',
      product: { file: 'physical-pUC19.gb', topology: 'circular' },
    });
    await applyScenario({
      workspace: {
        folders: [{ path: WORKSPACE_ROOT, name: 'sequence-metadata-browser' }],
        selectedPath: PACKAGE_ROOT,
      },
      files: {
        [PRODUCT_PATH]:
          'LOCUS       Physical_pUC19          12 bp    DNA     circular\nORIGIN\n        1 acgtacgtacgt\n//\n',
        [META_PATH]: serializeSequencePackageDocument(document),
      },
      canvas: {
        tabs: [
          {
            type: 'sequence',
            entityId: PACKAGE_ID,
            label: document.name,
            sequenceDocument: {
              kind: 'managed-sequence',
              packageId: PACKAGE_ID,
              packageRoot: PACKAGE_ROOT,
            },
          },
        ],
      },
      openSequenceDrawer: 'metadata',
    });

    const drawer = desktopPage.getByTestId('sequence-metadata-drawer');
    const editor = drawer.getByTestId('entity-details-panel');
    await expect(drawer).toBeVisible();
    await expect(
      desktopPage.getByTestId('sequence-info-bar').getByRole('button', { name: 'Genetic code' })
    ).toHaveCount(0);
    const geneticCodeValue = drawer.getByRole('button', { name: 'Edit Genetic code' });
    await expect(geneticCodeValue).toBeVisible();
    await expect(geneticCodeValue).toBeEnabled();
    const originalGeneticCode = await geneticCodeValue.innerText();
    await geneticCodeValue.click();
    const geneticCode = drawer.getByTestId('sequence-metadata-genetic-code');
    await expect(geneticCode).toBeEnabled();
    await desktopPage.getByTestId('genetic-code-option-2').click();
    await expect(geneticCodeValue).toHaveText('2 — Vertebrate Mitochondrial');
    await expect(editor).toHaveAttribute('data-editing', 'true');
    await drawer.getByRole('button', { name: 'Discard changes', exact: true }).click();
    await expect(geneticCodeValue).toHaveText(originalGeneticCode);
    await expect(editor).toHaveAttribute('data-editing', 'false');
    await expect(drawer.getByTestId('sequence-metadata-save')).toHaveCount(0);
    const sequenceName = drawer.getByTestId('sequence-metadata-name');
    await expect(sequenceName).toHaveText('pUC19 sequence');
    await expect(drawer.getByRole('textbox', { name: 'Name' })).toHaveCount(0);
    const nameButton = drawer.getByTestId('sequence-metadata-rename-button');
    await expect(nameButton.locator('span').last()).toHaveCSS('opacity', '0');
    await expect(drawer.getByTestId('sequence-metadata-size')).toHaveText('12 bp');
    await expect(drawer.getByRole('button', { name: 'Edit Topology' })).toHaveText('Circular');
    await expect(drawer.getByText(/Shown in the sequence tab/i)).toHaveCount(0);
    await expect(drawer.getByText(/Files item/i)).toHaveCount(0);
    await expect(drawer.getByText('Description')).toBeVisible();
    await expect(drawer.getByTestId('sequence-metadata-add-field')).toHaveCount(0);
    const descriptionButton = drawer.getByRole('button', { name: 'Edit Description' });
    const descriptionEditIcon = descriptionButton.locator('span').last();
    await expect(descriptionEditIcon).toHaveCSS('opacity', '0');
    await descriptionButton.hover();
    await expect(descriptionEditIcon).toHaveCSS('opacity', '1');
    const highlight = await descriptionButton.evaluate(
      (element) => getComputedStyle(element).backgroundColor
    );
    for (const button of [
      nameButton,
      drawer.getByRole('button', { name: 'Edit Topology' }),
      drawer.getByRole('button', { name: 'Edit Schema' }),
    ]) {
      await button.hover();
      await expect(button).toHaveCSS('background-color', highlight);
      await expect(button).toHaveCSS('transition-duration', '0s');
      await expect(button.locator('span').last()).toHaveCSS('transition-duration', '0s');
    }
    await expect(sequenceName).toHaveCSS('font-weight', '600');

    await nameButton.click();
    const nameEditor = drawer.getByRole('textbox', { name: 'Name' });
    await expect(nameEditor).toBeFocused();
    await nameEditor.fill('Canceled pUC19 sequence');
    await nameEditor.press('Escape');
    await expect(nameEditor).toHaveCount(0);
    await drawer.getByRole('button', { name: 'Edit Topology' }).click();
    await desktopPage.getByRole('option', { name: 'Linear', exact: true }).click();
    await expect(editor).toHaveAttribute('data-editing', 'true');
    await drawer.getByRole('button', { name: 'Discard changes' }).click();
    await expect(sequenceName).toHaveText('pUC19 sequence');
    await expect(drawer.getByRole('button', { name: 'Edit Topology' })).toHaveText('Circular');

    await sequenceName.hover();
    await expect(nameButton.locator('span').last()).toHaveCSS('opacity', '1');
    await drawer.getByTestId('sequence-metadata-rename-button').click();
    const readSavedBytes = () =>
      desktopPage.evaluate(
        (paths) => {
          const read = window.__mockUtils?.getMockFileContent;
          if (!read) throw new Error('Mock file reads are unavailable.');
          return paths.map((path) => read(path));
        },
        [META_PATH, PRODUCT_PATH]
      );
    const savedBytes = await readSavedBytes();
    expect(savedBytes[0]).toBe(serializeSequencePackageDocument(document));
    expect(savedBytes[1]).toBe(
      'LOCUS       Physical_pUC19          12 bp    DNA     circular\nORIGIN\n        1 acgtacgtacgt\n//\n'
    );

    await nameEditor.fill('Renamed pUC19 sequence');
    await nameEditor.press('Enter');
    await expect(drawer.getByRole('alert')).toContainText(
      'Sequence package revisions require the desktop app.'
    );
    await expect(nameEditor).toHaveCount(0);
    await expect(nameButton).toContainText('Renamed pUC19 sequence');
    await expect(drawer.getByRole('alert')).toContainText('Your change has not been saved.');
    expect(await readSavedBytes()).toEqual(savedBytes);
    await nameButton.click();
    await expect(nameEditor).toHaveValue('Renamed pUC19 sequence');
    await nameEditor.press('Escape');
    await expect(nameEditor).toHaveCount(0);
    await expect(sequenceName).toHaveText('pUC19 sequence');
    await expect(drawer.getByTestId('sequence-metadata-save')).toHaveCount(0);
    await drawer.getByRole('button', { name: 'Edit Topology' }).click();
    await desktopPage.getByRole('option', { name: 'Linear', exact: true }).click();
    await expect(drawer.getByRole('button', { name: 'Update entity' })).toBeEnabled();

    await descriptionButton.click();
    const description = drawer.getByRole('textbox', { name: /^Description/ });
    await expect(description).toBeVisible();
    await description.fill('Browser metadata');
    await description.blur();
    await expect(drawer.getByRole('button', { name: 'Update entity' })).toBeEnabled();
    await drawer.getByRole('button', { name: 'Update entity' }).click();
    await expect(drawer.getByRole('alert')).toHaveText(
      'Sequence package revisions require the desktop app.'
    );
    await expect(editor).toHaveAttribute('data-editing', 'true');
    await expect(sequenceName).toHaveText('pUC19 sequence');
    await expect(drawer.getByRole('button', { name: 'Edit Topology' })).toHaveText('Linear');
    await expect(drawer.getByRole('button', { name: 'Edit Description' })).toHaveText(
      'Browser metadata'
    );
    await expect(drawer.getByRole('button', { name: 'Update entity' })).toBeEnabled();
    expect(await readSavedBytes()).toEqual(savedBytes);
    await drawer.getByRole('button', { name: 'Discard changes' }).click();
    await expect(editor).toHaveAttribute('data-editing', 'false');
    await expect(drawer.getByRole('button', { name: 'Edit Topology' })).toHaveText('Circular');
    await expect(drawer.getByRole('button', { name: 'Edit Description' })).toHaveText('-');
    await expect(drawer.getByRole('alert')).toHaveCount(0);
    expect(await readSavedBytes()).toEqual(savedBytes);
  });
});
