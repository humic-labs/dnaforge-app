import type { Tab } from '../features/canvas/types';
import { documentLifecycle } from '../shared/document-lifecycle';
import { beforeEach, describe, expect, it, vi } from 'vitest';
const mocks = vi.hoisted(() => ({
  settle: vi.fn(),
  saveSequences: vi.fn(async () => ({ saved: 0, failed: [] as string[] })),
  tabs: [] as Array<Pick<Tab, 'id' | 'type' | 'entityId' | 'isDirty' | 'assemblyEditDesignId'>>,
  dirtyPaths: {} as Record<string, boolean>,
  dirtyPageIds: new Set<string>(),
  pages: {} as Record<string, { id: string; content: { type: string } }>,
  savePage: vi.fn(async () => 'fp-saved'),
  setDirty: vi.fn(),
  unrecoverableDesignIds: [] as string[],
}));
vi.mock('../platform', () => ({
  platform: () => ({ fs: { settleDirtyDocuments: mocks.settle } }),
}));
vi.mock('../utils/environment', () => ({ isDesktopRuntime: () => true }));
vi.mock('../features/page/store', () => ({
  usePageStore: {
    getState: () => ({
      dirtyIds: mocks.dirtyPageIds,
      pages: mocks.pages,
      savePage: mocks.savePage,
      setDirty: mocks.setDirty,
    }),
    subscribe: () => () => {},
  },
}));
vi.mock('../features/sequence/store', () => ({
  useSequenceStore: {
    getState: () => ({ dirtyPaths: mocks.dirtyPaths }),
    subscribe: () => () => {},
  },
}));
vi.mock('../features/sequence/save-all-sequences', () => ({
  saveAllDirtySequences: mocks.saveSequences,
}));
vi.mock('../features/sequence/sequence-document-client', () => ({
  getNativeSequenceDocumentClient: () => ({ owns: (id: string) => id === 'native-sequence' }),
}));
vi.mock('../features/workspace/file-document-client', () => ({
  ownsNativeFileDocument: (path: string) => path === '/workspace/native.txt',
}));
vi.mock('../features/canvas/store', () => ({
  useCanvasStore: {
    getState: () => ({ panels: { main: { tabs: mocks.tabs } } }),
    subscribe: () => () => {},
  },
}));
vi.mock('../features/design/design-recovery', () => ({
  hasUnrecoverableDesignWork: () => mocks.unrecoverableDesignIds,
  useDesignRecoveryStore: {
    getState: () => ({ records: {} }),
    subscribe: () => () => {},
  },
  beginDesignArtifactPublication: vi.fn(),
  confirmDesignArtifactPublication: vi.fn(),
  persistDesignRecovery: vi.fn(),
}));
import { saveAllUnsavedWork } from './dirty-reporter';

beforeEach(() => {
  vi.clearAllMocks();
  mocks.tabs = [];
  mocks.dirtyPaths = {};
  mocks.dirtyPageIds = new Set();
  mocks.pages = {};
  mocks.unrecoverableDesignIds = [];
  mocks.settle.mockResolvedValue({
    action: 'save',
    settled: ['closed-native-document'],
    failures: [],
    remaining: [],
  });
});
describe('Save All shares the native dirty owner', () => {
  it('rejects a failed sequence save even when its batch promise resolves', async () => {
    mocks.dirtyPaths = { 'legacy-sequence': true };
    mocks.saveSequences.mockResolvedValueOnce({ saved: 0, failed: ['legacy-sequence'] });
    const report = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      await expect(saveAllUnsavedWork()).rejects.toThrow('Some documents still have unsaved work.');
      expect(report).toHaveBeenCalledWith('[Save All] Sequence saves not completed:', {
        documentIds: ['legacy-sequence'],
        failedCount: 1,
      });
    } finally {
      report.mockRestore();
    }
  });

  it('settles closed drafts before legacy saves and skips duplicate native views', async () => {
    mocks.dirtyPaths = { 'native-sequence': true, 'legacy-sequence': true };
    mocks.tabs = [
      { id: 'first-native-view', type: 'text', entityId: '/workspace/native.txt', isDirty: true },
      { id: 'second-native-view', type: 'text', entityId: '/workspace/native.txt', isDirty: true },
    ];
    const save = vi.spyOn(documentLifecycle, 'save');
    await saveAllUnsavedWork();
    expect(mocks.settle).toHaveBeenCalledWith({ action: 'save' });
    expect(mocks.saveSequences).toHaveBeenCalledWith({
      excludeDocumentIds: new Set(['native-sequence']),
    });
    expect(mocks.settle.mock.invocationCallOrder[0]).toBeLessThan(
      mocks.saveSequences.mock.invocationCallOrder[0]
    );
    expect(save).not.toHaveBeenCalled();
    save.mockRestore();
  });
  it('does not issue legacy saves after the native client fence refuses', async () => {
    mocks.settle.mockResolvedValue({
      action: 'save',
      settled: [],
      remaining: [],
      failures: [{ documentId: null, error: 'Pending renderer input.' }],
    });
    await expect(saveAllUnsavedWork()).rejects.toThrow('Pending renderer input.');
    expect(mocks.saveSequences).not.toHaveBeenCalled();
  });
  it('saves metadata held by a mounted sequence editor after native sequence storage settles', async () => {
    const documentId = 'native-sequence';
    mocks.tabs = [{ type: 'sequence', id: 'metadata-tab', entityId: documentId }];
    const write = vi.fn(async () => true);
    const owner = documentLifecycle.register({
      target: { kind: 'sequence-document', documentId },
      tabId: 'metadata-tab',
      readRevision: () => 1,
      isDirty: () => true,
      hasAdditionalEdits: () => true,
      save: write,
    });
    try {
      await saveAllUnsavedWork();
      expect(write).toHaveBeenCalledExactlyOnceWith('all');
      expect(mocks.settle.mock.invocationCallOrder[0]).toBeLessThan(
        write.mock.invocationCallOrder[0]
      );
    } finally {
      owner.release();
    }
  });
  it('awaits the embedded assembly owner independently of sequence bytes', async () => {
    const packageId = 'native-sequence';
    mocks.tabs = [
      {
        type: 'sequence',
        id: 'assembly-tab',
        entityId: packageId,
        assemblyEditDesignId: 'working-copy',
      },
      { type: 'sequence', id: 'sequence-tab', entityId: packageId },
    ];
    mocks.dirtyPaths = { [packageId]: true };
    const target = { kind: 'sequence-document', documentId: packageId } as const;
    const write = Promise.withResolvers<boolean>();
    const saveAssembly = vi.fn(() => write.promise);
    const saveSequence = vi.fn(async () => true);
    const owners = [
      documentLifecycle.register({
        readRevision: () => 1,
        target,
        tabId: 'assembly-tab',
        isDirty: () => true,
        save: saveAssembly,
      }),
      documentLifecycle.register({
        readRevision: () => 1,
        target,
        tabId: 'sequence-tab',
        isDirty: () => true,
        save: saveSequence,
      }),
    ];
    try {
      const finished = vi.fn();
      const run = saveAllUnsavedWork().then(finished);
      await vi.waitFor(() => expect(saveAssembly).toHaveBeenCalledOnce());
      expect(saveSequence).not.toHaveBeenCalled();
      expect(mocks.saveSequences).toHaveBeenCalledExactlyOnceWith({
        excludeDocumentIds: new Set([packageId]),
      });
      expect(finished).not.toHaveBeenCalled();
      write.resolve(true);
      await run;
      expect(finished).toHaveBeenCalledOnce();
    } finally {
      write.resolve(true);
      for (const owner of owners) owner.release();
    }
  });
  it('waits for the matching registered view owner', async () => {
    mocks.tabs = [{ id: 'legacy-view', type: 'text', entityId: '/legacy.txt', isDirty: true }];
    const pending = Promise.withResolvers<boolean>();
    const registration = documentLifecycle.register({
      readRevision: () => 1,
      target: { kind: 'file', filePath: '/legacy.txt' },
      tabId: 'legacy-view',
      isDirty: () => true,
      save: () => pending.promise,
    });
    let completed = false;
    try {
      const run = saveAllUnsavedWork().then(() => {
        completed = true;
      });
      await Promise.resolve();
      expect(completed).toBe(false);
      pending.resolve(true);
      await run;
      expect(completed).toBe(true);
    } finally {
      registration.release();
    }
  });

  it('continues saving legacy sequences and dirty tabs when a single native file fails to save', async () => {
    mocks.settle.mockResolvedValue({
      action: 'save',
      settled: [],
      remaining: [],
      failures: [
        {
          documentId: 'doc-readonly',
          path: '/workspace/readonly.txt',
          error: 'The text file is read-only.',
        },
      ],
    });
    mocks.dirtyPaths = { 'legacy-sequence': true };
    mocks.tabs = [{ id: 'legacy-view', type: 'text', entityId: '/legacy.txt', isDirty: true }];
    const saveTab = vi.fn(async () => true);
    const registration = documentLifecycle.register({
      readRevision: () => 1,
      target: { kind: 'file', filePath: '/legacy.txt' },
      tabId: 'legacy-view',
      isDirty: () => true,
      save: saveTab,
    });
    try {
      await expect(saveAllUnsavedWork()).rejects.toThrow('The text file is read-only.');
      expect(mocks.saveSequences).toHaveBeenCalledOnce();
      expect(saveTab).toHaveBeenCalledOnce();
    } finally {
      registration.release();
    }
  });

  it('saves non-tab dirty pages reported in usePageStore.dirtyIds', async () => {
    mocks.dirtyPageIds = new Set(['closed-dirty-page']);
    mocks.pages = {
      'closed-dirty-page': { id: 'closed-dirty-page', content: { type: 'doc' } },
    };
    await saveAllUnsavedWork();
    expect(mocks.savePage).toHaveBeenCalledWith('closed-dirty-page', { type: 'doc' });
    expect(mocks.setDirty).toHaveBeenCalledWith('closed-dirty-page', false);
  });
});
