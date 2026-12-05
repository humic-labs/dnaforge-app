// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { CIF } from 'molstar/lib/mol-io/reader/cif';
import { trajectoryFromMmCIF } from 'molstar/lib/mol-model-formats/structure/mmcif';
import { Structure, Unit } from 'molstar/lib/mol-model/structure';
import { StructureRepresentationStateBuilder } from 'molstar/lib/mol-repr/structure/representation';
import { PluginStateObject } from 'molstar/lib/mol-plugin-state/objects';
import { Representation } from 'molstar/lib/mol-repr/representation';
import type { StateObjectCell } from 'molstar/lib/mol-state';
import { molstarPluginFixture } from '@/test/fixtures/molstar-plugin';
import { applyNativeCanvasStyle, markExtensionDrawing } from './extension-render-capture';

describe('installed protein drawing ownership', () => {
  it('suppresses protein geometry of any style, includes replacements and restores native visibility', async () => {
    const parsed = await CIF.parseText(
      readFileSync(
        resolve(process.cwd(), '../../test-fixtures/structure-comparisons/1L63.cif'),
        'utf8'
      )
    ).run();
    if (parsed.isError) throw Error(parsed.message);
    const trajectory = await trajectoryFromMmCIF(parsed.result.blocks[0]).run();
    const structure = Structure.ofModel(trajectory.representative);
    const plugin = molstarPluginFixture({
      canvas3d: { requestDraw: vi.fn(), syncVisibility: vi.fn() },
    });
    const state = plugin.state.data;
    const cells = state.cells as Map<string, StateObjectCell>;
    function cell(ref: string, source: Structure, type = 'future-native-geometry') {
      const repr = {
        ...Representation.Empty,
        state: StructureRepresentationStateBuilder.create(),
      };
      repr.setState = (update) => Object.assign(repr.state, update);
      const obj = new PluginStateObject.Molecule.Structure.Representation3D({
        sourceData: source,
        repr,
      });
      cells.set(ref, {
        obj,
        state: { isHidden: false },
        params: { values: { type: { name: type } } },
      } as StateObjectCell);
      state.events.object.created.next({ state, ref, obj });
      return repr;
    }
    const protein = cell('protein-surface', structure);
    const ions = structure.units.filter(
      (unit) =>
        Unit.isAtomic(unit) &&
        unit.model.entities.data.type.value(
          unit.model.atomicHierarchy.index.getEntityFromChain(unit.chainIndex[unit.elements[0]])
        ) === 'non-polymer'
    );
    expect(ions.length).toBeGreaterThan(0);
    const ligand = cell('nonprotein', Structure.create(ions));
    const release = markExtensionDrawing(plugin);
    try {
      expect(protein.state.visible).toBe(false);
      expect(ligand.state.visible).toBe(true);
      const supersede = markExtensionDrawing(plugin);
      release();
      expect(protein.state.visible).toBe(false);
      const replacement = cell('protein-surface', structure, 'future-native-replacement');
      expect(replacement.state.visible).toBe(false);
      replacement.setState({ visible: true });
      state.events.object.updated.next({
        state,
        ref: 'protein-surface',
        obj: state.cells.get('protein-surface')!.obj!,
        action: 'in-place',
      });
      expect(replacement.state.visible).toBe(false);
      const hidden = cell('hidden-protein', structure);
      state.cells.get('hidden-protein')!.state.isHidden = true;
      supersede();
      expect(hidden.state.visible).toBe(false);
      expect(replacement.state.visible).toBe(true);
    } finally {
      release();
    }
  });

  it('applies only the latest native canvas style when returning to the native view', () => {
    const setProps = vi.fn();
    const plugin = molstarPluginFixture({
      canvas3d: {
        props: {
          postprocessing: {
            outline: { name: 'on' },
            occlusion: { name: 'on' },
            shadow: { name: 'off' },
          },
          renderer: { ambientIntensity: 0.8 },
        },
        setProps,
        syncVisibility: vi.fn(),
        requestDraw: vi.fn(),
      },
    });
    const release = markExtensionDrawing(plugin);
    expect(setProps).toHaveBeenCalledWith(
      expect.objectContaining({
        postprocessing: expect.objectContaining({ outline: { name: 'off', params: {} } }),
      })
    );
    const superseded = vi.fn();
    const latest = vi.fn();
    applyNativeCanvasStyle(plugin, superseded);
    applyNativeCanvasStyle(plugin, latest);
    expect(latest).not.toHaveBeenCalled();
    release();
    release();
    expect(superseded).not.toHaveBeenCalled();
    expect(latest).toHaveBeenCalledTimes(1);
  });
});
