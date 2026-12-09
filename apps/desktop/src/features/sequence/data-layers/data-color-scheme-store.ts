import { useEffect } from 'react';
import { create } from 'zustand';
import {
  DEFAULT_DIVERGING_COLOR_SCHEME,
  isDivergingColorSchemeId,
  resolveDivergingColorSchemeId,
  type DivergingColorSchemeId,
} from '@waypoint/sequence-utils';
import type { AppearanceResult } from '../../../lib/appearance-result';
import { createSyncAdministrationPreference } from '../../../lib/create-administration-preference-store';

interface DataColorSchemeState extends AppearanceResult {
  dataColorScheme: DivergingColorSchemeId;
  hydrated: boolean;
  setDataColorScheme: (scheme: DivergingColorSchemeId) => void;
  retryPersistence: () => void;
  hydrate: (refresh?: boolean) => void;
}

const STORAGE_KEY = 'waypoint-data-color-scheme';

function readStoredScheme(raw: string | null): {
  value: DivergingColorSchemeId;
  restored: boolean;
} {
  const fallback = { value: DEFAULT_DIVERGING_COLOR_SCHEME, restored: false };
  if (!raw) return fallback;
  try {
    const parsed: unknown = JSON.parse(raw);
    const candidate =
      parsed && typeof parsed === 'object' && 'state' in parsed
        ? (parsed as { state?: { dataColorScheme?: unknown } }).state?.dataColorScheme
        : parsed;
    return {
      value: resolveDivergingColorSchemeId(candidate),
      restored: isDivergingColorSchemeId(candidate),
    };
  } catch {
    return {
      value: resolveDivergingColorSchemeId(raw),
      restored: isDivergingColorSchemeId(raw),
    };
  }
}

export const useDataColorSchemeStore = create<DataColorSchemeState>((set, get) => {
  const controller = createSyncAdministrationPreference<'dataColorScheme'>({
    settingKey: 'dataColorScheme',
    action: 'appearance_palette',
    initialApplyPhase: 'saving',
    retryablePhases: ['unsaved', 'temporary'],
    getState: () => {
      const state = get();
      return {
        value: state.dataColorScheme,
        phase: state.phase,
        revision: state.revision,
        hydrated: state.hydrated,
      };
    },
    setState: (patch) => {
      set({
        ...(patch.value !== undefined
          ? { dataColorScheme: resolveDivergingColorSchemeId(patch.value) }
          : {}),
        ...(patch.phase !== undefined ? { phase: patch.phase } : {}),
        ...(patch.revision !== undefined ? { revision: patch.revision } : {}),
        ...(patch.hydrated !== undefined ? { hydrated: patch.hydrated } : {}),
      });
    },
    isValid: (value): value is DivergingColorSchemeId => isDivergingColorSchemeId(value),
    normalize: (value) => resolveDivergingColorSchemeId(value),
    readLocal: () => {
      const raw = typeof localStorage === 'undefined' ? null : localStorage.getItem(STORAGE_KEY);
      return readStoredScheme(raw);
    },
    writeLocal: (scheme) => {
      localStorage.setItem(
        STORAGE_KEY,
        JSON.stringify({
          state: { dataColorScheme: resolveDivergingColorSchemeId(scheme) },
          version: 1,
        })
      );
    },
  });

  if (import.meta.hot) {
    import.meta.hot.dispose(() => controller.dispose());
  }

  return {
    dataColorScheme: DEFAULT_DIVERGING_COLOR_SCHEME,
    revision: 0,
    phase: 'idle',
    hydrated: false,
    setDataColorScheme: (scheme) => controller.setValue(scheme),
    retryPersistence: () => controller.retry(),
    hydrate: (refresh = false) => controller.hydrate(refresh),
  };
});

function ensureDataColorSchemeHydrated(): void {
  const state = useDataColorSchemeStore.getState();
  if (
    !state.hydrated &&
    state.phase === 'idle' &&
    state.dataColorScheme === DEFAULT_DIVERGING_COLOR_SCHEME
  ) {
    state.hydrate();
  }
}

export function useDataColorScheme(): DivergingColorSchemeId {
  useEffect(() => {
    ensureDataColorSchemeHydrated();
  }, []);
  return useDataColorSchemeStore((state) => state.dataColorScheme);
}

export function getActiveDataColorScheme(): DivergingColorSchemeId {
  ensureDataColorSchemeHydrated();
  return resolveDivergingColorSchemeId(useDataColorSchemeStore.getState().dataColorScheme);
}
