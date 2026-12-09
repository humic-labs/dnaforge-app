import {
  DIVERGING_COLOR_SCHEME_OPTIONS,
  type DivergingColorSchemeId,
} from '@waypoint/sequence-utils';
import { INTERACTION_CLASS } from '@waypoint/ui-components';
import { userMessage } from '@waypoint/user-messages';
import { useEffect, useId, type Ref, type ReactNode } from 'react';
import { useDarkMode } from '../context/DarkModeContext';
import { useAssemblyColorSchemeStore } from '../features/design/color-scheme-store';
import {
  ASSEMBLY_COLOR_SCHEME_OPTIONS,
  type AssemblyColorSchemeId,
} from '../features/design/colors';
import { useDataColorSchemeStore } from '../features/sequence/public/data-color-scheme';
import {
  useDisplayZoomStore,
  applyZoomLevel,
  setDisplayZoom,
  retryDisplayZoom,
} from '../lib/applyZoomLevel';
import {
  useWebGLPreferenceStore,
  hydrateWebGLPerformancePreference,
  setWebGLPerformancePreference,
  retryWebGLPerformancePreference,
  SEQUENCE_WEBGL_PERFORMANCE_PREFERENCES,
} from '../features/sequence/public/webgl-performance-preference';
import { parseWindowZoomFactor } from '../shared/window-zoom';
import { isDesktopRuntime } from '../utils/environment';
import { SETTINGS_SECTIONS, settingsRowProps } from './settings-catalog';
import { Button } from './ui/controls';
import {
  SettingsRow,
  SettingsSection,
  SettingsSelect,
  SettingsSegmentedControl,
  SettingsToggle,
} from './SettingsSubsection';
import type { AppearancePhase } from '../lib/appearance-result';

function AssemblyColorSchemePicker({
  value,
  onChange,
}: {
  value: AssemblyColorSchemeId;
  onChange: (value: AssemblyColorSchemeId) => void;
}) {
  return (
    <div
      className="grid grid-cols-1 gap-2 sm:grid-cols-2"
      data-testid="assembly-color-scheme-picker"
    >
      {ASSEMBLY_COLOR_SCHEME_OPTIONS.map((scheme) => {
        const selected = value === scheme.value;
        return (
          <button
            key={scheme.value}
            type="button"
            data-testid={`assembly-color-scheme-${scheme.value}`}
            aria-pressed={selected}
            data-selected={selected}
            onClick={() => onChange(scheme.value)}
            className={`${INTERACTION_CLASS} rounded-md p-2 text-left transition-colors ${
              selected ? 'bg-accent/10' : 'bg-black/[0.025] dark:bg-white/[0.035] '
            }`}
          >
            <div className="flex min-w-0 items-center gap-2">
              <span className="truncate text-xs font-semibold text-fg">{scheme.label}</span>
            </div>
            <div
              data-testid={`assembly-color-scheme-swatches-${scheme.value}`}
              className="mt-2 flex h-3 overflow-hidden rounded-sm"
            >
              {scheme.colors.slice(0, 10).map((color, index) => (
                <span
                  key={`${scheme.value}-${color.hex}-${index}`}
                  aria-hidden
                  className="min-w-0 flex-1"
                  style={{ backgroundColor: color.hex }}
                />
              ))}
            </div>
          </button>
        );
      })}
    </div>
  );
}

function DataColorSchemePicker({
  value,
  onChange,
}: {
  value: DivergingColorSchemeId;
  onChange: (value: DivergingColorSchemeId) => void;
}) {
  const gradientPrefix = useId();
  return (
    <div className="grid grid-cols-1 gap-2 sm:grid-cols-2" data-testid="data-color-scheme-picker">
      {DIVERGING_COLOR_SCHEME_OPTIONS.map((scheme) => {
        const selected = value === scheme.id;
        const gradientId = `${gradientPrefix}-${scheme.id}`;
        return (
          <Button
            key={scheme.id}
            variant="toolbar-color"
            data-testid={`data-color-scheme-${scheme.id}`}
            aria-pressed={selected}
            data-selected={selected}
            onClick={() => onChange(scheme.id)}
          >
            <span className="flex w-full min-w-0 flex-col py-1 text-left">
              <span className="truncate text-xs font-semibold text-fg">{scheme.label}</span>
              <span className="mt-0.5 truncate text-xs font-normal text-fg-muted">
                {scheme.description}
              </span>
              <svg
                width="100%"
                height="12"
                viewBox="0 0 120 12"
                preserveAspectRatio="none"
                aria-hidden="true"
                className="mt-2 block w-full overflow-hidden rounded-sm"
              >
                <defs>
                  <linearGradient id={gradientId} x1="0%" y1="0%" x2="100%" y2="0%">
                    {scheme.colors.map((stopColor, index) => (
                      <stop
                        key={`${index}-${stopColor}`}
                        offset={`${(index / Math.max(1, scheme.colors.length - 1)) * 100}%`}
                        stopColor={stopColor}
                      />
                    ))}
                  </linearGradient>
                </defs>
                <rect x="0" y="1" width="120" height="10" rx="2" fill={`url(#${gradientId})`} />
                <line
                  x1="60"
                  y1="0"
                  x2="60"
                  y2="12"
                  stroke="currentColor"
                  strokeOpacity="0.65"
                  strokeWidth="1.25"
                />
              </svg>
            </span>
          </Button>
        );
      })}
    </div>
  );
}

const THEME_OPTIONS = [
  { value: 'system', label: 'System' },
  { value: 'light', label: 'Light' },
  { value: 'dark', label: 'Dark' },
];
const ZOOM_FACTORS = [1, 1.25, 1.5, 1.75, 2];
function zoomPercent(factor: number): string {
  return `${Math.round(factor * 10000) / 100}%`;
}
function RecoveryStatus({
  phase,
  retry,
  name,
  details,
}: {
  phase: AppearancePhase;
  retry: () => void;
  name: string;
  details?: ReactNode;
}) {
  const message =
    phase === 'unsaved'
      ? 'Applied for this session. Could not save.'
      : phase === 'temporary'
        ? 'Applied for this session only.'
        : phase === 'apply_failed'
          ? 'Could not confirm this change.'
          : phase === 'read_failed'
            ? 'Could not load the saved preference.'
            : phase === 'saving'
              ? 'Saving…'
              : phase === 'applying'
                ? 'Applying…'
                : phase === 'loading'
                  ? 'Loading saved preference…'
                  : null;
  if (!message) return null;
  const recoverable = ['unsaved', 'apply_failed', 'read_failed'].includes(phase);
  return (
    <div
      className="mt-2 text-xs text-fg-muted"
      role={recoverable ? 'alert' : 'status'}
      data-testid={`appearance-${name}-status`}
    >
      {message}
      {details}
      {recoverable && (
        <button
          type="button"
          className="ml-2 underline"
          onClick={retry}
          aria-label={`Retry ${name}`}
        >
          Retry
        </button>
      )}
    </div>
  );
}

export function AppearanceSection({ sectionRef }: { sectionRef?: Ref<HTMLDivElement> }) {
  const theme = useDarkMode();
  const palette = useAssemblyColorSchemeStore();
  const dataPalette = useDataColorSchemeStore();
  const zoom = useDisplayZoomStore();
  const webgl = useWebGLPreferenceStore();
  useEffect(() => {
    void applyZoomLevel(true);
    void hydrateWebGLPerformancePreference(true);
    useAssemblyColorSchemeStore.getState().hydrate(true);
    useDataColorSchemeStore.getState().hydrate(true);
  }, []);
  const factors = ZOOM_FACTORS.includes(zoom.selectedFactor)
    ? ZOOM_FACTORS
    : [...ZOOM_FACTORS, zoom.selectedFactor].sort((a, b) => a - b);
  return (
    <div className="ph-no-capture rr-block" data-ph-no-capture data-analytics-block data-ph-mask>
      <SettingsSection
        id="settings-appearance"
        title={SETTINGS_SECTIONS.appearance.label}
        testId="settings-section-appearance"
        sectionRef={sectionRef}
        flushTop
      >
        <SettingsRow {...settingsRowProps('theme')}>
          <div>
            <SettingsSegmentedControl
              value={theme.themeMode}
              options={THEME_OPTIONS}
              onChange={(value) => {
                if (value === 'system' || value === 'light' || value === 'dark')
                  theme.setThemeMode(value);
              }}
              testIdPrefix="theme-toggle"
            />
            <RecoveryStatus
              phase={theme.persistence.phase}
              retry={theme.retryPersistence}
              name="theme"
            />
          </div>
        </SettingsRow>
        <SettingsRow {...settingsRowProps('fragment-colors')}>
          <div>
            <AssemblyColorSchemePicker
              value={palette.assemblyColorScheme}
              onChange={palette.setAssemblyColorScheme}
            />
            <RecoveryStatus phase={palette.phase} retry={palette.retryPersistence} name="palette" />
          </div>
        </SettingsRow>
        <SettingsRow {...settingsRowProps('data-colors')}>
          <div>
            <DataColorSchemePicker
              value={dataPalette.dataColorScheme}
              onChange={dataPalette.setDataColorScheme}
            />
            <RecoveryStatus
              phase={dataPalette.phase}
              retry={dataPalette.retryPersistence}
              name="data-palette"
            />
          </div>
        </SettingsRow>
        <SettingsRow {...settingsRowProps('display-scale')}>
          <div>
            <SettingsSelect
              value={String(zoom.selectedFactor)}
              onValueChange={(value) => {
                const factor = parseWindowZoomFactor(value);
                if (factor !== null) void setDisplayZoom(factor);
              }}
              options={factors.map((factor) => ({
                value: String(factor),
                label: zoomPercent(factor),
              }))}
              ariaLabel="Display Scale"
              testId="display-scale-select"
              disabled={!isDesktopRuntime()}
              title={isDesktopRuntime() ? undefined : 'Available in the desktop app'}
              privateContent
            />
            <RecoveryStatus
              phase={zoom.phase}
              retry={() => {
                void retryDisplayZoom();
              }}
              name="display"
              details={
                zoom.phase === 'apply_failed' ? (
                  <div data-testid="appearance-display-readback" className="mt-1">
                    <div>Requested scale: {zoomPercent(zoom.selectedFactor)}.</div>
                    <div>
                      {zoom.factor === null
                        ? 'Current scale is unconfirmed.'
                        : `Last confirmed scale: ${zoomPercent(zoom.factor)}.`}
                    </div>
                  </div>
                ) : undefined
              }
            />
          </div>
        </SettingsRow>
        <SettingsRow {...settingsRowProps('webgl-performance')}>
          <div>
            <SettingsSelect
              value={webgl.value}
              onValueChange={(value) => {
                void setWebGLPerformancePreference(value);
              }}
              options={SEQUENCE_WEBGL_PERFORMANCE_PREFERENCES.map((value) => ({
                value,
                label: value === 'auto' ? 'Auto' : value === 'quality' ? 'Quality' : 'Stability',
              }))}
              ariaLabel="WebGL Performance"
              testId="webgl-performance-preference-select"
              privateContent
            />
            <RecoveryStatus
              phase={webgl.phase}
              retry={() => {
                void retryWebGLPerformancePreference();
              }}
              name="webgl"
            />
          </div>
        </SettingsRow>
        <SettingsToggle
          {...settingsRowProps('reduced-motion')}
          disabledReason={userMessage('settings.notAvailableYet')}
          checked={false}
          onChange={() => {}}
          disabled
        />
      </SettingsSection>
    </div>
  );
}
