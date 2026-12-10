// @electron-lane linux
import {
  test as base,
  expect,
  _electron,
  type ElectronApplication,
  type Page,
} from '@playwright/test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { DEFAULT_EDITOR_CONFIG } from '../../packages/core/workspace-editor/src/types';
import { SEQUENCE_VERTEX_FLOATS } from '../../packages/core/workspace-editor/src/rendering/webgl-vertex-layout';
import { assertCanvasHasContent } from '../helpers/canvas-pixel-assertions';
import { openEditableSequenceFixture } from './fixtures/editable-sequence';
import { wrapNucleotidePoint } from '../helpers/wrap-viewer';
import {
  cleanupWebGLElectron,
  createWebGLElectronEnv,
  createWebGLUserData,
  ELECTRON_MAIN,
  prepareWebGLPage,
} from './fixtures/webgl-electron';

const test = base.extend<{ electronApp: ElectronApplication; page: Page }>({
  // eslint-disable-next-line no-empty-pattern
  electronApp: async ({}, use, testInfo) => {
    const userData = createWebGLUserData(
      `electron-userdata-cursor-boundaries-${process.pid}-${testInfo.workerIndex}`,
      { sidecarMode: 'isolated' }
    );
    let app: ElectronApplication | null = null;
    try {
      app = await _electron.launch({
        args: [
          ELECTRON_MAIN,
          '--e2e',
          `--user-data-dir=${userData}`,
          ...(process.env.CI ? ['--no-sandbox'] : []),
        ],
        env: createWebGLElectronEnv(),
        timeout: 30_000,
      });
      await use(app);
    } finally {
      await cleanupWebGLElectron(app, userData);
    }
  },
  page: async ({ electronApp }, use) => {
    const page = await electronApp.firstWindow();
    await prepareWebGLPage(page);
    await use(page);
  },
});

type CursorStroke = {
  canvas: string;
  x: number;
  width: number;
  alpha: number;
  dash: number[];
};
type DrawnRow = {
  startPos: number;
  endPos: number;
  sequenceLength: number;
  viewportYStart: number;
};
type CursorTestWindow = Window & {
  __forceMainThreadCanvas?: boolean;
  __canvasDrawnRowDiagnostics?: boolean;
  __canvasLastDrawnRows?: { source: string; rows: DrawnRow[] };
  __cursorBoundaryStrokes: CursorStroke[];
  __cursorBoundaryUploads: { canvas: string; strideBytes: number; vertices: number[] }[];
  __cursorBoundaryEvents: {
    type: string;
    x: number;
    y: number;
    target?: string;
    trusted: boolean;
  }[];
  __test?: {
    getLoadedSequences: () => { activeDocumentId: string | null };
    workspaceSelection?: Record<string, { selection: { kind: string; position?: number } }>;
  };
};

async function recordCursorStrokes(page: Page): Promise<void> {
  await page.evaluate((vertexFloats) => {
    const w = window as CursorTestWindow;
    w.__forceMainThreadCanvas = true;
    w.__canvasDrawnRowDiagnostics = true;
    w.__cursorBoundaryStrokes = [];
    w.__cursorBoundaryUploads = [];
    w.__cursorBoundaryEvents = [];
    for (const type of ['mousemove', 'mousedown'] as const) {
      document.addEventListener(
        type,
        (event) => {
          w.__cursorBoundaryEvents.push({
            type,
            x: event.clientX,
            y: event.clientY,
            target: (event.target as HTMLElement | null)?.dataset.testid,
            trusted: event.isTrusted,
          });
          w.__cursorBoundaryEvents = w.__cursorBoundaryEvents.slice(-20);
        },
        true
      );
    }
    const proto = WebGL2RenderingContext.prototype;
    const bufferSubData = proto.bufferSubData;
    const bufferData = proto.bufferData;
    const recordUpload = (gl: WebGL2RenderingContext, target: number, input: unknown) => {
      const canvas = gl.canvas as HTMLCanvasElement;
      if (
        target === gl.ARRAY_BUFFER &&
        input instanceof Float32Array &&
        canvas.dataset.testid?.startsWith('sequence-canvas-')
      ) {
        const dpr = window.devicePixelRatio || 1;
        w.__cursorBoundaryUploads.push({
          canvas: canvas.dataset.testid!,
          strideBytes: gl.getVertexAttrib(0, gl.VERTEX_ATTRIB_ARRAY_STRIDE) as number,
          vertices: Array.from(input.subarray(0, 6 * vertexFloats * 16)),
        });
        w.__cursorBoundaryUploads = w.__cursorBoundaryUploads.slice(-20);
        const rectangles: Array<{
          x: number;
          y: number;
          height: number;
          width: number;
          alpha: number;
        }> = [];
        for (let i = 0; i + 6 * vertexFloats <= input.length; i += 3 * vertexFloats) {
          const vertices = Array.from({ length: 6 }, (_, j) => ({
            x: input[i + j * vertexFloats] / dpr,
            y: input[i + j * vertexFloats + 1] / dpr,
            alpha: input[i + j * vertexFloats + 7],
          }));
          const xs = [...new Set(vertices.map((v) => v.x))],
            ys = [...new Set(vertices.map((v) => v.y))];
          if (
            xs.length !== 2 ||
            ys.length !== 2 ||
            vertices.some((v) => Math.abs(v.alpha - vertices[0].alpha) > 0.001)
          )
            continue;
          const width = Math.abs(xs[1] - xs[0]),
            height = Math.abs(ys[1] - ys[0]),
            alpha = vertices[0].alpha;
          if (height < 4 || !(Math.abs(width - 1.5) < 0.01 || Math.abs(width - 2) < 0.01)) continue;
          rectangles.push({ x: (xs[0] + xs[1]) / 2, y: Math.min(...ys), height, width, alpha });
        }
        for (const rect of rectangles) {
          if (Math.abs(rect.width - 1.5) < 0.01 && Math.abs(rect.alpha - 0.55) < 0.001) {
            const next = rectangles.find(
              (r) => Math.abs(r.x - rect.x) < 0.01 && Math.abs(r.y - rect.y - 9) < 0.01
            );
            if (Math.abs(rect.height - 5) < 0.01 && next)
              w.__cursorBoundaryStrokes.push({
                canvas: canvas.dataset.testid!,
                x: rect.x,
                width: 1.5,
                alpha: 0.55,
                dash: [5, 4],
              });
          } else if (Math.abs(rect.width - 2) < 0.01 && rect.height >= 10) {
            w.__cursorBoundaryStrokes.push({
              canvas: canvas.dataset.testid!,
              x: rect.x,
              width: 2,
              alpha: rect.alpha,
              dash: [],
            });
          }
        }
        w.__cursorBoundaryStrokes = w.__cursorBoundaryStrokes.slice(-200);
      }
    };
    proto.bufferSubData = function (...args: Parameters<typeof bufferSubData>) {
      recordUpload(this, args[0], args[2]);
      return bufferSubData.apply(this, args);
    };
    proto.bufferData = function (...args: Parameters<typeof bufferData>) {
      recordUpload(this, args[0], args[1]);
      return bufferData.apply(this, args);
    };
  }, SEQUENCE_VERTEX_FLOATS);
}

test('WebGL hover and clicked cursors choose the nearer nucleotide boundary', async ({
  page,
}, testInfo) => {
  const rendererErrors: string[] = [];
  page.on('pageerror', (error) => rendererErrors.push(error.message));
  mkdirSync(join(homedir(), '.waypoint-test'), { recursive: true });
  const fixtureDir = mkdtempSync(join(homedir(), '.waypoint-test', 'e2e3036-cursor-'));
  const fixture = join(fixtureDir, 'cursor-boundaries.fna');
  writeFileSync(fixture, '>cursor-boundaries\n' + 'ACGT'.repeat(60) + '\n');
  try {
    await recordCursorStrokes(page);
    await openEditableSequenceFixture(page, fixture);
    const documentId = await page.evaluate(() => {
      return (window as CursorTestWindow).__test?.getLoadedSequences().activeDocumentId;
    });
    if (!documentId) throw new Error('Native editable fixture did not resolve a sequence document');
    expect(documentId).toBeTruthy();
    await expect(page.getByTestId('sequence-wrap-mode')).toBeVisible();
    const canvas = page.getByTestId('sequence-canvas-interactive');
    await expect(canvas).toBeVisible();
    await expect(page.getByTestId('toolbar-zoom-display')).toHaveText('100%');
    await page.waitForFunction(() => {
      const drawn = (window as CursorTestWindow).__canvasLastDrawnRows;
      return drawn?.source === 'main' && drawn.rows.some((row) => row.endPos === 240);
    });
    const box = await canvas.boundingBox();
    if (!box) throw new Error('Canvas has no visible bounds');
    const rows = await page.evaluate(
      () =>
        (window as CursorTestWindow).__canvasLastDrawnRows?.rows.filter(
          (row) => row.viewportYStart >= 0
        ) ?? []
    );
    const firstRow = rows.find((row) => row.startPos === 0);
    const lastRow = rows.find((row) => row.endPos === 240);
    if (!firstRow || !lastRow) throw new Error('Fixture rows were not drawn');
    const { marginLeft, charWidth } = DEFAULT_EDITOR_CONFIG;
    const cases = [
      { row: firstRow, column: 20.25, boundary: 20 },
      { row: firstRow, column: 20.75, boundary: 21 },
      { row: lastRow, column: lastRow.sequenceLength - 0.25, boundary: lastRow.sequenceLength },
    ];
    const receipt: unknown[] = [];
    for (const { row, column, boundary } of cases) {
      const expectedX = marginLeft + boundary * charWidth;
      const pointerX = box.x + marginLeft + column * charWidth;
      const nucleotide = await wrapNucleotidePoint(page, row.startPos + Math.floor(column) + 1);
      const pointerY = box.y + nucleotide.y;
      await page.evaluate(() => {
        (window as CursorTestWindow).__cursorBoundaryStrokes = [];
      });
      await page.mouse.move(pointerX, pointerY);
      const pointer = await page.evaluate(
        ({ x, y }) => {
          const w = window as CursorTestWindow & {
            __sequenceViewerDiagnostics?: { hitTargetAt: (x: number, y: number) => unknown };
          };
          return {
            x,
            y,
            target: (document.elementFromPoint(x, y) as HTMLElement | null)?.dataset.testid,
            hit: w.__sequenceViewerDiagnostics?.hitTargetAt(x, y),
          };
        },
        { x: pointerX, y: pointerY }
      );
      const hover = () =>
        page.evaluate(() =>
          (window as CursorTestWindow).__cursorBoundaryStrokes.find(
            (s) => s.canvas === 'sequence-canvas-interactive' && s.dash.length > 0
          )
        );
      await expect
        .poll(hover)
        .toMatchObject({ x: expectedX, width: 1.5, alpha: 0.55, dash: [5, 4] });
      const hoverStroke = await hover();
      await page.evaluate(() => {
        (window as CursorTestWindow).__cursorBoundaryStrokes = [];
      });
      await page.mouse.click(pointerX, pointerY);
      const selection = () =>
        page.evaluate(
          (id) => (window as CursorTestWindow).__test?.workspaceSelection?.[id]?.selection,
          documentId
        );
      await expect
        .poll(selection)
        .toMatchObject({ kind: 'cursor', position: row.startPos + boundary });
      const placed = () =>
        page.evaluate(() =>
          (window as CursorTestWindow).__cursorBoundaryStrokes.find(
            (s) => s.canvas === 'sequence-canvas-main' && s.width === 2
          )
        );
      await expect.poll(placed).toMatchObject({ x: expectedX, width: 2, dash: [] });
      receipt.push({
        column,
        boundary,
        pointer,
        hover: hoverStroke,
        selection: await selection(),
        placed: await placed(),
      });
    }
    await assertCanvasHasContent(page, 'sequence-scroll-container', {
      canvasSelector: '[data-testid="sequence-canvas-main"]',
    });
    await expect(page.getByText(/Error invoking remote method/)).toHaveCount(0);
    expect(rendererErrors).toEqual([]);
    writeFileSync(
      testInfo.outputPath('cursor-state.json'),
      JSON.stringify(
        {
          receipt,
          rendererErrors,
          uploads: await page.evaluate(() => (window as CursorTestWindow).__cursorBoundaryUploads),
        },
        null,
        2
      )
    );
  } finally {
    const observation = await page
      .evaluate(() => {
        const w = window as CursorTestWindow;
        return {
          uploads: w.__cursorBoundaryUploads,
          events: w.__cursorBoundaryEvents,
          strokes: w.__cursorBoundaryStrokes,
          rows: w.__canvasLastDrawnRows,
          loaded: w.__test?.getLoadedSequences(),
          selection: w.__test?.workspaceSelection,
        };
      })
      .catch((error: Error) => ({ error: error.message }));
    writeFileSync(
      testInfo.outputPath('cursor-observation.json'),
      JSON.stringify(observation, null, 2)
    );
    rmSync(fixtureDir, { recursive: true, force: true });
  }
});
