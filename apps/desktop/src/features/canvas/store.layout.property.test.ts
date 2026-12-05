import { describe, expect, it } from 'vitest';
import * as fc from 'fast-check';
import {
  migratePersistedCanvasState,
  partializeCanvasState,
  useCanvasStore,
} from './store';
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

function assertCanvasInvariants(state: Pick<CanvasState, 'panels' | 'layout' | 'focusedPanelId'>): void {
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

interface CanvasReal {
  store: typeof useCanvasStore;
}

function pickFrom<T>(items: readonly T[], indexSeed: number): T {
  return items[Math.abs(indexSeed) % items.length];
}

class OpenInFocusedPanelCmd implements fc.Command<CanvasModel, CanvasReal> {
  constructor(
    private readonly kind: 'file' | 'page' | 'design' | 'chat' | 'sequence',
    private readonly reuseSlot: number | null
  ) {}

  check(): boolean {
    return true;
  }

  run(model: CanvasModel, real: CanvasReal): void {
    const seqNum = this.reuseSlot ?? model.nextEntitySeq++;
    const api = real.store.getState();
    if (this.kind === 'sequence') {
      const docId = `seq-doc-${seqNum}`;
      api.openInFocusedPanel('sequence', docId, `Seq ${seqNum}`, {
        sequenceDocument: { kind: 'indexed-sequence', documentId: docId },
      });
    } else if (this.kind === 'file') {
      api.openInFocusedPanel('file', `/ws/dir/file-${seqNum}.txt`, `file-${seqNum}.txt`);
    } else {
      api.openInFocusedPanel(this.kind, `${this.kind}-${seqNum}`, `${this.kind} ${seqNum}`);
    }
    assertCanvasInvariants(real.store.getState());
  }

  toString(): string {
    return `OpenInFocusedPanel(${this.kind}, reuse=${this.reuseSlot})`;
  }
}

class SplitPanelCmd implements fc.Command<CanvasModel, CanvasReal> {
  constructor(
    private readonly panelSeed: number,
    private readonly direction: 'horizontal' | 'vertical'
  ) {}

  check(_model: CanvasModel): boolean {
    return Object.keys(useCanvasStore.getState().panels).length < 6;
  }

  run(_model: CanvasModel, real: CanvasReal): void {
    const state = real.store.getState();
    const panelIds = Object.keys(state.panels);
    if (panelIds.length >= 6) return;
    const target = pickFrom(panelIds, this.panelSeed);
    const created = state.splitPanel(target, this.direction);
    expect(created.length).toBeGreaterThan(0);
    assertCanvasInvariants(real.store.getState());
  }

  toString(): string {
    return `SplitPanel(${this.panelSeed}, ${this.direction})`;
  }
}

class ClosePanelCmd implements fc.Command<CanvasModel, CanvasReal> {
  constructor(private readonly panelSeed: number) {}

  check(): boolean {
    return true;
  }

  run(_model: CanvasModel, real: CanvasReal): void {
    const state = real.store.getState();
    const panelIds = Object.keys(state.panels);
    const target = pickFrom(panelIds, this.panelSeed);
    const countBefore = panelIds.length;
    state.closePanel(target);
    const after = real.store.getState();
    if (countBefore === 1) {
      expect(Object.keys(after.panels).length).toBe(1);
    } else {
      expect(Object.keys(after.panels).length).toBe(countBefore - 1);
    }
    assertCanvasInvariants(after);
  }

  toString(): string {
    return `ClosePanel(${this.panelSeed})`;
  }
}

class MergePanelsCmd implements fc.Command<CanvasModel, CanvasReal> {
  constructor(
    private readonly srcSeed: number,
    private readonly dstSeed: number
  ) {}

  check(): boolean {
    return Object.keys(useCanvasStore.getState().panels).length >= 2;
  }

  run(_model: CanvasModel, real: CanvasReal): void {
    const state = real.store.getState();
    const panelIds = Object.keys(state.panels);
    if (panelIds.length < 2) return;
    const src = pickFrom(panelIds, this.srcSeed);
    const others = panelIds.filter((id) => id !== src);
    const dst = pickFrom(others, this.dstSeed);
    const totalTabsBefore = Object.values(state.panels).reduce((s, p) => s + p.tabs.length, 0);
    state.mergePanels(src, dst);
    const after = real.store.getState();
    const totalTabsAfter = Object.values(after.panels).reduce((s, p) => s + p.tabs.length, 0);
    expect(totalTabsAfter).toBe(totalTabsBefore);
    expect(after.panels[src]).toBeUndefined();
    assertCanvasInvariants(after);
  }

  toString(): string {
    return `MergePanels(${this.srcSeed} -> ${this.dstSeed})`;
  }
}

class JoinAllPanelsCmd implements fc.Command<CanvasModel, CanvasReal> {
  check(): boolean {
    return Object.keys(useCanvasStore.getState().panels).length >= 2;
  }

  run(_model: CanvasModel, real: CanvasReal): void {
    const before = real.store.getState();
    const totalTabsBefore = Object.values(before.panels).reduce((s, p) => s + p.tabs.length, 0);
    before.joinAllPanels();
    const after = real.store.getState();
    expect(Object.keys(after.panels).length).toBe(1);
    const totalTabsAfter = Object.values(after.panels).reduce((s, p) => s + p.tabs.length, 0);
    expect(totalTabsAfter).toBe(totalTabsBefore);
    assertCanvasInvariants(after);
  }

  toString(): string {
    return 'JoinAllPanels()';
  }
}

class MoveTabCmd implements fc.Command<CanvasModel, CanvasReal> {
  constructor(
    private readonly fromSeed: number,
    private readonly toSeed: number,
    private readonly tabSeed: number,
    private readonly useIndex: boolean,
    private readonly indexSeed: number
  ) {}

  check(): boolean {
    const panels = Object.values(useCanvasStore.getState().panels);
    return panels.length >= 2 && panels.some((p) => p.tabs.length > 0);
  }

  run(_model: CanvasModel, real: CanvasReal): void {
    const state = real.store.getState();
    const panelIds = Object.keys(state.panels);
    const withTabs = panelIds.filter((id) => state.panels[id].tabs.length > 0);
    if (panelIds.length < 2 || withTabs.length === 0) return;

    const fromId = pickFrom(withTabs, this.fromSeed);
    const toId = pickFrom(panelIds, this.toSeed);
    const tab = pickFrom(state.panels[fromId].tabs, this.tabSeed);
    const totalTabsBefore = Object.values(state.panels).reduce((s, p) => s + p.tabs.length, 0);

    if (this.useIndex) {
      const insertIdx =
        this.indexSeed < 0 ? null : this.indexSeed % (state.panels[toId].tabs.length + 1);
      state.moveTabAtIndex(fromId, toId, tab.id, insertIdx);
    } else {
      state.moveTab(fromId, toId, tab.id);
    }

    const after = real.store.getState();
    const totalTabsAfter = Object.values(after.panels).reduce((s, p) => s + p.tabs.length, 0);
    expect(totalTabsAfter).toBe(totalTabsBefore);
    assertCanvasInvariants(after);
  }

  toString(): string {
    return `MoveTab(useIndex=${this.useIndex})`;
  }
}

class ReorderTabCmd implements fc.Command<CanvasModel, CanvasReal> {
  constructor(
    private readonly panelSeed: number,
    private readonly tabSeed: number,
    private readonly newIndexSeed: number
  ) {}

  check(): boolean {
    return Object.values(useCanvasStore.getState().panels).some((p) => p.tabs.length >= 2);
  }

  run(_model: CanvasModel, real: CanvasReal): void {
    const state = real.store.getState();
    const candidates = Object.values(state.panels).filter((p) => p.tabs.length >= 2);
    if (candidates.length === 0) return;
    const panel = pickFrom(candidates, this.panelSeed);
    const tab = pickFrom(panel.tabs, this.tabSeed);
    const newIndex = Math.abs(this.newIndexSeed) % panel.tabs.length;
    const beforeIds = panel.tabs.map((t) => t.id).sort();

    state.reorderTab(panel.id, tab.id, newIndex);
    const after = real.store.getState();
    const afterIds = after.panels[panel.id].tabs.map((t) => t.id).sort();
    expect(afterIds).toEqual(beforeIds);
    assertCanvasInvariants(after);
  }

  toString(): string {
    return 'ReorderTab()';
  }
}

class CloseActiveTabCmd implements fc.Command<CanvasModel, CanvasReal> {
  check(): boolean {
    return true;
  }

  run(_model: CanvasModel, real: CanvasReal): void {
    real.store.getState().closeActiveTab();
    assertCanvasInvariants(real.store.getState());
  }

  toString(): string {
    return 'CloseActiveTab()';
  }
}

class ReopenLastClosedTabCmd implements fc.Command<CanvasModel, CanvasReal> {
  check(): boolean {
    return true;
  }

  run(_model: CanvasModel, real: CanvasReal): void {
    real.store.getState().reopenLastClosedTab();
    assertCanvasInvariants(real.store.getState());
  }

  toString(): string {
    return 'ReopenLastClosedTab()';
  }
}

class CloseBulkTabsCmd implements fc.Command<CanvasModel, CanvasReal> {
  constructor(
    private readonly mode: 'other' | 'right' | 'all',
    private readonly panelSeed: number,
    private readonly tabSeed: number
  ) {}

  check(): boolean {
    return Object.values(useCanvasStore.getState().panels).some((p) => p.tabs.length > 0);
  }

  run(_model: CanvasModel, real: CanvasReal): void {
    const state = real.store.getState();
    const withTabs = Object.values(state.panels).filter((p) => p.tabs.length > 0);
    if (withTabs.length === 0) return;
    const panel = pickFrom(withTabs, this.panelSeed);
    const tab = pickFrom(panel.tabs, this.tabSeed);

    if (this.mode === 'other') {
      state.closeOtherTabs(panel.id, tab.id);
    } else if (this.mode === 'right') {
      state.closeTabsToRight(panel.id, tab.id);
    } else {
      state.closeAllTabs(panel.id);
    }
    assertCanvasInvariants(real.store.getState());
  }

  toString(): string {
    return `CloseBulkTabs(${this.mode})`;
  }
}

class SplitAndMoveTabCmd implements fc.Command<CanvasModel, CanvasReal> {
  constructor(
    private readonly targetSeed: number,
    private readonly fromSeed: number,
    private readonly tabSeed: number,
    private readonly direction: 'up' | 'down' | 'left' | 'right'
  ) {}

  check(): boolean {
    const panels = Object.values(useCanvasStore.getState().panels);
    return panels.length < 6 && panels.some((p) => p.tabs.length > 0);
  }

  run(_model: CanvasModel, real: CanvasReal): void {
    const state = real.store.getState();
    const panelIds = Object.keys(state.panels);
    const withTabs = panelIds.filter((id) => state.panels[id].tabs.length > 0);
    if (panelIds.length >= 6 || withTabs.length === 0) return;

    const fromId = pickFrom(withTabs, this.fromSeed);
    const targetId = pickFrom(panelIds, this.targetSeed);
    const tab = pickFrom(state.panels[fromId].tabs, this.tabSeed);
    const totalTabsBefore = Object.values(state.panels).reduce((s, p) => s + p.tabs.length, 0);

    state.splitAndMoveTab(targetId, this.direction, fromId, tab.id);

    const after = real.store.getState();
    const totalTabsAfter = Object.values(after.panels).reduce((s, p) => s + p.tabs.length, 0);
    expect(totalTabsAfter).toBe(totalTabsBefore);
    assertCanvasInvariants(after);
  }

  toString(): string {
    return `SplitAndMoveTab(${this.direction})`;
  }
}

class RetargetTabCmd implements fc.Command<CanvasModel, CanvasReal> {
  constructor(
    private readonly panelSeed: number,
    private readonly tabSeed: number,
    private readonly newKind: 'file' | 'page'
  ) {}

  check(): boolean {
    return Object.values(useCanvasStore.getState().panels).some((p) => p.tabs.length > 0);
  }

  run(model: CanvasModel, real: CanvasReal): void {
    const state = real.store.getState();
    const withTabs = Object.values(state.panels).filter((p) => p.tabs.length > 0);
    if (withTabs.length === 0) return;
    const panel = pickFrom(withTabs, this.panelSeed);
    const tab = pickFrom(panel.tabs, this.tabSeed);
    const idNum = model.nextEntitySeq++;
    const entityId =
      this.newKind === 'file' ? `/ws/dir/retargeted-${idNum}.txt` : `page-retargeted-${idNum}`;

    state.retargetTab(panel.id, tab.id, { type: this.newKind, entityId }, { label: `Tab ${idNum}` });
    const after = real.store.getState();
    const updated = after.panels[panel.id].tabs.find((t) => t.id === tab.id);
    expect(updated?.entityId).toBe(entityId);
    assertCanvasInvariants(after);
  }

  toString(): string {
    return `RetargetTab(${this.newKind})`;
  }
}

class RetargetUnderPathCmd implements fc.Command<CanvasModel, CanvasReal> {
  constructor(private readonly swap: boolean) {}

  check(): boolean {
    return true;
  }

  run(_model: CanvasModel, real: CanvasReal): void {
    const fromPath = this.swap ? '/ws/moved' : '/ws/dir';
    const toPath = this.swap ? '/ws/dir' : '/ws/moved';
    real.store.getState().retargetTabsUnderPath(fromPath, toPath);
    assertCanvasInvariants(real.store.getState());
  }

  toString(): string {
    return `RetargetUnderPath(swap=${this.swap})`;
  }
}

class FocusPanelCmd implements fc.Command<CanvasModel, CanvasReal> {
  constructor(private readonly panelSeed: number) {}

  check(): boolean {
    return true;
  }

  run(_model: CanvasModel, real: CanvasReal): void {
    const state = real.store.getState();
    const panelIds = Object.keys(state.panels);
    const target = pickFrom(panelIds, this.panelSeed);
    state.focusPanel(target);
    expect(real.store.getState().focusedPanelId).toBe(target);
    assertCanvasInvariants(real.store.getState());
  }

  toString(): string {
    return 'FocusPanel()';
  }
}

class PartializeMigrateCheckCmd implements fc.Command<CanvasModel, CanvasReal> {
  check(): boolean {
    return true;
  }

  run(_model: CanvasModel, real: CanvasReal): void {
    const state = real.store.getState();
    const persisted = JSON.parse(JSON.stringify(partializeCanvasState(state)));
    const migrated = migratePersistedCanvasState(persisted, 8);
    assertCanvasInvariants(migrated);
  }

  toString(): string {
    return 'PartializeMigrateCheck()';
  }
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
      .map((s) => new OpenInFocusedPanelCmd(s.kind, s.reuseSlot)),
    fc
      .record({
        panelSeed: fc.integer({ min: 0, max: 20 }),
        direction: fc.constantFrom<'horizontal' | 'vertical'>('horizontal', 'vertical'),
      })
      .map((s) => new SplitPanelCmd(s.panelSeed, s.direction)),
    fc.integer({ min: 0, max: 20 }).map((seed) => new ClosePanelCmd(seed)),
    fc
      .tuple(fc.integer({ min: 0, max: 20 }), fc.integer({ min: 0, max: 20 }))
      .map(([a, b]) => new MergePanelsCmd(a, b)),
    fc.constant(new JoinAllPanelsCmd()),
    fc
      .record({
        fromSeed: fc.integer({ min: 0, max: 20 }),
        toSeed: fc.integer({ min: 0, max: 20 }),
        tabSeed: fc.integer({ min: 0, max: 20 }),
        useIndex: fc.boolean(),
        indexSeed: fc.integer({ min: -1, max: 10 }),
      })
      .map((s) => new MoveTabCmd(s.fromSeed, s.toSeed, s.tabSeed, s.useIndex, s.indexSeed)),
    fc
      .tuple(
        fc.integer({ min: 0, max: 20 }),
        fc.integer({ min: 0, max: 20 }),
        fc.integer({ min: 0, max: 20 })
      )
      .map(([p, t, idx]) => new ReorderTabCmd(p, t, idx)),
    fc.constant(new CloseActiveTabCmd()),
    fc.constant(new ReopenLastClosedTabCmd()),
    fc
      .record({
        mode: fc.constantFrom<'other' | 'right' | 'all'>('other', 'right', 'all'),
        panelSeed: fc.integer({ min: 0, max: 20 }),
        tabSeed: fc.integer({ min: 0, max: 20 }),
      })
      .map((s) => new CloseBulkTabsCmd(s.mode, s.panelSeed, s.tabSeed)),
    fc
      .record({
        targetSeed: fc.integer({ min: 0, max: 20 }),
        fromSeed: fc.integer({ min: 0, max: 20 }),
        tabSeed: fc.integer({ min: 0, max: 20 }),
        direction: fc.constantFrom<'up' | 'down' | 'left' | 'right'>('up', 'down', 'left', 'right'),
      })
      .map((s) => new SplitAndMoveTabCmd(s.targetSeed, s.fromSeed, s.tabSeed, s.direction)),
    fc
      .record({
        panelSeed: fc.integer({ min: 0, max: 20 }),
        tabSeed: fc.integer({ min: 0, max: 20 }),
        newKind: fc.constantFrom<'file' | 'page'>('file', 'page'),
      })
      .map((s) => new RetargetTabCmd(s.panelSeed, s.tabSeed, s.newKind)),
    fc.boolean().map((swap) => new RetargetUnderPathCmd(swap)),
    fc.integer({ min: 0, max: 20 }).map((seed) => new FocusPanelCmd(seed)),
    fc.constant(new PartializeMigrateCheckCmd()),
  ];

  it('maintains all panel tree, focus, activeTabId, and tab uniqueness invariants under fc.commands', () => {
    fc.assert(
      fc.property(fc.commands(commandArbs, { maxCommands: 35 }), (cmds) => {
        const setup = () => {
          useCanvasStore.getState().reset();
          return {
            model: { nextEntitySeq: 1 },
            real: { store: useCanvasStore },
          };
        };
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
            { id: `good-${panelId}`, type: 'file', entityId: `/ws/${panelId}.txt`, label: `${panelId}.txt` },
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
