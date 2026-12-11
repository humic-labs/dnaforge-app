// @electron-lane macos-gpu
import { readFileSync } from 'node:fs';
import { saveReferenceTracksView } from './fixtures/saved-sequence-tracks';
import { expect, type Page } from '@playwright/test';
import {
  assertNativeWheelPackets,
  observeAnimationFrames,
  type AnimationFrameObservation,
  type NativeSequenceWheelMetadata,
} from '../helpers/sequence-wheel-submissions';
import { fileTreeItemByName, test } from './electron-fixtures';
import { frameBudget } from '../helpers/frame-budget';
import { resolveMigratedFixtureSequence } from './helpers/workspace-file-tree-readiness';
import { resolveAlignmentQueryPath } from '../../apps/desktop/src/features/alignment-manager/utils/alignment-query-path';
import {
  PAIRWISE_REFERENCE,
  PAIRWISE_SESSION,
  writePublicPairwiseRead,
} from './fixtures/public-pairwise-read';
import { PUBLIC_SANGER_TRACE, writePublicSangerTrace } from './fixtures/public-sanger-trace';
import {
  createNativeWheelInput,
  readNativeWheelDiagnostics,
  type NativeWheelPacket,
} from './fixtures/native-wheel-input';

const VIEWER = '[data-testid="shared-sequence-read-viewer"]';
const CANVAS = `${VIEWER} [data-testid="indexed-genome-webgl-map"] canvas`;

const sangerTest = test.extend({
  workspace: async ({ workspace }, use) => {
    await writePublicSangerTrace(workspace.dir);
    workspace.git(`add -- ${PUBLIC_SANGER_TRACE}`);
    workspace.git('commit -m "Add Sanger trace for native scrolling"');
    await use(workspace);
  },
});

const alignmentTest = test.extend({
  workspace: async ({ workspace }, use) => {
    await writePublicPairwiseRead(workspace.dir);
    workspace.git('add -- human-reference.gb mouse-reference.gb human-reference.gb.waypoint.json');
    workspace.git('commit -m "Add saved public pairwise alignment"');
    await use(workspace);
  },
});

const savedTracksTest = test.extend<{ savedTracksFile: string }>({
  savedTracksFile: async ({ page, workspace }, use) => {
    const saved = await saveReferenceTracksView(page, workspace.dir);
    try {
      await use(saved.fileName);
    } finally {
      expect(
        readFileSync(saved.path).equals(saved.bytes),
        'native navigation keeps the saved reference unchanged'
      ).toBe(true);
    }
  },
});

interface LanePaint {
  kind: 'sanger' | 'alignment' | null;
  paintCount?: number;
  channelStrokes?: number;
  curveSegments?: number;
  qualityBars?: number;
  baseGlyphs: number;
  visibleStart: number | null;
  visibleEnd: number | null;
  primary?: {
    visible: boolean;
    queryRow: { top: number; bottom: number } | null;
  };
}

interface ReadPath {
  viewStartBp: number;
  viewEndBp: number;
  pixelsPerBp: number;
  bpLeftX: (bp: number) => number;
}

interface ReadRenderer {
  getCurrentPathMapper: () => ReadPath | null;
  getTrackDiagnostics: (id: string) => LanePaint | null;
  getSequencePaintSnapshot: () => {
    kind: 'sequence' | 'alignment';
    visible: boolean;
    forwardGlyphs: number;
    secondaryGlyphs: number;
    visibleStart: number | null;
    visibleEnd: number | null;
    queryRow: { top: number; bottom: number } | null;
  } | null;
  getRendererDebugSnapshot: () => {
    laneContract: {
      chromosomeLength: number;
      trackScreenBounds: Record<string, { topPx: number; heightPx: number }>;
    };
  };
}

interface ReadPose {
  start: number;
  end: number;
  pixelsPerBp: number;
  anchorBp: number;
  lane: LanePaint;
}

interface ReadWheelLedger {
  start: ReadPose;
  end: ReadPose;
  frames: Array<ReadPose & { t: number; draws: number }>;
  inputs: Array<{
    t: number;
    deltaX: number;
    deltaY: number;
    trusted: boolean;
    metaKey: boolean;
    ctrlKey: boolean;
    clientX: number;
    clientY: number;
    nativeSequenceWheel: NativeSequenceWheelMetadata | null;
  }>;
  clicks: Array<{ t: number; expectedColumn: number; pose: ReadPose }>;
  observation?: AnimationFrameObservation<ReadMotionState>;
}

interface ReadMotionState {
  start: number;
  end: number;
  pixelsPerBp: number;
  submissions: number;
  inputs: number;
  clicks: number;
}

interface ReadRuntime {
  __webglExposeForTests?: boolean;
  __webglRendererByProduct?: Partial<Record<'sequence' | 'indexed', ReadRenderer>>;
  __readWheelLedger?: ReadWheelLedger;
  __readWheelPaint?: (laneId: string) => LanePaint | null;
  __stopReadWheelLedger?: () => ReadWheelLedger;
  __test?: { workspaceViewer?: { scrollToBp: (position: number) => void } };
  __storeRefs?: {
    verificationStore: {
      getState: () => {
        referenceSourcePaths: Record<string, string>;
        verificationState: Record<
          string,
          {
            sessions: Array<{
              id: string;
              tracks: Array<{
                queryPath: string;
                alignment: { alignedQuery: string; alignedReference: string };
              }>;
            }>;
          }
        >;
      };
    };
  };
}

async function readPose(page: Page, laneId: string): Promise<ReadPose> {
  return page.evaluate((laneId) => {
    const runtime = window as unknown as ReadRuntime;
    const renderer = runtime.__webglRendererByProduct?.indexed;
    const path = renderer?.getCurrentPathMapper();
    const lane = runtime.__readWheelPaint?.(laneId);
    if (!path || !lane) throw new Error('The indexed read renderer has not painted its document');
    return {
      start: path.viewStartBp,
      end: path.viewEndBp,
      pixelsPerBp: path.pixelsPerBp,
      anchorBp: 0,
      lane,
    };
  }, laneId);
}

async function startReadLedger(page: Page, laneId: string, anchorX: number): Promise<void> {
  await page.evaluate(
    ({ laneId, anchorX, canvasSelector }) => {
      const runtime = window as unknown as ReadRuntime;
      if (runtime.__stopReadWheelLedger) throw new Error('Read wheel ledger already active');
      const canvas = document.querySelector<HTMLCanvasElement>(canvasSelector);
      const renderer = runtime.__webglRendererByProduct?.indexed;
      if (!canvas || !renderer) throw new Error('Missing actual indexed read canvas');
      const gl = canvas.getContext('webgl2') ?? canvas.getContext('webgl');
      if (!gl) throw new Error('The read viewer has no WebGL context');
      const rect = canvas.getBoundingClientRect();
      const pose = (): ReadPose => {
        if (runtime.__webglRendererByProduct?.indexed !== renderer) {
          throw new Error('The read renderer changed during a native gesture');
        }
        const path = renderer.getCurrentPathMapper();
        const lane = runtime.__readWheelPaint?.(laneId);
        if (!path || !lane) throw new Error('The submitted read scene has no camera or read lane');
        return {
          start: path.viewStartBp,
          end: path.viewEndBp,
          pixelsPerBp: path.pixelsPerBp,
          anchorBp: (anchorX - rect.left - path.bpLeftX(0)) / path.pixelsPerBp,
          lane: { ...lane },
        };
      };
      const ledger: ReadWheelLedger = {
        start: pose(),
        end: pose(),
        frames: [],
        inputs: [],
        clicks: [],
      };
      runtime.__readWheelLedger = ledger;
      let active = true;
      let queued = false;
      let draws = 0;
      let lastDrawAt = 0;
      const restore: Array<() => void> = [];

      for (const name of [
        'drawArrays',
        'drawElements',
        'drawArraysInstanced',
        'drawElementsInstanced',
      ] as const) {
        const context = gl as unknown as Record<string, (...args: unknown[]) => unknown>;
        const original = context[name];
        if (typeof original !== 'function') continue;
        context[name] = function (...args: unknown[]) {
          const result = original.apply(this, args);
          draws += 1;
          lastDrawAt = performance.now();
          if (!queued) {
            queued = true;
            queueMicrotask(() => {
              queued = false;
              if (!active) return;
              ledger.frames.push({ t: lastDrawAt, draws, ...pose() });
              draws = 0;
            });
          }
          return result;
        };
        restore.push(() => {
          context[name] = original;
        });
      }
      const onWheel = (event: WheelEvent) => {
        if (event.target !== canvas) return;
        ledger.inputs.push({
          t: performance.now(),
          deltaX: event.deltaX,
          deltaY: event.deltaY,
          trusted: event.isTrusted,
          metaKey: event.metaKey,
          ctrlKey: event.ctrlKey,
          clientX: event.clientX,
          clientY: event.clientY,
          nativeSequenceWheel:
            (event as WheelEvent & { nativeSequenceWheel?: NativeSequenceWheelMetadata })
              .nativeSequenceWheel ?? null,
        });
      };
      const onPointerDown = (event: PointerEvent) => {
        if (event.target !== canvas) return;
        const path = renderer.getCurrentPathMapper();
        if (!path) throw new Error('No displayed read pose at pointer down');
        ledger.clicks.push({
          t: performance.now(),
          expectedColumn: Math.floor(
            (event.clientX - rect.left - path.bpLeftX(0)) / path.pixelsPerBp
          ),
          pose: pose(),
        });
      };
      window.addEventListener('wheel', onWheel, { capture: true, passive: true });
      window.addEventListener('pointerdown', onPointerDown, { capture: true, passive: true });
      runtime.__stopReadWheelLedger = () => {
        active = false;
        for (const cleanup of restore) cleanup();
        window.removeEventListener('wheel', onWheel, { capture: true });
        window.removeEventListener('pointerdown', onPointerDown, { capture: true });
        ledger.end = pose();
        delete runtime.__stopReadWheelLedger;
        delete runtime.__readWheelLedger;
        return ledger;
      };
    },
    { laneId, anchorX, canvasSelector: CANVAS }
  );
}

async function stopReadLedger(page: Page): Promise<ReadWheelLedger> {
  return page.evaluate(() => {
    const stop = (window as unknown as ReadRuntime).__stopReadWheelLedger;
    if (!stop) throw new Error('No read wheel ledger to stop');
    return stop();
  });
}

async function observeReadMotion(page: Page): Promise<AnimationFrameObservation<ReadMotionState>> {
  return observeAnimationFrames(
    page,
    await page.evaluateHandle(() => () => {
      const runtime = window as unknown as ReadRuntime;
      const ledger = runtime.__readWheelLedger;
      const path = runtime.__webglRendererByProduct?.indexed?.getCurrentPathMapper();
      if (!ledger || !path || !runtime.__stopReadWheelLedger)
        throw new Error('Read motion observation lost its active renderer or submission ledger');
      return {
        start: path.viewStartBp,
        end: path.viewEndBp,
        pixelsPerBp: path.pixelsPerBp,
        submissions: ledger.frames.length,
        inputs: ledger.inputs.length,
        clicks: ledger.clicks.length,
      };
    }),
    240
  );
}

function assertScientificFrames(trace: ReadWheelLedger, kind: 'sanger' | 'alignment'): void {
  expect(trace.frames.length, 'the native gesture must submit scientific content').toBeGreaterThan(
    0
  );
  for (const frame of trace.frames) {
    expect(frame.draws).toBeGreaterThan(0);
    expect(frame.lane.kind).toBe(kind);

    if (frame.pixelsPerBp >= 7) {
      expect(
        frame.lane.baseGlyphs,
        'the displayed read row must contain called/query bases at nucleotide zoom'
      ).toBeGreaterThan(0);
    }
    if (frame.lane.primary?.visible === false) {
      expect(frame.pixelsPerBp).toBeLessThan(7);
      continue;
    }
    expect(frame.lane.visibleStart).not.toBeNull();
    expect(frame.lane.visibleEnd).not.toBeNull();
    expect(frame.lane.visibleStart).toBeLessThanOrEqual(Math.floor(frame.start));
    expect(frame.lane.visibleEnd).toBeGreaterThanOrEqual(Math.ceil(frame.end));
    if (kind === 'sanger') {
      expect(frame.lane.channelStrokes).toBe(4);
      expect(frame.lane.curveSegments).toBeGreaterThan(50);
      if (frame.pixelsPerBp >= 7) expect(frame.lane.qualityBars).toBeGreaterThan(0);
    }
  }
}

function assertMotion(
  trace: ReadWheelLedger,
  field: 'start' | 'pixelsPerBp',
  precise: boolean
): void {
  const start = trace.start[field];
  const end = trace.end[field];
  const direction = Math.sign(end - start);
  expect(direction, `${field} must respond to the admitted wheel input`).not.toBe(0);
  const moved = trace.frames.filter((frame) => Math.abs(frame[field] - start) > 1e-7);
  expect(moved.length).toBeGreaterThan(0);
  const input = trace.inputs.find((entry) => entry.deltaY !== 0);
  if (!input) throw new Error('No admitted wheel input for the scientific submission');
  frameBudget(test.info()).atMost(
    'first moving scientific submission budget',
    moved[0].t - input.t,
    33.4
  );
  let previous = start;
  for (const frame of moved) {
    expect((frame[field] - previous) * direction).toBeGreaterThanOrEqual(-1e-7);
    expect((end - frame[field]) * direction).toBeGreaterThanOrEqual(-1e-7);
    previous = frame[field];
  }
  if (precise) {
    for (const frame of moved) expect(frame[field]).toBeCloseTo(end, 7);
  } else {
    const intermediate = moved.filter((frame) => Math.abs(frame[field] - end) > 1e-7);
    frameBudget(test.info()).atLeast(
      'distinct intermediate poses per wheel tick',
      new Set(intermediate.map((frame) => frame[field])).size,
      3
    );
  }
  if (!trace.observation) throw new Error('Missing read camera observation window');
  previous = start;
  for (const { state } of trace.observation.frames) {
    expect((state[field] - previous) * direction).toBeGreaterThanOrEqual(-1e-7);
    expect((end - state[field]) * direction).toBeGreaterThanOrEqual(-1e-7);
    if (precise && Math.abs(state[field] - start) > 1e-7)
      expect(state[field], 'no precision camera tail between submissions').toBeCloseTo(end, 7);
    previous = state[field];
  }
}

for (const document of ['standalone Sanger read', 'pairwise alignment document'] as const) {
  const readTest = document === 'standalone Sanger read' ? sangerTest : alignmentTest;
  readTest(
    `native Command and Control wheel zoom and scrolling preserve the ${document}`,
    async ({ page, electronApp, workspace }, info) => {
      test.skip(
        process.platform !== 'darwin',
        'AppKit acceptance requires macOS; a skip is unqualified'
      );
      const errors: string[] = [];
      page.on('pageerror', (error) => errors.push(error.message));
      page.on('console', (message) => {
        if (
          message.type() === 'error' &&
          /WebGL|Pixi|read scene|sequence.read|chromatogram/i.test(message.text())
        ) {
          errors.push(message.text());
        }
      });
      await page.evaluate(() => {
        (window as unknown as ReadRuntime).__webglExposeForTests = true;
      });
      const kind = document === 'standalone Sanger read' ? 'sanger' : 'alignment';
      await (await createNativeWheelInput(electronApp, info)).prepare({width:1024,height:677});
      await expect.poll(() => page.evaluate(() => [innerWidth, innerHeight])).toEqual([1024,677]);
      let alignedReference: string | undefined;
      if (kind === 'sanger') {
        await fileTreeItemByName(page, PUBLIC_SANGER_TRACE).dblclick();
      } else {
        await fileTreeItemByName(page, PAIRWISE_REFERENCE).dblclick();
        await expect(page.getByTestId('sequence-loaded')).toBeVisible();
        await page.getByTestId('toolbar-alignments').click();
        await expect(page.locator(VIEWER)).toBeVisible();
        const loaded = await page.evaluate((sessionId) => {
          const state = (
            window as unknown as ReadRuntime
          ).__storeRefs?.verificationStore.getState();
          if (!state) throw new Error('Missing saved alignment state');
          for (const [id, record] of Object.entries(state.verificationState)) {
            const session = record.sessions.find((entry) => entry.id === sessionId);
            if (session)
              return {
                referencePath: state.referenceSourcePaths[id],
                queryPath: session.tracks[0].queryPath,
                alignedLength: session.tracks[0].alignment.alignedQuery.length,
                alignedReference: session.tracks[0].alignment.alignedReference,
              };
          }
          throw new Error('The viewer has not opened the saved public pairwise alignment');
        }, PAIRWISE_SESSION);
        alignedReference = loaded.alignedReference;
        const paths = {
          alignedLength: loaded.alignedLength,
          referencePath: resolveMigratedFixtureSequence(workspace.dir, loaded.referencePath),
          queryPath: resolveMigratedFixtureSequence(
            workspace.dir,
            resolveAlignmentQueryPath(loaded.queryPath, loaded.referencePath)
          ),
        };
        const files = await page.evaluate(
          async (paths) => ({
            ...paths,
            reference: await window.electronAPI.fs.readTextFile(paths.referencePath),
            query: await window.electronAPI.fs.readTextFile(paths.queryPath),
          }),
          paths
        );
        expect(files.referencePath).not.toContain('/mock/');
        expect(files.queryPath).not.toContain('/mock/');
        expect(files.reference).toContain('LOCUS');
        expect(files.query).toContain('LOCUS');
        expect(files.alignedLength).toBeGreaterThan(2000);
      }
      const referenceIndexAtColumn = (column: number) => {
        if (alignedReference === undefined) return column;
        if (!alignedReference[column] || alignedReference[column] === '-') {
          throw new Error(`Expected a reference base at alignment column ${column}`);
        }
        return alignedReference.slice(0, column).replace(/-/g, '').length;
      };
      const viewer = page.locator(VIEWER);
      await expect(viewer).toBeVisible();
      const canvas = page.locator(CANVAS);
      await expect(canvas).toBeVisible();
      await info.attach('saved-alignment-compact-visible',{body: await page.screenshot(),contentType:'image/png'});
      console.log('Narrow saved alignment', JSON.stringify(await canvas.boundingBox()));
      const laneId = (await viewer.getAttribute('data-read-lane-ids'))?.split(',')[0] ?? '';
      expect(laneId).toMatch(kind === 'sanger' ? /^sanger-direct-/ : /^alignment-query-/);
      await page.evaluate(() => {
        const runtime = window as unknown as ReadRuntime;
        runtime.__readWheelPaint = (laneId) => {
          const renderer = runtime.__webglRendererByProduct?.indexed;
          const track = renderer?.getTrackDiagnostics(laneId);
          if (track) return track;
          if (!laneId.startsWith('alignment-query-')) return null;
          const primary = renderer?.getSequencePaintSnapshot();
          if (primary?.kind !== 'alignment') return null;
          return {
            kind: 'alignment',
            baseGlyphs: Math.min(primary.forwardGlyphs, primary.secondaryGlyphs),
            visibleStart: primary.visibleStart,
            visibleEnd: primary.visibleEnd,
            primary: { visible: primary.visible, queryRow: primary.queryRow },
          };
        };
      });
      await page.getByRole('slider', { name: 'Zoom', exact: true }).fill('100');
      try {
        await expect
          .poll(() =>
            page.evaluate((laneId) => {
              const runtime = window as unknown as ReadRuntime;
              const renderer = runtime.__webglRendererByProduct?.indexed;
              return runtime.__readWheelPaint?.(laneId)
                ? (renderer.getCurrentPathMapper()?.pixelsPerBp ?? 0)
                : 0;
            }, laneId)
          )
          .toBeGreaterThanOrEqual(7);
      } catch (error) {
        const diagnostic = await page
          .evaluate(
            ({ laneId, selector }) => {
              const runtime = window as unknown as ReadRuntime;
              const viewer = document.querySelector(selector);
              return {
                exposeForTests: runtime.__webglExposeForTests,
                laneId,
                viewerLaneIds: viewer?.getAttribute('data-read-lane-ids'),
                viewerStatus: Array.from(
                  viewer?.querySelectorAll('[role="alert"], [role="status"]') ?? []
                ).map((node) => node.textContent?.slice(0, 1000)),
                products: Object.entries(runtime.__webglRendererByProduct ?? {}).map(
                  ([product, renderer]) => {
                    const path = renderer?.getCurrentPathMapper?.();
                    return {
                      product,
                      hasLane: Boolean(renderer?.getTrackDiagnostics?.(laneId)),
                      primary: renderer?.getSequencePaintSnapshot?.(),
                      path: path
                        ? {
                            start: path.viewStartBp,
                            end: path.viewEndBp,
                            pixelsPerBp: path.pixelsPerBp,
                          }
                        : null,
                    };
                  }
                ),
              };
            },
            { laneId, selector: VIEWER }
          )
          .catch(() => ({ captureUnavailable: true }));
        await info
          .attach('read-renderer-state', {
            body: JSON.stringify(diagnostic),
            contentType: 'application/json',
          })
          .catch(() => undefined);
        throw error;
      }

      const maximumPixelsPerBp = (await readPose(page, laneId)).pixelsPerBp;
      const letterZoomPercent = Math.ceil((7 / maximumPixelsPerBp) * 100);
      await page.getByRole('slider', { name: 'Zoom', exact: true }).fill(String(letterZoomPercent));
      await expect.poll(async () => (await readPose(page, laneId)).pixelsPerBp).toBeLessThan(7.3);
      await page.evaluate(
        (referencePosition) => {
          const bridge = (window as unknown as ReadRuntime).__test?.workspaceViewer;
          if (!bridge) throw new Error('Missing product sequence navigation bridge');
          bridge.scrollToBp(referencePosition);
        },
        referenceIndexAtColumn(500) + 1
      );
      await expect
        .poll(async () => {
          const pose = await readPose(page, laneId);
          return pose.start < 500 && pose.end > 500 && pose.lane.baseGlyphs > 0;
        })
        .toBe(true);
      const box = await canvas.boundingBox();
      if (!box || box.width < 100 || box.height < 30) throw new Error('Missing real read viewport');

      const point = {
        x: Math.round(box.x + box.width * 0.4),
        y: Math.round(box.y + Math.min(40, box.height / 2)),
      };
      const native = await createNativeWheelInput(electronApp, info);
      await native.prepare();
      const nativeBefore = await readNativeWheelDiagnostics(electronApp);
      const capture = async (name: string, packet: NativeWheelPacket): Promise<ReadWheelLedger> => {
        await startReadLedger(page, laneId, point.x);
        let trace: ReadWheelLedger;
        let observation: ReadWheelLedger['observation'];
        try {
          await native(point, packet);
          if (packet.precise !== false) await native(point, { ...packet, deltaY: 0, phase: 8 });

          observation = await observeReadMotion(page);
        } finally {
          trace = await stopReadLedger(page);
          trace.observation = observation;
          await info.attach(name, { body: JSON.stringify(trace), contentType: 'application/json' });
        }
        assertNativeWheelPackets(
          trace.inputs,
          packet.precise === false ? [packet] : [packet, { ...packet, deltaY: 0, phase: 8 }]
        );
        if (!observation) throw new Error('Missing read camera observation window');
        expect(observation.frames.at(-1)?.state.submissions).toBeGreaterThan(0);
        expect(observation.frames.at(-1)?.state.inputs).toBe(trace.inputs.length);
        return trace;
      };
      for (const precise of [false, true]) {
        for (const modifier of ['command', 'control'] as const) {
          for (const deltaY of [1, -1]) {
            const trace = await capture(
              `${kind}-${precise ? 'precise' : 'coarse'}-${modifier}-${deltaY}`,
              {
                deltaY,
                phase: precise ? 1 : 0,
                precise,
                [modifier]: true,
              }
            );
            const inputs = trace.inputs.filter((input) => input.deltaY !== 0);
            expect(inputs, 'each native packet must reach this canvas exactly once').toHaveLength(
              1
            );
            expect(inputs[0].metaKey).toBe(modifier === 'command');
            expect(inputs[0].ctrlKey).toBe(modifier === 'control');
            expect(inputs[0].trusted).toBe(true);
            expect(inputs[0].clientX).toBe(point.x);
            const pixels = deltaY * (precise ? 1 : 40);
            expect(inputs[0].deltaY).toBe(pixels);
            const factor = Math.exp(
              Math.max(-Math.log(1.3), Math.min(Math.log(1.3), -pixels * 0.008))
            );
            expect(trace.end.pixelsPerBp).toBeCloseTo(trace.start.pixelsPerBp * factor, 7);
            assertMotion(trace, 'pixelsPerBp', precise);
            assertScientificFrames(trace, kind);
            for (const frame of trace.frames)
              expect(frame.anchorBp).toBeCloseTo(trace.start.anchorBp, 6);
          }
        }
      }

      let coarsePan: ReadWheelLedger | undefined;
      for (const precise of [false, true]) {
        const trace = await capture(
          `${kind}-${precise ? 'precise' : 'coarse'}-ordinary-scroll-after-zoom`,
          {
            deltaY: precise ? 4 : 1,
            phase: precise ? 1 : 0,
            precise,
          }
        );
        const inputs = trace.inputs.filter((input) => input.deltaY !== 0);
        expect(inputs).toHaveLength(1);
        expect(inputs[0]).toMatchObject({
          deltaY: precise ? 4 : 40,
          metaKey: false,
          ctrlKey: false,
        });
        expect(trace.end.start).toBeGreaterThan(trace.start.start);
        expect(trace.end.pixelsPerBp).toBeCloseTo(trace.start.pixelsPerBp, 7);
        assertMotion(trace, 'start', precise);
        assertScientificFrames(trace, kind);
        if (!precise) coarsePan = trace;
      }

      const click = await canvas.evaluate(
        (element, { laneId, x }) => {
          const runtime = window as unknown as ReadRuntime;
          const renderer = runtime.__webglRendererByProduct?.indexed;
          const primary = runtime.__readWheelPaint?.(laneId)?.primary;
          const row = primary?.queryRow
            ? {
                topPx: primary.queryRow.top,
                heightPx: primary.queryRow.bottom - primary.queryRow.top,
              }
            : renderer?.getRendererDebugSnapshot().laneContract.trackScreenBounds[laneId];
          if (!row) return null;
          const rect = element.getBoundingClientRect();
          const top = Math.max(rect.top, rect.top + row.topPx);
          const bottom = Math.min(rect.bottom, rect.top + row.topPx + row.heightPx);
          if (bottom - top < 2 || x <= rect.left || x >= rect.right) return null;
          return { x, y: (top + bottom) / 2, primary: Boolean(primary) };
        },
        { laneId, x: point.x }
      );
      if (!click || !coarsePan)
        throw new Error('Missing visible drawn read row or completed coarse pan');
      await startReadLedger(page, laneId, point.x);
      let selectionTrace: ReadWheelLedger;
      let selectionObservation: ReadWheelLedger['observation'];
      try {
        await native(point, { deltaY: 1, phase: 0, precise: false });
        await page.waitForFunction(
          () => {
            const ledger = (window as unknown as ReadRuntime).__readWheelLedger;
            return ledger?.frames.some((frame) => frame.start > ledger.start.start + 1e-7);
          },
          undefined,
          { polling: 'raf' }
        );
        if (click.primary) {
          await page.mouse.move(click.x, click.y);
          await page.mouse.down();
          try {
            const endX = await canvas.evaluate((element, x) => {
              const runtime = window as unknown as ReadRuntime;
              const hit = runtime.__readWheelLedger?.clicks.at(-1);
              const path = runtime.__webglRendererByProduct?.indexed?.getCurrentPathMapper();
              if (!hit || !path) throw new Error('Missing displayed pose at selection start');
              const rect = element.getBoundingClientRect();
              const column = (x - rect.left - path.bpLeftX(0)) / path.pixelsPerBp;
              if (Math.floor(column) !== hit.expectedColumn) {
                throw new Error('The displayed camera moved after pointer down');
              }
              const oppositeBoundary =
                Math.round(column) === hit.expectedColumn
                  ? hit.expectedColumn + 1
                  : hit.expectedColumn;
              return rect.left + path.bpLeftX(oppositeBoundary);
            }, click.x);
            await page.mouse.move(endX, click.y + 6, { steps: 2 });
          } finally {
            await page.mouse.up();
          }
        } else {
          await page.mouse.click(click.x, click.y);
        }
        selectionObservation = await observeReadMotion(page);
      } finally {
        selectionTrace = await stopReadLedger(page);
        selectionTrace.observation = selectionObservation;
        await info.attach(`${kind}-selection-during-native-motion`, {
          body: JSON.stringify(selectionTrace),
          contentType: 'application/json',
        });
      }
      assertNativeWheelPackets(selectionTrace.inputs, [{ deltaY: 1, phase: 0, precise: false }]);
      expect(selectionTrace.clicks).toHaveLength(1);
      const hit = selectionTrace.clicks[0];
      expect(hit.pose.start).toBeGreaterThan(selectionTrace.start.start);
      expect(hit.pose.start).toBeLessThan(
        selectionTrace.start.start + coarsePan.end.start - coarsePan.start.start - 1e-7
      );
      const expectedReferenceIndex = referenceIndexAtColumn(hit.expectedColumn);
      await expect(viewer).toHaveAttribute('data-selection-start', String(expectedReferenceIndex));
      await expect(viewer).toHaveAttribute('data-selection-end', String(expectedReferenceIndex));
      expect(selectionTrace.end.start).toBeCloseTo(hit.pose.start, 7);
      if (!selectionObservation) throw new Error('Missing read selection observation window');
      for (const frame of selectionObservation.frames) {
        expect(frame.state.clicks).toBe(1);
        expect(frame.state.start, 'selection cancels every remaining camera step').toBeCloseTo(
          hit.pose.start,
          7
        );
      }
      assertScientificFrames(selectionTrace, kind);
      const nativeAfter = await readNativeWheelDiagnostics(electronApp);
      await info.attach(`${kind}-native-input-diagnostics`, {
        body: JSON.stringify({ before: nativeBefore, after: nativeAfter }),
        contentType: 'application/json',
      });
      expect(
        nativeAfter.reduce((sum, row) => sum + row.mouseForwarded, 0) -
          nativeBefore.reduce((sum, row) => sum + row.mouseForwarded, 0)
      ).toBe(6);
      expect(errors).toEqual([]);
      await expect(page.getByTestId('shared-sequence-read-error')).toHaveCount(0);
    }
  );
}

interface LegacyPose {
  scrollLeft: number;
  clientWidth: number;
  columnCount: number;
  pxPerBase: number;
  hpad: number;
}

interface LegacyLedger {
  start: LegacyPose;
  end: LegacyPose;
  frames: Array<LegacyPose & { t: number; glyphs: number; anchorBp: number }>;
  inputs: ReadWheelLedger['inputs'];
  navigation?: {
    t: number;
    bp: number;
    before: LegacyPose;
    after: LegacyPose;
    paintCountBeforeNavigation: number;
  };
  observation?: AnimationFrameObservation<
    LegacyPose & { submissions: number; inputs: number; navigationStarted: boolean }
  >;
}

interface LegacyRuntime {
  __test?: {
    sequenceViewer1D?: {
      getScrollState: () => LegacyPose;
      scrollToBpImmediate: (bp: number) => void;
    };
  };
  __stopLegacyWheelLedger?: () => LegacyLedger;
  __legacyWheelLedger?: LegacyLedger;
}

async function startLegacyLedger(
  page: Page,
  anchorX: number,
  navigateAfterFirstPoseBp?: number
): Promise<void> {
  await page.evaluate(
    ({ anchorX, navigateAfterFirstPoseBp }) => {
      const runtime = window as unknown as LegacyRuntime;
      const viewer = document.querySelector<HTMLElement>(
        '[data-testid="sequence-viewer-container"] [data-testid="sequence-viewer-1d"]'
      );
      const canvas = viewer?.querySelector('canvas');
      const context = canvas?.getContext('2d');
      const bridge = runtime.__test?.sequenceViewer1D;
      if (!viewer || !canvas || !context || !bridge)
        throw new Error('Missing real assembly Tracks canvas');
      if (runtime.__stopLegacyWheelLedger) throw new Error('Legacy motion ledger already active');
      const rect = canvas.getBoundingClientRect();
      const pose = () => ({ ...bridge.getScrollState() });
      const ledger: LegacyLedger = { start: pose(), end: pose(), frames: [], inputs: [] };
      runtime.__legacyWheelLedger = ledger;
      let active = true;
      let queued = false;
      let glyphs = 0;
      let lastPaintAt = 0;
      const clearRect = context.clearRect;
      const fillText = context.fillText;
      context.clearRect = function (...args) {
        const result = clearRect.apply(this, args);
        glyphs = 0;
        if (!queued) {
          queued = true;
          queueMicrotask(() => {
            queued = false;
            if (!active) return;
            const state = pose();
            ledger.frames.push({
              ...state,
              t: lastPaintAt,
              glyphs,
              anchorBp: (state.scrollLeft + anchorX - rect.left - state.hpad) / state.pxPerBase,
            });
            if (
              navigateAfterFirstPoseBp !== undefined &&
              !ledger.navigation &&
              Math.abs(state.scrollLeft - ledger.start.scrollLeft) > 1e-7
            ) {
              ledger.navigation = {
                t: performance.now(),
                bp: navigateAfterFirstPoseBp,
                before: state,
                after: state,
                paintCountBeforeNavigation: ledger.frames.length,
              };
              bridge.scrollToBpImmediate(navigateAfterFirstPoseBp);
              ledger.navigation.after = pose();
            }
          });
        }
        return result;
      };
      context.fillText = function (...args: Parameters<CanvasRenderingContext2D['fillText']>) {
        const result = fillText.apply(this, args);
        if (/^[ACGTN]$/i.test(args[0])) glyphs += 1;
        lastPaintAt = performance.now();
        return result;
      };
      const onWheel = (event: WheelEvent) => {
        if (!(event.target instanceof Node) || !viewer.contains(event.target)) return;
        ledger.inputs.push({
          t: performance.now(),
          deltaX: event.deltaX,
          deltaY: event.deltaY,
          trusted: event.isTrusted,
          metaKey: event.metaKey,
          ctrlKey: event.ctrlKey,
          clientX: event.clientX,
          clientY: event.clientY,
          nativeSequenceWheel:
            (event as WheelEvent & { nativeSequenceWheel?: NativeSequenceWheelMetadata })
              .nativeSequenceWheel ?? null,
        });
      };
      window.addEventListener('wheel', onWheel, { capture: true, passive: true });
      runtime.__stopLegacyWheelLedger = () => {
        active = false;
        context.clearRect = clearRect;
        context.fillText = fillText;
        window.removeEventListener('wheel', onWheel, { capture: true });
        ledger.end = pose();
        delete runtime.__stopLegacyWheelLedger;
        delete runtime.__legacyWheelLedger;
        return ledger;
      };
    },
    { anchorX, navigateAfterFirstPoseBp }
  );
}

savedTracksTest(
  'native Command and Control wheel zoom and scrolling preserve assembly Tracks',
  async ({ page, electronApp, savedTracksFile }, info) => {
    test.skip(
      process.platform !== 'darwin',
      'AppKit acceptance requires macOS; a skip is unqualified'
    );
    const errors: string[] = [];
    page.on('pageerror', (error) => errors.push(error.message));
    await fileTreeItemByName(page, savedTracksFile).dblclick();
    const tracksMode = page.getByTestId('sequence-view-mode-tracks');
    const sequenceControl = page.getByTestId('sequence-renderer-visibility-sequence');
    await expect(sequenceControl).toBeVisible();
    if (!(await tracksMode.isVisible())) await sequenceControl.click();
    await page.getByTestId('sequence-view-mode-tracks').click();
    const viewer = page.getByTestId('sequence-viewer-container').getByTestId('sequence-viewer-1d');
    await expect(viewer).toBeVisible();
    await expect(viewer).toHaveAttribute('data-sequence-wheel-zoom-viewport', '');
    await expect(page.getByTestId('shared-sequence-read-viewer')).toHaveCount(0);
    await page.getByRole('slider', { name: 'Zoom', exact: true }).fill('100');
    await page.waitForFunction(() => {
      const bridge = (window as unknown as LegacyRuntime).__test?.sequenceViewer1D;
      return bridge && bridge.getScrollState().pxPerBase >= 7;
    });
    await page.evaluate(() => {
      const bridge = (window as unknown as LegacyRuntime).__test?.sequenceViewer1D;
      if (!bridge) throw new Error('Missing actual assembly Tracks navigation bridge');
      bridge.scrollToBpImmediate(501);
    });
    const pointer = viewer.getByTestId('sequence-viewer-1d-pointer');
    const box = await pointer.boundingBox();
    if (!box || box.width < 100 || box.height < 30)
      throw new Error('Missing assembly Tracks viewport');
    const point = { x: Math.round(box.x + box.width * 0.4), y: Math.round(box.y + box.height / 2) };
    const native = await createNativeWheelInput(electronApp, info);
    await native.prepare();
    const capture = async (
      label: string,
      packet: NativeWheelPacket,
      navigateAfterFirstPoseBp?: number
    ): Promise<LegacyLedger> => {
      await startLegacyLedger(page, point.x, navigateAfterFirstPoseBp);
      let ledger: LegacyLedger;
      let observation: LegacyLedger['observation'];
      try {
        await native(point, packet);
        if (packet.precise !== false) await native(point, { ...packet, deltaY: 0, phase: 8 });
        observation = await observeAnimationFrames(
          page,
          await page.evaluateHandle(() => () => {
            const runtime = window as unknown as LegacyRuntime;
            const ledger = runtime.__legacyWheelLedger;
            const bridge = runtime.__test?.sequenceViewer1D;
            if (!ledger || !bridge || !runtime.__stopLegacyWheelLedger)
              throw new Error('Tracks motion observation lost its active viewer or paint ledger');
            return {
              ...bridge.getScrollState(),
              submissions: ledger.frames.length,
              inputs: ledger.inputs.length,
              navigationStarted: ledger.navigation !== undefined,
            };
          }),
          240
        );
      } finally {
        ledger = await page.evaluate(() => {
          const stop = (window as unknown as LegacyRuntime).__stopLegacyWheelLedger;
          if (!stop) throw new Error('Missing assembly Tracks motion ledger');
          return stop();
        });
        ledger.observation = observation;
        await info.attach(label, { body: JSON.stringify(ledger), contentType: 'application/json' });
      }
      assertNativeWheelPackets(
        ledger.inputs,
        packet.precise === false ? [packet] : [packet, { ...packet, deltaY: 0, phase: 8 }]
      );
      if (!observation) throw new Error('Missing Tracks camera observation window');
      expect(observation.frames.at(-1)?.state.inputs).toBe(ledger.inputs.length);
      return ledger;
    };
    const assertPaint = (
      ledger: LegacyLedger,
      field: 'pxPerBase' | 'scrollLeft',
      precise: boolean
    ) => {
      const start = ledger.start[field];
      const end = ledger.end[field];
      const moved = ledger.frames.filter((frame) => Math.abs(frame[field] - start) > 1e-7);
      expect(
        moved.length,
        'the actual Tracks canvas must paint a new scientific pose'
      ).toBeGreaterThan(0);
      const input = ledger.inputs.find((event) => event.deltaY !== 0);
      if (!input) throw new Error('No native input reached assembly Tracks');
      frameBudget(test.info()).atMost(
        'wheel input to first Tracks frame',
        moved[0].t - input.t,
        33.4
      );
      for (const frame of ledger.frames)
        expect(frame.glyphs, 'painted nucleotide glyphs').toBeGreaterThan(0);
      if (precise) {
        for (const frame of moved) expect(frame[field]).toBeCloseTo(end, 7);
        if (!ledger.observation) throw new Error('Missing Tracks camera observation window');
        for (const { state } of ledger.observation.frames) {
          if (Math.abs(state[field] - start) > 1e-7)
            expect(state[field], 'no precision camera tail between paints').toBeCloseTo(end, 7);
        }
      } else {
        expect(
          new Set(
            moved
              .filter((frame) => Math.abs(frame[field] - end) > 1e-7)
              .map((frame) => frame[field])
          ).size
        ).toBeGreaterThanOrEqual(3);
      }
    };
    for (const precise of [false, true]) {
      for (const modifier of ['command', 'control'] as const) {
        for (const deltaY of [1, -1]) {
          const trace = await capture(
            `assembly-tracks-${precise ? 'precise' : 'coarse'}-${modifier}-${deltaY}`,
            {
              deltaY,
              phase: precise ? 1 : 0,
              precise,
              [modifier]: true,
            }
          );
          const inputs = trace.inputs.filter((event) => event.deltaY !== 0);
          expect(inputs).toHaveLength(1);
          expect(inputs[0]).toMatchObject({
            deltaY: precise ? deltaY : deltaY * 40,
            trusted: true,
            metaKey: modifier === 'command',
            ctrlKey: modifier === 'control',
            clientX: point.x,
          });
          const factor = precise ? 2 ** (-deltaY / 240) : deltaY > 0 ? 0.9 : 1.1;
          expect(trace.end.pxPerBase).toBeCloseTo(trace.start.pxPerBase * factor, 7);
          assertPaint(trace, 'pxPerBase', precise);
          const anchorBp =
            (trace.start.scrollLeft + point.x - box.x - trace.start.hpad) / trace.start.pxPerBase;
          for (const frame of trace.frames) expect(frame.anchorBp).toBeCloseTo(anchorBp, 6);
        }
      }
    }
    for (const precise of [false, true]) {
      const trace = await capture(
        `assembly-tracks-${precise ? 'precise' : 'coarse'}-ordinary-scroll-after-zoom`,
        {
          deltaY: precise ? 4 : 1,
          phase: precise ? 1 : 0,
          precise,
        }
      );
      const inputs = trace.inputs.filter((event) => event.deltaY !== 0);
      expect(inputs).toHaveLength(1);
      expect(inputs[0]).toMatchObject({ deltaY: precise ? 4 : 40, metaKey: false, ctrlKey: false });
      expect(trace.end.scrollLeft - trace.start.scrollLeft).toBeCloseTo(precise ? 4 : 40, 7);
      expect(trace.end.pxPerBase).toBeCloseTo(trace.start.pxPerBase, 7);
      assertPaint(trace, 'scrollLeft', precise);
    }
    const interrupted = await capture(
      'assembly-tracks-coarse-wheel-to-immediate-navigation',
      { deltaY: 1, phase: 0, precise: false },
      301
    );
    expect(interrupted.inputs.filter((event) => event.deltaY !== 0)).toEqual([
      expect.objectContaining({ deltaY: 40, metaKey: false, ctrlKey: false, trusted: true }),
    ]);
    const navigation = interrupted.navigation;
    if (!navigation) throw new Error('No immediate navigation interrupted the real Tracks paint');
    expect(navigation.before.scrollLeft - interrupted.start.scrollLeft).toBeGreaterThan(0);
    expect(navigation.before.scrollLeft - interrupted.start.scrollLeft).toBeLessThan(40);
    const target =
      navigation.after.hpad +
      (navigation.bp - 0.5) * navigation.after.pxPerBase -
      navigation.after.clientWidth / 2;
    expect(navigation.after.scrollLeft).toBeCloseTo(target, 7);
    expect(interrupted.end.scrollLeft).toBeCloseTo(target, 7);
    const navigationFrames = interrupted.frames.slice(navigation.paintCountBeforeNavigation);
    expect(navigationFrames.length).toBeGreaterThan(0);
    for (const frame of navigationFrames) {
      expect(frame.glyphs, 'navigation paints real nucleotide glyphs').toBeGreaterThan(0);
      expect(frame.scrollLeft, 'no remaining wheel distance after navigation').toBeCloseTo(
        target,
        7
      );
    }
    if (!interrupted.observation) throw new Error('Missing navigation observation window');
    expect(interrupted.observation.frames.some(({ state }) => state.navigationStarted)).toBe(true);
    for (const { state } of interrupted.observation.frames) {
      if (state.navigationStarted)
        expect(state.scrollLeft, 'no unpainted wheel tail after navigation').toBeCloseTo(target, 7);
    }
    expect(errors).toEqual([]);
  }
);
