import { usePresentationListener } from '../presentation/PresentationSurface';
('use client');
import {
  createContext,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  type ReactNode,
} from 'react';
import { create } from 'zustand';
import { useShallow } from 'zustand/react/shallow';
import { matchesAppShortcut } from '../keyboard/shortcutRegistry';
import type { AppearanceResult } from '../lib/appearance-result';
import { beginAppearanceObservation } from '../lib/appearance-observation';
import { createSyncAdministrationPreference } from '../lib/create-administration-preference-store';

export type ThemeMode = 'system' | 'light' | 'dark';
interface ThemeState extends AppearanceResult {
  themeMode: ThemeMode;
  darkMode: boolean;
  hydrated: boolean;
}
const themeStore = create<ThemeState>(() => ({
  themeMode: 'light',
  darkMode: false,
  phase: 'idle',
  revision: 0,
  hydrated: false,
}));
const STORAGE_KEY = 'waypoint-theme-mode';

function validMode(mode: unknown): mode is ThemeMode {
  return mode === 'system' || mode === 'light' || mode === 'dark';
}
function systemDark(): boolean {
  try {
    return (
      typeof window !== 'undefined' && window.matchMedia('(prefers-color-scheme: dark)').matches
    );
  } catch {
    return false;
  }
}
function apply(mode: ThemeMode, prefersDark = systemDark()): boolean {
  const dark = mode === 'dark' || (mode === 'system' && prefersDark);
  document.documentElement.classList.toggle('dark', dark);
  document.documentElement.style.colorScheme = dark ? 'dark' : 'light';
  return dark;
}

const themeController = createSyncAdministrationPreference<'theme', boolean>({
  settingKey: 'theme',
  action: 'appearance_theme',
  initialApplyPhase: 'applying',
  retryablePhases: ['unsaved', 'temporary', 'apply_failed'],
  getState: () => {
    const state = themeStore.getState();
    return {
      value: state.themeMode,
      phase: state.phase,
      revision: state.revision,
      hydrated: state.hydrated,
    };
  },
  setState: (patch) => {
    themeStore.setState({
      ...(patch.value !== undefined ? { themeMode: patch.value } : {}),
      ...(patch.derived !== undefined ? { darkMode: patch.derived } : {}),
      ...(patch.phase !== undefined ? { phase: patch.phase } : {}),
      ...(patch.revision !== undefined ? { revision: patch.revision } : {}),
      ...(patch.hydrated !== undefined ? { hydrated: patch.hydrated } : {}),
    });
  },
  isValid: validMode,
  readLocal: () => {
    const saved = typeof localStorage === 'undefined' ? null : localStorage.getItem(STORAGE_KEY);
    return { value: validMode(saved) ? saved : 'light', restored: validMode(saved) };
  },
  writeLocal: (mode) => {
    localStorage.setItem(STORAGE_KEY, mode);
  },
  applyValue: (mode) => apply(mode),
  inspectAppliedOnError: (mode) => {
    const darkMode = document.documentElement.classList.contains('dark');
    const expected = mode === 'dark' || (mode === 'system' && systemDark());
    return { derived: darkMode, applied: darkMode === expected };
  },
});

if (import.meta.hot) {
  import.meta.hot.dispose(() => themeController.dispose());
}

export function setThemeMode(mode: ThemeMode): void {
  themeController.setValue(mode);
}
export function retryThemePreference(): void {
  themeController.retry();
}
interface DarkModeContextValue {
  darkMode: boolean;
  themeMode: ThemeMode;
  setThemeMode: (mode: ThemeMode) => void;
  toggleDarkMode: () => void;
  persistence: AppearanceResult;
  retryPersistence: () => void;
}
const DarkModeContext = createContext<DarkModeContextValue>({
  darkMode: false,
  themeMode: 'light',
  setThemeMode: () => {},
  toggleDarkMode: () => {},
  persistence: { revision: 0, phase: 'idle' },
  retryPersistence: () => {},
});
export function useDarkMode() {
  return useContext(DarkModeContext);
}
export function resetThemePreferenceForTests(): void {
  themeController.dispose();
  themeStore.setState({
    themeMode: 'light',
    darkMode: false,
    phase: 'idle',
    revision: 0,
    hydrated: false,
  });
}
function toggleDarkMode(): void {
  setThemeMode(themeStore.getState().darkMode ? 'light' : 'dark');
}
export function DarkModeProvider({ children }: { children: ReactNode }) {
  const presentationEvents = usePresentationListener();

  const { darkMode, themeMode, phase, revision } = themeStore(
    useShallow((state) => ({
      darkMode: state.darkMode,
      themeMode: state.themeMode,
      phase: state.phase,
      revision: state.revision,
    }))
  );
  useLayoutEffect(() => {
    themeController.hydrate(true);
  }, []);
  useEffect(() => {
    const media = window.matchMedia('(prefers-color-scheme: dark)');
    const change = (event: MediaQueryListEvent) => {
      const current = themeStore.getState();
      if (current.themeMode !== 'system') return;
      const observation = beginAppearanceObservation('appearance_theme', 'system');
      try {
        const darkMode = apply('system', event.matches);
        themeStore.setState({ darkMode });
        observation.end('preference_system_applied');
      } catch {
        themeStore.setState({ phase: 'apply_failed' });
        observation.end('preference_apply_failed', true);
      }
    };
    media.addEventListener('change', change);
    const keyDown = (event: KeyboardEvent) => {
      if (!matchesAppShortcut(event, 'app.dark-mode')) return;
      event.preventDefault();
      toggleDarkMode();
    };
    presentationEvents.add(window, 'keydown', keyDown);
    return () => {
      media.removeEventListener('change', change);
      presentationEvents.remove(window, 'keydown', keyDown);
    };
  }, [presentationEvents]);
  const value = useMemo<DarkModeContextValue>(
    () => ({
      darkMode,
      themeMode,
      setThemeMode,
      toggleDarkMode,
      persistence: { phase, revision },
      retryPersistence: retryThemePreference,
    }),
    [darkMode, themeMode, phase, revision]
  );
  return <DarkModeContext.Provider value={value}>{children}</DarkModeContext.Provider>;
}
