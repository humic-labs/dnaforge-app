import type { LimsRegistryPreview } from '@waypoint/scientific-artifacts/shared/lims';

type DrawerRect = Readonly<{ top: number; left: number; right: number; bottom: number }> | null;
type Row = Readonly<{ kind: 'row'; preview: LimsRegistryPreview }>;
type LinkedRecord = Readonly<{ kind: 'linked'; preview: LimsRegistryPreview }>;
type Selection = Row | LinkedRecord | null;

export type RegistryViewState = Readonly<
  | { phase: 'compact'; cycle: number; selection: Row | null }
  | { phase: 'closing'; cycle: number; rect: DrawerRect; morph: boolean; selection: Row | null }
  | { phase: 'mounting'; cycle: number; rect: DrawerRect; morph: boolean; selection: Selection }
  | { phase: 'expanding' | 'open'; cycle: number; rect: DrawerRect; selection: Selection }
>;

export type RegistryViewEvent = Readonly<
  | { type: 'expand'; rect: DrawerRect; morph: boolean }
  | { type: 'collapse'; morph: boolean }
  | { type: 'frame' | 'morphFinished' | 'exitFinished'; cycle: number }
  | { type: 'selectRow' | 'reveal'; preview: LimsRegistryPreview }
  | { type: 'refresh'; entityId: string; preview: LimsRegistryPreview | null }
  | { type: 'exclude'; entityId: string }
  | { type: 'dismiss' | 'releaseReveal' }
>;

export const initialRegistryViewState: RegistryViewState = {
  phase: 'compact',
  cycle: 0,
  selection: null,
};

export function registryViewReducer(
  state: RegistryViewState,
  event: RegistryViewEvent
): RegistryViewState {
  const { phase, cycle, selection } = state;
  switch (event.type) {
    case 'expand': {
      if (phase === 'compact' || phase === 'closing' || phase === 'mounting') {
        return {
          phase: 'mounting',
          cycle: cycle + 1,
          rect: event.rect,
          morph: event.morph,
          selection,
        };
      }
      if (event.morph) return { phase: 'expanding', cycle: cycle + 1, rect: event.rect, selection };
      return { ...state, rect: event.rect };
    }
    case 'frame':
      if (event.cycle !== cycle || phase !== 'mounting') return state;
      return { phase: state.morph ? 'expanding' : 'open', cycle, rect: state.rect, selection };
    case 'morphFinished':
      if (event.cycle !== cycle) return state;
      if (phase === 'mounting' || phase === 'closing') return { ...state, morph: false };
      return phase === 'expanding' ? { ...state, phase: 'open' } : state;
    case 'collapse':
      if (phase === 'compact' || phase === 'closing') return state;
      return {
        phase: 'closing',
        cycle: cycle + 1,
        rect: state.rect,
        morph: event.morph || phase === 'expanding' || (phase === 'mounting' && state.morph),
        selection: selection?.kind === 'row' ? selection : null,
      };
    case 'exitFinished':
      if (event.cycle !== cycle || phase !== 'closing') return state;
      return { phase: 'compact', cycle, selection: state.selection };
    case 'dismiss':
      return selection ? { ...state, selection: null } : state;
    case 'exclude':
      return selection?.preview.entity.id === event.entityId
        ? { ...state, selection: null }
        : state;
    case 'releaseReveal':
      return selection?.kind === 'linked'
        ? { ...state, selection: { kind: 'row', preview: selection.preview } }
        : state;
    case 'reveal':
      if (phase === 'compact' || phase === 'closing') return state;
      return { ...state, selection: { kind: 'linked', preview: event.preview } };
    case 'refresh':
    case 'selectRow': {
      if (event.type === 'selectRow' && (phase === 'compact' || phase === 'closing')) return state;
      const preview = event.preview;
      if (
        event.type === 'refresh' &&
        (selection?.preview.entity.id !== event.entityId ||
          (preview && preview.entity.id !== event.entityId))
      )
        return state;
      if (!preview) return { ...state, selection: null };
      if (
        phase !== 'compact' &&
        phase !== 'closing' &&
        selection?.kind === 'linked' &&
        selection.preview.entity.id === preview.entity.id
      ) {
        return { ...state, selection: { kind: 'linked', preview } };
      }
      return { ...state, selection: { kind: 'row', preview } };
    }
  }
}
