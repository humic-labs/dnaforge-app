// @electron-lane macos-gpu
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseAb1 } from '@waypoint/sequence-utils';
import sharp from 'sharp';
import { captureWithoutRepaint } from './helpers/capture-without-repaint';
import { fileTreeItemByName } from './electron-fixtures';
import { createTestWorkspace, type TestWorkspace } from './fixtures/git-workspace';
import {
  test as base,
  expect,
  workflowConsent,
  nativeWorkflowPrivacy,
} from './helpers/native-workflow-telemetry';
import { registerNativeWorkflowPrivacyValues } from './helpers/native-workflow-privacy-lifecycle';
import { projectRelativePath, settledProjectHead } from './helpers/settled-project-head';

const READ_NAME = 'SANGER_C1_BAR_CANARY.ab1';
const CALLED_BASES = 'ACGTAC';
const QUALITIES = [10, 19, 20, 40, 60, 255];
const EXPECTED_BARS = [
  { column: 0, quality: 10, height: 5.5, top: 24.5, color: 'amber' },
  { column: 1, quality: 19, height: 10.45, top: 19.55, color: 'amber' },
  { column: 2, quality: 20, height: 11, top: 19, color: 'green' },
  { column: 3, quality: 40, height: 22, top: 8, color: 'green' },
  { column: 4, quality: 60, height: 24, top: 6, color: 'green' },
  { column: 5, quality: 255, height: 24, top: 6, color: 'green' },
] satisfies Array<{
  column: number;
  quality: number;
  height: number;
  top: number;
  color: 'amber' | 'green';
}>;
const PALETTES = {
  light: { background: [248, 250, 252], amber: [247, 227, 192], green: [195, 237, 213] },
  dark: { background: [23, 33, 47], amber: [79, 64, 38], green: [26, 74, 59] },
};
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

function syntheticAb1(): Uint8Array {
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
    { tag: 'PCON', number: 2, size: 1, data: Uint8Array.of(10, 19, 20, 40, 60, 255) },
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

type PreparedWorkspace = TestWorkspace & {
  readonly preparedHead: string;
  readonly preparedSourceBlob: string;
  readonly preparedInput: Buffer;
};

const test = base.extend<{ workspace: PreparedWorkspace }>({
  workspace: async ({ workflowCollector }, use) => {
    const workspace = createTestWorkspace({ name: 'sanger-c1-per-bar-quality' });
    try {
      const input = syntheticAb1();
      expect(input.byteLength, 'SANGER_BAR_PRECONDITION_ABIF_BYTES').toBe(504);
      const parsed = parseAb1(Buffer.from(input), READ_NAME);
      expect(parsed.sequence, 'SANGER_BAR_PRECONDITION_ABIF_SEQUENCE').toBe(CALLED_BASES);
      expect(parsed.quality, 'SANGER_BAR_PRECONDITION_ABIF_QUALITY').toEqual(QUALITIES);
      expect(parsed.metadata?.trace, 'SANGER_BAR_PRECONDITION_ABIF_TRACE').toEqual(EXPECTED_TRACE);
      writeFileSync(join(workspace.dir, READ_NAME), input);
      workspace.git(`add -- "${READ_NAME}"`);
      workspace.git(`commit --only -m "Add synthetic per-bar quality input" -- "${READ_NAME}"`);
      registerNativeWorkflowPrivacyValues(workflowCollector, [
        workspace.dir,
        workspace.gbFile,
        join(workspace.dir, READ_NAME),
        READ_NAME,
        CALLED_BASES,
      ]);
      const preparedWorkspace: PreparedWorkspace = {
        ...workspace,
        preparedHead: workspace.git('rev-parse HEAD'),
        preparedSourceBlob: workspace.git(`rev-parse "HEAD:${READ_NAME}"`),
        preparedInput: readFileSync(join(workspace.dir, READ_NAME)),
      };
      await use(preparedWorkspace);
    } finally {
      workspace.cleanup();
    }
  },
});
test.describe.configure({ timeout: 60_000 });

test('standalone Sanger low and high qualities paint frozen colors and bar heights', async ({
  electronApp,
  page,
  workspace,
  workflowCollector,
}, info) => {
  let failureClass: 'precondition' | 'product' = 'precondition';
  const readPath = join(workspace.dir, READ_NAME);
  const input = workspace.preparedInput;
  const reference = readFileSync(workspace.gbFile);
  const referencePath = projectRelativePath(workspace, workspace.gbFile);
  const sourceHead = await settledProjectHead(workspace, workspace.gbFile);
  expect(
    workspace.git(`merge-base "${workspace.preparedHead}" "${sourceHead}"`),
    'SANGER_BAR_PRECONDITION_PREPARED_ANCESTOR'
  ).toBe(workspace.preparedHead);
  const sourceBlob = workspace.preparedSourceBlob;
  expect(
    workspace.git(`rev-parse "HEAD:${READ_NAME}"`),
    'SANGER_BAR_PRECONDITION_SOURCE_BLOB'
  ).toBe(sourceBlob);
  const referenceBlob = workspace.git(`rev-parse "HEAD:${referencePath}"`);
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  const expectPreparedSourceUnchanged = () => {
    expect(workspace.git('rev-parse HEAD'), 'SANGER_BAR_RESULT_PRELAUNCH_HEAD').toBe(sourceHead);
    expect(
      workspace.git(`rev-parse "HEAD:${READ_NAME}"`),
      'SANGER_BAR_RESULT_PRELAUNCH_SOURCE_BLOB'
    ).toBe(sourceBlob);
    expect(
      workspace.git(`rev-parse "HEAD:${referencePath}"`),
      'SANGER_BAR_RESULT_PRELAUNCH_REFERENCE_BLOB'
    ).toBe(referenceBlob);
    expect(readFileSync(readPath), 'SANGER_BAR_RESULT_PRELAUNCH_SOURCE_BYTES').toEqual(input);
    expect(readFileSync(workspace.gbFile), 'SANGER_BAR_RESULT_PRELAUNCH_REFERENCE_BYTES').toEqual(
      reference
    );
  };
  try {
    await workflowConsent(page);
    await page.evaluate(() => {
      Reflect.set(window, '__webglExposeForTests', true);
    });
    failureClass = 'product';
    await fileTreeItemByName(page, READ_NAME).dblclick();
    failureClass = 'product';
    const viewer = page.getByTestId('shared-sequence-read-viewer');
    await expect(viewer, 'SANGER_BAR_RESULT_OPEN').toBeVisible();
    await expect(
      page.getByTestId('shared-sequence-read-error'),
      'SANGER_BAR_RESULT_REFUSAL'
    ).toHaveCount(0);
    const canvas = viewer.getByTestId('indexed-genome-webgl-map').locator('canvas');
    await expect(canvas, 'SANGER_BAR_RESULT_CANVAS').toBeVisible();
    const loaded = page.getByTestId('sequence-loaded');
    await expect(loaded).toHaveCount(1);
    const documentId = await loaded.getAttribute('data-document-id');
    const active = page.locator('[role="tab"][data-tab-id][aria-selected="true"]');
    await expect(active).toHaveCount(1);
    const tabId = await active.getAttribute('data-tab-id');
    if (!documentId || !tabId) throw new Error('SANGER_BAR_RESULT_VISIBLE_OWNER_REQUIRED');
    const owner = await page.evaluate(
      async ({ documentId, tabId, readPath }) => {
        const bridge = window.__test;
        if (!bridge?.resolveSequenceDocumentIdForSource)
          throw new Error('SANGER_BAR_PRECONDITION_OWNER_ADAPTER');
        const state = bridge.getSequenceStore();
        const sequence = state.sequences[documentId];
        if (!sequence) throw new Error('SANGER_BAR_RESULT_CURRENT_SEQUENCE');
        return {
          sourceDocumentId: await bridge.resolveSequenceDocumentIdForSource(readPath),
          currentTabOwners: bridge
            .getCanvasState()
            .panels.flatMap((panel) => panel.tabs)
            .filter((tab) => tab.id === tabId)
            .map((tab) => tab.entityId),
          sequenceId: sequence.id,
          calledBases: sequence.sequence,
          quality: sequence.quality ? Array.from(sequence.quality) : null,
          trace: sequence.metadata?.trace ?? null,
          length: sequence.length,
          version: state.getVersion(documentId),
          savedVersion: state.savedVersions[documentId],
          dirty: state.isDirty(documentId),
        };
      },
      { documentId, tabId, readPath }
    );
    expect(owner.sourceDocumentId, 'SANGER_BAR_RESULT_SOURCE_OWNER').toBe(documentId);
    expect(owner.currentTabOwners, 'SANGER_BAR_RESULT_TAB_OWNER').toEqual([documentId]);
    expect(owner.calledBases, 'SANGER_BAR_RESULT_SEQUENCE').toBe(CALLED_BASES);
    expect(owner.quality, 'SANGER_BAR_RESULT_QUALITY').toEqual(QUALITIES);
    expect(owner.trace, 'SANGER_BAR_RESULT_TRACE').toEqual(EXPECTED_TRACE);
    expect(owner.length).toBe(6);
    expect(owner.dirty).toBe(false);
    expect(Number.isInteger(owner.version)).toBe(true);
    expect(owner.version).toBeGreaterThan(0);
    expect(owner.version).toBe(owner.savedVersion);
    expectPreparedSourceUnchanged();
    const laneId = `sanger-direct-${owner.sequenceId}`;
    await expect(viewer, 'SANGER_BAR_RESULT_LANE_OWNER').toHaveAttribute(
      'data-read-lane-ids',
      laneId
    );
    failureClass = 'precondition';
    const application = page.locator('[data-workspace-session-runtime="electron"]');
    await expect(application).toHaveAttribute('data-workspace-session-phase', 'idle');
    await expect(application).toHaveAttribute('data-workspace-session-workspace-id', workspace.dir);
    const zoom = page.getByRole('slider', { name: 'Zoom', exact: true });
    await zoom.fill('100');
    await expect(zoom).toHaveValue('100');
    await expect
      .poll(
        () =>
          page.evaluate(() => {
            const registry: unknown = Reflect.get(window, '__webglRendererByProduct');
            if (!registry || typeof registry !== 'object') return false;
            const renderer: unknown = Reflect.get(registry, 'indexed');
            if (!renderer || typeof renderer !== 'object') return false;
            const inspect: unknown = Reflect.get(renderer, 'getRendererOperationSnapshot');
            if (typeof inspect !== 'function') return false;
            const frame: unknown = Reflect.apply(inspect, renderer, []);
            if (!frame || typeof frame !== 'object') return false;
            const complete: unknown = Reflect.get(frame, 'completedFrameEpoch');
            return (
              typeof complete === 'number' &&
              complete > 0 &&
              complete === Reflect.get(frame, 'presentedFrameEpoch')
            );
          }),
        { message: 'SANGER_BAR_PRECONDITION_PRESENTED_FRAME' }
      )
      .toBe(true);
    const readRaster = () =>
      canvas.evaluateHandle((element, id) => {
        if (!(element instanceof HTMLCanvasElement))
          throw new Error('SANGER_BAR_PRECONDITION_NATIVE_CANVAS');
        const object = (value: unknown, name: string) => {
          if (!value || typeof value !== 'object')
            throw new Error(`SANGER_BAR_PRECONDITION_OBJECT_${name}`);
          return value;
        };
        const number = (value: object, name: string) => {
          const result: unknown = Reflect.get(value, name);
          if (typeof result !== 'number' || !Number.isFinite(result))
            throw new Error(`SANGER_BAR_PRECONDITION_NUMBER_${name}`);
          return result;
        };
        const invoke = (value: object, name: string, args: unknown[]) => {
          const method: unknown = Reflect.get(value, name);
          if (typeof method !== 'function')
            throw new Error(`SANGER_BAR_PRECONDITION_METHOD_${name}`);
          return Reflect.apply(method, value, args);
        };
        const registry = object(Reflect.get(window, '__webglRendererByProduct'), 'registry');
        const renderer = object(Reflect.get(registry, 'indexed'), 'indexed');
        const frame = () => {
          const value = object(invoke(renderer, 'getRendererOperationSnapshot', []), 'frame');
          return {
            generation: number(value, 'rendererGeneration'),
            content: number(value, 'contentOperationEpoch'),
            completed: number(value, 'completedFrameEpoch'),
            presented: number(value, 'presentedFrameEpoch'),
            presentedContent: number(value, 'presentedContentOperationEpoch'),
          };
        };
        const before = frame();
        if (
          before.completed <= 0 ||
          before.completed !== before.presented ||
          before.content !== before.presentedContent
        )
          throw new Error('SANGER_BAR_PRECONDITION_FRAME_NOT_PRESENTED');
        const mapper = object(invoke(renderer, 'getCurrentPathMapper', []), 'mapper');
        const ppb = number(mapper, 'pixelsPerBp');
        const viewStart = number(mapper, 'viewStartBp');
        const viewEnd = number(mapper, 'viewEndBp');
        if (ppb < 7) throw new Error('SANGER_BAR_PRECONDITION_ZOOM');
        const laneSnapshot = object(invoke(renderer, 'getLaneScreenSnapshot', []), 'lanes');
        const bounds = object(Reflect.get(laneSnapshot, 'trackScreenBounds'), 'laneBounds');
        const lane = object(Reflect.get(bounds, id), 'currentLane');
        const laneTop = number(lane, 'topPx');
        const laneBottom = number(lane, 'bottomPx');
        const scroll = object(invoke(renderer, 'getPresentedTrackScrollReceipt', []), 'clip');
        const clipTop = number(scroll, 'contentClipTopPx');
        if (number(scroll, 'completedFrameEpoch') !== before.completed)
          throw new Error('SANGER_BAR_PRECONDITION_CLIP_FRAME');
        const rect = element.getBoundingClientRect();
        const width = element.clientWidth;
        const height = element.clientHeight;
        const backingWidth = element.width;
        const backingHeight = element.height;
        const scaleX = backingWidth / width;
        const scaleY = backingHeight / height;
        if (
          width <= 0 ||
          height <= 0 ||
          !Number.isFinite(scaleX) ||
          !Number.isFinite(scaleY) ||
          scaleX <= 0 ||
          scaleY <= 0 ||
          Math.abs(scaleX - scaleY) > 0.01 ||
          Math.abs(rect.width - width) > 0.01 ||
          Math.abs(rect.height - height) > 0.01
        )
          throw new Error('SANGER_BAR_PRECONDITION_CANVAS_TRANSFORM');
        if (
          laneTop + 2 <= Math.max(0, clipTop, laneTop) ||
          laneTop + 32 >= Math.min(height, laneBottom)
        )
          throw new Error('SANGER_BAR_PRECONDITION_FULL_SCAN_CLIP');
        const displayedScale = window.devicePixelRatio;
        const compositorGrid = {
          scale: displayedScale,
          width: innerWidth * displayedScale,
          height: innerHeight * displayedScale,
        };
        if (
          !Number.isFinite(displayedScale) ||
          displayedScale <= 0 ||
          !Number.isInteger(compositorGrid.width) ||
          !Number.isInteger(compositorGrid.height) ||
          compositorGrid.width <= 0 ||
          compositorGrid.height <= 0
        )
          throw new Error('SANGER_BAR_PRECONDITION_COMPOSITOR_GRID');
        const compositorScanTop = Math.floor((rect.top + laneTop + 2) * displayedScale);
        const compositorScanBottom = Math.ceil((rect.top + laneTop + 32) * displayedScale);
        const compositorRowYs = Array.from(
          { length: compositorScanBottom - compositorScanTop },
          (_, index) => compositorScanTop + index
        );
        const compositorBackgroundY = Math.floor((rect.top + laneTop + 31.5) * displayedScale);
        const scratch = document.createElement('canvas');
        scratch.width = element.width;
        scratch.height = element.height;
        const context = scratch.getContext('2d', { willReadFrequently: true });
        if (!context) throw new Error('SANGER_BAR_PRECONDITION_NATIVE_READBACK');
        context.drawImage(element, 0, 0);
        const scanTop = Math.floor((laneTop + 2) * scaleY);
        const scanBottom = Math.ceil((laneTop + 32) * scaleY);
        const columns = [0, 1, 2, 3, 4, 5].map((column) => {
          const baseX: unknown = invoke(mapper, 'bpLeftX', [column]);
          if (typeof baseX !== 'number' || !Number.isFinite(baseX))
            throw new Error('SANGER_BAR_PRECONDITION_COLUMN_COORDINATE');
          const left = baseX + 1;
          const barWidth = ppb - 2;
          if (
            left < 160 ||
            left + barWidth >= width - 2 ||
            column < viewStart ||
            column + 1 > viewEnd
          )
            throw new Error('SANGER_BAR_PRECONDITION_UNOCCLUDED_COLUMN');
          const sampleXs = [0.3, 0.5, 0.7].map((fraction) =>
            Math.floor((left + barWidth * fraction) * scaleX)
          );
          if (new Set(sampleXs).size !== 3)
            throw new Error('SANGER_BAR_PRECONDITION_DISTINCT_INTERIOR_COLUMNS');
          const displayedSamples = [0.3, 0.5, 0.7].map((fraction) => ({
            x: Math.floor((rect.left + left + barWidth * fraction) * displayedScale),
            rowYs: compositorRowYs,
            backgroundY: compositorBackgroundY,
          }));
          if (new Set(displayedSamples.map((sample) => sample.x)).size !== 3)
            throw new Error('SANGER_BAR_PRECONDITION_DISTINCT_DISPLAYED_COLUMNS');
          const hitTests = displayedSamples.flatMap((sample) =>
            [...new Set([...sample.rowYs, sample.backgroundY])].map((y) => {
              const clientX = (sample.x + 0.5) / displayedScale;
              const clientY = (y + 0.5) / displayedScale;
              if (
                sample.x < 0 ||
                sample.x >= compositorGrid.width ||
                y < 0 ||
                y >= compositorGrid.height ||
                clientX < 0 ||
                clientX >= innerWidth ||
                clientY < 0 ||
                clientY >= innerHeight
              )
                throw new Error('SANGER_BAR_PRECONDITION_VIEWPORT_CLIP');
              if (document.elementFromPoint(clientX, clientY) !== element)
                throw new Error('SANGER_BAR_RESULT_DOM_PRESENTATION_OCCLUDED');
              return {
                physicalX: sample.x,
                physicalY: y,
                clientX,
                clientY,
                canvasIsHitTarget: true,
              };
            })
          );
          return {
            column,
            left,
            width: barWidth,
            displayedSamples,
            hitTests,
            samples: sampleXs.map((x) => {
              const backgroundY = Math.floor((laneTop + 31.5) * scaleY);
              const bottom = Math.max(scanBottom, backgroundY + 1);
              const pixels = context.getImageData(x, scanTop, 1, bottom - scanTop).data;
              const rgbaAt = (y: number) => {
                const offset = (y - scanTop) * 4;
                return Array.from(pixels.subarray(offset, offset + 4));
              };
              return {
                x,
                background: rgbaAt(backgroundY),
                rows: Array.from({ length: scanBottom - scanTop }, (_, index) => ({
                  y: scanTop + index,
                  rgba: rgbaAt(scanTop + index),
                })),
              };
            }),
          };
        });
        const diagnostics = object(invoke(renderer, 'getTrackDiagnostics', [id]), 'diagnostics');
        const painted = {
          kind: Reflect.get(diagnostics, 'kind'),
          paintCount: number(diagnostics, 'paintCount'),
          channels: number(diagnostics, 'channelStrokes'),
          bars: number(diagnostics, 'qualityBars'),
          bases: number(diagnostics, 'baseGlyphs'),
          mutations: number(diagnostics, 'mutationColumns'),
          deletions: number(diagnostics, 'deletionColumns'),
        };
        const mapperAfter = object(invoke(renderer, 'getCurrentPathMapper', []), 'mapperAfter');
        const laneSnapshotAfter = object(
          invoke(renderer, 'getLaneScreenSnapshot', []),
          'lanesAfter'
        );
        const laneAfter = object(
          Reflect.get(
            object(Reflect.get(laneSnapshotAfter, 'trackScreenBounds'), 'boundsAfter'),
            id
          ),
          'laneAfter'
        );
        const clipAfter = object(
          invoke(renderer, 'getPresentedTrackScrollReceipt', []),
          'clipAfter'
        );
        if (
          number(mapperAfter, 'pixelsPerBp') !== ppb ||
          number(mapperAfter, 'viewStartBp') !== viewStart ||
          number(mapperAfter, 'viewEndBp') !== viewEnd ||
          number(laneAfter, 'topPx') !== laneTop ||
          number(laneAfter, 'bottomPx') !== laneBottom ||
          number(clipAfter, 'contentClipTopPx') !== clipTop ||
          number(clipAfter, 'completedFrameEpoch') !== before.completed
        )
          throw new Error('SANGER_BAR_PRECONDITION_GEOMETRY_CHANGED');
        const after = frame();
        const rectAfter = element.getBoundingClientRect();
        if (
          JSON.stringify(before) !== JSON.stringify(after) ||
          rect.x !== rectAfter.x ||
          rect.y !== rectAfter.y ||
          rect.width !== rectAfter.width ||
          rect.height !== rectAfter.height ||
          element.clientWidth !== width ||
          element.clientHeight !== height ||
          element.width !== backingWidth ||
          element.height !== backingHeight
        )
          throw new Error('SANGER_BAR_PRECONDITION_FRAME_CHANGED');
        return {
          before,
          after,
          ppb,
          viewStart,
          viewEnd,
          laneTop,
          laneBottom,
          clipTop,
          scaleX,
          scaleY,
          backingWidth,
          backingHeight,
          width,
          height,
          devicePixelRatio: window.devicePixelRatio,
          compositorGrid,
          canvasRect: { left: rect.left, top: rect.top, width: rect.width, height: rect.height },
          viewport: { width: innerWidth, height: innerHeight, scrollX, scrollY },
          columns,
          painted,
        };
      }, laneId);
    const windowHandle = await electronApp.browserWindow(page);
    await page.evaluate(() => document.fonts.ready.then(() => undefined));
    const { rawBefore, rawAfter, screenshot } = await captureWithoutRepaint(
      async () => {
        const before = await readRaster();
        const image = await windowHandle
          .evaluateHandle(async (window) => {
            const captured = await window.webContents.capturePage(undefined, { stayHidden: true });
            if (captured.isEmpty()) throw new Error('The native window capture was empty');
            return captured;
          })
          .catch((error: unknown) => {
            throw new Error('SANGER_BAR_PRECONDITION_COMPOSITED_SCREENSHOT_CAPTURE', {
              cause: error,
            });
          });
        const after = await readRaster();
        const [rawBefore, rawAfter] = await Promise.all([before.jsonValue(), after.jsonValue()]);
        const png = await image.evaluate(
          (captured, scaleFactor) => captured.toPNG({ scaleFactor }).toString('base64'),
          rawBefore.devicePixelRatio
        );
        const screenshot = Buffer.from(png, 'base64');
        await Promise.all([before.dispose(), after.dispose(), image.dispose()]);
        return { rawBefore, rawAfter, screenshot };
      },
      async (sample, attempt) => {
        await info.attach(`sanger-repaint-${attempt}.png`, {
          body: sample.screenshot,
          contentType: 'image/png',
        });
        await info.attach(`sanger-repaint-${attempt}.json`, {
          body: Buffer.from(JSON.stringify([sample.rawBefore.after, sample.rawAfter.before])),
          contentType: 'application/json',
        });
      }
    );
    await info.attach('sanger-c1-per-bar-native-paint', {
      body: screenshot,
      contentType: 'image/png',
    });
    const frameBinding = (value: typeof rawBefore) => ({
      before: value.before,
      after: value.after,
      ppb: value.ppb,
      viewStart: value.viewStart,
      viewEnd: value.viewEnd,
      laneTop: value.laneTop,
      laneBottom: value.laneBottom,
      clipTop: value.clipTop,
      scaleX: value.scaleX,
      scaleY: value.scaleY,
      backingWidth: value.backingWidth,
      backingHeight: value.backingHeight,
      width: value.width,
      height: value.height,
      devicePixelRatio: value.devicePixelRatio,
      compositorGrid: value.compositorGrid,
      canvasRect: value.canvasRect,
      viewport: value.viewport,
      columns: value.columns.map((column) => ({
        column: column.column,
        left: column.left,
        width: column.width,
        displayedSamples: column.displayedSamples,
        hitTests: column.hitTests,
        sampleXs: column.samples.map((sample) => sample.x),
      })),
    });
    expect(frameBinding(rawAfter), 'SANGER_BAR_PRECONDITION_COMPOSITED_FRAME_BINDING').toEqual(
      frameBinding(rawBefore)
    );
    const composited = await sharp(screenshot)
      .ensureAlpha()
      .raw()
      .toBuffer({ resolveWithObject: true })
      .catch((error: unknown) => {
        throw new Error('SANGER_BAR_PRECONDITION_COMPOSITED_RGBA_DECODE', { cause: error });
      });
    if (
      composited.info.channels !== 4 ||
      composited.info.width !== rawBefore.compositorGrid.width ||
      composited.info.height !== rawBefore.compositorGrid.height
    )
      throw new Error('SANGER_BAR_PRECONDITION_COMPOSITOR_TRANSFORM');
    const shownScaleX = rawBefore.compositorGrid.scale;
    const shownScaleY = rawBefore.compositorGrid.scale;
    const rgbaAt = (x: number, y: number) => {
      if (
        !Number.isInteger(x) ||
        !Number.isInteger(y) ||
        x < 0 ||
        y < 0 ||
        x >= composited.info.width ||
        y >= composited.info.height
      )
        throw new Error('SANGER_BAR_PRECONDITION_COMPOSITOR_PIXEL_COORDINATE');
      const offset = (y * composited.info.width + x) * 4;
      return Array.from(composited.data.subarray(offset, offset + 4));
    };
    const screenLaneTop = rawBefore.canvasRect.top + rawBefore.laneTop;
    const raster = {
      ...rawBefore,
      coordinateSpace: 'composited-viewport-physical-pixels',
      canvasLaneTop: rawBefore.laneTop,
      laneTop: screenLaneTop,
      scaleX: shownScaleX,
      scaleY: shownScaleY,
      screenshotWidth: composited.info.width,
      screenshotHeight: composited.info.height,
      columns: rawBefore.columns.map((column) => ({
        column: column.column,
        left: column.left,
        width: column.width,
        hitTests: column.hitTests,
        samples: column.displayedSamples.map((sample) => ({
          x: sample.x,
          background: rgbaAt(sample.x, sample.backgroundY),
          rows: sample.rowYs.map((y) => ({ y, rgba: rgbaAt(sample.x, y) })),
        })),
      })),
    };
    await info.attach('sanger-c1-per-bar-raw-raster-diagnostic', {
      body: Buffer.from(
        JSON.stringify({ rawBefore, rawAfter, verdictPixels: 'composited screenshot only' })
      ),
      contentType: 'application/json',
    });
    await info.attach('sanger-c1-per-bar-composited-raster', {
      body: Buffer.from(
        JSON.stringify({
          raster,
          owner,
          preparedHead: workspace.preparedHead,
          sourceHead,
          sourceBlob,
          referenceBlob,
        })
      ),
      contentType: 'application/json',
    });
    expectPreparedSourceUnchanged();
    failureClass = 'product';
    expect(raster.painted, 'SANGER_BAR_RESULT_CURRENT_PAINT').toMatchObject({
      kind: 'sanger',
      channels: 4,
      bars: 6,
      bases: 6,
      mutations: 0,
      deletions: 0,
    });
    expect(raster.painted.paintCount).toBeGreaterThan(0);
    failureClass = 'product';
    const firstBackground = raster.columns[0]?.samples[0]?.background;
    const palette =
      firstBackground &&
      Object.values(PALETTES).find((candidate) =>
        candidate.background.every(
          (channel, index) => Math.abs(channel - (firstBackground[index] ?? -999)) <= 1
        )
      );
    if (!palette || firstBackground?.[3] !== 255)
      throw new Error('SANGER_BAR_RESULT_UNEXPECTED_FROZEN_BACKGROUND');
    const measured = [];
    for (const expected of EXPECTED_BARS) {
      const column = raster.columns.find((item) => item.column === expected.column);
      if (!column) throw new Error('SANGER_BAR_RESULT_COLUMN_ABSENT');
      for (const sample of column.samples) {
        failureClass = 'product';
        if (
          sample.background[3] !== 255 ||
          !palette.background.every(
            (channel, index) => Math.abs(channel - (sample.background[index] ?? -999)) <= 1
          )
        )
          throw new Error('SANGER_BAR_RESULT_UNEXPECTED_BACKGROUND_CHANGE');
        const interiorTop = Math.ceil((raster.laneTop + expected.top) * raster.scaleY) + 1;
        const interiorBottom = Math.floor((raster.laneTop + 30) * raster.scaleY) - 1;
        if (interiorBottom <= interiorTop)
          throw new Error('SANGER_BAR_PRECONDITION_INTERIOR_PIXEL_REQUIRED');
        failureClass = 'product';
        const color = palette[expected.color];
        const delta = color.map((channel, index) => channel - (palette.background[index] ?? 0));
        const denominator = delta.reduce((sum, value) => sum + value * value, 0);
        const rows = sample.rows.map((row) => {
          expect(row.rgba[3], 'SANGER_BAR_RESULT_OPAQUE_ALPHA').toBe(255);
          const fullColor = color.every(
            (channel, index) => Math.abs((row.rgba[index] ?? -999) - channel) <= 2
          );
          const backgroundColor = palette.background.every(
            (channel, index) => Math.abs((row.rgba[index] ?? -999) - channel) <= 1
          );
          const projection =
            delta.reduce(
              (sum, value, index) =>
                sum + value * ((row.rgba[index] ?? -999) - (palette.background[index] ?? 0)),
              0
            ) / denominator;
          const coverage = fullColor ? 1 : backgroundColor ? 0 : projection;
          expect(coverage, 'SANGER_BAR_RESULT_COLOR_RANGE').toBeGreaterThanOrEqual(-0.06);
          expect(coverage, 'SANGER_BAR_RESULT_COLOR_RANGE').toBeLessThanOrEqual(1.06);
          const top = (raster.laneTop + expected.top) * raster.scaleY;
          const bottom = (raster.laneTop + 30) * raster.scaleY;
          if (row.y >= Math.ceil(top) + 1 && row.y + 1 <= Math.floor(bottom) - 1) {
            for (let index = 0; index < 3; index += 1)
              expect(
                Math.abs((row.rgba[index] ?? -999) - (color[index] ?? 999)),
                'SANGER_BAR_RESULT_LITERAL_INTERIOR_COLOR'
              ).toBeLessThanOrEqual(2);
          }
          return { y: row.y, coverage: Math.min(1, Math.max(0, coverage)) };
        });
        const foreground = rows.filter((row) => row.coverage > 0.04);
        expect(foreground.length, 'SANGER_BAR_RESULT_VISIBLE_BAR').toBeGreaterThan(0);
        const first = foreground[0];
        const last = foreground[foreground.length - 1];
        if (!first || !last) throw new Error('SANGER_BAR_RESULT_MEASURED_EXTENT');
        expect(foreground.length, 'SANGER_BAR_RESULT_CONTIGUOUS_RECTANGLE').toBe(
          last.y - first.y + 1
        );
        expect(
          Math.abs(first.y - Math.floor((raster.laneTop + expected.top) * raster.scaleY)),
          'SANGER_BAR_RESULT_TOP'
        ).toBeLessThanOrEqual(1);
        expect(
          Math.abs(last.y + 1 - Math.ceil((raster.laneTop + 30) * raster.scaleY)),
          'SANGER_BAR_RESULT_BOTTOM'
        ).toBeLessThanOrEqual(1);
        const integratedHeight = rows.reduce((sum, row) => sum + row.coverage, 0);
        expect(
          Math.abs(integratedHeight - expected.height * raster.scaleY),
          'SANGER_BAR_RESULT_INTEGRATED_HEIGHT'
        ).toBeLessThanOrEqual(1);
        measured.push({
          column: expected.column,
          quality: expected.quality,
          x: sample.x,
          first: first.y,
          last: last.y,
          integratedHeight,
        });
      }
    }
    expect(readFileSync(readPath), 'SANGER_BAR_RESULT_SOURCE_BYTES').toEqual(input);
    expect(readFileSync(workspace.gbFile), 'SANGER_BAR_RESULT_REFERENCE_BYTES').toEqual(reference);
    expect(workspace.git('rev-parse HEAD'), 'SANGER_BAR_RESULT_H0_RETAINED').toBe(sourceHead);
    expect(workspace.git(`rev-parse "HEAD:${READ_NAME}"`), 'SANGER_BAR_RESULT_SOURCE_BLOB').toBe(
      sourceBlob
    );
    expect(
      workspace.git(`rev-parse "HEAD:${referencePath}"`),
      'SANGER_BAR_RESULT_REFERENCE_BLOB'
    ).toBe(referenceBlob);
    expect(errors, 'SANGER_BAR_RESULT_PAGE_ERRORS').toEqual([]);
    await info.attach('sanger-c1-per-bar-measured', {
      body: Buffer.from(JSON.stringify(measured)),
      contentType: 'application/json',
    });
    await nativeWorkflowPrivacy(workflowCollector, [
      workspace.dir,
      workspace.gbFile,
      readPath,
      READ_NAME,
      CALLED_BASES,
    ]);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    const classifiedFailure = message.includes('SANGER_BAR_PRECONDITION_')
      ? 'precondition'
      : message.includes('SANGER_BAR_RESULT_')
        ? 'product'
        : failureClass;
    await info.attach('sanger-c1-per-bar-failure-classification', {
      body: Buffer.from(
        JSON.stringify({
          failureClass: classifiedFailure,
          activeStage: failureClass,
          qualification: 'INCOMPLETE',
          error: message,
        })
      ),
      contentType: 'application/json',
    });
    throw error;
  }
});
