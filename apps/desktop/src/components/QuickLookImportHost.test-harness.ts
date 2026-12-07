import { act } from '@testing-library/react';
import { afterEach, beforeEach, vi } from 'vitest';
import { useCanvasStore } from '../features/canvas/store';
import { useSequenceStore } from '../features/sequence/store';
import { useToastStore } from '../stores/toast-store';
import { useWorkspaceStore } from '../stores/workspaceStore';
import type { QuickLookPackageReceipt } from '../shared/file-association-ipc';
import { useQuickLookImportStore } from '../stores/quick-look-import-store';

const mocks = vi.hoisted(() => ({
  createEmptyWorkspace: vi.fn(),
  findByMemberPath: vi.fn(),
  savePreview: vi.fn(),
  readDir: vi.fn(),
}));

vi.mock('../platform', () => ({
  platform: () => ({
    fs: { readDir: mocks.readDir },
    fileAssociations: {
      savePreview: mocks.savePreview,
      adoptPreview: async ({ receipt }: { receipt: QuickLookPackageReceipt }) => ({
        ...receipt,
        packageId: 'preview',
        version: 1,
        sequence: receipt,
      }),
      syncPreviewTabs: vi.fn(),
      releasePreview: vi.fn(),
    },
    workspace: {
      createEmptyWorkspace: mocks.createEmptyWorkspace,
    },
  }),
}));

vi.mock('../features/sequence/managed-sequence-repository', () => ({
  managedSequenceRepository: {
    findByMemberPath: mocks.findByMemberPath,
  },
}));

const receipt: QuickLookPackageReceipt = {
  sourcePath: '/Users/scientist/Downloads/pUC19.gb',
  sourceFileName: 'pUC19.gb',
  familyId: 'genbank',
  contentHash: 'abc123',
  packageRoot: '/cache/generation/package',
  productPath: '/cache/generation/package/pUC19.gb',
  records: [
    {
      recordId: 'record-puc19',
      ordinal: 0,
      displayName: 'pUC19',
      sequenceLength: 2686,
      circular: true,
      productPath: '/cache/generation/package/pUC19.gb',
    },
  ],
};

const durableProductPath = '/workspace/pUC19/pUC19.gb';

const quickLookDocument = {
  kind: 'managed-sequence',
  packageId: 'quick-look-puc19',
  packageRoot: receipt.packageRoot,
} as const;

const promotedDocument = {
  kind: 'managed-sequence',
  packageId: quickLookDocument.packageId,
  packageRoot: '/workspace/pUC19',
} as const;

const onDestinationCommit = vi.fn();

function seedQuickLookTab(): void {
  useCanvasStore.setState({
    panels: {
      main: {
        id: 'main',
        activeTabId: 'quick-look-tab',
        tabs: [
          {
            id: 'quick-look-tab',
            type: 'sequence',
            entityId: quickLookDocument.packageId,
            label: receipt.sourceFileName,
            readOnly: true,
            quickLookSource: receipt,
            sequenceDocument: quickLookDocument,
            loadStatus: 'loaded',
          },
        ],
      },
    },
    layout: { type: 'panel', panelId: 'main' },
    focusedPanelId: 'main',
    oversizeScanComplete: true,
  });
}

export function registerQuickLookTestHooks() {
  beforeEach(() => {
    mocks.createEmptyWorkspace.mockReset();
    mocks.findByMemberPath.mockReset();
    mocks.savePreview.mockReset();
    mocks.readDir.mockReset();
    mocks.readDir.mockResolvedValue([]);
    onDestinationCommit.mockReset();
    onDestinationCommit.mockResolvedValue(undefined);
    mocks.createEmptyWorkspace.mockResolvedValue({
      rootPath: '/managed/pUC19',
      displayName: 'pUC19',
      createdAt: 1,
    });
    mocks.savePreview.mockResolvedValue({
      destPath: durableProductPath,
      relPath: 'pUC19/pUC19.gb',
      committed: true,
      workspaceRoot: '/workspace',
      createdNewWorkspace: false,
      createdWorkspaceName: null,
      records: [
        {
          recordId: receipt.records[0].recordId,
          destPath: durableProductPath,
          relPath: 'pUC19/pUC19.gb',
        },
      ],
    });
    mocks.findByMemberPath.mockResolvedValue({
      ref: promotedDocument,
      document: { name: 'pUC19' },
      productPath: durableProductPath,
    });
    useWorkspaceStore.setState({
      folders: [{ path: '/workspace', name: 'Research', addedAt: 1 }],
      activeWorkspaceFile: null,
      expandedPaths: new Set(),
      selectedPath: null,
      isLoading: false,
      error: null,
    });
    useSequenceStore.getState().clearAll();
    useQuickLookImportStore.setState({ request: null, durablePromotion: null });
    useToastStore.getState().clearToasts();
    seedQuickLookTab();
  });

  afterEach(() => {
    act(() => {
      useQuickLookImportStore.setState({ request: null, durablePromotion: null });
      useToastStore.getState().clearToasts();
    });
  });
}

export {
  mocks,
  receipt,
  onDestinationCommit,
  durableProductPath,
  quickLookDocument,
  promotedDocument,
};
