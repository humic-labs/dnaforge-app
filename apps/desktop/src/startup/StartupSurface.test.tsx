import { fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { userMessage } from '@waypoint/user-messages';
import { StartupSurface } from './StartupSurface';

const runtime = vi.hoisted(() => ({ desktop: false, shellReady: false }));
const saveAllUnsavedWork = vi.hoisted(() => vi.fn<() => Promise<void>>());

vi.mock('../utils/environment', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../utils/environment')>()),
  isDesktopRuntime: () => runtime.desktop,
}));
vi.mock('../platform', () => ({
  platform: () => ({
    startup: {
      getState: async () => ({ loadId: 'load', pageLoaded: true, shellReady: runtime.shellReady }),
    },
  }),
}));
vi.mock('../lib/dirty-reporter', () => ({ saveAllUnsavedWork }));

describe('StartupSurface', () => {
  it('uses hosted-workspace language for the hosted browser runtime', () => {
    render(<StartupSurface stage="platform" runtime="hosted-browser" />);

    expect(screen.getByTestId('startup-surface')).toHaveTextContent(
      'Preparing the hosted workspace'
    );
    expect(screen.getByTestId('startup-surface')).not.toHaveTextContent(
      'Connecting to the desktop'
    );
  });

  it('keeps desktop startup language by default', () => {
    render(<StartupSurface stage="platform" />);

    expect(screen.getByTestId('startup-surface')).toHaveTextContent('Connecting to the desktop');
  });

  it('uses the approved web failure guidance at the platform stage', () => {
    render(
      <StartupSurface
        stage="platform"
        runtime="hosted-browser"
        error={userMessage('startup.hostedPlatformFailed')}
      />
    );

    expect(screen.getByRole('alert')).toHaveTextContent(
      userMessage('startup.hostedPlatformFailed')
    );
    expect(screen.getByRole('alert')).not.toHaveTextContent('connect to the desktop');
  });
});

describe('StartupSurface reload', () => {
  const reload = vi.fn();

  beforeEach(() => {
    runtime.desktop = true;
    vi.stubGlobal('location', { reload });
  });

  afterEach(() => {
    runtime.desktop = false;
    runtime.shellReady = false;
    reload.mockReset();
    saveAllUnsavedWork.mockReset();
    vi.unstubAllGlobals();
  });

  it('reloads a desktop window whose project never opened without waiting on a save', async () => {
    runtime.shellReady = false;
    saveAllUnsavedWork.mockReturnValue(new Promise<void>(() => {}));
    render(<StartupSurface stage="workspace" error="Injected workspace startup failure" />);

    fireEvent.click(screen.getByRole('button', { name: 'Reload' }));

    await vi.waitFor(() => expect(reload).toHaveBeenCalledOnce());
    expect(saveAllUnsavedWork).not.toHaveBeenCalled();
  });

  it('saves unsaved work before reloading a desktop window that had opened', async () => {
    runtime.shellReady = true;
    let finishSave!: () => void;
    saveAllUnsavedWork.mockReturnValue(
      new Promise<void>((resolve) => {
        finishSave = resolve;
      })
    );
    render(<StartupSurface stage="shell" error="A display error stopped the workspace." />);

    fireEvent.click(screen.getByRole('button', { name: 'Reload' }));

    await vi.waitFor(() => expect(saveAllUnsavedWork).toHaveBeenCalledOnce());
    expect(reload).not.toHaveBeenCalled();
    finishSave();
    await vi.waitFor(() => expect(reload).toHaveBeenCalledOnce());
  });
});
