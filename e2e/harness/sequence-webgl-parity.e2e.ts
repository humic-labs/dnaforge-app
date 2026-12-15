import { resolve } from 'node:path';
import { test, expect } from './harness-fixtures';
import { assertCanvasHasContent, sampleCanvasBand } from '../helpers/canvas-pixel-assertions';

const SOURCE = `/@fs${resolve(__dirname, '../../packages/core/workspace-editor/src')}`;

test('retained WebGL scene presents fractional horizontal motion in one row only @sequence-webgl', async ({
  harness,
  page,
}) => {
  await harness.open('puc19');
  const pixels = await page.evaluate(async (src) => {
    const { WebGLDrawingContext } = await import(`${src}/rendering/webgl-drawing-context.ts`);
    const canvas = document.createElement('canvas');
    canvas.width = 64;
    canvas.height = 32;
    const ctx = new WebGLDrawingContext(canvas, { alpha: false });
    ctx.beginFrame();
    ctx.fillStyle = '#000000';
    ctx.fillRect(0, 0, 64, 32);
    ctx.fillStyle = '#ff0000';
    ctx.fillRect(8, 4, 8, 8);
    ctx.fillStyle = '#0000ff';
    ctx.fillRect(8, 20, 8, 8);
    ctx.endFrame();
    const beforeCaptureError = ctx.gl.getError();
    ctx.capturePresentationScene();
    const capturedError = ctx.gl.getError();
    const presented = ctx.presentRows([{ top: 0, bottom: 16, dx: 10.5 }], 1);
    ctx.gl.finish();
    const presentedError = ctx.gl.getError();
    const sample = (x: number, y: number) => {
      const rgba = new Uint8Array(4);
      ctx.gl.readPixels(x, 31 - y, 1, 1, ctx.gl.RGBA, ctx.gl.UNSIGNED_BYTE, rgba);
      return Array.from(rgba);
    };
    const result = {
      capturedError,
      beforeCaptureError,
      presentedError,
      readError: 0,
      presented,
      movedTop: sample(20, 8),
      oldTop: sample(10, 8),
      fixedBottom: sample(10, 24),
      emptyBottom: sample(20, 24),
    };
    result.readError = ctx.gl.getError();
    ctx.dispose();
    return result;
  }, SOURCE);
  expect(pixels.beforeCaptureError, JSON.stringify(pixels)).toBe(0);
  expect(pixels.capturedError, JSON.stringify(pixels)).toBe(0);
  expect(pixels.presentedError).toBe(0);
  expect(pixels.readError).toBe(0);
  expect(pixels.presented).toBe(true);
  expect(pixels.movedTop[0]).toBeGreaterThan(220);
  expect(pixels.oldTop[0]).toBeLessThan(30);
  expect(pixels.fixedBottom[2]).toBeGreaterThan(220);
  expect(pixels.emptyBottom[2]).toBeLessThan(30);
});

test('translated rows show each annotation once and retain ink entering from both edges @sequence-webgl', async ({
  harness,
  page,
}) => {
  await harness.open('puc19');
  const pixels = await page.evaluate(async (src) => {
    const { WebGLDrawingContext } = await import(`${src}/rendering/webgl-drawing-context.ts`);
    const canvas = document.createElement('canvas');
    canvas.width = 96;
    canvas.height = 32;
    const ctx = new WebGLDrawingContext(canvas, { alpha: false });
    ctx.beginFrame();
    ctx.setPresentationShiftBounds([{ dx: 40 }, { dx: -40 }], 1);
    ctx.fillStyle = '#eeeeee';
    ctx.fillRect(0, 0, 96, 32);
    ctx.capturePresentationBackground();
    ctx.fillStyle = '#ff0000';
    ctx.fillRect(8, 6, 10, 8);
    ctx.fillRect(60, 6, 9, 8);
    ctx.fillStyle = '#0000ff';
    ctx.fillRect(72, 6, 10, 8);
    ctx.fillStyle = '#00ff00';
    ctx.fillRect(-20, 6, 10, 8);
    ctx.fillStyle = '#ff00ff';
    ctx.fillRect(110, 6, 10, 8);
    ctx.endFrame();
    ctx.capturePresentationScene();
    ctx.presentRows([{ top: 0, bottom: 20, dx: 40 }], 1);
    ctx.gl.finish();
    const sample = (x: number, y: number) => {
      const rgba = new Uint8Array(4);
      ctx.gl.readPixels(x, 31 - y, 1, 1, ctx.gl.RGBA, ctx.gl.UNSIGNED_BYTE, rgba);
      return Array.from(rgba);
    };
    const result = {
      oldAnnotationPosition: sample(12, 10),
      targetAnnotationPosition: sample(64, 10),
      movedAnnotation: sample(52, 10),
      enteringFromLeft: sample(24, 10),
      stationaryLowerRow: sample(12, 25),
      error: ctx.gl.getError(),
    };
    ctx.presentRows([{ top: 0, bottom: 20, dx: -40 }], 1);
    ctx.gl.finish();
    const reverse = {
      movedAnnotation: sample(24, 10),
      movedBlueAnnotation: sample(36, 10),
      enteringFromRight: sample(76, 10),
      oldRightPosition: sample(64, 10),
      error: ctx.gl.getError(),
    };
    const sceneWidths: number[] = [];
    for (const dx of [42, 44, 46]) {
      ctx.beginFrame();
      ctx.setPresentationShiftBounds([{ dx }, { dx: -40 }], 1);
      ctx.fillStyle = '#eeeeee';
      ctx.fillRect(0, 0, 96, 32);
      ctx.capturePresentationBackground();
      ctx.fillStyle = '#ff0000';
      ctx.fillRect(8, 6, 10, 8);
      ctx.endFrame();
      ctx.capturePresentationScene();
      ctx.presentRows([{ top: 0, bottom: 20, dx }], 1);
      sceneWidths.push(ctx.sceneStorageWidth);
    }
    const resizeError = ctx.gl.getError();
    ctx.dispose();
    return { ...result, reverse, sceneWidths, resizeError };
  }, SOURCE);
  expect(pixels.error).toBe(0);
  expect(pixels.oldAnnotationPosition[0]).toBeGreaterThan(220);
  expect(pixels.oldAnnotationPosition[1]).toBeGreaterThan(220);
  expect(pixels.targetAnnotationPosition[0]).toBeGreaterThan(220);
  expect(pixels.targetAnnotationPosition[1]).toBeGreaterThan(220);
  expect(pixels.movedAnnotation[0]).toBeGreaterThan(220);
  expect(pixels.movedAnnotation[1]).toBeLessThan(60);
  expect(pixels.movedAnnotation[2]).toBeLessThan(60);
  expect(pixels.enteringFromLeft[1]).toBeGreaterThan(220);
  expect(pixels.enteringFromLeft[0]).toBeLessThan(60);
  expect(pixels.stationaryLowerRow[0]).toBeGreaterThan(220);
  expect(pixels.stationaryLowerRow[1]).toBeGreaterThan(220);
  expect(pixels.reverse.error).toBe(0);
  expect(pixels.reverse.movedAnnotation[0]).toBeGreaterThan(220);
  expect(pixels.reverse.movedAnnotation[1]).toBeLessThan(60);
  expect(pixels.reverse.movedBlueAnnotation[2]).toBeGreaterThan(220);
  expect(pixels.reverse.movedBlueAnnotation[0]).toBeLessThan(60);
  expect(pixels.reverse.enteringFromRight[0]).toBeGreaterThan(220);
  expect(pixels.reverse.enteringFromRight[2]).toBeGreaterThan(220);
  expect(pixels.reverse.oldRightPosition[1]).toBeGreaterThan(220);
  expect(pixels.resizeError).toBe(0);
  expect(new Set(pixels.sceneWidths).size, 'small zoom packets must reuse one GPU texture').toBe(1);
});

test('annotation bodies, text and strokes keep their dimensions during track morphing @sequence-webgl', async ({
  harness,
  page,
}) => {
  await harness.open('puc19');
  const frames = await page.evaluate(async (src) => {
    const { WebGLDrawingContext } = await import(`${src}/rendering/webgl-drawing-context.ts`);
    const { withRowMorph } = await import(`${src}/predictive-wrap-layout.ts`);
    const frames = [];
    for (const dpr of [1, 2]) {
      const canvas = document.createElement('canvas');
      canvas.width = 240 * dpr;
      canvas.height = 160 * dpr;
      const encoder = new WebGLDrawingContext(canvas);
      const gl = encoder.gl;
      const upload = gl.bufferSubData.bind(gl);
      let vertices: number[][] = [];
      gl.bufferSubData = (...args: unknown[]) => {
        const data = args[2] as Float32Array;
        for (let i = 0; i < data.length; i += 8) vertices.push(Array.from(data.subarray(i, i + 8)));
        upload(...args);
      };
      for (const height of [66, 54, 44, 32, 22, 32, 44, 66, 84]) {
        await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
        vertices = [];
        encoder.beginFrame();
        encoder.scale(dpr, dpr);
        const row = {
          y: 0,
          trackMorph: { natural: [0, 66, 86], painted: [0, height, height + 20] },
        };
        withRowMorph(encoder, row, 0, () => {
          encoder.fillStyle = '#808080';
          encoder.fillRect(0, 0, 240, 86);
          encoder.fillStyle = '#ff0000';
          encoder.fillRect(10, 2, 40, 18);
          encoder.strokeStyle = '#0000ff';
          encoder.lineWidth = 1.5;
          encoder.beginPath();
          encoder.moveTo(60, 12);
          encoder.lineTo(100, 12);
          encoder.stroke();
          encoder.fillStyle = '#008000';
          encoder.font = '500 12px sans-serif';
          encoder.textBaseline = 'middle';
          encoder.fillText('MW', 12, 11);
          encoder.fillStyle = '#00ffff';
          encoder.fillRect(10, 68, 40, 14);
          encoder.fillStyle = '#ff00ff';
          encoder.fillRect(10, 46, 40, 18);
        });
        encoder.endFrame();
        const bounds = (color: number[]) => {
          const points = vertices.filter((v) =>
            color.every((c, i) => Math.abs(v[i + 4] - c) < 0.001)
          );
          return points.length
            ? {
                top: Math.min(...points.map((v) => v[1])) / dpr,
                bottom: Math.max(...points.map((v) => v[1])) / dpr,
              }
            : null;
        };
        frames.push({
          dpr,
          height,
          body: bounds([1, 0, 0]),
          stroke: bounds([0, 0, 1]),
          text: bounds([0, 128 / 255, 0]),
          dna: bounds([0, 1, 1]),
          incoming: bounds([1, 0, 1]),
          stripe: bounds([128 / 255, 128 / 255, 128 / 255]),
          error: gl.getError(),
        });
      }
      encoder.dispose();
    }
    return frames;
  }, SOURCE);
  for (const frame of frames) {
    const first = frames.find((f) => f.dpr === frame.dpr)!;
    const textHeight = first.text!.bottom - first.text!.top;
    expect(frame.body!.bottom - frame.body!.top).toBeCloseTo(18);
    expect(frame.body!.top).toBeCloseTo(2);
    expect(frame.stroke!.bottom - frame.stroke!.top).toBeCloseTo(1.5);
    expect(frame.text!.bottom - frame.text!.top).toBeCloseTo(textHeight);
    expect(frame.text!.top).toBeCloseTo(first.text!.top);
    expect(frame.dna!.bottom - frame.dna!.top).toBeCloseTo(14);
    expect(frame.dna!.top).toBeCloseTo(frame.height + 2);
    expect(frame.stripe!.bottom).toBeCloseTo(frame.height + 20);
    if (frame.incoming) expect(frame.incoming.bottom).toBeLessThanOrEqual(frame.height);
    expect(frame.error).toBe(0);
  }
});

test('predicted track growth keeps nucleotide glyph size and pointer geometry @sequence-webgl', async ({
  harness,
  page,
}) => {
  await harness.open('puc19');
  const results = await page.evaluate(async (src) => {
    const { WebGLDrawingContext } = await import(`${src}/rendering/webgl-drawing-context.ts`);
    const { computeSequenceLayoutImpl } = await import(`${src}/useSequenceLayout.ts`);
    const { computeLineTrackPositions } = await import(`${src}/line-track-layout.ts`);
    const { withRowMorph, rowPaintY, rowHitY } = await import(`${src}/predictive-wrap-layout.ts`);
    const { DEFAULT_EDITOR_CONFIG } = await import(`${src}/types.ts`);
    const results = [];
    for (const type of ['gene', 'CDS']) {
      const config = {
        ...DEFAULT_EDITOR_CONFIG,
        charsPerLine: 100,
        wrapCapacity: 100.5,
        showTranslation: true,
      };
      const sequence = {
        id: 'growth',
        name: 'growth',
        sequence: 'N'.repeat(300),
        length: 300,
        circular: false,
        annotations: [
          { name: 'a', type: 'gene', start: 1, end: 101, direction: 1 },
          { name: 'b', type, start: 101, end: 200, direction: 1 },
        ],
      };
      const layout = computeSequenceLayoutImpl(sequence, config),
        row = layout.lines[0];
      const tracks = computeLineTrackPositions(row, config);
      const native = document.createElement('canvas'),
        gpu = document.createElement('canvas');
      const host = document.createElement('div');
      host.style.cssText = 'position:fixed;left:0;top:0;z-index:9999;background:white;display:flex';
      host.append(native, gpu);
      document.body.append(host);
      for (const canvas of [native, gpu]) {
        canvas.width = 360;
        canvas.height = 240;
      }
      const reference = native.getContext('2d')!,
        encoder = new WebGLDrawingContext(gpu);
      encoder.beginFrame();
      for (const ctx of [reference, encoder]) {
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(0, 0, 360, 240);
        ctx.font = config.fontSize + 'px ' + config.fontFamily;
        ctx.fillStyle = '#111111';
        ctx.textBaseline = 'middle';
      }
      const baseline = tracks.sequenceY + config.rowHeight / 2;
      reference.fillText('N M W R Q', 20, rowPaintY(row, baseline));
      withRowMorph(encoder, row, 0, () => encoder.fillText('N M W R Q', 20, baseline));
      encoder.endFrame();
      const actual = new Uint8Array(gpu.width * gpu.height * 4);
      encoder.gl.readPixels(
        0,
        0,
        gpu.width,
        gpu.height,
        encoder.gl.RGBA,
        encoder.gl.UNSIGNED_BYTE,
        actual
      );
      const expected = reference.getImageData(0, 0, native.width, native.height).data;
      let difference = 0,
        actualInk = 0,
        expectedInk = 0;
      for (let y = 0; y < gpu.height; y++)
        for (let x = 0; x < gpu.width; x++) {
          const a = ((gpu.height - y - 1) * gpu.width + x) * 4,
            b = (y * gpu.width + x) * 4;
          difference += Math.abs(actual[a] - expected[b]);
          actualInk += 255 - actual[a];
          expectedInk += 255 - expected[b];
        }
      results.push({
        type,
        meanDifference: difference / (gpu.width * gpu.height),
        inkRatio: actualInk / expectedInk,
        moved: rowPaintY(row, tracks.sequenceY) - tracks.sequenceY,
        height:
          rowPaintY(row, tracks.sequenceY + config.rowHeight) - rowPaintY(row, tracks.sequenceY),
        expectedHeight: config.rowHeight,
        hit: rowHitY(row, rowPaintY(row, baseline)),
        baseline,
        gpuError: encoder.gl.getError(),
      });
      encoder.dispose();
      host.remove();
    }
    return results;
  }, SOURCE);
  for (const result of results) {
    expect(result.moved).toBeGreaterThan(0);
    expect(result.height).toBeCloseTo(result.expectedHeight);
    expect(result.hit).toBeCloseTo(result.baseline);
    expect(result.meanDifference).toBeLessThan(2);
    expect(result.inkRatio).toBeGreaterThan(0.94);
    expect(result.inkRatio).toBeLessThan(1.06);
    expect(result.gpuError).toBe(0);
  }
});

test('complete scientific rows match native painting across every GPU layer @sequence-webgl', async ({
  harness,
  page,
}) => {
  await harness.open('puc19');
  const results = await page.evaluate(async (src) => {
    const { WebGLDrawingContext } = await import(`${src}/rendering/webgl-drawing-context.ts`);
    const { computeSequenceLayoutImpl } = await import(`${src}/useSequenceLayout.ts`);
    const { computeLineTrackPositions } = await import(`${src}/line-track-layout.ts`);
    const { renderSequence } = await import(`${src}/canvas-renderer.ts`);
    const { ROW_TOP_PADDING } = await import(`${src}/layout-constants.ts`);
    const { DEFAULT_EDITOR_CONFIG } = await import(`${src}/types.ts`);
    const config = {
      ...DEFAULT_EDITOR_CONFIG,
      charsPerLine: 90,
      showPrimers: true,
      showResidueNumbers: true,
    };
    const sequence = {
      id: 'parity',
      name: 'parity',
      sequence: 'N'.repeat(270),
      length: 270,
      circular: false,
      annotations: [
        { name: 'spliced', type: 'gene', start: 10, end: 190, direction: 1, color: '#477bd0' },
        {
          name: 'spliced',
          type: 'CDS',
          start: 10,
          end: 190,
          direction: 1,
          color: '#477bd0',
          segments: [
            { start: 10, end: 64 },
            { start: 95, end: 130 },
            { start: 160, end: 190 },
          ],
        },
        { name: 'reverse', type: 'CDS', start: 205, end: 260, direction: -1, color: '#22a46e' },
      ],
    };
    const primers = [
      {
        id: 'forward',
        name: 'forward primer',
        start: 25,
        end: 45,
        direction: 'forward',
        bases: 'N'.repeat(26),
        overhangLength: 6,
        tm: 60,
        gc: 50,
      },
      {
        id: 'reverse',
        name: 'reverse primer',
        start: 70,
        end: 100,
        direction: 'reverse',
        bases: 'N'.repeat(30),
        tm: 60,
        gc: 50,
      },
    ];
    const orfs = [{ start: 210, end: 260, strand: '+', frame: 1, length: 51 }];
    const mutations = [{ column: 30, type: 'deletion', refBase: 'N', queryBase: '-' }];
    const enzyme = {
      name: 'fixture cutter',
      recognition_sequence: 'N'.repeat(6),
      recognition_sequence_length: 6,
      cut_position_top: 1,
      cut_position_bottom: 5,
      overhang_type: '5_prime',
      overhang_length: 4,
      enzyme_type: 'Type_II',
      prototype: null,
      source_organism: null,
      methylation_site: null,
      methylation_sensitivity: null,
      optimal_temperature: null,
      heat_inactivation: null,
      suppliers: [],
      rebase_id: null,
      isoschizomers: [],
      neoschizomers: [],
    };
    const cutSites = [
      {
        enzyme,
        cutPositionTop: 151,
        cutPositionBottom: 155,
        recognitionStart: 150,
        recognitionEnd: 156,
        strand: 'forward',
        color: '#c56b20',
      },
    ];
    const layout = computeSequenceLayoutImpl(sequence, config, 0, 0, primers, true, orfs);
    const params = {
      layout,
      config,
      linePositions: layout.lines.map((line) => computeLineTrackPositions(line, config, true)),
      canvasWidth: 1100,
      canvasHeight: Math.ceil(layout.totalHeight),
      sequenceLength: sequence.length,
      fullSequence: sequence.sequence,
      cutSites,
      scannedCutSites: cutSites,
      primers,
      orfs,
      mutations,
      mutationMap: new Map(mutations.map((m) => [m.column, m])),
      rulerSegments: [
        { start: 0, end: 135, color: '#477bd0' },
        { start: 135, end: 270, color: '#22a46e' },
      ],
      junctionIndicators: [{ position: 135, leftColor: '#477bd0', rightColor: '#22a46e' }],
      insertedRanges: [{ start: 20, end: 24 }],
      deletedRanges: [{ start: 120, end: 125 }],
      showCutSites: true,
      highlightedRange: { kind: 'range', start: 30, end: 60 },
      hoveredCodon: null,
      viewCursor: null,
      hoveredCutSite: null,
      hoveredGGProductLabel: null,
      hoveredEnzymeName: null,
      hoveredPositionInfo: null,
      viewport: { scrollTop: 0, height: Math.ceil(layout.totalHeight) },
      changedAnnotationNames: new Set(['reverse']),
      searchHighlights: [{ start: 210, end: 220 }],
    };
    const native = document.createElement('canvas'),
      gpu = document.createElement('canvas'),
      host = document.createElement('div');
    host.style.cssText = 'position:fixed;left:0;top:0;z-index:9999;display:flex;background:white';
    host.append(native, gpu);
    document.body.append(host);
    for (const canvas of [native, gpu]) {
      canvas.width = params.canvasWidth;
      canvas.height = params.canvasHeight;
    }
    const reference = native.getContext('2d')!,
      encoder = new WebGLDrawingContext(gpu);
    const expectedResult = renderSequence(reference, params);
    encoder.beginFrame();
    const actualResult = renderSequence(encoder, params);
    encoder.endFrame();
    const actual = new Uint8Array(gpu.width * gpu.height * 4),
      expected = reference.getImageData(0, 0, native.width, native.height).data;
    encoder.gl.readPixels(
      0,
      0,
      gpu.width,
      gpu.height,
      encoder.gl.RGBA,
      encoder.gl.UNSIGNED_BYTE,
      actual
    );
    let difference = 0,
      actualInk = 0,
      expectedInk = 0;
    for (let y = 0; y < gpu.height; y++)
      for (let x = 0; x < gpu.width; x++) {
        const a = ((gpu.height - y - 1) * gpu.width + x) * 4,
          b = (y * gpu.width + x) * 4;
        for (let channel = 0; channel < 3; channel++)
          difference += Math.abs(actual[a + channel] - expected[b + channel]);
        actualInk += 255 - actual[a];
        expectedInk += 255 - expected[b];
      }
    const result = {
      meanDifference: difference / (gpu.width * gpu.height * 3),
      inkRatio: actualInk / expectedInk,
      gpuError: encoder.gl.getError(),
      primerHits: actualResult.renderedPrimers.length,
      expectedPrimerHits: expectedResult.renderedPrimers.length,
      cutSiteHits: actualResult.renderedCutSites.length,
      expectedCutSiteHits: expectedResult.renderedCutSites.length,
      codonRows: actualResult.lineCodonUpdates.size,
      expectedCodonRows: expectedResult.lineCodonUpdates.size,
      retainedPoses: [] as Array<{
        direction: number;
        progress: number;
        meanDifference: number;
        coloredPixels: number;
        missingColoredPixels: number;
        gpuError: number;
      }>,
      poseImage: '',
    };
    for (const direction of [-1, 1]) {
      const scene = {
        ...layout,
        lines: layout.lines.map((line, index) => ({
          ...line,
          xOffset: direction * (index % 2 === 0 ? -160 : 160),
        })),
      };
      const sourceParams = {
        ...params,
        layout: scene,
        linePositions: scene.lines.map((line) => computeLineTrackPositions(line, config, true)),
        capturePresentationBackground: true,
      };
      encoder.beginFrame();
      encoder.setPresentationShiftBounds([{ dx: 160 }, { dx: -160 }], 1);
      renderSequence(encoder, sourceParams);
      encoder.endFrame();
      encoder.capturePresentationScene();
      for (const progress of [0.25, 0.5, 1]) {
        const bands = scene.lines.map((line, index) => ({
          top: line.y - ROW_TOP_PADDING,
          bottom:
            index === scene.lines.length - 1
              ? params.canvasHeight
              : scene.lines[index + 1].y - ROW_TOP_PADDING,
          dx: direction * (index % 2 === 0 ? 160 : -160) * progress,
        }));
        const displayed = {
          ...scene,
          lines: scene.lines.map((line, index) => ({
            ...line,
            xOffset: line.xOffset + bands[index].dx,
          })),
        };
        renderSequence(reference, {
          ...params,
          layout: displayed,
          linePositions: displayed.lines.map((line) =>
            computeLineTrackPositions(line, config, true)
          ),
        });
        encoder.presentRows(bands, 1);
        encoder.gl.readPixels(
          0,
          0,
          gpu.width,
          gpu.height,
          encoder.gl.RGBA,
          encoder.gl.UNSIGNED_BYTE,
          actual
        );
        const expectedPose = reference.getImageData(0, 0, native.width, native.height).data;
        let poseDifference = 0,
          coloredPixels = 0,
          missingColoredPixels = 0;
        for (let y = 1; y < gpu.height - 1; y++)
          for (let x = 1; x < gpu.width - 1; x++) {
            const a = ((gpu.height - y - 1) * gpu.width + x) * 4,
              b = (y * gpu.width + x) * 4;
            const channels = [expectedPose[b], expectedPose[b + 1], expectedPose[b + 2]];
            for (let channel = 0; channel < 3; channel++)
              poseDifference += Math.abs(actual[a + channel] - channels[channel]);
            if (Math.max(...channels) - Math.min(...channels) <= 35) continue;
            const interior = [-4, 4, -gpu.width * 4, gpu.width * 4].every((neighbor) =>
              channels.every(
                (value, channel) => Math.abs(expectedPose[b + neighbor + channel] - value) < 8
              )
            );
            if (!interior) continue;
            coloredPixels++;
            if (channels.some((value, channel) => Math.abs(actual[a + channel] - value) > 30))
              missingColoredPixels++;
          }
        result.retainedPoses.push({
          direction,
          progress,
          meanDifference: poseDifference / (gpu.width * gpu.height * 3),
          coloredPixels,
          missingColoredPixels,
          gpuError: encoder.gl.getError(),
        });
        if (direction === 1 && progress === 1) {
          const comparison = document.createElement('canvas');
          comparison.width = gpu.width * 2;
          comparison.height = gpu.height;
          const comparisonContext = comparison.getContext('2d')!;
          comparisonContext.putImageData(new ImageData(expectedPose, gpu.width, gpu.height), 0, 0);
          const flipped = new Uint8ClampedArray(actual.length);
          for (let y = 0; y < gpu.height; y++)
            flipped.set(
              actual.subarray(
                (gpu.height - y - 1) * gpu.width * 4,
                (gpu.height - y) * gpu.width * 4
              ),
              y * gpu.width * 4
            );
          comparisonContext.putImageData(
            new ImageData(flipped, gpu.width, gpu.height),
            gpu.width,
            0
          );
          result.poseImage = comparison.toDataURL();
        }
      }
    }
    encoder.dispose();
    host.remove();
    return result;
  }, SOURCE);
  const { poseImage, ...metrics } = results;
  await test.info().attach('scientific-retained-pose-native-left-gpu-right', {
    body: Buffer.from(poseImage.split(',')[1], 'base64'),
    contentType: 'image/png',
  });
  await test.info().attach('scientific-row-native-gpu-metrics', {
    body: JSON.stringify(metrics, null, 2),
    contentType: 'application/json',
  });
  expect(results.gpuError).toBe(0);
  expect(results.meanDifference).toBeLessThan(3);
  expect(results.inkRatio).toBeGreaterThan(0.94);
  expect(results.inkRatio).toBeLessThan(1.06);
  expect(results.primerHits).toBeGreaterThan(0);
  expect(results.primerHits).toBe(results.expectedPrimerHits);
  expect(results.cutSiteHits).toBeGreaterThan(0);
  expect(results.cutSiteHits).toBe(results.expectedCutSiteHits);
  expect(results.codonRows).toBeGreaterThan(0);
  expect(results.codonRows).toBe(results.expectedCodonRows);
  expect(results.retainedPoses).toHaveLength(6);
  for (const pose of results.retainedPoses) {
    expect(pose.gpuError).toBe(0);
    expect(pose.meanDifference).toBeLessThan(3);
    expect(pose.coloredPixels).toBeGreaterThan(1_000);
    expect(pose.missingColoredPixels / pose.coloredPixels).toBeLessThan(0.005);
  }
});

test('wrapped sequence and interaction surfaces render with WebGL @sequence-webgl', async ({
  harness,
  page,
}) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await harness.open('puc19', { zoomStart: 75 });
  for (const id of [
    'sequence-canvas-main',
    'sequence-canvas-interactive',
    'sequence-scrollbar-annotation-canvas',
  ]) {
    const canvas = page.getByTestId(id);
    await expect(canvas).toHaveAttribute('data-renderer', 'webgl2');
    await expect(canvas).toHaveAttribute('data-render-status', 'ready');
    expect(
      await canvas.evaluate((element) => {
        const surface = element as HTMLCanvasElement;
        return surface.getContext('2d') === null && surface.getContext('webgl2') !== null;
      })
    ).toBe(true);
  }
  await assertCanvasHasContent(page, 'sequence-canvas-main');
  expect(errors).toEqual([]);
});

test('GPU context restoration repaints the sequence @sequence-webgl', async ({ harness, page }) => {
  await harness.open('puc19', { zoomStart: 75 });
  await page.evaluate(() => document.fonts.ready);
  const before = await sampleCanvasBand(page, 'sequence-canvas-main');
  await page.getByTestId('sequence-canvas-main').evaluate((element) => {
    const canvas = element as HTMLCanvasElement & {
      __testContextLossExtension?: WEBGL_lose_context;
    };
    const gl = canvas.getContext('webgl2')!;
    const extension = gl.getExtension('WEBGL_lose_context');
    if (!extension) throw Error('Context recovery extension unavailable');
    canvas.__testContextLossExtension = extension;
    extension.loseContext();
  });
  await expect(page.getByTestId('sequence-render-error')).toBeVisible();
  await expect(page.getByTestId('sequence-canvas-main')).toHaveAttribute(
    'data-render-status',
    'context-lost'
  );
  await page.getByTestId('sequence-canvas-main').evaluate((element) => {
    const extension = (
      element as HTMLCanvasElement & { __testContextLossExtension?: WEBGL_lose_context }
    ).__testContextLossExtension;
    if (!extension) throw Error('Context recovery extension unavailable');
    extension.restoreContext();
  });
  await expect(page.getByTestId('sequence-canvas-main')).toHaveAttribute(
    'data-render-status',
    'ready'
  );
  await expect(page.getByTestId('sequence-render-error')).toHaveCount(0);
  const after = await assertCanvasHasContent(page, 'sequence-canvas-main');
  expect(after.hash).toBe(before.hash);
});

for (const dpr of [1, 2]) {
  test(`Canvas typography and chevron strokes survive GPU encoding at DPR ${dpr} @sequence-webgl`, async ({
    harness,
    page,
  }) => {
    await harness.open('puc19');
    const results = await page.evaluate(
      async ({ src, dpr }) => {
        const { WebGLDrawingContext } = await import(`${src}/rendering/webgl-drawing-context.ts`);
        const { buildCodonCellPath } = await import(`${src}/rendering/canvas-primitives.ts`);
        const family = '"JetBrains Mono", "SF Mono", "Fira Code", monospace';
        const compare = (kind: string) => {
          const width = kind === 'text' ? 2300 : kind === 'dna' ? 1200 : 680,
            height = 180;
          const native = document.createElement('canvas'),
            gpu = document.createElement('canvas');
          const host = document.createElement('div');
          host.style.cssText = `position:fixed;left:0;top:${kind === 'text' ? 0 : 190}px;z-index:9999;display:flex;background:#fff`;
          native.style.width = gpu.style.width = `${width}px`;
          native.style.height = gpu.style.height = `${height}px`;
          host.append(native, gpu);
          document.body.append(host);
          for (const canvas of [native, gpu]) {
            canvas.width = width * dpr;
            canvas.height = height * dpr;
          }
          const reference = native.getContext('2d')!;
          const encoder = new WebGLDrawingContext(gpu);
          encoder.beginFrame();
          const paint = (ctx: typeof reference) => {
            ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
            ctx.fillStyle = '#ffffff';
            ctx.fillRect(0, 0, width, height);
            ctx.fillStyle = '#111111';
            ctx.strokeStyle = '#111111';
            if (kind === 'dna') {
              ctx.font = `500 13px ${family}`;
              ctx.textBaseline = 'middle';
              for (let row = 0; row < 5; row++)
                for (let column = 0; column < 40; column++)
                  ctx.fillText(
                    'ACGT'[column % 4],
                    12 + column * 28 + ((row * 3 + column) % 8) / 8,
                    20 + row * 29.25
                  );
            } else if (kind === 'text') {
              ctx.font = `500 13px ${family}`;
              ctx.textBaseline = 'middle';
              for (let i = 0; i < 5; i++)
                ctx.fillText('M W R Q L E S I D H *', 20 + i * 0.125, 20 + i * 23.25);
              ctx.font = '500 10px Inter, system-ui, -apple-system, sans-serif';
              ctx.textAlign = 'center';
              ctx.fillText('gene label | exon 1 | intron 2', 430.375, 45.25);
              ctx.textAlign = 'left';
              ctx.fillText('Translation label '.repeat(70), 20.125, 155.375);
              ctx.fillStyle = '#427bd0';
              ctx.fillRect(1100, 75, 450, 25);
              ctx.fillStyle = '#ffffff';
              ctx.fillText('CDS | exon 2 | intron', 1330.25, 87.5);
            } else {
              ctx.lineWidth = 1.25;
              ctx.globalAlpha = 0.65;
              for (let i = 0; i < 12; i++) {
                buildCodonCellPath(
                  ctx,
                  20 + i * 45,
                  25,
                  42,
                  18,
                  3.06,
                  i < 6 ? 1 : -1,
                  'chevron',
                  'chevron'
                );
                ctx.stroke();
              }
              ctx.lineJoin = 'round';
              ctx.lineCap = 'round';
              ctx.lineWidth = 3;
              ctx.beginPath();
              ctx.moveTo(30, 80);
              ctx.lineTo(90, 115);
              ctx.lineTo(150, 80);
              ctx.stroke();
              ctx.save();
              ctx.beginPath();
              ctx.rect(220, 70, 200, 60);
              ctx.clip();
              ctx.fillStyle = 'rgba(80,120,220,0.5)';
              ctx.fillRect(200, 60, 240, 80);
              ctx.restore();
            }
          };
          paint(reference);
          paint(encoder);
          encoder.endFrame();
          const actual = new Uint8Array(gpu.width * gpu.height * 4);
          encoder.gl.readPixels(
            0,
            0,
            gpu.width,
            gpu.height,
            encoder.gl.RGBA,
            encoder.gl.UNSIGNED_BYTE,
            actual
          );
          const expected = reference.getImageData(0, 0, native.width, native.height).data;
          let difference = 0,
            expectedInk = 0,
            actualInk = 0;
          for (let y = 0; y < gpu.height; y++)
            for (let x = 0; x < gpu.width; x++) {
              const a = ((gpu.height - 1 - y) * gpu.width + x) * 4,
                b = (y * gpu.width + x) * 4;
              difference += Math.abs(actual[a] - expected[b]);
              expectedInk += 255 - expected[b];
              actualInk += 255 - actual[a];
            }
          const result = {
            kind,
            meanDifference: difference / (gpu.width * gpu.height),
            inkRatio: actualInk / expectedInk,
            gpuError: encoder.gl.getError(),
            ...encoder.frameStats,
          };
          encoder.dispose();
          host.remove();
          return result;
        };
        return ['text', 'dna', 'strokes'].map(compare);
      },
      { src: SOURCE, dpr }
    );
    await test.info().attach('native-gpu-metrics', {
      body: JSON.stringify(results, null, 2),
      contentType: 'application/json',
    });
    for (const result of results) {
      expect(result.gpuError).toBe(0);
      expect(result.vertices).toBeGreaterThan(0);
      expect(result.meanDifference, `${result.kind} native/GPU pixel difference`).toBeLessThan(2);
      expect(result.inkRatio, `${result.kind} apparent font/stroke weight`).toBeGreaterThan(0.94);
      expect(result.inkRatio).toBeLessThan(1.06);
    }
  });
}

test('spliced CDS pills retain their own click ranges on narrow, reverse and origin rows @sequence-webgl', async ({
  harness,
  page,
}) => {
  await harness.open('puc19');
  const results = await page.evaluate(async (src) => {
    const { WebGLDrawingContext } = await import(`${src}/rendering/webgl-drawing-context.ts`);
    const { drawTranslation } = await import(`${src}/translation-drawing.ts`);
    const { DEFAULT_EDITOR_CONFIG } = await import(`${src}/types.ts`);
    const { calculateLineTrackBounds } = await import(`${src}/hit-detection/track-bounds.ts`);
    const { detectCDSLabelHit } = await import(`${src}/hit-detection/index.ts`);
    const results = [];
    for (const direction of [1, -1])
      for (const width of [90, 240, 800])
        for (const origin of [false, true]) {
          const canvas = document.createElement('canvas');
          canvas.width = width;
          canvas.height = 160;
          const ctx = new WebGLDrawingContext(canvas);
          ctx.beginFrame();
          const start = origin ? 420 : 0,
            end = origin ? 320 : 800;
          const length = origin ? 500 : 800;
          const cds = {
            type: 'CDS',
            name: 'A very long compound transcript name',
            start: origin ? 451 : 31,
            end: origin ? 280 : 740,
            direction,
            segments: origin
              ? [
                  { start: 451, end: 490 },
                  { start: 31, end: 100 },
                  { start: 181, end: 280 },
                ]
              : [
                  { start: 31, end: 160 },
                  { start: 241, end: 400 },
                  { start: 521, end: 740 },
                ],
            cdsType: 'full',
            translationLane: 1,
          };
          const rowLength = origin ? length - start + end : end;
          const charWidth = (width - 8) / rowLength;
          const config = {
            ...DEFAULT_EDITOR_CONFIG,
            charsPerLine: rowLength,
            charWidth,
            showResidueNumbers: true,
          };
          drawTranslation(
            ctx,
            'N'.repeat(rowLength),
            [cds],
            start,
            end,
            4,
            0,
            config,
            'N'.repeat(length)
          );
          ctx.endFrame();
          const line = {
            lineIndex: 0,
            y: 0,
            startPos: start,
            endPos: end,
            sequence: 'N'.repeat(rowLength),
            complementSequence: '',
            annotations: [],
            annotationLaneCount: 0,
            classifiedCDSs: [cds],
            translationLaneCount: 2,
            preOriginLength: origin ? length - start : undefined,
          };
          const bounds = calculateLineTrackBounds(line, config, true, false, false);
          const laneY = 24 + config.rowHeight * 0.9 + 11;
          const pills = [...(cds._cdsPillBounds ?? []), ...(cds._exonPillBounds ?? [])].sort(
            (a, b) => a.x - b.x
          );
          const hits = (cds._exonPillBounds ?? []).map((pill) => {
            const hit = detectCDSLabelHit(
              pill.x + pill.w / 2,
              laneY + 7,
              line,
              bounds,
              config,
              length
            );
            return hit?.start === pill.rangeStart && hit?.end === pill.rangeEnd;
          });
          const aaDoesNotHitLabel =
            detectCDSLabelHit(20, laneY + 26, line, bounds, config, length) === null;
          results.push({
            direction,
            width,
            origin,
            pills,
            hits,
            aaDoesNotHitLabel,
            vertices: ctx.frameStats.vertices,
            error: ctx.gl.getError(),
          });
          ctx.dispose();
        }
    return results;
  }, SOURCE);
  for (const result of results) {
    expect(result.pills).toHaveLength(4);
    expect(result.hits).toEqual([true, true, true]);
    expect(result.aaDoesNotHitLabel).toBe(true);
    expect(result.error).toBe(0);
    expect(result.vertices).toBeGreaterThan(0);
    result.pills.forEach((pill, i) => {
      expect(pill.x).toBeGreaterThanOrEqual(4);
      expect(pill.x + pill.w).toBeLessThanOrEqual(result.width + 0.001);
      if (i) expect(pill.x).toBeGreaterThanOrEqual(result.pills[i - 1].x + result.pills[i - 1].w);
    });
  }
});
