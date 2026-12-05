import { registerTrackViewPreparation } from './track-view-preparation';
import { afterEach, describe, expect, expectTypeOf, it, vi, beforeEach } from 'vitest';
import { validateTrackViewDocument, type SavedTrackView } from '../../shared/track-view';
import { trackViewFixture } from '../../shared/track-view-fixture';
import type { IndexedGenomeTabState } from '../../shared/indexed-genome';

const mocks = vi.hoisted(() => ({
  read: vi.fn(),
  panels: {} as Record<
    string,
    { id: string; activeTabId?: string; tabs: import('../canvas/types').Tab[] }
  >,
  focus: vi.fn(),
  activate: vi.fn(),
  retarget: vi.fn(),
  inspect: vi.fn(),
  unchanged: vi.fn(),
  listHosted: vi.fn(),
  installHosted: vi.fn(),
  openAssembly: vi.fn(),
  recover: vi.fn(async (saved: SavedTrackView) => saved),
}));
vi.mock('../../platform', () => ({
  platform: () => ({
    trackViews: { read: mocks.read },
    referenceAssets: { listHosted: mocks.listHosted, installHosted: mocks.installHosted },
  }),
}));
vi.mock('../canvas/store', () => ({
  useCanvasStore: {
    getState: () => ({
      focusedPanelId: 'main',
      panels: mocks.panels,
      focusPanel: mocks.focus,
      setActiveTab: mocks.activate,
      retargetTab: mocks.retarget,
    }),
  },
}));
vi.mock('./track-view-control', () => ({
  getTrackViewControl: () => ({ inspect: mocks.inspect }),
  getTrackViewSession: () => ({ hasUnchangedInitialLayout: mocks.unchanged }),
}));
vi.mock('./openAssembly', () => ({ openAssembly: mocks.openAssembly }));
vi.mock('./track-view-library', () => ({ projectSavedTrackView: async () => undefined }));
vi.mock('./recover-scenario-track-view', () => ({ recoverScenarioTrackView: mocks.recover }));
import {
  assertTrackViewReference,
  beginTrackViewNavigation,
  openTrackView,
  openSavedTrackView,
} from './open-track-view';

function savedDocument() {
  const fixture = trackViewFixture();
  return validateTrackViewDocument({
    ...fixture,
    reference: {
      ...(fixture.reference as Record<string, unknown>),
      sequenceIdentity: 'a'.repeat(64),
      annotationIdentity: 'b'.repeat(64),
    },
  });
}
function referenceState(): IndexedGenomeTabState {
  const document = savedDocument();
  return {
    sourcePath: '/cache/reference.fa',
    sourceExt: 'fa',
    sourceSizeBytes: 2686,
    chrom: 'pUC19',
    assembly: {
      assemblyId: document.reference.assemblyId,
      displayName: document.reference.name,
      chromosomes: document.reference.chromosomes,
    },
    assemblyReferenceIdentity: {
      sequenceIdentity: 'a'.repeat(64),
      annotationIdentity: 'c'.repeat(64),
    },
    assemblyAnnotationTrackTypes: ['mRNA'],
  } as unknown as IndexedGenomeTabState;
}

function preparedSource() {
  const { reference } = savedDocument();
  return {
    kind: 'prepared-assembly' as const,
    entry: {
      id: reference.assemblyId,
      name: reference.name,
      organism: 'example',
      description: 'example',
      assetCacheKey: 'example',
      members: [],
      referenceIdentity: referenceState().assemblyReferenceIdentity,
      portableView: {
        generationRoot: '/retained',
        bundleFingerprint: 'a'.repeat(64),
        trackTypes: ['mRNA'],
      },
    },
  };
}
function fileSource(sourceId: string) {
  return {
    kind: 'project-file' as const,
    sourcePath: '/retained/reference.gb',
    binding: {
      kind: 'project-file' as const,
      scope: 'project',
      sourceId,
      sha256: 'a'.repeat(64),
      extension: '.gb',
    },
  };
}
beforeEach(() => vi.clearAllMocks());

describe('saved Track View reference compatibility', () => {
  it('keeps track layout keys outside the indexed reference contract', () => {
    type Reference = import('../../shared/indexed-genome').IndexedGenomeReferenceState;
    type View = import('../../shared/indexed-genome').IndexedGenomeViewState;
    expectTypeOf<Extract<keyof Reference, keyof View>>().toBeNever();
    expectTypeOf<Parameters<typeof assertTrackViewReference>[1]>().toEqualTypeOf<
      Readonly<Reference>
    >();
  });
  it('runs source recovery for the direct file-opening entry point before opening the reference', async () => {
    mocks.recover.mockRejectedValueOnce(new Error('source recovery refused'));
    await expect(
      openSavedTrackView(
        {
          document: savedDocument(),
          resolvedReference: preparedSource(),
          path: '/project/View.dnaforge-track-view.json',
          workspaceRoot: '/project',
          revision: 'a'.repeat(64),
        },
        {}
      )
    ).rejects.toThrow('source recovery refused');
    expect(mocks.openAssembly).not.toHaveBeenCalled();
  });
  it('refuses a matching filename with a different content identity before mounting', async () => {
    const document = savedDocument();
    const source = preparedSource();
    const resolvedReference = {
      ...source,
      entry: {
        ...source.entry,
        referenceIdentity: { sequenceIdentity: '9'.repeat(64), annotationIdentity: 'c'.repeat(64) },
      },
    };
    await expect(
      openSavedTrackView(
        { document, path: '/project/view.json', revision: '1'.repeat(64), resolvedReference },
        {}
      )
    ).rejects.toThrow('does not belong');
    expect(mocks.recover).not.toHaveBeenCalled();
    expect(mocks.openAssembly).not.toHaveBeenCalled();
  });
  it('accepts an annotation revision and names removed tracks without changing the saved file', () => {
    const document = savedDocument();
    const before = JSON.stringify(document);
    const state = referenceState();
    const notice = assertTrackViewReference(document, state);
    expect(notice).toContain('annotations were updated');
    expect(notice).toContain('Removed tracks: gene');
    expect(JSON.stringify(document)).toBe(before);
  });

  it('refuses a changed sequence before mutating the open or saved view', () => {
    const document = savedDocument();
    const state = referenceState();
    state.assemblyReferenceIdentity = {
      sequenceIdentity: 'd'.repeat(64),
      annotationIdentity: 'c'.repeat(64),
    };
    const before = JSON.stringify({ document, state });
    expect(() => assertTrackViewReference(document, state)).toThrow('sequence has changed');
    expect(JSON.stringify({ document, state })).toBe(before);
  });

  it('opens the native verified generation without looking up the current catalog revision', async () => {
    const document = savedDocument();
    const resolvedReference = preparedSource();
    const entry = resolvedReference.entry;
    mocks.read.mockResolvedValue({
      document,
      resolvedReference,
      path: '/project/view.json',
      revision: 'e'.repeat(64),
    });
    mocks.openAssembly.mockResolvedValue('tab-1');
    expect(await openTrackView(document.id)).toBe('tab-1');
    expect(mocks.installHosted).not.toHaveBeenCalled();
    expect(mocks.openAssembly).toHaveBeenCalledWith(
      entry,
      expect.objectContaining({
        restoreView: expect.objectContaining({
          indexedViewport: document.viewport,
          command: expect.objectContaining({
            orderedAnnotationTrackIds: ['mRNA'],
            visibleAnnotationTrackIds: ['mRNA'],
          }),
        }),
      })
    );
  });
});

describe('reopening a mounted saved layout', () => {
  it('applies a newer saved sequence layout to its existing tab and preserves a dirty tab', async () => {
    const indexed = savedDocument();
    const reference = { kind: 'catalog-sequence' as const, entityId: indexed.reference.assemblyId };
    const document = validateTrackViewDocument({
      ...indexed,
      sequenceView: {
        reference,
        presentation: {},
        attachments: [],
        layout: { version: 1, rows: [], tracks: {} },
      },
    });
    const saved = {
      document,
      path: '/test/example.json',
      workspaceRoot: '/test',
      revision: 'a'.repeat(64),
    };
    const tab: import('../canvas/types').Tab = {
      type: 'sequence',
      id: 'mounted',
      entityId: 'view-key',
      label: 'test',
      sequenceDocument: reference,
      trackView: saved,
    };
    mocks.panels.main = { id: 'main', tabs: [tab] };
    const latest = {
      ...saved,
      revision: 'b'.repeat(64),
      resolvedReference: fileSource(reference.entityId),
    };
    mocks.read.mockResolvedValue(latest);
    try {
      tab.isDirty = true;
      await expect(openTrackView(saved.path)).rejects.toThrow('changed on disk');
      expect(mocks.retarget).not.toHaveBeenCalled();
      tab.isDirty = false;
      await expect(openTrackView(saved.path)).resolves.toBe('mounted');
      expect(mocks.retarget).toHaveBeenCalledWith(
        'main',
        'mounted',
        expect.objectContaining({ sequenceDocument: reference }),
        expect.objectContaining({ trackView: latest })
      );
    } finally {
      delete mocks.panels.main;
    }
  });
});

describe('sidebar Track View navigation', () => {
  function setup() {
    const template = savedDocument();
    const reference = {
      kind: 'catalog-sequence' as const,
      entityId: template.reference.assemblyId,
    };
    const document = validateTrackViewDocument({
      ...template,
      sequenceView: {
        reference,
        presentation: {},
        attachments: [],
        layout: { version: 1, rows: [], tracks: {} },
      },
    });
    const saved = {
      document,
      path: '/project/saved.json',
      revision: 'b'.repeat(64),
      resolvedReference: fileSource(reference.entityId),
    };
    const origin: import('../canvas/types').Tab = {
      id: 'origin',
      type: 'sequence',
      sequenceDocument: reference,
      entityId: reference.entityId,
      label: 'Reference',
    };
    const other = { ...origin, id: 'other', entityId: 'another', trackView: saved, isDirty: true };
    mocks.panels.main = { id: 'main', activeTabId: origin.id, tabs: [origin] };
    mocks.panels.other = { id: 'other', activeTabId: other.id, tabs: [other] };
    return { origin, other, saved };
  }
  afterEach(() => {
    delete mocks.panels.main;
    delete mocks.panels.other;
  });
  it('mounts the verified copy in the clicked tab even when another pane has that view with unsaved edits', async () => {
    const { origin, other, saved } = setup();
    mocks.read.mockResolvedValueOnce(saved);
    await expect(beginTrackViewNavigation(origin.id)(saved.path)).resolves.toBe(origin.id);
    expect(mocks.retarget).toHaveBeenCalledWith(
      'main',
      origin.id,
      expect.anything(),
      expect.objectContaining({
        trackView: saved,
        trackViewSourceTab: expect.objectContaining({
          document: origin.sequenceDocument,
          label: origin.label,
        }),
      })
    );
    expect(other.isDirty).toBe(true);
    expect(mocks.focus).not.toHaveBeenCalled();
  });

  it.each([true, false])(
    'uses the untouched indexed opening layout when leaving an unsaved reference (%s)',
    async (unchanged) => {
      const { origin, saved } = setup();
      origin.isDirty = true;
      origin.initialIndexedLayout = { sha256: 'a'.repeat(64) };
      mocks.unchanged.mockReturnValue(unchanged);
      mocks.read.mockResolvedValueOnce(saved);
      const opened = beginTrackViewNavigation(origin.id)(saved.path, saved.document.id);
      if (unchanged) await expect(opened).resolves.toBe(origin.id);
      else await expect(opened).rejects.toThrow('Save or discard');
    }
  );
  it.each(['identical', 'later edits', 'different copy'] as const)(
    'permits replacing dirty indexed edits only when verified in the copy (%s)',
    async (scenario) => {
      const { origin } = setup();
      const document = savedDocument();
      const saved = {
        document,
        path: '/project/Copy.json',
        revision: 'c'.repeat(64),
        resolvedReference: preparedSource(),
      };
      origin.isDirty = true;
      mocks.read.mockResolvedValueOnce(saved);
      mocks.inspect.mockReturnValue({
        document:
          scenario === 'different copy'
            ? {
                ...document,
                reference: { ...document.reference, assemblyId: 'different-reference' },
              }
            : document,
        revision: scenario === 'later edits' ? 'edited' : 'copied',
      });
      mocks.openAssembly.mockImplementationOnce(async (_, options) =>
        options.commitGuard() ? origin.id : null
      );
      const opening = beginTrackViewNavigation(origin.id)(saved.path, document.id, 'copied');
      if (scenario === 'identical') await expect(opening).resolves.toBe(origin.id);
      else {
        await expect(opening).rejects.toThrow('while its copy was being saved');
        expect(mocks.openAssembly).not.toHaveBeenCalled();
      }
    }
  );
  it('rejects a different saved document that replaced the listed file', async () => {
    const { origin, saved } = setup();
    mocks.read.mockResolvedValueOnce(saved);
    await expect(beginTrackViewNavigation(origin.id)(saved.path, 'another-view')).rejects.toThrow(
      'different saved view'
    );
    expect(mocks.retarget).not.toHaveBeenCalled();
  });
  it.each(['dirty', 'retargeted', 'inactive', 'closed'] as const)(
    'preserves the tab if it becomes %s during native verification',
    async (change) => {
      const { origin, saved } = setup();
      const read = Promise.withResolvers<typeof saved>();
      mocks.read.mockReturnValueOnce(read.promise);
      const opening = beginTrackViewNavigation(origin.id)(saved.path);
      if (change === 'dirty') origin.isDirty = true;
      if (change === 'retargeted') mocks.panels.main.tabs = [{ ...origin, entityId: 'new' }];
      if (change === 'inactive') mocks.panels.main.activeTabId = 'another';
      if (change === 'closed') mocks.panels.main.tabs = [];
      read.resolve(saved);
      await expect(opening).rejects.toThrow();
      expect(mocks.retarget).not.toHaveBeenCalled();
      expect(mocks.focus).not.toHaveBeenCalled();
    }
  );
  it('keeps the current view until the renderer is ready and discards a superseded preparation', async () => {
    const { origin, saved } = setup();
    mocks.read.mockResolvedValue(saved);
    const started = Promise.withResolvers<void>();
    const done = Promise.withResolvers<void>();
    const prepare = vi
      .fn()
      .mockImplementationOnce(() => {
        started.resolve();
        return done.promise;
      })
      .mockResolvedValue(undefined);
    const unregister = registerTrackViewPreparation(origin.id, prepare);
    try {
      const first = beginTrackViewNavigation(origin.id)(saved.path);
      await started.promise;
      expect(mocks.retarget).not.toHaveBeenCalled();
      await beginTrackViewNavigation(origin.id)(saved.path);
      done.resolve();
      await expect(first).rejects.toThrow('cancelled');
      expect(mocks.retarget).toHaveBeenCalledTimes(1);
    } finally {
      unregister();
    }
  });

  it('allows only the latest selection to finish, even when an earlier native read resolves last', async () => {
    const { origin, saved } = setup();
    const read = Promise.withResolvers<typeof saved>();
    mocks.read.mockReturnValueOnce(read.promise).mockResolvedValueOnce(saved);
    const first = beginTrackViewNavigation(origin.id)(saved.path);
    await beginTrackViewNavigation(origin.id)(saved.path);
    read.resolve(saved);
    await expect(first).rejects.toThrow('cancelled');
    expect(mocks.retarget).toHaveBeenCalledTimes(1);
  });
});
