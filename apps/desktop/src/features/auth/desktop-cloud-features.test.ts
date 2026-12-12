import { afterEach, expect, it, vi } from 'vitest';
import { isDesktopSignInEnabled, isWorkspaceCloudSyncEnabled } from './desktop-cloud-features';

afterEach(() => vi.unstubAllEnvs());

it.each([
  [false, 'production', undefined, undefined, true, true],
  [false, 'production', '', '', true, true],
  [false, 'production', 'true', 'true', true, true],
  [false, 'production', 'false', '', false, true],
  [false, 'production', '', 'false', true, false],
  [false, 'production', 'false', 'false', false, false],
  [false, 'production', 'FALSE', '0', true, true],
  [true, 'development', 'false', 'false', true, true],
  [false, 'test', 'false', 'false', true, true],
] as const)(
  'DEV=%s and MODE=%s with sign-in=%s and cloud sync=%s',
  (dev, mode, signIn, sync, showSignIn, showSync) => {
    vi.stubEnv('DEV', dev);
    vi.stubEnv('MODE', mode);
    vi.stubEnv('VITE_ENABLE_DESKTOP_SIGNIN', signIn);
    vi.stubEnv('VITE_ENABLE_WORKSPACE_CLOUD_SYNC', sync);
    expect(isDesktopSignInEnabled()).toBe(showSignIn);
    expect(isWorkspaceCloudSyncEnabled()).toBe(showSync);
  }
);
