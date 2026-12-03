import { PluginStateObject } from 'molstar/lib/mol-plugin-state/objects';
import { Unit, type Structure } from 'molstar/lib/mol-model/structure';
import { isProtein } from 'molstar/lib/mol-model/structure/model/types';
import type { StateObjectCell } from 'molstar/lib/mol-state';
import type { MolstarPlugin } from './cache';

interface ExtensionDrawing {
  release: () => void;
  restoreCanvas?: () => void;
}

const drawing = new WeakMap<MolstarPlugin, ExtensionDrawing>();
const proteinStructures = new WeakMap<Structure, boolean>();

export const extensionCaptureReason =
  'This extension style is remembered on this device. Switch to a built-in view to save a portable molecular scene.';

function containsProtein(structure: Structure): boolean {
  const cached = proteinStructures.get(structure);
  if (cached !== undefined) return cached;
  const found = structure.units.some((unit) => {
    if (!Unit.isAtomic(unit)) return false;
    const hierarchy = unit.model.atomicHierarchy;
    const moleculeType = hierarchy.derived.residue.moleculeType;
    for (let i = 0; i < unit.elements.length; i++) {
      const element = unit.elements[i];
      if (!isProtein(moleculeType[unit.residueIndex[element]])) continue;
      const entity = hierarchy.index.getEntityFromChain(unit.chainIndex[element]);
      if (unit.model.entities.data.type.value(entity) === 'polymer') return true;
    }
    return false;
  });
  proteinStructures.set(structure, found);
  return found;
}

export function applyNativeCanvasStyle(plugin: MolstarPlugin, apply: () => void): void {
  const owner = drawing.get(plugin);
  if (owner) owner.restoreCanvas = apply;
  else apply();
}

export function markExtensionDrawing(plugin: MolstarPlugin, superseded?: () => void): () => void {
  drawing.get(plugin)?.release();
  const state = plugin.state.data;
  const canvas = plugin.canvas3d;
  const suppressed = new Set<string>();
  const suppress = (ref: string, cell: StateObjectCell | undefined) => {
    const obj = cell?.obj;
    if (
      !PluginStateObject.Molecule.Structure.Representation3D.is(obj) ||
      !containsProtein(obj.data.sourceData)
    ) {
      suppressed.delete(ref);
      return;
    }
    const repr = obj.data.repr;
    if (repr.state.visible) {
      suppressed.add(ref);
      repr.setState({ visible: false });
      return true;
    }
  };
  const changed = ({ ref }: { ref: string }) => {
    if (suppress(ref, state.cells.get(ref))) canvas?.syncVisibility();
  };
  const events = state.events;
  const subscriptions = [
    events.object.created.subscribe(changed),
    events.object.updated.subscribe(changed),
    events.cell.stateUpdated.subscribe(changed),
    events.object.removed.subscribe(({ ref }) => suppressed.delete(ref)),
  ];
  const owner: ExtensionDrawing = {
    release: () => {
      release();
      superseded?.();
    },
  };
  const release = () => {
    if (drawing.get(plugin) !== owner) return;
    drawing.delete(plugin);
    for (const subscription of subscriptions) subscription.unsubscribe();
    for (const ref of suppressed) {
      const cell = state.cells.get(ref);
      if (
        !cell?.state.isHidden &&
        PluginStateObject.Molecule.Structure.Representation3D.is(cell?.obj)
      )
        cell.obj.data.repr.setState({ visible: true });
    }
    owner.restoreCanvas?.();
    canvas?.syncVisibility?.();
    canvas?.requestDraw?.();
  };
  drawing.set(plugin, owner);
  try {
    for (const [ref, cell] of state.cells) suppress(ref, cell);
    if (canvas?.props && canvas.setProps) {
      const { shadow, occlusion, outline } = canvas.props.postprocessing;
      const { ambientIntensity } = canvas.props.renderer;
      owner.restoreCanvas = () =>
        canvas.setProps({
          postprocessing: { shadow, occlusion, outline },
          renderer: { ambientIntensity },
        });
      const off = { name: 'off' as const, params: {} };
      canvas.setProps({
        postprocessing: { shadow: off, occlusion: off, outline: off },
        renderer: { ambientIntensity: 0.4 },
      });
    }
    canvas?.syncVisibility?.();
    return release;
  } catch (error) {
    release();
    throw error;
  }
}

export function extensionOwnsDrawing(plugin: MolstarPlugin) {
  return drawing.has(plugin);
}
