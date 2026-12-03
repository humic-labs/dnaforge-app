import { INTERACTION_CLASS } from '@waypoint/ui-components';
import { userMessageValue, type UserMessageValue } from '@waypoint/user-messages';
import { platform } from '../platform';
import { SunIcon, MoonIcon, SparklesIcon } from './icons/glyphs';
import { COMMAND_IDS, useCommandRegistry } from '../commands';
import { shortcutChord } from '../keyboard/shortcutRegistry';
import { formatShortcutHint } from './menuShortcuts';
import { Button } from './ui';
import { FeedbackWidget } from './FeedbackWidget';
import { TelemetryBlockedSurface } from './TelemetryBlockedSurface';
import { useDarkMode } from '../context/DarkModeContext';
import { useEffect, useState } from 'react';
import { SharedProjectShareButton } from '../features/auth/SharedProjectShareButton';
import { SharedProjectStatusChip } from '../features/auth/SharedProjectStatusChip';
import { ApplicationTopBar } from './ApplicationTopBar';
import type { ReactNode } from 'react';
import { WindowsMenuBar } from './WindowsMenuBar';

interface AppBarProps {
  appVersion: string;
  extraControls?: ReactNode;
}

export function AppBar({ appVersion, extraControls }: AppBarProps) {
  const { dispatchCommand } = useCommandRegistry();
  const desktopApi = typeof window !== 'undefined' ? window.electronAPI : undefined;
  const windowsTitleBar =
    desktopApi !== undefined && 'platform' in desktopApi && desktopApi.platform === 'win32';
  const { darkMode, toggleDarkMode } = useDarkMode();
  const [nonReleaseUserDataPath, setNonReleaseUserDataPath] = useState<string | null>(null);
  const askAiShortcut: UserMessageValue =
    formatShortcutHint(shortcutChord('app.ai-chat')) ?? userMessageValue('Ctrl+/');

  useEffect(() => {
    if (windowsTitleBar) {
      void platform()
        .window.setTitleBarTheme(darkMode)
        .catch((error: unknown) => {
          console.warn('Could not update window controls theme', error);
        });
    }
  }, [windowsTitleBar, darkMode]);

  useEffect(() => {
    let active = true;
    void platform()
      .runtime.getProvenance()
      .then((provenance) => {
        if (
          active &&
          provenance.kind === 'electron-main' &&
          !provenance.isReleaseBuild &&
          provenance.userDataPath
        ) {
          setNonReleaseUserDataPath(provenance.userDataPath);
        }
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, []);

  return (
    <ApplicationTopBar
      windowControlsInset
      windowsTitleBar={windowsTitleBar}
      menus={windowsTitleBar ? <WindowsMenuBar /> : undefined}
      context={
        <>
          {typeof __DEV_BRANCH_LABEL__ === 'string' && __DEV_BRANCH_LABEL__ && (
            <span
              className="text-[10px] font-mono text-fg-subtle bg-bg-muted px-1.5 py-0.5 rounded max-w-[280px] truncate"
              data-testid="appbar-dev-instance-label"
              title={__DEV_BRANCH_LABEL__}
            >
              {__DEV_BRANCH_LABEL__}
            </span>
          )}
          {nonReleaseUserDataPath && (
            <span
              className="ph-no-capture rounded border border-warning/40 bg-warning/10 px-1.5 py-0.5 text-[10px] font-medium text-warning"
              data-testid="appbar-non-release-profile"
              data-analytics-block
              title={`Dev profile (isolated DB). ${typeof __DEV_BRANCH_LABEL__ === 'string' && __DEV_BRANCH_LABEL__ ? __DEV_BRANCH_LABEL__ + ' · ' : ''}Path: ${nonReleaseUserDataPath}`}
            >
              dev
            </span>
          )}
          <SharedProjectStatusChip />
          {!windowsTitleBar && <SharedProjectShareButton />}
        </>
      }
      controls={
        <>
          {extraControls}
          <div className="flex min-w-0 items-center gap-2" data-testid="appbar-ai-entry">
            <Button
              type="button"
              onClick={() => dispatchCommand(COMMAND_IDS.appFocusCommandInput, { source: 'ui' })}
              variant="appbar"
              title={`Ask AI (${askAiShortcut})`}
              aria-label="Ask AI"
              data-testid="appbar-ask-ai-button"
              data-ph-capture-attribute-action="open"
              data-ph-capture-attribute-surface="header"
            >
              <SparklesIcon size={14} className="text-accent" />
              <span className="appbar-action-label">Ask AI</span>
            </Button>
          </div>
          <TelemetryBlockedSurface className="contents">
            <FeedbackWidget appVersion={appVersion} titleBarInset={windowsTitleBar} />
          </TelemetryBlockedSurface>
          <button
            onClick={toggleDarkMode}
            className={`${INTERACTION_CLASS} ${windowsTitleBar ? 'p-1' : 'p-1.5'} rounded text-fg-muted transition-colors`}
            title={darkMode ? 'Switch to light mode' : 'Switch to dark mode'}
            aria-label={darkMode ? 'Switch to light mode' : 'Switch to dark mode'}
            data-ph-capture-attribute-action={darkMode ? 'disable' : 'enable'}
            data-ph-capture-attribute-surface="header"
          >
            {darkMode ? <MoonIcon /> : <SunIcon />}
          </button>
        </>
      }
    />
  );
}
