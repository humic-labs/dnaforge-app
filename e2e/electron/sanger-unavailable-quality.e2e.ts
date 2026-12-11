// @electron-lane macos-gpu
import { properties, sangerRows, closedWire } from './helpers/sanger-workflow-events';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { collectPageErrors, fileTreeItemByName } from './electron-fixtures';
import { parseAb1 } from '@waypoint/sequence-utils';
import { createTestWorkspace, type TestWorkspace } from './fixtures/git-workspace';
import {
  test as base,
  expect,
  workflowConsent,
  nativeWorkflowPrivacy,
} from './helpers/native-workflow-telemetry';
import { registerNativeWorkflowPrivacyValues } from './helpers/native-workflow-privacy-lifecycle';
import { pngAttachment } from '../helpers/test-attachments';

const READ_NAME = 'SANGER_C1_WIRE_CANARY.ab1';
const CALLED_BASES = 'ACGTAC';

const EXPECTED_TRACE = {
  channels: {
    A: [0, 30, 0, 0, 0, 30, 0, 0, 0, 30, 0, 0, 0, 30, 0, 0],
    C: [0, 0, 30, 0, 0, 0, 30, 0, 0, 0, 30, 0, 0, 0, 30, 0],
    G: [0, 0, 0, 30, 0, 0, 0, 30, 0, 0, 0, 30, 0, 0, 0, 30],
    T: [30, 0, 0, 0, 30, 0, 0, 0, 30, 0, 0, 0, 30, 0, 0, 0],
  },
  peakPositions: [1, 3, 5, 7, 9, 11],
  baseOrder: 'ACGT',
  maxValue: 30,
};

function syntheticAb1WithoutQuality(): Uint8Array {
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

const test = base.extend<{ workspace: TestWorkspace }>({
  workspace: async ({ workflowCollector }, use) => {
    const workspace = createTestWorkspace({ name: 'sanger-c1-unavailable-quality' });
    try {
      const readPath = join(workspace.dir, READ_NAME);
      const input = syntheticAb1WithoutQuality();
      const view = new DataView(input.buffer, input.byteOffset, input.byteLength);
      const directoryOffset = view.getInt32(26, false);
      const directoryCount = view.getInt32(18, false);
      expect(input.byteLength).toBe(470);
      expect(directoryOffset).toBe(128);
      expect(directoryCount).toBe(7);
      const records = Array.from({ length: directoryCount }, (_, index) => {
        const entry = directoryOffset + index * 28;
        const tag = String.fromCharCode(...input.subarray(entry, entry + 4));
        return `${tag}${view.getInt32(entry + 4, false)}`;
      });
      expect(records).toEqual(['PBAS2', 'PLOC2', 'FWO_1', 'DATA9', 'DATA10', 'DATA11', 'DATA12']);
      const parsed = parseAb1(Buffer.from(input), READ_NAME);
      expect(parsed.sequence).toBe(CALLED_BASES);
      expect(parsed.length).toBe(6);
      expect(parsed.quality).toBeUndefined();
      expect(parsed.metadata?.trace).toEqual(EXPECTED_TRACE);
      writeFileSync(readPath, input);
      workspace.git(`add -- "${READ_NAME}"`);
      workspace.git(
        `commit --only -m "Add synthetic Sanger input without quality records" -- "${READ_NAME}"`
      );
      registerNativeWorkflowPrivacyValues(workflowCollector, [
        workspace.dir,
        readPath,
        READ_NAME,
        CALLED_BASES,
      ]);
      await use(workspace);
    } finally {
      workspace.cleanup();
    }
  },
});

test('a genuine AB1 without quality records preserves unavailable quality while native channels and called bases paint', async ({
  page,
  workspace,
  workflowCollector,
}, info) => {
  const readPath = join(workspace.dir, READ_NAME);
  const input = syntheticAb1WithoutQuality();
  const referenceBefore = readFileSync(workspace.gbFile);
  const errors = collectPageErrors(page);
  registerNativeWorkflowPrivacyValues(workflowCollector, [workspace.gbFile]);
  await workflowConsent(page);
  expect(readFileSync(readPath)).toEqual(Buffer.from(input));
  const sourceHead = workspace.git('rev-parse HEAD');
  const sourceBlob = workspace.git(`rev-parse "HEAD:${READ_NAME}"`);
  const cursor = workflowCollector.cursor();
  await page.evaluate(() => {
    (window as unknown as { __webglExposeForTests?: boolean }).__webglExposeForTests = true;
  });
  await fileTreeItemByName(page, READ_NAME).dblclick();
  const viewer = page.getByTestId('shared-sequence-read-viewer');
  const failure = page.getByTestId('shared-sequence-read-error');
  await expect(viewer).toBeVisible();
  await expect(failure).toHaveCount(0);
  await expect(viewer.getByTestId('indexed-genome-webgl-map').locator('canvas')).toBeVisible();
  const loaded = page.getByTestId('sequence-loaded');
  await expect(loaded).toHaveCount(1);
  const documentId = await loaded.getAttribute('data-document-id');
  const active = page.locator('[role="tab"][data-tab-id][aria-selected="true"]');
  await expect(active).toHaveCount(1);
  const tabId = await active.getAttribute('data-tab-id');
  if (!documentId || !tabId) throw new Error('SANGER_UNAVAILABLE_QUALITY_VISIBLE_OWNER_REQUIRED');
  const owner = await page.evaluate(
    async ({ documentId, tabId, readPath }) => {
      const bridge = window.__test;
      if (!bridge?.resolveSequenceDocumentIdForSource)
        throw new Error('SANGER_UNAVAILABLE_QUALITY_EXISTING_CATALOG_OBSERVATION_REQUIRED');
      const state = bridge.getSequenceStore();
      const sequence = state.sequences[documentId];
      if (!sequence) throw new Error('SANGER_UNAVAILABLE_QUALITY_CURRENT_SEQUENCE_REQUIRED');
      const tabs = bridge.getCanvasState().panels.flatMap((panel) => panel.tabs);
      return {
        documentId,
        tabId,
        sourceDocumentId: await bridge.resolveSequenceDocumentIdForSource(readPath),
        currentTabOwners: tabs.filter((tab) => tab.id === tabId).map((tab) => tab.entityId),
        sequenceId: sequence.id,
        calledBases: sequence.sequence,
        qualityUnavailable: sequence.quality === undefined,
        quality: sequence.quality ? Array.from(sequence.quality) : null,
        trace: sequence.metadata?.trace ?? null,
        calledBaseCount: sequence.length,
        qualityCount: sequence.quality?.length ?? null,
        version: state.getVersion(documentId),
        savedVersion: state.savedVersions[documentId],
        dirty: state.isDirty(documentId),
      };
    },
    { documentId, tabId, readPath }
  );
  expect(owner.sourceDocumentId).toBe(documentId);
  expect(owner.currentTabOwners).toEqual([documentId]);
  expect(owner.calledBases).toBe(CALLED_BASES);
  expect(owner.calledBaseCount).toBe(6);
  expect(owner.qualityUnavailable).toBe(true);
  expect(owner.qualityCount).toBeNull();
  expect(owner.quality).toBeNull();
  expect(owner.trace).toEqual(EXPECTED_TRACE);
  expect(owner.dirty).toBe(false);
  expect(Number.isInteger(owner.version)).toBe(true);
  expect(owner.version).toBeGreaterThan(0);
  expect(owner.version).toBe(owner.savedVersion);
  const laneId = `sanger-direct-${owner.sequenceId}`;
  await expect(viewer).toHaveAttribute('data-read-lane-ids', laneId);
  const readPaint = () =>
    page.evaluate((id) => {
      const registry: unknown = Reflect.get(window, '__webglRendererByProduct');
      if (!registry || typeof registry !== 'object') return null;
      const renderer: unknown = Reflect.get(registry, 'indexed');
      if (!renderer || typeof renderer !== 'object') return null;
      const inspect: unknown = Reflect.get(renderer, 'getTrackDiagnostics');
      if (typeof inspect !== 'function') return null;
      const diagnostics: unknown = Reflect.apply(inspect, renderer, [id]);
      if (!diagnostics || typeof diagnostics !== 'object') return null;
      const kind: unknown = Reflect.get(diagnostics, 'kind');
      const paintCount: unknown = Reflect.get(diagnostics, 'paintCount');
      const channelStrokes: unknown = Reflect.get(diagnostics, 'channelStrokes');
      const qualityBars: unknown = Reflect.get(diagnostics, 'qualityBars');
      const baseGlyphs: unknown = Reflect.get(diagnostics, 'baseGlyphs');
      if (
        typeof kind !== 'string' ||
        typeof paintCount !== 'number' ||
        typeof channelStrokes !== 'number' ||
        typeof qualityBars !== 'number' ||
        typeof baseGlyphs !== 'number'
      )
        return null;
      return { kind, paintCount, channelStrokes, qualityBars, baseGlyphs };
    }, laneId);
  await expect
    .poll(async () => {
      const current = await readPaint();
      return Boolean(
        current &&
        current.kind === 'sanger' &&
        current.channelStrokes === 4 &&
        current.paintCount > 0 &&
        current.qualityBars === 0 &&
        current.baseGlyphs === 6
      );
    })
    .toBe(true);
  const painted = await readPaint();
  expect(painted).toMatchObject({ kind: 'sanger', channelStrokes: 4, qualityBars: 0 });
  expect(painted?.paintCount).toBeGreaterThan(0);
  expect(painted?.baseGlyphs).toBe(6);
  await expect(failure).toHaveCount(0);
  const presented = await workflowCollector.waitForAcceptedEvent(
    (event) =>
      event.event === 'sanger_read_stage' &&
      event.properties?.sanger_stage === 'first_viewport_presented',
    { after: cursor, timeoutMs: 15_000 }
  );
  expect(properties(presented)).toMatchObject({
    sanger_trace_available: true,
    sanger_quality_available: false,
    sanger_trace_visible: true,
    sanger_quality_visible: false,
    sanger_bases_visible: true,
  });
  await workflowCollector.waitForTrafficQuiet({ quietMs: 1_000, timeoutMs: 15_000 });
  const observedSangerRows = sangerRows(workflowCollector, cursor);
  expect(observedSangerRows.length).toBeGreaterThan(0);
  for (const row of observedSangerRows) closedWire(row);
  expect(readFileSync(readPath)).toEqual(Buffer.from(input));
  expect(readFileSync(workspace.gbFile)).toEqual(referenceBefore);
  expect(workspace.git('rev-parse HEAD')).toBe(sourceHead);
  expect(workspace.git(`rev-parse "HEAD:${READ_NAME}"`)).toBe(sourceBlob);
  expect(errors).toEqual([]);
  await info.attach(
    'sanger-c1-unavailable-quality-native-paint',
    pngAttachment(await page.screenshot())
  );
  await info.attach('sanger-c1-unavailable-quality-owner', {
    body: Buffer.from(JSON.stringify({ owner, painted, sourceHead, sourceBlob })),
    contentType: 'application/json',
  });
  await nativeWorkflowPrivacy(workflowCollector, [
    workspace.dir,
    readPath,
    READ_NAME,
    CALLED_BASES,
    workspace.gbFile,
  ]);
});
