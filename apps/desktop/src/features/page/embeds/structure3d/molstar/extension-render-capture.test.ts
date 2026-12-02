import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { CIF } from 'molstar/lib/mol-io/reader/cif';
import { trajectoryFromMmCIF } from 'molstar/lib/mol-model-formats/structure/mmcif';
import { Structure } from 'molstar/lib/mol-model/structure';
import { PluginStateObject } from 'molstar/lib/mol-plugin-state/objects';
import { Representation } from 'molstar/lib/mol-repr/representation';
import type { StateObjectCell } from 'molstar/lib/mol-state';
import { molstarPluginFixture } from '@/test/fixtures/molstar-plugin';
import { markExtensionDrawing } from './extension-render-capture';

describe('installed protein drawing ownership', () => {
  it('suppresses protein geometry of any style, includes replacements and restores native visibility', async () => {
    const parsed = await CIF.parseText(readFileSync(resolve(process.cwd(), '../../test-fixtures/structure-comparisons/1L63.cif'), 'utf8')).run();
    if (parsed.isError) throw Error(parsed.message);
    const trajectory = await trajectoryFromMmCIF(parsed.result.blocks[0]).run();
    const structure = Structure.ofModel(trajectory.representative);
    const plugin = molstarPluginFixture({ canvas3d: { requestDraw: vi.fn(), syncVisibility: vi.fn() } });
    const state = plugin.state.data;
    function cell(ref: string, source: Structure) {
      const repr = { ...Representation.Empty, state: { ...Representation.Empty.state, visible: true } };
      repr.setState = (update) => Object.assign(repr.state, update);
      const obj = new PluginStateObject.Molecule.Structure.Representation3D({ sourceData: source, repr });
      state.cells.set(ref, { obj, state: { isHidden: false } } as StateObjectCell);
      state.events.object.created.next({ state, ref, obj });
      return repr;
    }
    const protein = cell('protein-surface', structure);
    const ligand = cell('nonprotein', Structure.Empty);
    const release = markExtensionDrawing(plugin);
    try {
      expect(protein.state.visible).toBe(false);
      expect(ligand.state.visible).toBe(true);
      const replacement = cell('protein-surface', structure);
      expect(replacement.state.visible).toBe(false);
      replacement.setState({ visible: true });
      state.events.object.updated.next({ state, ref: 'protein-surface', obj: state.cells.get('protein-surface')!.obj!, action: 'in-place' });
      expect(replacement.state.visible).toBe(false);
      const hidden = cell('hidden-protein', structure);
      state.cells.get('hidden-protein')!.state.isHidden = true;
      release();
      expect(hidden.state.visible).toBe(false);
      expect(replacement.state.visible).toBe(true);
    } finally { release(); }
  });
});
