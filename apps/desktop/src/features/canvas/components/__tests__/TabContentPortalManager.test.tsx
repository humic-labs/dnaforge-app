/**
 * @vitest-environment jsdom
 */

import { describe, it, expect, beforeEach, vi, afterEach } from 'vitest';
import { render, screen, act } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';
import { useHiddenMapIdlePolicy } from '@waypoint/genome-renderer/react';
import {
  SEQUENCE_TAB_RETENTION_BUDGETS,
  sequenceTabRetention,
  TabPortalProvider,
} from '../TabContentPortalManager';
import { useMemoryPressureStore } from '../../../memory-pressure/public';
import { TAB_PORTAL_HOST_ATTACHED_EVENT, TabPortalTarget } from '../TabPortalTarget';
import type { Tab } from '../../types';
import { useCanvasStore } from '../../store';
import { ExplorerWorkspaceSurface } from '../../ExplorerWorkspaceSurface';
import {
  leaseAgentStructureRenderer,
  releaseAgentStructureRenderer,
  retainedInspectionRendererSlot,
  useAgentStructureRenderers,
} from '../../../page/embeds/structure3d/agentStructureRenderers';
import { inspectionProteinKey } from '../../../structure-drawer/structure-inspection';

const {
  panelContentMapPolicySpy,
  acquireCachedViewerLeaseSpy,
  panelContentRenderSpy,
  panelContentHostSpy,
  panelContentMountSpy,
  panelContentUnmountSpy,
  releaseCachedViewerLeaseSpy,
} = vi.hoisted(() => ({
  acquireCachedViewerLeaseSpy: vi.fn(),
  panelContentRenderSpy: vi.fn(),
  panelContentHostSpy: vi.fn(),

  panelContentMountSpy: vi.fn(),
  panelContentUnmountSpy: vi.fn(),
  releaseCachedViewerLeaseSpy: vi.fn(),
  panelContentMapPolicySpy: vi.fn(),
}));

function mountedEntities(): string[] {
  return panelContentMountSpy.mock.calls.map((c) => c[0] as string);
}

function unmountedEntities(): string[] {
  return panelContentUnmountSpy.mock.calls.map((c) => c[0] as string);
}

function mountCountFor(entityId: string): number {
  return mountedEntities().filter((id) => id === entityId).length;
}

function unmountCountFor(entityId: string): number {
  return unmountedEntities().filter((id) => id === entityId).length;
}

const { splitPanel, setActiveTab, moveTab, closeTab } = useCanvasStore.getInitialState();

function openTab(panelId: string, tab: Omit<Tab, 'id'>): string {
  return useCanvasStore
    .getState()
    .openTab(
      panelId,
      tab.type === 'sequence'
        ? { ...tab, sequenceDocument: { kind: 'catalog-sequence', entityId: tab.entityId } }
        : tab
    );
}

function indexedTabMarker(chrom: string): Tab['indexedGenome'] {
  return {
    sourcePath: `/workspace/${chrom}.gbff`,
    sourceSizeBytes: 100,
    sourceExt: 'gbff',
    chrom,
  } as Tab['indexedGenome'];
}

vi.mock('../PanelContent', async () => {
  const { useEffect, memo } = await vi.importActual<typeof import('react')>('react');
  const { useStructureRendererHostId } = await vi.importActual<
    typeof import('../../../page/embeds/structure3d/agentStructureRenderers')
  >('../../../page/embeds/structure3d/agentStructureRenderers');

  const PanelContentMock = ({
    tab,
    panelId,
  }: {
    tab: {
      entityId: string;
      type: string;
      structureInspection?: { request: { translation: string } };
    } | null;
    panelId: string;
  }) => {
    const mountedEntityId = tab?.entityId ?? null;
    const mapPolicy = useHiddenMapIdlePolicy('bounded-lru');
    const rendererHostId = useStructureRendererHostId(`pane:${panelId}`);
    useEffect(() => {
      if (!mountedEntityId) return;
      panelContentMountSpy(mountedEntityId);
      return () => {
        panelContentUnmountSpy(mountedEntityId);
      };
      // eslint-disable-next-line react-hooks/exhaustive-deps -- instance lifecycle, not value tracking
    }, []);

    if (!tab) return null;
    panelContentRenderSpy(tab.entityId, tab.type);
    panelContentHostSpy(tab.entityId, panelId);
    panelContentMapPolicySpy(tab.entityId, mapPolicy);
    return (
      <div
        data-testid={`panel-content-${tab.entityId}`}
        data-panel-id={panelId}
        data-renderer-host={rendererHostId}
        data-protein={tab.structureInspection?.request.translation}
      >
        Content: {tab.entityId}
      </div>
    );
  };
  return { PanelContent: memo(PanelContentMock) };
});

vi.mock('../../../memory-pressure/use-memory-pressure-monitoring', () => ({
  useMemoryPressureMonitoring: () => {},
}));

function setPressure(level: 'normal' | 'moderate' | 'critical'): void {
  act(() => {
    useMemoryPressureStore.setState({ level, source: 'forced', sampledAt: Date.now() });
  });
}

vi.mock('../../../../shared/components/ErrorBoundary', () => ({
  ErrorBoundary: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));

vi.mock('../../../page/embeds/structure3d/molstar/cache', () => ({
  acquireCachedViewerLease: acquireCachedViewerLeaseSpy,
  getPaneRendererHostCacheKey: (rendererHostId: string) => `pane-cache:${rendererHostId}`,
  releaseCachedViewerLease: releaseCachedViewerLeaseSpy,
}));

function getActiveTab(panelId: string): Tab | null {
  const panel = useCanvasStore.getState().panels[panelId];
  if (!panel?.activeTabId) return null;
  return panel.tabs.find((t) => t.id === panel.activeTabId) ?? null;
}

function activeTabPortal(tab = getActiveTab('main')) {
  return (
    <TabPortalProvider>
      <TabPortalTarget tab={tab} />
    </TabPortalProvider>
  );
}

function mainPanelPortal(tab = getActiveTab('main')) {
  return (
    <TabPortalProvider>
      <div data-testid="panel-area">
        <TabPortalTarget tab={tab} />
      </div>
    </TabPortalProvider>
  );
}

function splitPanelPortals(secondPanelId: string) {
  return (
    <TabPortalProvider>
      <div data-testid="panel-1">
        <TabPortalTarget tab={getActiveTab('main')} />
      </div>
      <div data-testid="panel-2">
        <TabPortalTarget tab={getActiveTab(secondPanelId)} />
      </div>
    </TabPortalProvider>
  );
}

describe('TabPortalProvider', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    useCanvasStore.setState(useCanvasStore.getInitialState());
    sequenceTabRetention.clear();
    useMemoryPressureStore.setState({ level: 'normal', source: 'forced', sampledAt: 0 });
    useAgentStructureRenderers.setState({ tabIds: [] });
  });

  afterEach(() => {
    vi.clearAllMocks();
  });

  it('updates the saved document address without replacing its live tab host or remounting content', () => {
    const originalId = 'structure-input:3tyg';
    const documentId = 'molecular-document:scope::e3a5cce3-97ec-4bf7-810e-cbc870f57bc4';
    const tabId = openTab('main', {
      type: 'structure',
      entityId: originalId,
      label: '3TYG',
    });
    const view = render(activeTabPortal());
    const host = screen.getByTestId(`tab-content-container-${originalId}`);
    expect(mountCountFor(originalId)).toBe(1);
    act(() => {
      useCanvasStore
        .getState()
        .retargetTab(
          'main',
          tabId,
          { type: 'structure', entityId: documentId },
          { label: 'Attached 3TYG glycans' }
        );
    });
    view.rerender(activeTabPortal());

    expect(screen.getByTestId(`tab-content-container-${documentId}`)).toBe(host);
    expect(screen.queryByTestId(`tab-content-container-${originalId}`)).not.toBeInTheDocument();
    expect(host).toContainElement(screen.getByTestId(`panel-content-${documentId}`));
    expect(panelContentMountSpy).toHaveBeenCalledTimes(1);
    expect(panelContentUnmountSpy).not.toHaveBeenCalled();
  });

  describe('portal content eligibility', () => {
    it('renders active sequence content across panels', () => {
      const panel2Id = splitPanel('main', 'vertical');
      openTab('main', { type: 'sequence', entityId: 'verify-1', label: 'Verify 1' });
      openTab(panel2Id, { type: 'sequence', entityId: 'verify-2', label: 'Verify 2' });

      render(splitPanelPortals(panel2Id));

      expect(screen.getByTestId('panel-content-verify-1')).toBeInTheDocument();
      expect(screen.getByTestId('panel-content-verify-2')).toBeInTheDocument();
    });

    it('keeps a recently used inactive sequence tab mounted outside the visible DOM ', () => {
      openTab('main', { type: 'sequence', entityId: 'verify-1', label: 'Verify 1' });
      const view = render(mainPanelPortal());

      openTab('main', { type: 'sequence', entityId: 'verify-2', label: 'Verify 2' });
      view.rerender(mainPanelPortal());

      const panelArea = screen.getByTestId('panel-area');
      expect(panelArea).toContainElement(screen.getByTestId('panel-content-verify-2'));

      expect(mountCountFor('verify-1')).toBe(1);
      expect(panelArea).not.toContainElement(screen.queryByTestId('panel-content-verify-1'));

      expect(panelContentMapPolicySpy).toHaveBeenCalledWith('verify-1', 'host-retained');
    });

    it('keeps inactive INDEXED sequence tabs mounted  task #6 — tab cache)', () => {
      openTab('main', {
        type: 'sequence',
        entityId: 'sequence-document:chr11',
        label: 'chr11',
        indexedGenome: indexedTabMarker('chr11'),
      });
      openTab('main', {
        type: 'sequence',
        entityId: 'sequence-document:chr22',
        label: 'chr22',
        indexedGenome: indexedTabMarker('chr22'),
      });

      render(mainPanelPortal());

      expect(screen.getByTestId('panel-content-sequence-document:chr22')).toBeInTheDocument();

      expect(panelContentRenderSpy).toHaveBeenCalledWith('sequence-document:chr22', 'sequence');
      expect(panelContentRenderSpy).toHaveBeenCalledWith('sequence-document:chr11', 'sequence');
    });

    it('keeps the eight most recently used sequence tabs and unmounts the ninth-oldest ', () => {
      expect(SEQUENCE_TAB_RETENTION_BUDGETS).toEqual({ normal: 8, moderate: 4, critical: 1 });
      const ids: string[] = [];
      for (let i = 1; i <= 8; i += 1) {
        ids.push(openTab('main', { type: 'sequence', entityId: `seq-${i}`, label: `S${i}` }));
      }
      const view = render(activeTabPortal());

      for (const id of ids) {
        act(() => setActiveTab('main', id));
        view.rerender(activeTabPortal());
      }
      expect(unmountedEntities()).toEqual([]);

      act(() => setActiveTab('main', ids[0]));
      view.rerender(activeTabPortal());
      openTab('main', { type: 'sequence', entityId: 'seq-9', label: 'S9' });
      view.rerender(activeTabPortal());

      expect(unmountedEntities()).toEqual(['seq-2']);
      expect(mountCountFor('seq-9')).toBe(1);
      expect(mountCountFor('seq-1')).toBe(1);
    });

    it('shrinks to four under moderate pressure and to the visible tab under critical', () => {
      const ids: string[] = [];
      for (let i = 1; i <= 6; i += 1) {
        ids.push(openTab('main', { type: 'sequence', entityId: `seq-${i}`, label: `S${i}` }));
      }
      const view = render(activeTabPortal());
      for (const id of ids) {
        act(() => setActiveTab('main', id));
        view.rerender(activeTabPortal());
      }
      expect(unmountedEntities()).toEqual([]);

      setPressure('moderate');
      expect(unmountedEntities().sort()).toEqual(['seq-1', 'seq-2']);

      setPressure('critical');
      expect(unmountedEntities().sort()).toEqual(['seq-1', 'seq-2', 'seq-3', 'seq-4', 'seq-5']);
      expect(screen.getByTestId('panel-content-seq-6')).toBeInTheDocument();

      vi.clearAllMocks();
      setPressure('normal');
      expect(mountedEntities()).toEqual([]);
    });

    it('does not remount a retained sequence tab when switching back to it', () => {
      const first = openTab('main', {
        type: 'sequence',
        entityId: 'sequence-document:pUC19',
        label: 'pUC19',
      });
      const second = openTab('main', {
        type: 'sequence',
        entityId: 'sequence-document:pUC18',
        label: 'pUC18',
      });
      const view = render(activeTabPortal());
      for (const id of [first, second, first, second, first]) {
        act(() => setActiveTab('main', id));
        view.rerender(activeTabPortal());
      }
      expect(mountCountFor('sequence-document:pUC19')).toBe(1);
      expect(mountCountFor('sequence-document:pUC18')).toBe(1);
      expect(unmountedEntities()).toEqual([]);
    });

    it('does not apply the sequence budget or map policy to other tab types', () => {
      openTab('main', { type: 'text', entityId: 'notes-1', label: 'Notes' });
      render(activeTabPortal());
      expect(panelContentMapPolicySpy).toHaveBeenCalledWith('notes-1', 'bounded-lru');
    });

    it('keeps inactive non-sequence tab content mounted outside the visible DOM', () => {
      openTab('main', { type: 'text', entityId: 'notes-1', label: 'Notes' });
      openTab('main', { type: 'sequence', entityId: 'verify-2', label: 'Verify 2' });

      render(mainPanelPortal());

      const panelArea = screen.getByTestId('panel-area');
      expect(panelArea).toContainElement(screen.getByTestId('panel-content-verify-2'));

      expect(screen.queryByTestId('panel-content-notes-1')).not.toBeInTheDocument();
      expect(panelContentRenderSpy).toHaveBeenCalledWith('notes-1', 'text');
    });

    it('unmounts inactive structure tabs and gives the active structure the pane host identity', () => {
      openTab('main', { type: 'structure', entityId: 'fun12.cif', label: 'FUN12' });
      openTab('main', { type: 'structure', entityId: '1fs0.pdb', label: '1FS0' });

      render(mainPanelPortal());

      expect(screen.getByTestId('panel-content-1fs0.pdb')).toHaveAttribute('data-panel-id', 'main');
      expect(screen.queryByTestId('panel-content-fun12.cif')).not.toBeInTheDocument();
      expect(panelContentRenderSpy).not.toHaveBeenCalledWith('fun12.cif', 'structure');
      expect(panelContentHostSpy).toHaveBeenCalledWith('1fs0.pdb', 'main');
    });

    it('renders a structure an agent is using in the hidden stage with its own renderer', () => {
      const backgroundTabId = openTab('main', {
        type: 'structure',
        entityId: 'fun12.cif',
        label: 'FUN12',
      });
      const selectedTabId = openTab('main', {
        type: 'structure',
        entityId: '1fs0.pdb',
        label: '1FS0',
      });
      const { rerender } = render(mainPanelPortal());
      expect(screen.queryByTestId('panel-content-fun12.cif')).not.toBeInTheDocument();

      act(() => leaseAgentStructureRenderer(backgroundTabId));
      rerender(mainPanelPortal());
      const background = screen.getByTestId('panel-content-fun12.cif');
      expect(screen.getByTestId('agent-structure-stage')).toContainElement(background);
      expect(screen.getByTestId('panel-area')).not.toContainElement(background);
      expect(background).toHaveAttribute('data-renderer-host', `agent:${backgroundTabId}`);
      expect(screen.getByTestId('panel-content-1fs0.pdb')).toHaveAttribute(
        'data-renderer-host',
        'pane:main'
      );
      expect(acquireCachedViewerLeaseSpy).toHaveBeenCalledWith(
        `pane-cache:agent:${backgroundTabId}`
      );
      expect(getActiveTab('main')?.id).toBe(selectedTabId);

      act(() => releaseAgentStructureRenderer(backgroundTabId));
      rerender(mainPanelPortal());
      expect(screen.queryByTestId('panel-content-fun12.cif')).not.toBeInTheDocument();
      expect(screen.getByTestId('agent-structure-stage')).toBeEmptyDOMElement();
      expect(releaseCachedViewerLeaseSpy).toHaveBeenCalledWith(
        `pane-cache:agent:${backgroundTabId}`
      );
    });

    it('renders a retained inspection protein an agent is using without changing the displayed protein', () => {
      const displayed = { entityId: 'dna', translation: 'MAG' };
      const retained = { entityId: 'dna', translation: 'MKV' };
      const retainedKey = inspectionProteinKey(retained);
      const tabId = openTab('main', {
        type: 'structure',
        entityId: 'structure-inspection:dna',
        label: 'Protein',
      });
      useCanvasStore.getState().updateTab('main', tabId, {
        structureInspection: {
          request: displayed,
          retainedProteinViews: {
            [retainedKey]: {
              request: retained,
              candidateId: 'saved:retained',
              viewSettings: { candidateId: 'saved:retained', structureViewId: 'retained-view' },
            },
          },
        },
      });
      const { rerender } = render(mainPanelPortal());
      expect(screen.getAllByTestId('panel-content-structure-inspection:dna')).toHaveLength(1);

      const slot = retainedInspectionRendererSlot(tabId, retainedKey);
      act(() => leaseAgentStructureRenderer(slot));
      rerender(mainPanelPortal());
      const copies = screen.getAllByTestId('panel-content-structure-inspection:dna');
      expect(copies).toHaveLength(2);
      const hidden = copies.find((copy) => copy.dataset.rendererHost === `agent:${slot}`)!;
      expect(screen.getByTestId('agent-structure-stage')).toContainElement(hidden);
      expect(hidden).toHaveAttribute('data-protein', 'MKV');
      const shown = copies.find((copy) => copy !== hidden)!;
      expect(screen.getByTestId('panel-area')).toContainElement(shown);
      expect(shown).toHaveAttribute('data-protein', 'MAG');
      expect(shown).toHaveAttribute('data-renderer-host', 'pane:main');

      act(() => releaseAgentStructureRenderer(slot));
      rerender(mainPanelPortal());
      expect(screen.getAllByTestId('panel-content-structure-inspection:dna')).toHaveLength(1);
      expect(screen.getByTestId('agent-structure-stage')).toBeEmptyDOMElement();
    });

    it('hands a background structure to its pane renderer when the person selects it', () => {
      const backgroundTabId = openTab('main', {
        type: 'structure',
        entityId: 'fun12.cif',
        label: 'FUN12',
      });
      openTab('main', { type: 'structure', entityId: '1fs0.pdb', label: '1FS0' });
      const { rerender } = render(mainPanelPortal());
      act(() => leaseAgentStructureRenderer(backgroundTabId));
      rerender(mainPanelPortal());
      expect(screen.getByTestId('agent-structure-stage')).toContainElement(
        screen.getByTestId('panel-content-fun12.cif')
      );

      setActiveTab('main', backgroundTabId);
      rerender(mainPanelPortal());
      const shown = screen.getByTestId('panel-content-fun12.cif');
      expect(screen.getByTestId('panel-area')).toContainElement(shown);
      expect(shown).toHaveAttribute('data-renderer-host', 'pane:main');
      expect(screen.getByTestId('agent-structure-stage')).toBeEmptyDOMElement();
      expect(screen.queryByTestId('panel-content-1fs0.pdb')).not.toBeInTheDocument();
    });

    it('keeps the selected structure running while another workspace surface takes over', () => {
      const tabId = openTab('main', {
        type: 'structure',
        entityId: '1fs0.pdb',
        label: '1FS0',
      });
      const workspace = (takeoverActive: boolean) => (
        <ExplorerWorkspaceSurface
          takeoverActive={takeoverActive}
          emptyFilesHomeActive={false}
          explorerInset={0}
        >
          {activeTabPortal()}
        </ExplorerWorkspaceSurface>
      );
      const { rerender } = render(workspace(false));
      expect(screen.getByTestId('panel-content-1fs0.pdb')).toBeInTheDocument();
      expect(mountCountFor('1fs0.pdb')).toBe(1);

      rerender(workspace(true));
      expect(screen.getByTestId('explorer-workspace-surface')).toHaveAttribute(
        'aria-hidden',
        'true'
      );
      expect(unmountCountFor('1fs0.pdb')).toBe(0);
      expect(screen.getByTestId('panel-content-1fs0.pdb')).toBeInTheDocument();
      expect(getActiveTab('main')?.id).toBe(tabId);
      expect(releaseCachedViewerLeaseSpy).not.toHaveBeenCalled();

      rerender(workspace(false));
      expect(screen.getByTestId('panel-content-1fs0.pdb')).toBeInTheDocument();
      expect(getActiveTab('main')?.id).toBe(tabId);
      expect(mountCountFor('1fs0.pdb')).toBe(1);
      expect(unmountCountFor('1fs0.pdb')).toBe(0);
      expect(acquireCachedViewerLeaseSpy).toHaveBeenCalledTimes(1);
      expect(releaseCachedViewerLeaseSpy).not.toHaveBeenCalled();
    });

    it('assigns distinct renderer host identities to structures visible in two panes', () => {
      const secondPanelId = splitPanel('main', 'vertical');
      openTab('main', { type: 'structure', entityId: 'fun12.cif', label: 'FUN12' });
      openTab(secondPanelId, { type: 'structure', entityId: '1fs0.pdb', label: '1FS0' });

      render(splitPanelPortals(secondPanelId));

      expect(screen.getByTestId('panel-content-fun12.cif')).toHaveAttribute(
        'data-panel-id',
        'main'
      );
      expect(screen.getByTestId('panel-content-1fs0.pdb')).toHaveAttribute(
        'data-panel-id',
        secondPanelId
      );
      expect(panelContentHostSpy).toHaveBeenCalledWith('fun12.cif', 'main');
      expect(panelContentHostSpy).toHaveBeenCalledWith('1fs0.pdb', secondPanelId);
    });
  });

  describe('tab switching and movement', () => {
    it('keeps the pane renderer lease while switching from a structure to a text tab', () => {
      const structureTabId = openTab('main', {
        type: 'structure',
        entityId: 'fun12.cif',
        label: 'FUN12',
      });
      const textTabId = openTab('main', {
        type: 'text',
        entityId: 'notes.md',
        label: 'Notes',
      });

      const { rerender, unmount } = render(mainPanelPortal());

      expect(acquireCachedViewerLeaseSpy).toHaveBeenCalledTimes(1);
      expect(acquireCachedViewerLeaseSpy).toHaveBeenCalledWith('pane-cache:pane:main');
      expect(releaseCachedViewerLeaseSpy).not.toHaveBeenCalled();

      act(() => {
        setActiveTab('main', structureTabId);
      });
      rerender(mainPanelPortal());
      act(() => {
        setActiveTab('main', textTabId);
      });
      rerender(mainPanelPortal());

      expect(acquireCachedViewerLeaseSpy).toHaveBeenCalledTimes(1);
      expect(releaseCachedViewerLeaseSpy).not.toHaveBeenCalled();

      unmount();
      expect(releaseCachedViewerLeaseSpy).toHaveBeenCalledTimes(1);
      expect(releaseCachedViewerLeaseSpy).toHaveBeenCalledWith('pane-cache:pane:main');
    });

    it('shows sequence content when switching the active tab', () => {
      openTab('main', { type: 'sequence', entityId: 'verify-1', label: 'Verify 1' });
      openTab('main', { type: 'sequence', entityId: 'verify-2', label: 'Verify 2' });

      const { rerender } = render(mainPanelPortal());

      expect(screen.getByTestId('panel-content-verify-2')).toBeInTheDocument();

      act(() => {
        const tab1Id = useCanvasStore.getState().panels.main.tabs[0].id;
        setActiveTab('main', tab1Id);
      });

      rerender(mainPanelPortal());

      expect(screen.getByTestId('panel-content-verify-1')).toBeInTheDocument();
    });

    it('does not remount indexed sequence tabs when switching back to them  task #6)', () => {
      openTab('main', {
        type: 'sequence',
        entityId: 'sequence-document:chr11',
        label: 'chr11',
        indexedGenome: indexedTabMarker('chr11'),
      });
      openTab('main', {
        type: 'sequence',
        entityId: 'sequence-document:chr22',
        label: 'chr22',
        indexedGenome: indexedTabMarker('chr22'),
      });

      const { rerender } = render(mainPanelPortal());

      expect(panelContentRenderSpy).toHaveBeenCalledWith('sequence-document:chr11', 'sequence');
      expect(panelContentRenderSpy).toHaveBeenCalledWith('sequence-document:chr22', 'sequence');

      const initialChr11Mounts = mountCountFor('sequence-document:chr11');
      expect(initialChr11Mounts).toBe(1);

      act(() => {
        const chr11Id = useCanvasStore
          .getState()
          .panels.main.tabs.find((t) => t.entityId === 'sequence-document:chr11')?.id;
        if (chr11Id) setActiveTab('main', chr11Id);
      });
      rerender(mainPanelPortal());
      expect(screen.getByTestId('panel-content-sequence-document:chr11')).toBeInTheDocument();

      act(() => {
        const chr22Id = useCanvasStore
          .getState()
          .panels.main.tabs.find((t) => t.entityId === 'sequence-document:chr22')?.id;
        if (chr22Id) setActiveTab('main', chr22Id);
      });
      rerender(mainPanelPortal());
      expect(screen.getByTestId('panel-content-sequence-document:chr22')).toBeInTheDocument();

      expect(mountCountFor('sequence-document:chr11')).toBe(initialChr11Mounts);
      expect(unmountCountFor('sequence-document:chr11')).toBe(0);
    });

    it('shows moved sequence tab content in its destination panel', () => {
      const panel2Id = splitPanel('main', 'vertical');

      openTab('main', { type: 'sequence', entityId: 'verify-stay', label: 'Stay' });
      const movingTabId = openTab('main', {
        type: 'sequence',
        entityId: 'verify-move',
        label: 'Move',
      });

      const { rerender } = render(splitPanelPortals(panel2Id));

      expect(screen.getByTestId('panel-content-verify-move')).toBeInTheDocument();

      act(() => {
        moveTab('main', panel2Id, movingTabId);
      });

      rerender(splitPanelPortals(panel2Id));

      expect(screen.getByTestId('panel-content-verify-stay')).toBeInTheDocument();
      expect(screen.getByTestId('panel-content-verify-move')).toBeInTheDocument();
    });

    it('emits a host-attached event when a tab portal moves between panels', () => {
      const panel2Id = splitPanel('main', 'vertical');
      openTab('main', { type: 'text', entityId: 'verify-stay', label: 'Stay' });
      const movingTabId = openTab('main', {
        type: 'sequence',
        entityId: 'verify-move',
        label: 'Move',
      });
      const attachedTabIds: Array<string | null> = [];
      const onAttached = (event: Event) => {
        attachedTabIds.push((event as CustomEvent<{ tabId: string | null }>).detail.tabId);
      };
      window.addEventListener(TAB_PORTAL_HOST_ATTACHED_EVENT, onAttached);

      const { rerender } = render(splitPanelPortals(panel2Id));
      attachedTabIds.length = 0;

      act(() => {
        moveTab('main', panel2Id, movingTabId);
      });

      rerender(splitPanelPortals(panel2Id));

      expect(attachedTabIds).toContain(movingTabId);
      window.removeEventListener(TAB_PORTAL_HOST_ATTACHED_EVENT, onAttached);
    });
  });

  describe('tab lifecycle', () => {
    it('mounts new tab content when tab is opened', () => {
      const { rerender } = render(mainPanelPortal());

      expect(screen.queryByTestId('panel-content-verify-new')).not.toBeInTheDocument();

      act(() => {
        openTab('main', { type: 'sequence', entityId: 'verify-new', label: 'New' });
      });

      rerender(mainPanelPortal());

      expect(screen.getByTestId('panel-content-verify-new')).toBeInTheDocument();
    });

    it('unmounts tab content when tab is closed', () => {
      const tabId = openTab('main', {
        type: 'sequence',
        entityId: 'verify-close',
        label: 'Close Me',
      });

      const { rerender } = render(mainPanelPortal());

      expect(screen.getByTestId('panel-content-verify-close')).toBeInTheDocument();

      act(() => {
        closeTab('main', tabId);
      });

      rerender(mainPanelPortal());

      expect(screen.queryByTestId('panel-content-verify-close')).not.toBeInTheDocument();
    });
  });

  describe('close fan-out ', () => {
    function openTextTabs(panelId: string, names: string[]): string[] {
      return names.map((n) => openTab(panelId, { type: 'text', entityId: n, label: n }));
    }

    it('does not remount later tabs when a middle tab is closed', () => {
      const ids = openTextTabs('main', ['doc-a', 'doc-b', 'doc-c', 'doc-d', 'doc-e', 'doc-f']);
      const { rerender } = render(mainPanelPortal());

      expect(mountedEntities().sort()).toEqual([
        'doc-a',
        'doc-b',
        'doc-c',
        'doc-d',
        'doc-e',
        'doc-f',
      ]);
      panelContentMountSpy.mockClear();
      panelContentUnmountSpy.mockClear();

      act(() => {
        closeTab('main', ids[2]);
      });
      rerender(mainPanelPortal());

      expect(unmountedEntities().sort()).toEqual(['doc-c']);
      expect(mountedEntities()).toEqual([]);
    });

    it('closing the LAST tab shifts nothing and remounts nothing (control)', () => {
      const ids = openTextTabs('main', ['doc-a', 'doc-b', 'doc-c']);
      const { rerender } = render(mainPanelPortal());
      panelContentMountSpy.mockClear();
      panelContentUnmountSpy.mockClear();

      act(() => {
        closeTab('main', ids[2]);
      });
      rerender(mainPanelPortal());

      expect(unmountedEntities()).toEqual(['doc-c']);
      expect(mountedEntities()).toEqual([]);
    });

    it('closing the FIRST tab does not remount any of the tabs after it', () => {
      const ids = openTextTabs('main', ['doc-a', 'doc-b', 'doc-c', 'doc-d']);
      const { rerender } = render(mainPanelPortal());
      panelContentMountSpy.mockClear();
      panelContentUnmountSpy.mockClear();

      act(() => {
        closeTab('main', ids[0]);
      });
      rerender(mainPanelPortal());

      expect(unmountedEntities()).toEqual(['doc-a']);
      expect(mountedEntities()).toEqual([]);
    });

    it('hands surviving tabs identical props, so a memoized PanelContent skips them', () => {
      const ids = openTextTabs('main', ['doc-a', 'doc-b', 'doc-c', 'doc-d', 'doc-e', 'doc-f']);
      const { rerender } = render(mainPanelPortal());
      panelContentRenderSpy.mockClear();

      act(() => {
        closeTab('main', ids[2]);
      });
      rerender(mainPanelPortal());

      expect(panelContentRenderSpy.mock.calls.map((c) => c[0])).toEqual([]);
    });

    it('closing a tab in an earlier panel does not remount tabs in a later panel', () => {
      const mainIds = openTextTabs('main', ['main-a', 'main-b']);
      const otherPanelId = splitPanel('main', 'vertical');
      openTextTabs(otherPanelId, ['other-a', 'other-b']);

      const { rerender } = render(mainPanelPortal());
      panelContentMountSpy.mockClear();
      panelContentUnmountSpy.mockClear();

      act(() => {
        closeTab('main', mainIds[0]);
      });
      rerender(mainPanelPortal());

      expect(unmountedEntities()).toEqual(['main-a']);
      expect(mountedEntities()).toEqual([]);
    });
  });
});

describe('TabPortalTarget', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    useCanvasStore.setState(useCanvasStore.getInitialState());
  });

  afterEach(() => {
    vi.clearAllMocks();
  });

  it('displays placeholder when no active tab', () => {
    render(activeTabPortal(null));

    const target = screen.getByTestId('tab-portal-target');
    expect(target).toBeInTheDocument();
    expect(target).toBeEmptyDOMElement();
  });

  it('projects active tab content into the portal target', () => {
    const tabId = openTab('main', {
      type: 'sequence',
      entityId: 'verify-portal',
      label: 'Portal Test',
    });
    const activeTab = useCanvasStore.getState().panels.main.tabs.find((t) => t.id === tabId)!;

    render(mainPanelPortal(activeTab));

    const panelArea = screen.getByTestId('panel-area');
    const content = screen.getByTestId('panel-content-verify-portal');

    expect(panelArea).toContainElement(content);
  });

  it('switches displayed content when active tab changes', () => {
    openTab('main', { type: 'sequence', entityId: 'verify-1', label: 'Tab 1' });
    openTab('main', { type: 'sequence', entityId: 'verify-2', label: 'Tab 2' });

    const { rerender } = render(mainPanelPortal());

    let panelArea = screen.getByTestId('panel-area');
    expect(panelArea).toContainElement(screen.getByTestId('panel-content-verify-2'));

    act(() => {
      const tab1Id = useCanvasStore.getState().panels.main.tabs[0].id;
      setActiveTab('main', tab1Id);
    });

    rerender(mainPanelPortal());

    panelArea = screen.getByTestId('panel-area');
    expect(panelArea).toContainElement(screen.getByTestId('panel-content-verify-1'));
  });

  it('notifies mounted tab content before its portal host is detached by a layout change', () => {
    openTab('main', { type: 'chat', entityId: 'historical-chat', label: 'Chat' });
    const activeTab = getActiveTab('main');
    const { rerender } = render(
      <TabPortalProvider>
        <TabPortalTarget key="single-pane" tab={activeTab} />
      </TabPortalProvider>
    );
    const content = screen.getByTestId('panel-content-historical-chat');
    const host = content.parentElement!;
    const detached = vi.fn(() => {
      expect(host.isConnected).toBe(true);
      expect(host.parentElement).toHaveAttribute('data-testid', 'tab-portal-target');
    });
    host.addEventListener('waypoint:tab-portal-host-detaching', detached);

    rerender(
      <TabPortalProvider>
        <TabPortalTarget key="split-pane" tab={activeTab} />
      </TabPortalProvider>
    );

    expect(detached).toHaveBeenCalledOnce();
    expect(screen.getByTestId('panel-content-historical-chat')).toBe(content);
    expect(host.isConnected).toBe(true);
    expect(unmountCountFor('historical-chat')).toBe(0);
  });
});

describe('render-path logging ', () => {
  it('writes nothing to the console when the provider re-renders', () => {
    openTab('main', { type: 'sequence', entityId: 'log-probe', label: 'Log Probe' });

    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
    try {
      const { rerender } = render(mainPanelPortal());

      logSpy.mockClear();

      rerender(mainPanelPortal());
      rerender(mainPanelPortal());

      expect(logSpy).not.toHaveBeenCalled();
    } finally {
      logSpy.mockRestore();
    }
  });
});
