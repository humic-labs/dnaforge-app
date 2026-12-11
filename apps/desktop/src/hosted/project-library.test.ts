// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PlatformBridge } from '../platform/types';
import { hostedBrowserBridge, HostedCapabilityError } from '../platform/hosted';
import { hostedWorkspaceSessionController } from './controller';
import { createRuntimeProfile } from '../shared/runtime-profile';
import { listWorkspaceLibrary } from '../features/workspace-loader/workspace-library';

const selected = vi.hoisted(() => ({ bridge: null as PlatformBridge | null }));
vi.mock('../platform', () => ({ platform: () => selected.bridge! }));

const workspaceId = '11111111-1111-4111-8111-111111111111';
const root = `/hosted/${workspaceId}`;

beforeEach(async () => {
  document.documentElement.dataset.dnaforgeRuntime = 'hosted-browser';
  selected.bridge = hostedBrowserBridge;
  const state = hostedWorkspaceSessionController.getState();
  vi.spyOn(hostedWorkspaceSessionController, 'getState').mockReturnValue({
    ...state,
    principal: { id: 'project-library-account', label: 'Project library account' },
    activeWorkspaceId: workspaceId,
    snapshot: { workspaceId, revisionId: null, revisionNumber: 0, files: [] },
    workspaces: [
      {
        workspaceId,
        displayName: 'Hosted review project',
        latestRevisionId: null,
        latestRevisionNumber: 0,
      },
    ],
  });
  await hostedBrowserBridge.db.ensureWorkspaceOwner(root, undefined, { recordOpen: true });
});

afterEach(() => {
  vi.restoreAllMocks();
  delete document.documentElement.dataset.dnaforgeRuntime;
  Reflect.deleteProperty(window, 'electronAPI');
  selected.bridge = null;
});

function nativeBridge(rootStatus: PlatformBridge['workspace']['rootStatus']) {
  delete document.documentElement.dataset.dnaforgeRuntime;
  Object.defineProperty(window, 'electronAPI', { configurable: true, value: {} });
  selected.bridge = {
    ...hostedBrowserBridge,
    runtime: {
      ...hostedBrowserBridge.runtime,
      getProfile: () =>
        createRuntimeProfile({
          isElectron: true,
          isE2e: false,
          scenarioMutationAllowed: false,
          scenarioMutationReason: 'Native project-library test boundary',
        }),
    },
    workspace: { ...hostedBrowserBridge.workspace, rootStatus },
  };
}

describe('workspace library across hosted and native authority', () => {
  it('lists the canonical hosted project without inventing a physical disk status', async () => {
    expect(hostedBrowserBridge.runtime.getProfile().isElectron).toBe(false);
    const library = await listWorkspaceLibrary();
    expect(library).toMatchObject({
      active: [
        {
          repoUuid: workspaceId,
          name: 'Hosted review project',
          repoPath: root,
        },
      ],
      archived: [],
      trashed: [],
    });
    expect(library.active).toHaveLength(1);
    expect(library.active[0]).not.toHaveProperty('rootState');
  });

  it.each(['missing', 'unavailable'] as const)(
    'retains the native %s root state in the same shared library',
    async (state) => {
      const rootStatus = vi.fn(async () => [{ repoPath: root, state }]);
      nativeBridge(rootStatus);
      const library = await listWorkspaceLibrary();
      expect(rootStatus).toHaveBeenCalledOnce();
      expect(library.active).toHaveLength(1);
      expect(library.active[0]).toMatchObject({ repoPath: root, rootState: state });
    }
  );

  it('does not hide a native root-inspection rejection', async () => {
    const failure = new Error('Native root inspection could not complete');
    const rootStatus = vi.fn(async () => {
      throw failure;
    });
    nativeBridge(rootStatus);
    await expect(listWorkspaceLibrary()).rejects.toBe(failure);
    expect(rootStatus).toHaveBeenCalledOnce();
  });

  it('keeps native root relocation unavailable through the hosted bridge', () => {
    expect(() =>
      hostedBrowserBridge.workspace.relinkRoot({
        repoPath: root,
        selectedPath: '/Users/project-library-account/project',
      })
    ).toThrow(HostedCapabilityError);
  });
});
