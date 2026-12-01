// @vitest-environment jsdom

import { cleanup, renderHook, waitFor } from '@testing-library/react';
import { StrictMode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { getFileSystem } from '../../../hooks/useMockedFileSystem';
import { useFileContent } from '../../../hooks/useFileContent';
import { useCanvasStore } from '../../canvas/public/store';
import { presentDocument } from '../../canvas/public/present-document';
import { useWorkspaceStore } from '../../../stores/workspaceStore';
import { resetWorkspaceSyncRendererGenerationsForTest } from '../../../services/workspace-sync-renderer-generation';
import { openSequenceFileResult } from '../openSequenceFile';
import { validateTraceQuality } from '../../trace/public';

const io = vi.hoisted(() => ({
  readFile: vi.fn<(path: string) => Promise<Uint8Array>>(),
  catalogEntity: vi.fn<(path: string) => Promise<{ id: string } | null>>(),
  track: vi.fn<(event: string, properties?: Record<string, unknown>) => boolean>(() => false),
}));

vi.mock('../../../hooks/useMockedFileSystem', () => ({
  getFileSystem: async () =>
    ({
      readFile: io.readFile,
      readTextFile: async () => {
        throw new Error('AB1_BINARY_READ_REQUIRED');
      },
      readDir: async () => [],
      exists: async () => true,
    }) satisfies Awaited<ReturnType<typeof getFileSystem>>,
}));

vi.mock('../../../platform', () => ({
  platform: () => ({
    fs: {
      canonicalPath: async (path: string) => path,
      stat: async () => ({
        size: fixture.byteLength,
        isFile: true,
        isDirectory: false,
        mtime: 0,
        ctime: 0,
      }),
    },
  }),
}));

vi.mock('../../../db/workspace-catalog', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../db/workspace-catalog')>()),
  getCatalogEntityForFilePath: io.catalogEntity,
}));

vi.mock('../../workspace-loader/project-edit-folders', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../workspace-loader/project-edit-folders')>()),
  listProjectEditFolders: async () => [],
}));

vi.mock('../../../lib/analytics', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../lib/analytics')>()),
  getAnalyticsCaptureGeneration: () => 11,
  isAnalyticsCaptureReady: () => true,
  trackRendererEvent: io.track,
}));

type ReadOwner = { documentKey: string; sourcePath: string };
const catalog = new Map<string, string>();
const returnedBytes: Uint8Array[] = [];
const fixture = syntheticAb1();
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
let previousFolders: ReturnType<typeof useWorkspaceStore.getState>['folders'] = [];

function owner(index: number): ReadOwner {
  const value = {
    documentKey: `owned-sanger-lifetime-${index}`,
    sourcePath: `/owned-sanger-lifetime/read-${index}.ab1`,
  };
  catalog.set(value.sourcePath, value.documentKey);
  return value;
}

function rows() {
  return io.track.mock.calls
    .filter(([event]) => event === 'sanger_read_stage')
    .map(([, properties]) => properties ?? {});
}

async function openRead(read: ReadOwner) {
  const result = await openSequenceFileResult({
    filePath: read.sourcePath,
    label: 'Owned Sanger read',
    sourceSurface: 'file_tree',
  });
  expect(result.status).toBe('presented');
  if (result.status !== 'presented') throw new Error('OWNED_SANGER_TAB_REQUIRED');
  return result;
}

function closeRead(tab: { panelId: string; tabId: string }) {
  useCanvasStore.getState().closeTab(tab.panelId, tab.tabId);
}

async function mountRead(read: ReadOwner) {
  const before = rows().length;
  const hook = renderHook(() => useFileContent(read.sourcePath, read), { wrapper: StrictMode });
  await waitFor(() => expect(hook.result.current.loading).toBe(false));
  expect(hook.result.current.format).toBe('ab1');
  expect(hook.result.current.sequence?.sequence.toUpperCase()).toBe('ACGTAC');
  expect(hook.result.current.sequence?.quality).toEqual([40, 40, 40, 40, 40, 40]);
  expect(() => validateTraceQuality(hook.result.current.sequence?.quality, 6)).not.toThrow();
  const parsed = rows()
    .slice(before)
    .filter((row) => row.sanger_stage === 'parsed');
  expect(parsed).toHaveLength(1);
  const accepted = parsed[0];
  if (!accepted) throw new Error('ACCEPTED_SANGER_LIFETIME_READ_REQUIRED');
  expect(accepted.sanger_classification).toBe('decoded_ab1');
  expect(accepted.operation_id).toMatch(uuid);
  expect(accepted.sanger_read_revision_id).toMatch(uuid);
  expect(accepted.operation_id).not.toBe(accepted.sanger_read_revision_id);
  for (const key of ['sanger_started_at_ms', 'sanger_parse_started_at_ms', 'occurred_at_ms']) {
    expect(typeof accepted[key]).toBe('number');
    expect(Number.isFinite(accepted[key])).toBe(true);
  }
  return { hook, accepted };
}

async function expectReadOrigin(read: ReadOwner, origin: 'initial_read' | 'reopen') {
  const mounted = await mountRead(read);
  try {
    expect(mounted.accepted.sanger_origin).toBe(origin);
  } finally {
    mounted.hook.unmount();
  }
}

function syntheticAb1(qualityCount = 6): Uint8Array {
  const shorts = (values: number[]) => {
    const result = new Uint8Array(values.length * 2);
    const view = new DataView(result.buffer);
    values.forEach((value, index) => view.setInt16(index * 2, value, false));
    return result;
  };
  const characters = (text: string) =>
    Uint8Array.from(text, (character) => character.charCodeAt(0));
  const entries = [
    { tag: 'PBAS', number: 2, size: 1, data: characters('ACGTAC') },
    { tag: 'PCON', number: 2, size: 1, data: new Uint8Array(qualityCount).fill(40) },
    { tag: 'PLOC', number: 2, size: 2, data: shorts([1, 3, 5, 7, 9, 11]) },
    { tag: 'FWO_', number: 1, size: 1, data: characters('ACGT') },
    ...[9, 10, 11, 12].map((number) => ({
      tag: 'DATA',
      number,
      size: 2,
      data: shorts(Array.from({ length: 16 }, (_, index) => (index % 4 === number % 4 ? 30 : 0))),
    })),
  ];
  const directoryOffset = 128;
  let dataOffset = directoryOffset + entries.length * 28;
  const bytes = new Uint8Array(
    dataOffset +
      entries.reduce((count, entry) => count + (entry.data.length > 4 ? entry.data.length : 0), 0)
  );
  const view = new DataView(bytes.buffer);
  view.setUint32(0, 0x41424946, false);
  view.setInt16(4, 101, false);
  view.setInt32(18, entries.length, false);
  view.setInt32(26, directoryOffset, false);
  entries.forEach((entry, index) => {
    const offset = directoryOffset + index * 28;
    bytes.set(characters(entry.tag), offset);
    view.setInt32(offset + 4, entry.number, false);
    view.setInt16(offset + 8, entry.size === 2 ? 4 : 2, false);
    view.setInt16(offset + 10, entry.size, false);
    view.setInt32(offset + 12, entry.data.length / entry.size, false);
    view.setInt32(offset + 16, entry.data.length, false);
    if (entry.data.length <= 4) bytes.set(entry.data, offset + 20);
    else {
      view.setInt32(offset + 20, dataOffset, false);
      bytes.set(entry.data, dataOffset);
      dataOffset += entry.data.length;
    }
  });
  return bytes;
}

beforeEach(() => {
  previousFolders = useWorkspaceStore.getState().folders;
  useWorkspaceStore.setState({ folders: [] });
  useCanvasStore.getState().reset();
  resetWorkspaceSyncRendererGenerationsForTest();
  catalog.clear();
  returnedBytes.length = 0;
  io.track.mockReset().mockReturnValue(false);
  io.catalogEntity.mockReset().mockImplementation(async (path) => {
    const id = catalog.get(path);
    if (!id) throw new Error('OWNED_SANGER_CATALOG_ENTRY_REQUIRED');
    return { id };
  });
  io.readFile.mockReset().mockImplementation(async (path) => {
    expect(catalog.has(path)).toBe(true);
    const bytes = Uint8Array.from(fixture);
    returnedBytes.push(bytes);
    return bytes;
  });
});

afterEach(() => {
  cleanup();
  useCanvasStore.getState().reset();
  useWorkspaceStore.setState({ folders: previousFolders });
  resetWorkspaceSyncRendererGenerationsForTest();
  for (const bytes of returnedBytes) expect(bytes).toEqual(fixture);
  const serialized = JSON.stringify(rows());
  for (const value of [
    '/owned-sanger-lifetime/',
    'owned-sanger-lifetime-',
    'ACGTAC',
    '[40,40,40,40,40,40]',
  ])
    expect(serialized).not.toContain(value);
  const allowed = new Set([
    'feature_area',
    'operation_id',
    'sanger_read_revision_id',
    'sanger_stage',
    'sanger_origin',
    'sanger_classification',
    'sanger_reason',
    'sanger_started_at_ms',
    'sanger_parse_started_at_ms',
    'occurred_at_ms',
  ]);
  for (const row of rows()) expect(Object.keys(row).every((key) => allowed.has(key))).toBe(true);
});

describe('Sanger semantic open lifetime safety', () => {
  it('keeps concurrent views and a moved tab live until the last actual close', async () => {
    const read = owner(0);
    const firstTab = await openRead(read);
    const first = await mountRead(read);
    expect(first.accepted.sanger_origin).toBe('initial_read');
    const secondPanel = useCanvasStore.getState().splitPanel(firstTab.panelId, 'vertical');
    const duplicate = presentDocument(
      {
        type: 'sequence',
        entityId: read.documentKey,
        sequenceDocument: { kind: 'catalog-sequence', entityId: read.documentKey },
        label: 'Second Sanger view',
        loadStatus: 'loaded',
      },
      { kind: 'panel', panelId: secondPanel }
    );
    expect(duplicate).toMatchObject({ status: 'presented', disposition: 'created' });
    if (duplicate.status !== 'presented') throw new Error('SECOND_SANGER_VIEW_REQUIRED');
    const second = await mountRead(read);
    expect(second.accepted.sanger_origin).toBe('initial_read');
    useCanvasStore.getState().moveTab(firstTab.panelId, secondPanel, firstTab.tabId);
    expect(useCanvasStore.getState().panels[secondPanel].tabs.map((tab) => tab.id)).toEqual([
      duplicate.tabId,
      firstTab.tabId,
    ]);
    closeRead({ panelId: secondPanel, tabId: firstTab.tabId });
    first.hook.unmount();
    await expectReadOrigin(read, 'initial_read');
    const beforeReuse = rows();
    const reused = await openRead(read);
    expect(reused).toMatchObject({ disposition: 'reused', tabId: duplicate.tabId });
    expect(rows()).toEqual(beforeReuse);
    closeRead(duplicate);
    second.hook.unmount();
    expect(useCanvasStore.getState().findTab('sequence', read.documentKey)).toBeNull();
    const reopened = await openRead(read);
    expect(reopened.disposition).toBe('created');
    await expectReadOrigin(read, 'reopen');
  });

  it('does not lend a reopened origin to a mismatched source or a surviving retarget', async () => {
    const original = owner(0);
    const replacement = owner(1);
    const first = await openRead(original);
    await expectReadOrigin(original, 'initial_read');
    closeRead(first);
    const reopened = await openRead(original);
    await expectReadOrigin(original, 'reopen');
    await expectReadOrigin({ ...original, sourcePath: replacement.sourcePath }, 'initial_read');
    await expectReadOrigin(original, 'reopen');
    useCanvasStore.getState().retargetTab(reopened.panelId, reopened.tabId, {
      type: 'sequence',
      sequenceDocument: { kind: 'catalog-sequence', entityId: replacement.documentKey },
    });
    expect(useCanvasStore.getState().findTab('sequence', original.documentKey)).toBeNull();
    expect(useCanvasStore.getState().findTab('sequence', replacement.documentKey)?.tabId).toBe(
      reopened.tabId
    );
    await expectReadOrigin(replacement, 'initial_read');
    const recreated = await openRead(original);
    expect(recreated.disposition).toBe('created');
    await expectReadOrigin(original, 'initial_read');
  });

  it('preserves reopen-last-closed semantics and clears prior history on a real canvas reset', async () => {
    const read = owner(0);
    const first = await openRead(read);
    await expectReadOrigin(read, 'initial_read');
    closeRead(first);
    expect(useCanvasStore.getState().recentlyClosed).toHaveLength(1);
    useCanvasStore.getState().reopenLastClosedTab();
    const restored = useCanvasStore.getState().findTab('sequence', read.documentKey);
    expect(restored).not.toBeNull();
    expect(restored?.tabId).not.toBe(first.tabId);
    expect(useCanvasStore.getState().recentlyClosed).toHaveLength(0);
    await expectReadOrigin(read, 'reopen');
    useCanvasStore.getState().reset();
    expect(useCanvasStore.getState().recentlyClosed).toHaveLength(0);
    expect(useCanvasStore.getState().findTab('sequence', read.documentKey)).toBeNull();
    const afterReset = await openRead(read);
    expect(afterReset.disposition).toBe('created');
    await expectReadOrigin(read, 'initial_read');
  });

  it('retains only the newest 128 actually closed document origins', async () => {
    for (let index = 0; index < 129; index += 1) {
      const tab = await openRead(owner(index));
      expect(tab.disposition).toBe('created');
      closeRead(tab);
    }
    const evicted = owner(0);
    expect((await openRead(evicted)).disposition).toBe('created');
    await expectReadOrigin(evicted, 'initial_read');
    const retained = owner(128);
    expect((await openRead(retained)).disposition).toBe('created');
    await expectReadOrigin(retained, 'reopen');
  });
});
