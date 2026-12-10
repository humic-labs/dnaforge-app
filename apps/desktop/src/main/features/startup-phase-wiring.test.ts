// @vitest-environment node
import '../__tests__/main-feature-registry-fixture';
import type { BrowserWindow } from 'electron';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const bootLog = vi.hoisted(() => ({ append: vi.fn() }));

vi.mock('electron', () => ({ app: { isPackaged: false } }));
vi.mock('../analytics', () => ({ trackAllowedEvent: vi.fn() }));
vi.mock('../boot-log', () => ({ appendBootLog: bootLog.append }));
vi.mock('./startup-phases', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./startup-phases')>()),
  enforcesStartupPhases: () => true,
}));
vi.mock('./administration', () => ({ administrationFeature: { id: 'administration' } }));
vi.mock('./entity-navigation', () => ({ entityNavigationFeature: { id: 'entity-navigation' } }));
vi.mock('./remote-hosts', () => ({ remoteHostsFeature: { id: 'remote-hosts' } }));
vi.mock('./benchling-migration', () => ({
  benchlingMigrationFeature: { id: 'benchling-migration' },
}));

const NO_WINDOW = { getMainWindow: () => null };

beforeEach(async () => {
  vi.resetModules();
  const { resetStartupPhasesForTest } = await import('./startup-phases');
  resetStartupPhasesForTest();
  bootLog.append.mockClear();
  vi.stubEnv('DNAFORGE_BACKGROUND_LAUNCH_SAFE', '');
});

afterEach(() => vi.unstubAllEnvs());

describe('main process startup phase wiring', () => {
  it('REJECTS loading the feature list before background-launch-cwd, naming the phase order', async () => {
    await expect(import('.')).rejects.toThrow(
      'Startup phase "features-loaded" ran out of order. Phases must run as working-directory → features-loaded → features-prepared → feature-ipc-registered → main-window-ready; reached so far: none.'
    );
  });

  it('writes each startup phase to the boot log once background-launch-cwd runs first', async () => {
    await import('../background-launch-cwd');
    const features = await import('.');

    await features.prepareMainFeatures(NO_WINDOW, []);
    features.registerMainFeatureIpc([]);
    expect(bootLog.append).toHaveBeenLastCalledWith(
      'startup_phases working-directory features-loaded features-prepared feature-ipc-registered'
    );

    features.startMainFeaturesWithWindow({} as BrowserWindow, NO_WINDOW, []);
    expect(bootLog.append).toHaveBeenLastCalledWith(
      'startup_phases working-directory features-loaded features-prepared feature-ipc-registered main-window-ready'
    );
    expect(bootLog.append).toHaveBeenCalledTimes(2);
  });
});
