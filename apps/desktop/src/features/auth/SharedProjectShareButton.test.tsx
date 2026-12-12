import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { render, screen, fireEvent, cleanup } from '@testing-library/react';
import { openProjectSharing } from './cloud-surface-store';

const h = vi.hoisted(() => ({
  signedIn: true,
}));

vi.mock('../../stores/auth-store', () => ({
  useAuthStore: (selector: (s: { state: { status: string } }) => unknown) =>
    selector({ state: { status: h.signedIn ? 'signed-in' : 'signed-out' } }),
}));
vi.mock('./cloud-surface-store', () => ({
  openProjectSharing: vi.fn(),
}));

import { SharedProjectShareButton } from './SharedProjectShareButton';

afterEach(() => vi.unstubAllEnvs());

beforeEach(() => {
  vi.stubEnv('DEV', false);
  vi.stubEnv('MODE', 'production');
  cleanup();
  vi.stubEnv('VITE_ENABLE_DESKTOP_SIGNIN', undefined);
  vi.stubEnv('VITE_ENABLE_WORKSPACE_CLOUD_SYNC', undefined);
  h.signedIn = true;
  vi.mocked(openProjectSharing).mockClear();
});

describe('SharedProjectShareButton', () => {
  it('hides when signed out or cloud sync is off', () => {
    h.signedIn = false;
    const { rerender } = render(<SharedProjectShareButton />);
    expect(screen.queryByTestId('shared-project-share')).toBeNull();
    h.signedIn = true;
    vi.stubEnv('VITE_ENABLE_WORKSPACE_CLOUD_SYNC', 'false');
    rerender(<SharedProjectShareButton />);
    expect(screen.queryByTestId('shared-project-share')).toBeNull();
  });

  it('opens project sharing from the project chrome', () => {
    render(<SharedProjectShareButton />);
    fireEvent.click(screen.getByTestId('shared-project-share'));
    expect(openProjectSharing).toHaveBeenCalled();
  });
});
