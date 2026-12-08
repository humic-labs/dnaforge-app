import { describe, expect, it } from 'vitest';
import * as fc from 'fast-check';
import { migratePersistedCanvasState, partializeCanvasState, useCanvasStore } from './store';
import type { CanvasState, LayoutNode, TabType } from './types';

function collectLeafPanelIds(node: LayoutNode): string[] {
  if (node.type === 'panel') return [node.panelId];
  return node.children.flatMap(collectLeafPanelIds);
}

function assertLayoutNodeValid(node: LayoutNode): void {
  if (node.type === 'panel') {
    expect(typeof node.panelId).toBe('string');
    expect(node.panelId.length).toBeGreaterThan(0);
    return;
  }
  expect(node.children.length).toBeGreaterThanOrEqual(2);
  expect(node.sizes.length).toBe(node.children.length);
  for (const size of node.sizes) {
    expect(Number.isFinite(size)).toBe(true);
    expect(size).toBeGreaterThan(0);
  }
  for (const child of node.children) {
    assertLayoutNodeValid(child);
  }
}

function assertCanvasInvariants(
  state: Pick<CanvasState, 'panels' | 'layout' | 'focusedPanelId'>
): void {
  assertLayoutNodeValid(state.layout);
  const treePanelIds = collectLeafPanelIds(state.layout);
  const panelKeys = Object.keys(state.panels);

  expect(panelKeys.length).toBeGreaterThanOrEqual(1);
  expect(new Set(treePanelIds).size).toBe(treePanelIds.length);
  expect([...treePanelIds].sort()).toEqual([...panelKeys].sort());

  expect(state.focusedPanelId).not.toBeNull();
  expect(panelKeys).toContain(state.focusedPanelId);

  const seenTabIds = new Set<string>();
  for (const [panelId, panel] of Object.entries(state.panels)) {
    expect(panel.id).toBe(panelId);
    if (panel.tabs.length === 0) {
      expect(panel.activeTabId).toBeNull();
    } else {
      expect(panel.activeTabId).not.toBeNull();
      expect(panel.tabs.some((tab) => tab.id === panel.activeTabId)).toBe(true);
    }
    for (const tab of panel.tabs) {
      expect(seenTabIds.has(tab.id)).toBe(false);
      seenTabIds.add(tab.id);
    }
  }
}

interface CanvasModel {
  nextEntitySeq: number;
}

type ReadCanvas = typeof useCanvasStore.getState;

function layoutCommand(
  description: string,
  apply: (getState: ReadCanvas, model: CanvasModel) => void,
  eligible: (state: ReturnType<ReadCanvas>) => boolean = () => true
): fc.Command<CanvasModel, ReadCanvas> {
  return {
    check: () => eligible(useCanvasStore.getState()),
    run(model, getState) {
      apply(getState, model);
      assertCanvasInvariants(getState());
    },
    toString: () => description,
  };
}

function totalTabs(state: CanvasState): number {
  return Object.values(state.panels).reduce((count, panel) => count + panel.tabs.length, 0);
}

function pickFrom<T>(items: readonly T[], indexSeed: number): T {
  return items[Math.abs(indexSeed) % items.length];
}

function openInFocusedPanel(
  kind: 'file' | 'page' | 'design' | 'chat' | 'sequence',
  reuseSlot: number | null
) {
  return layoutCommand(`OpenInFocusedPanel(${kind}, reuse=${reuseSlot})`, (getState, model) => {
    const seqNum = reuseSlot ?? model.nextEntitySeq++;
    const api = getState();
    if (kind === 'sequence') {
      const docId = `seq-doc-${seqNum}`;
      api.openInFocusedPanel('sequence', docId, `Seq ${seqNum}`, {
        sequenceDocument: { kind: 'indexed-sequence', documentId: docId },
      });
    } else if (kind === 'file') {
      api.openInFocusedPanel('file', `/ws/dir/file-${seqNum}.txt`, `file-${seqNum}.txt`);
    } else {
      api.openInFocusedPanel(kind, `${kind}-${seqNum}`, `${kind} ${seqNum}`);
    }
  });
}

function splitPanel(panelSeed: number, direction: 'horizontal' | 'vertical') {
  return layoutCommand(
    `SplitPanel(${panelSeed}, ${direction})`,
    (getState) => {
      const state = getState();
      const panelIds = Object.keys(state.panels);
      const target = pickFrom(panelIds, panelSeed);
      const created = state.splitPanel(target, direction);
      expect(created.length).toBeGreaterThan(0);
      expect(getState().focusedPanelId).toBe(created);
      expect(collectLeafPanelIds(getState().layout)).toEqual(
        collectLeafPanelIds(state.layout).flatMap((id) =>
          id === target ? [target, created] : [id]
        )
      );
    },
    (state) => Object.keys(state.panels).length < 6
  );
}

function closePanel(panelSeed: number) {
  return layoutCommand(`ClosePanel(${panelSeed})`, (getState) => {
    const state = getState();
    const panelIds = Object.keys(state.panels);
    const target = pickFrom(panelIds, panelSeed);
    state.closePanel(target);
    const after = getState();
    expect(Object.keys(after.panels)).toHaveLength(Math.max(1, panelIds.length - 1));
  });
}

function mergePanels(srcSeed: number, dstSeed: number) {
  return layoutCommand(
    `MergePanels(${srcSeed} -> ${dstSeed})`,
    (getState) => {
      const state = getState();
      const panelIds = Object.keys(state.panels);
      const src = pickFrom(panelIds, srcSeed);
      const others = panelIds.filter((id) => id !== src);
      const dst = pickFrom(others, dstSeed);
      const totalTabsBefore = totalTabs(state);
      state.mergePanels(src, dst);
      const after = getState();
      expect(totalTabs(after)).toBe(totalTabsBefore);
      expect(after.panels[src]).toBeUndefined();
    },
    (state) => Object.keys(state.panels).length >= 2
  );
}

function joinAllPanels() {
  return layoutCommand(
    'JoinAllPanels()',
    (getState) => {
      const before = getState();
      const totalTabsBefore = totalTabs(before);
      before.joinAllPanels();
      const after = getState();
      expect(Object.keys(after.panels).length).toBe(1);
      expect(totalTabs(after)).toBe(totalTabsBefore);
    },
    (state) => Object.keys(state.panels).length >= 2
  );
}

function moveTab(
  fromSeed: number,
  toSeed: number,
  tabSeed: number,
  useIndex: boolean,
  indexSeed: number
) {
  return layoutCommand(
    `MoveTab(useIndex=${useIndex})`,
    (getState) => {
      const state = getState();
      const panelIds = Object.keys(state.panels);
      const withTabs = panelIds.filter((id) => state.panels[id].tabs.length > 0);

      const fromId = pickFrom(withTabs, fromSeed);
      const toId = pickFrom(panelIds, toSeed);
      const tab = pickFrom(state.panels[fromId].tabs, tabSeed);
      const totalTabsBefore = totalTabs(state);

      if (useIndex) {
        const insertIdx = indexSeed < 0 ? null : indexSeed % (state.panels[toId].tabs.length + 1);
        state.moveTabAtIndex(fromId, toId, tab.id, insertIdx);
      } else {
        state.moveTab(fromId, toId, tab.id);
      }

      const after = getState();
      expect(totalTabs(after)).toBe(totalTabsBefore);
    },
    (state) => {
      const panels = Object.values(state.panels);
      return panels.length >= 2 && panels.some((p) => p.tabs.length > 0);
    }
  );
}

function reorderTab(panelSeed: number, tabSeed: number, newIndexSeed: number) {
  return layoutCommand(
    'ReorderTab()',
    (getState) => {
      const state = getState();
      const candidates = Object.values(state.panels).filter((p) => p.tabs.length >= 2);
      const panel = pickFrom(candidates, panelSeed);
      const tab = pickFrom(panel.tabs, tabSeed);
      const newIndex = Math.abs(newIndexSeed) % panel.tabs.length;
      const expected = panel.tabs.filter((t) => t.id !== tab.id).map((t) => t.id);
      expected.splice(newIndex, 0, tab.id);

      state.reorderTab(panel.id, tab.id, newIndex);
      const after = getState();
      expect(after.panels[panel.id].tabs.map((t) => t.id)).toEqual(expected);
    },
    (state) => Object.values(state.panels).some((p) => p.tabs.length >= 2)
  );
}

function closeActiveTab() {
  return layoutCommand('CloseActiveTab()', (getState) => {
    getState().closeActiveTab();
  });
}

function reopenLastClosedTab() {
  return layoutCommand('ReopenLastClosedTab()', (getState) => {
    getState().reopenLastClosedTab();
  });
}

function closeBulkTabs(mode: 'other' | 'right' | 'all', panelSeed: number, tabSeed: number) {
  return layoutCommand(
    `CloseBulkTabs(${mode})`,
    (getState) => {
      const state = getState();
      const withTabs = Object.values(state.panels).filter((p) => p.tabs.length > 0);
      const panel = pickFrom(withTabs, panelSeed);
      const tab = pickFrom(panel.tabs, tabSeed);

      let expected: string[];
      if (mode === 'other') {
        expected = [tab.id];
        state.closeOtherTabs(panel.id, tab.id);
      } else if (mode === 'right') {
        expected = panel.tabs.slice(0, panel.tabs.indexOf(tab) + 1).map((t) => t.id);
        state.closeTabsToRight(panel.id, tab.id);
      } else {
        expected = [];
        state.closeAllTabs(panel.id);
      }
      expect((getState().panels[panel.id]?.tabs ?? []).map((t) => t.id)).toEqual(expected);
    },
    (state) => Object.values(state.panels).some((p) => p.tabs.length > 0)
  );
}

function splitAndMoveTab(
  targetSeed: number,
  fromSeed: number,
  tabSeed: number,
  direction: 'up' | 'down' | 'left' | 'right'
) {
  return layoutCommand(
    `SplitAndMoveTab(${direction})`,
    (getState) => {
      const state = getState();
      const panelIds = Object.keys(state.panels);
      const withTabs = panelIds.filter((id) => state.panels[id].tabs.length > 0);

      const fromId = pickFrom(withTabs, fromSeed);
      const targetId = pickFrom(panelIds, targetSeed);
      const tab = pickFrom(state.panels[fromId].tabs, tabSeed);
      const totalTabsBefore = totalTabs(state);

      state.splitAndMoveTab(targetId, direction, fromId, tab.id);

      const after = getState();
      expect(totalTabs(after)).toBe(totalTabsBefore);
    },
    (state) => {
      const panels = Object.values(state.panels);
      return panels.length < 6 && panels.some((p) => p.tabs.length > 0);
    }
  );
}

function retargetTab(panelSeed: number, tabSeed: number, newKind: 'file' | 'page') {
  return layoutCommand(
    `RetargetTab(${newKind})`,
    (getState, model) => {
      const state = getState();
      const withTabs = Object.values(state.panels).filter((p) => p.tabs.length > 0);
      const panel = pickFrom(withTabs, panelSeed);
      const tab = pickFrom(panel.tabs, tabSeed);
      const idNum = model.nextEntitySeq++;
      const entityId =
        newKind === 'file' ? `/ws/dir/retargeted-${idNum}.txt` : `page-retargeted-${idNum}`;

      state.retargetTab(panel.id, tab.id, { type: newKind, entityId }, { label: `Tab ${idNum}` });
      const after = getState();
      const updated = after.panels[panel.id].tabs.find((t) => t.id === tab.id);
      expect(updated?.entityId).toBe(entityId);
    },
    (state) => Object.values(state.panels).some((p) => p.tabs.length > 0)
  );
}

function retargetUnderPath(swap: boolean) {
  return layoutCommand(`RetargetUnderPath(swap=${swap})`, (getState) => {
    const fromPath = swap ? '/ws/moved' : '/ws/dir';
    const toPath = swap ? '/ws/dir' : '/ws/moved';
    getState().retargetTabsUnderPath(fromPath, toPath);
  });
}

function focusPanel(panelSeed: number) {
  return layoutCommand('FocusPanel()', (getState) => {
    const state = getState();
    const panelIds = Object.keys(state.panels);
    const target = pickFrom(panelIds, panelSeed);
    state.focusPanel(target);
    expect(getState().focusedPanelId).toBe(target);
  });
}

function partializeMigrateCheck() {
  return layoutCommand('PartializeMigrateCheck()', (getState) => {
    const state = getState();
    const persisted = JSON.parse(JSON.stringify(partializeCanvasState(state)));
    const migrated = migratePersistedCanvasState(persisted, 8);
    assertCanvasInvariants(migrated);
  });
}

describe('useCanvasStore layout and persistence properties', () => {
  const commandArbs = [
    fc
      .record({
        kind: fc.constantFrom<'file' | 'page' | 'design' | 'chat' | 'sequence'>(
          'file',
          'page',
          'design',
          'chat',
          'sequence'
        ),
        reuseSlot: fc.option(fc.integer({ min: 0, max: 3 }), { nil: null }),
      })
      .map((s) => openInFocusedPanel(s.kind, s.reuseSlot)),
    fc
      .record({
        panelSeed: fc.integer({ min: 0, max: 20 }),
        direction: fc.constantFrom<'horizontal' | 'vertical'>('horizontal', 'vertical'),
      })
      .map((s) => splitPanel(s.panelSeed, s.direction)),
    fc.integer({ min: 0, max: 20 }).map((seed) => closePanel(seed)),
    fc
      .tuple(fc.integer({ min: 0, max: 20 }), fc.integer({ min: 0, max: 20 }))
      .map(([a, b]) => mergePanels(a, b)),
    fc.constant(joinAllPanels()),
    fc
      .record({
        fromSeed: fc.integer({ min: 0, max: 20 }),
        toSeed: fc.integer({ min: 0, max: 20 }),
        tabSeed: fc.integer({ min: 0, max: 20 }),
        useIndex: fc.boolean(),
        indexSeed: fc.integer({ min: -1, max: 10 }),
      })
      .map((s) => moveTab(s.fromSeed, s.toSeed, s.tabSeed, s.useIndex, s.indexSeed)),
    fc
      .tuple(
        fc.integer({ min: 0, max: 20 }),
        fc.integer({ min: 0, max: 20 }),
        fc.integer({ min: 0, max: 20 })
      )
      .map(([p, t, idx]) => reorderTab(p, t, idx)),
    fc.constant(closeActiveTab()),
    fc.constant(reopenLastClosedTab()),
    fc
      .record({
        mode: fc.constantFrom<'other' | 'right' | 'all'>('other', 'right', 'all'),
        panelSeed: fc.integer({ min: 0, max: 20 }),
        tabSeed: fc.integer({ min: 0, max: 20 }),
      })
      .map((s) => closeBulkTabs(s.mode, s.panelSeed, s.tabSeed)),
    fc
      .record({
        targetSeed: fc.integer({ min: 0, max: 20 }),
        fromSeed: fc.integer({ min: 0, max: 20 }),
        tabSeed: fc.integer({ min: 0, max: 20 }),
        direction: fc.constantFrom<'up' | 'down' | 'left' | 'right'>('up', 'down', 'left', 'right'),
      })
      .map((s) => splitAndMoveTab(s.targetSeed, s.fromSeed, s.tabSeed, s.direction)),
    fc
      .record({
        panelSeed: fc.integer({ min: 0, max: 20 }),
        tabSeed: fc.integer({ min: 0, max: 20 }),
        newKind: fc.constantFrom<'file' | 'page'>('file', 'page'),
      })
      .map((s) => retargetTab(s.panelSeed, s.tabSeed, s.newKind)),
    fc.boolean().map((swap) => retargetUnderPath(swap)),
    fc.integer({ min: 0, max: 20 }).map((seed) => focusPanel(seed)),
    fc.constant(partializeMigrateCheck()),
  ];

  function setup() {
    useCanvasStore.getState().reset();
    return { model: { nextEntitySeq: 1 }, real: useCanvasStore.getState };
  }

  it('preserves the requested tab order and split focus across consecutive layout changes', () => {
    fc.modelRun(setup, [
      openInFocusedPanel('file', null),
      openInFocusedPanel('chat', null),
      openInFocusedPanel('page', null),
      reorderTab(0, 0, 2),
      closeBulkTabs('right', 0, 1),
      closeBulkTabs('other', 0, 1),
      closeBulkTabs('all', 0, 0),
      splitPanel(0, 'horizontal'),
    ]);
  });

  it('maintains all panel tree, focus, activeTabId, and tab uniqueness invariants under fc.commands', () => {
    fc.assert(
      fc.property(fc.commands(commandArbs, { maxCommands: 35 }), (cmds) => {
        fc.modelRun(setup, cmds);
      }),
      { numRuns: 80 }
    );
  });

  it('migratePersistedCanvasState recovers cleanly from invalid roots, old versions, and legacy/unknown tabs', () => {
    fc.assert(
      fc.property(
        fc.oneof(
          fc.constant(null),
          fc.constant(undefined),
          fc.boolean(),
          fc.integer(),
          fc.string(),
          fc.constant({}),
          fc.constant({ panels: null, layout: null }),
          fc.constant({ panels: {}, layout: null }),
          fc.constant({ panels: null, layout: { type: 'panel', panelId: 'main' } })
        ),
        fc.integer({ min: -2, max: 12 }),
        (corrupted, version) => {
          const migrated = migratePersistedCanvasState(corrupted, version);
          assertCanvasInvariants(migrated);
        }
      ),
      { numRuns: 80 }
    );

    const mixedTabArb = fc.oneof(
      fc.integer({ min: 1, max: 999 }).map((n) => ({
        id: `t-file-${n}`,
        type: 'file' as TabType,
        entityId: `/ws/f-${n}.txt`,
        label: `f-${n}.txt`,
      })),
      fc.integer({ min: 1, max: 999 }).map((n) => ({
        id: `t-unknown-${n}`,
        type: 'nonexistent-type',
        entityId: `x-${n}`,
        label: 'Unknown',
      })),
      fc.integer({ min: 1, max: 999 }).map((n) => ({
        id: `t-legacy-ref-${n}`,
        type: 'reference-library',
        entityId: `ref-${n}`,
        label: 'Ref',
      })),
      fc.integer({ min: 1, max: 999 }).map((n) => ({
        id: `t-legacy-chat-${n}`,
        type: 'chat' as TabType,
        entityId: 'agent-trace-cli-conversation',
        label: '',
      })),
      fc.integer({ min: 1, max: 999 }).map((n) => ({
        id: `t-bad-seq-${n}`,
        type: 'sequence' as TabType,
        entityId: `/ws/legacy-path-${n}.gb`,
        label: 'Legacy Path Seq',
      })),
      fc.integer({ min: 1, max: 999 }).map((n) => ({
        id: `t-draft-primer-${n}`,
        type: 'primer' as TabType,
        entityId: `primer-draft:${n}`,
        label: 'Draft Primer',
        artifactDocument: {
          kind: 'primer' as const,
          persistence: 'draft' as const,
          workspaceRoot: '/ws',
          destinationPath: '/ws/oligos',
        },
      }))
    );

    fc.assert(
      fc.property(
        fc.uniqueArray(mixedTabArb, { maxLength: 6, selector: (t) => t.id }),
        fc.uniqueArray(mixedTabArb, { maxLength: 6, selector: (t) => t.id }),
        fc.constantFrom(1, 2, 8),
        (tabsA, tabsB, version) => {
          const dedupB = tabsB.filter((t) => !tabsA.some((a) => a.id === t.id));
          const persisted = {
            panels: {
              p1: { id: 'p1', tabs: tabsA, activeTabId: 'stale-active-id' },
              p2: { id: 'p2', tabs: dedupB, activeTabId: dedupB[0]?.id ?? null },
            },
            layout: {
              type: 'split',
              direction: 'vertical',
              children: [
                { type: 'panel', panelId: 'p1' },
                { type: 'panel', panelId: 'p2' },
              ],
              sizes: [50, 50],
            },
            focusedPanelId: 'missing-panel-id',
          };

          const migrated = migratePersistedCanvasState(persisted, version);
          assertCanvasInvariants(migrated);
          for (const panel of Object.values(migrated.panels)) {
            for (const tab of panel.tabs) {
              expect(tab.type).not.toBe('nonexistent-type');
              expect(tab.type).not.toBe('reference-library');
              expect(tab.artifactDocument?.persistence).not.toBe('draft');
              if (tab.type === 'chat') {
                expect(tab.entityId).not.toBe('agent-trace-cli-conversation');
              }
            }
          }
        }
      ),
      { numRuns: 80 }
    );
  });

  it('migratePersistedCanvasState recovers cleanly from malformed panels lacking array tabs across versions', () => {
    const malformedPanelArb = (panelId: string) =>
      fc.oneof(
        fc.constant(null),
        fc.constant(undefined),
        fc.constant({ id: panelId }),
        fc.constant({ id: panelId, tabs: null, activeTabId: 'stale' }),
        fc.constant({ id: panelId, tabs: 'not-an-array', activeTabId: 'stale' }),
        fc.constant({ id: panelId, tabs: { length: 1 }, activeTabId: 'stale' }),
        fc.constant({
          id: panelId,
          tabs: [
            null,
            undefined,
            42,
            {
              id: `good-${panelId}`,
              type: 'file',
              entityId: `/ws/${panelId}.txt`,
              label: `${panelId}.txt`,
            },
          ],
          activeTabId: 'stale',
        })
      );

    fc.assert(
      fc.property(
        malformedPanelArb('p1'),
        malformedPanelArb('p2'),
        fc.constantFrom(1, 2, 8),
        fc.boolean(),
        (rawP1, rawP2, version, singlePanel) => {
          const persisted = singlePanel
            ? {
                panels: { p1: rawP1 },
                layout: { type: 'panel', panelId: 'p1' },
                focusedPanelId: 'p1',
              }
            : {
                panels: { p1: rawP1, p2: rawP2 },
                layout: {
                  type: 'split',
                  direction: 'vertical',
                  children: [
                    { type: 'panel', panelId: 'p1' },
                    { type: 'panel', panelId: 'p2' },
                  ],
                  sizes: [50, 50],
                },
                focusedPanelId: 'p2',
              };

          const migrated = migratePersistedCanvasState(persisted, version);
          assertCanvasInvariants(migrated);
        }
      ),
      { numRuns: 80 }
    );
  });

  it('closeOtherTabs with a stale or unknown keepTabId preserves invariants and does not leave a dangling activeTabId', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 1, max: 5 }),
        fc.stringMatching(/^[a-z0-9_-]{1,20}$/),
        fc.boolean(),
        (tabCount, unknownId, useOtherPanelTab) => {
          useCanvasStore.getState().reset();
          const api = useCanvasStore.getState();

          for (let i = 0; i < tabCount; i++) {
            api.openInFocusedPanel('file', `/ws/file-${i}.txt`, `file-${i}.txt`);
          }

          let staleKeepTabId = `stale-${unknownId}`;
          if (useOtherPanelTab) {
            const panel2 = api.splitPanel('main', 'vertical');
            staleKeepTabId = api.openTab(panel2, {
              type: 'file',
              entityId: '/ws/other-panel.txt',
              label: 'other-panel.txt',
            });
          }

          const beforeMain = useCanvasStore.getState().panels.main;
          api.closeOtherTabs('main', staleKeepTabId);

          const after = useCanvasStore.getState();
          assertCanvasInvariants(after);
          expect(after.panels.main.tabs.map((t) => t.id)).toEqual(beforeMain.tabs.map((t) => t.id));
          expect(after.panels.main.activeTabId).toBe(beforeMain.activeTabId);
          expect(after.panels.main.activeTabId).not.toBe(staleKeepTabId);
        }
      ),
      { numRuns: 80 }
    );
  });
});
