import { expect, type Locator } from '@playwright/test';
import { openStructureSettings, showStructureSequence } from './structure-viewer-controls';

export async function showMolecularSequence(panel: Locator): Promise<void> {
  await showStructureSequence(panel);
}

export async function showMolecularDataControls(panel: Locator): Promise<Locator> {
  await showMolecularSequence(panel);
  const drawer = await showMolecularAdvancedSettings(panel);
  const controls = drawer.getByTestId('molecular-data-controls');
  await expect(controls).toBeVisible();
  return controls;
}

export async function showMolecularAdvancedSettings(panel: Locator): Promise<Locator> {
  return openStructureSettings(panel.page(), panel);
}

type CalibrationNode = {
  kind?: string;
  params?: Record<string, unknown>;
  custom?: Record<string, unknown>;
  children?: CalibrationNode[];
};

export function declareMolecularCalibrationGeometry(scene: { root: CalibrationNode }): void {
  const prepareDepositedModel = (node: CalibrationNode) => {
    if (node.kind === 'structure') {
      node.params = { ...node.params, type: 'model' };
      delete node.params.assembly_id;
      delete node.params.assembly_index;
    }
    if (node.kind === 'representation' && node.params?.type === 'ball_and_stick')
      node.custom = {
        ...node.custom,
        dnaforge_nucleotide_presentation: { connectorMode: 'atomic' },
      };
    node.children?.forEach(prepareDepositedModel);
  };
  prepareDepositedModel(scene.root);
  scene.root.custom = {
    ...scene.root.custom,
    dnaforge_presentation_override: {
      reason:
        'This synthetic atom-level calibration uses the complete deposited model, including glycerol outside the first biological assembly, and full atomic geometry including nucleotide backbone atoms with a hidden-RNA negative control to verify numeric colors and saved coordinates.',
      fields: ['preservePolymerContext', 'nucleotideDetail'],
    },
  };
}

export function molecularCalibrationStagingScene<T extends { root: CalibrationNode }>(scene: T): T {
  const staging = structuredClone(scene);
  const prepareCartoon = (node: CalibrationNode) => {
    const ligands: CalibrationNode[] = [];
    if (node.kind === 'structure') {
      for (const component of node.children ?? []) {
        if (component.kind !== 'component' || component.params?.selector !== 'all') continue;
        const atomic = component.children?.filter(
          (child) => child.kind === 'representation' && child.params?.type === 'ball_and_stick'
        );
        if (atomic?.length)
          ligands.push({
            kind: 'component',
            params: { selector: 'ligand' },
            children: structuredClone(atomic),
          });
        component.params = { ...component.params, selector: 'polymer' };
      }
    }
    if (node.kind === 'representation') {
      node.params = { type: 'cartoon' };
      delete node.custom?.dnaforge_nucleotide_presentation;
    }
    node.children?.forEach(prepareCartoon);
    node.children?.push(...ligands);
  };
  prepareCartoon(staging.root);
  return staging;
}
