import { useEffect } from 'react';
import { create } from 'zustand';
import {
  ASSEMBLY_COLOR_SCHEMES,
  DEFAULT_ASSEMBLY_COLOR_SCHEME,
  resolveAssemblyColorSchemeId,
  type AssemblyColorSchemeId,
} from './color-schemes';
import type { AppearanceResult } from '../../lib/appearance-result';
import { createSyncAdministrationPreference } from '../../lib/create-administration-preference-store';

interface AssemblyColorSchemeState extends AppearanceResult {
  assemblyColorScheme: AssemblyColorSchemeId;
  hydrated: boolean;
  setAssemblyColorScheme: (scheme: AssemblyColorSchemeId) => void;
  retryPersistence: () => void;
  hydrate: (refresh?: boolean) => void;
}
const STORAGE_KEY = 'waypoint-assembly-color-scheme';

function readScheme(raw: string | null): { value: AssemblyColorSchemeId; restored: boolean } {
  const fallback = { value: DEFAULT_ASSEMBLY_COLOR_SCHEME, restored: false };
  if (!raw) return fallback;
  const record: unknown = JSON.parse(raw);
  if (!record || typeof record !== 'object' || !('state' in record)) return fallback;
  const state = record.state;
  const value =
    state && typeof state === 'object' && 'assemblyColorScheme' in state
      ? state.assemblyColorScheme
      : undefined;
  const valid =
    typeof value === 'string' &&
    (Object.prototype.hasOwnProperty.call(ASSEMBLY_COLOR_SCHEMES, value) ||
      value === 'vivid' ||
      value === 'soft' ||
      value === 'tableau');
  return { value: resolveAssemblyColorSchemeId(value), restored: valid };
}

export const useAssemblyColorSchemeStore = create<AssemblyColorSchemeState>((set, get) => {
  const controller = createSyncAdministrationPreference<'assemblyColorScheme'>({
    settingKey: 'assemblyColorScheme',
    action: 'appearance_palette',
    initialApplyPhase: 'saving',
    retryablePhases: ['unsaved', 'temporary'],
    getState: () => {
      const state = get();
      return {
        value: state.assemblyColorScheme,
        phase: state.phase,
        revision: state.revision,
        hydrated: state.hydrated,
      };
    },
    setState: (patch) => {
      set({
        ...(patch.value !== undefined ? { assemblyColorScheme: patch.value } : {}),
        ...(patch.phase !== undefined ? { phase: patch.phase } : {}),
        ...(patch.revision !== undefined ? { revision: patch.revision } : {}),
        ...(patch.hydrated !== undefined ? { hydrated: patch.hydrated } : {}),
      });
    },
    isValid: (value): value is AssemblyColorSchemeId =>
      typeof value === 'string' &&
      Object.prototype.hasOwnProperty.call(ASSEMBLY_COLOR_SCHEMES, value),
    normalize: resolveAssemblyColorSchemeId,
    readLocal: () => {
      const raw = typeof localStorage === 'undefined' ? null : localStorage.getItem(STORAGE_KEY);
      return readScheme(raw);
    },
    writeLocal: (scheme) => {
      localStorage.setItem(
        STORAGE_KEY,
        JSON.stringify({ state: { assemblyColorScheme: scheme }, version: 2 })
      );
    },
  });

  if (import.meta.hot) {
    import.meta.hot.dispose(() => controller.dispose());
  }

  return {
    assemblyColorScheme: DEFAULT_ASSEMBLY_COLOR_SCHEME,
    revision: 0,
    phase: 'idle',
    hydrated: false,
    setAssemblyColorScheme: (scheme) => controller.setValue(scheme),
    retryPersistence: () => controller.retry(),
    hydrate: (refresh = false) => controller.hydrate(refresh),
  };
});

function ensureAssemblyColorSchemeHydrated(): void {
  const state = useAssemblyColorSchemeStore.getState();
  if (
    !state.hydrated &&
    state.phase === 'idle' &&
    state.assemblyColorScheme === DEFAULT_ASSEMBLY_COLOR_SCHEME
  ) {
    state.hydrate();
  }
}

export function useAssemblyColorScheme(): AssemblyColorSchemeId {
  useEffect(() => {
    ensureAssemblyColorSchemeHydrated();
  }, []);
  return useAssemblyColorSchemeStore((state) => state.assemblyColorScheme);
}

export function getActiveAssemblyColorScheme(): AssemblyColorSchemeId {
  ensureAssemblyColorSchemeHydrated();
  return resolveAssemblyColorSchemeId(useAssemblyColorSchemeStore.getState().assemblyColorScheme);
}
