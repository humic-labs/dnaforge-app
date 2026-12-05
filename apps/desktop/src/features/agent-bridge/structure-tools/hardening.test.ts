import { beforeEach, describe, expect, it, vi } from 'vitest';
import { useCanvasStore } from '../../canvas/store';
import { useStructure3dStore } from '../../page/embeds/structure3d/store';
import { assertAllowedStructureUrl } from './url-policy';
import { syncStructureTabs } from './tab-sync';
import { summarizeChain } from './viewer-runtime';
import { waitForStructureCondition } from './wait';
import { formatStructureToolFailure, sceneToolFailure } from './tool-failure';
import { waitForSavedDocumentViewer } from './save-tools';

describe('structure-tools hardening and lifecycle cleanup', () => {
  beforeEach(() => {
    useStructure3dStore.setState({
      expandedStructures: {},
      interactionState: {},
      selectionAnchor: {},
      selectionRangeBase: {},
      mcpSelections: {},
      dataApplyIntents: {},
    });
    useCanvasStore.setState({
      panels: { main: { id: 'main', tabs: [], activeTabId: null } },
      layout: { type: 'panel', panelId: 'main' },
      focusedPanelId: 'main',
    });
  });

  describe('assertAllowedStructureUrl', () => {
    it.each([
      'https://files.rcsb.org/download/1URN.cif',
      'https://files.rcsb.org:443/download/1URN.cif',
      'https://models.rcsb.org/v1/1URN/full',
      'https://alphafold.ebi.ac.uk/files/AF-P04637-F1-model_v4.cif',
      'https://modelarchive.org/ma-bak-cepc-0003.cif',
    ])('allows exact allow-listed HTTPS URL: %s', (url) => {
      expect(() => assertAllowedStructureUrl(url)).not.toThrow();
    });

    it.each([
      'https://untrusted.rcsb.org/download/1URN.cif',
      'https://evil.ebi.ac.uk/files/model.cif',
      'https://files.rcsb.org.attacker.com/download/1URN.cif',
      'https://user:pass@files.rcsb.org/download/1URN.cif',
      'https://user@files.rcsb.org/download/1URN.cif',
      'https://files.rcsb.org:8443/download/1URN.cif',
      'http://files.rcsb.org/download/1URN.cif',
      'file:///etc/passwd',
      'not a url',
    ])('rejects disallowed structure URL: %s', (url) => {
      expect(() => assertAllowedStructureUrl(url)).toThrow(
        expect.objectContaining({ code: 'URL_NOT_ALLOWED' })
      );
    });
  });

  describe('store-owned mcpSelections and dataApplyIntents cleanup', () => {
    it('disposes mcpSelections and dataApplyIntents on unregisterStructure', () => {
      const store = useStructure3dStore.getState();
      store.registerStructure(
        'reg-1',
        {
          id: 'reg-1',
          structureViewIdentity: { structureViewId: 'view-1', source: 'tab' } as never,
        },
        'Test structure'
      );
      store.setMcpSelection('view-1', 'chain A and resi 1-10');
      expect(store.nextDataApplyIntent('reg-1')).toBe(1);

      expect(useStructure3dStore.getState().mcpSelections['view-1']).toEqual({
        selection: 'chain A and resi 1-10',
      });
      expect(useStructure3dStore.getState().dataApplyIntents['reg-1']).toBe(1);

      useStructure3dStore.getState().unregisterStructure('reg-1');

      expect(useStructure3dStore.getState().mcpSelections['view-1']).toBeUndefined();
      expect(useStructure3dStore.getState().dataApplyIntents['reg-1']).toBeUndefined();
    });

    it('disposes mcpSelections and dataApplyIntents when a structure tab closes', () => {
      const tabId = useCanvasStore.getState().openTab('main', {
        type: 'structure',
        entityId: 'reg-close',
        label: 'Closing Structure',
        initialStructureAttrs: {
          id: 'reg-close',
          structureViewIdentity: { structureViewId: 'view-close', source: 'tab' } as never,
        },
      });
      const store = useStructure3dStore.getState();
      store.setMcpSelection('view-close', 'chain B');
      store.nextDataApplyIntent('reg-close');

      useCanvasStore.getState().closeTab('main', tabId);

      expect(useStructure3dStore.getState().mcpSelections['view-close']).toBeUndefined();
      expect(useStructure3dStore.getState().dataApplyIntents['reg-close']).toBeUndefined();
    });
  });

  describe('syncStructureTabs', () => {
    it('matches and retargets tabs by structureViewIdentity.structureViewId even when tab.entityId differs', () => {
      const tabId = useCanvasStore.getState().openTab('main', {
        type: 'structure',
        entityId: 'legacy-entity-id',
        label: 'Initial',
        initialStructureAttrs: {
          id: 'legacy-entity-id',
          structureViewIdentity: { structureViewId: 'canonical-view-id', source: 'tab' } as never,
        },
      });

      const synced = syncStructureTabs(
        { registrationId: 'different-reg-id', structureViewId: 'canonical-view-id' },
        { id: 'molecular-document:doc-1', label: 'Saved View' },
        {
          excludeInspections: true,
          retarget: { entityId: 'molecular-document:doc-1', label: 'Saved View' },
        }
      );

      expect(synced.retargetedEntityId).toBe('molecular-document:doc-1');
      const updated = useCanvasStore
        .getState()
        .panels.main.tabs.find((candidate) => candidate.id === tabId);
      expect(updated?.entityId).toBe('molecular-document:doc-1');
      expect(updated?.label).toBe('Saved View');
    });
  });

  describe('summarizeChain', () => {
    it('computes residueRange without call-stack overflow for 150,000 residues', () => {
      const residues = Array.from({ length: 150_000 }, (_, index) => ({
        position: index + 10,
        code: 'A',
        compId: 'ALA',
      }));
      const summary = summarizeChain({
        chainId: 'A',
        chainLabel: 'Chain A',
        sequence: 'A'.repeat(150_000),
        residues: residues as never,
      });

      expect(summary.residueCount).toBe(150_000);
      expect(summary.residueRange).toEqual({ start: 10, end: 150_009 });
      expect(summary.residueRanges).toEqual([{ start: 10, end: 150_009 }]);
    });
  });

  describe('abortable store-subscribed waits', () => {
    it('aborts waitForStructureCondition immediately on AbortSignal without waiting for timeout', async () => {
      vi.useFakeTimers();
      try {
        const controller = new AbortController();
        const waitPromise = waitForStructureCondition({
          timeoutMs: 30_000,
          pollIntervalMs: 5_000,
          signal: controller.signal,
          check: () => undefined,
        });

        controller.abort();
        await expect(waitPromise).rejects.toMatchObject({ name: 'AbortError' });
      } finally {
        vi.useRealTimers();
      }
    });

    it('wakes immediately on useCanvasStore update instead of waiting for poll interval', async () => {
      vi.useFakeTimers();
      try {
        let ready = false;
        const check = vi.fn(() => (ready ? 'done' : undefined));

        const waitPromise = waitForStructureCondition({
          timeoutMs: 30_000,
          pollIntervalMs: 10_000,
          check,
        });

        await Promise.resolve();
        ready = true;
        useCanvasStore.getState().openTab('main', {
          type: 'structure',
          entityId: 'wake-struct',
          label: 'Wake',
        });

        await expect(waitPromise).resolves.toBe('done');
      } finally {
        vi.useRealTimers();
      }
    });

    it('cancels waitForSavedDocumentViewer immediately when AbortSignal fires', async () => {
      const tabId = useCanvasStore.getState().openTab('main', {
        type: 'structure',
        entityId: 'saved-view-abort',
        label: 'Saved',
        initialStructureAttrs: {
          molecularDocumentId: 'doc-1',
          molecularDocumentSavedReferenceId: 'rev-1',
        },
      });
      const controller = new AbortController();
      const waitPromise = waitForSavedDocumentViewer(
        {
          structureViewId: 'saved-view-abort',
          panelId: 'main',
          tabId,
          documentId: 'doc-1',
          revisionId: 'rev-1',
          scene: '{}',
        },
        controller.signal
      );

      controller.abort();
      await expect(waitPromise).rejects.toMatchObject({ name: 'AbortError' });
    });
  });

  describe('unified tool failure formatting', () => {
    it('maps AbortError to CANCELED for both scene and operation failures', () => {
      const abortError = Object.assign(new Error('Operation canceled.'), { name: 'AbortError' });
      expect(sceneToolFailure(abortError)).toMatchObject({
        ok: false,
        code: 'CANCELED',
        stateChanged: false,
        partialEffects: [],
      });
      expect(
        formatStructureToolFailure(abortError, { kind: 'operation', mutating: true })
      ).toMatchObject({
        ok: false,
        code: 'CANCELED',
        partialEffects: [],
      });
    });
  });
});
